// The fee on money coming in, on a local devnet: the chain refuses a deposit
// that leaves it out, the desk's administrator tops up free, and payments,
// rule changes and closing still work with the extra rule listed.
import { beforeAll, describe, expect, it } from "vitest";
import { output, type SlotConfig, unixTimeToEnclosingSlot } from "@meshsdk/core";

import { BlockfrostSource, listDeposits } from "../audit.js";
import { COLLECTION_FEE_BPS } from "../collectionFee.js";
import { buildDepositParts } from "../deposit.js";
import { buildPaymentParts } from "../payment.js";
import { buildWith, chainNowMs, devnetSlotConfig, fundedAccount, makeProvider, REACHABLE, STORE_URL, waitForTx } from "../../test-support/devnet.js";
import { datumScriptHashes, datumSpenderHashes, readDeskState } from "./build.js";
import { currentSettingsUtxo, currentWalletUtxo } from "./chain.js";
import { buildCloseDesk } from "./close.js";
import { type DeployState, runDeploy } from "./deploy.js";
import { loadDeployment } from "./record.js";
import { deployDesk, REQUIRED_LOVELACE, SECOND_CURRENCY_LOVELACE } from "./selfServe.js";
import { buildRulesChange } from "./versions.js";

const UNIT = 1_000_000;

describe.skipIf(!REACHABLE)("the collection fee on a devnet", () => {
  const provider = makeProvider();
  let slots: SlotConfig;
  beforeAll(async () => {
    slots = await devnetSlotConfig();
  });

  it("takes its share of money coming in, nothing from the administrator, and leaves payments, changes and closing working", async () => {
    const [admin, a1, a2, requester, treasury, supplier, refHolder, supplier2] = [
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider, [5]),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
    ];
    const state: DeployState = {};
    const record = await runDeploy({
      network: "devnet",
      networkId: 0,
      provider,
      build: (payer, parts, utxos) => buildWith(provider, payer as typeof admin, parts, utxos),
      txServices: { fetcher: provider, submitter: provider },
      accounts: { admin, approvers: [a1, a2], requester, treasury, suppliers: [supplier], refHolder },
      threshold: 2,
      params: {
        tokenCapUnits: 500 * UNIT,
        tokenCapIntervalMs: Math.round(1_000_000 * slots.slotLength),
        adaCapLovelace: 50_000_000,
        maxFeeLovelace: 3_000_000,
        feeBps: 50,
        collectionBps: COLLECTION_FEE_BPS,
        applyDelayMs: 4_000,
        depositUnits: 500 * UNIT,
        depositLovelace: 100_000_000n,
      },
      state,
      save: () => {},
      log: () => {},
    });
    const { desk, refs } = loadDeployment(record);
    const unit = record.asset.unit;
    const wallet = () => currentWalletUtxo(provider, record);
    const unitsIn = (amount: { unit: string; quantity: string }[]) => amount.filter((a) => a.unit === unit).reduce((n, a) => n + BigInt(a.quantity), 0n);
    const held = async () => unitsIn((await wallet()).output.amount);
    const owned = async (address: string) => unitsIn((await provider.fetchAddressUTxOs(address)).flatMap((u) => u.output.amount));
    const submit = async (who: typeof admin, tx: string) => {
      const hash = await who.wallet.submitTx(await who.wallet.signTx(tx, true));
      await waitForTx(provider, hash);
      return hash;
    };
    // The desk was made and funded by its administrator, so nothing was taken.
    expect(await held()).toBe(BigInt(500 * UNIT));
    expect(await owned(treasury.address)).toBe(0n);

    // Someone to pay it: the administrator holds the rest of the mock token.
    await submit(admin, await buildWith(provider, admin, [output({ address: requester.address, value: [{ unit: "lovelace", quantity: "3000000" }, { unit, quantity: String(200 * UNIT) }] })]));

    const deposit = async (who: typeof admin, amount: number, use = desk, signer: string | undefined = who.keyHash) =>
      buildDepositParts({
        desk: use,
        refs,
        walletUtxo: await wallet(),
        currentState: readDeskState(desk, await wallet()),
        amount: BigInt(amount),
        requestId: "collect-1",
        reference: "INV-COLLECT",
        signer,
      });

    // Built with the fee left out, the collection rule refuses the deposit.
    const noFee = { ...desk, config: { ...desk.config, collection: undefined } };
    await expect(buildWith(provider, requester, await deposit(requester, 100 * UNIT, noFee))).rejects.toThrow(record.desk.hashes.collectionFee);

    const paidHash = await submit(requester, await buildWith(provider, requester, await deposit(requester, 100 * UNIT)));
    expect(await held()).toBe(BigInt(599.5 * UNIT));
    expect(await owned(treasury.address)).toBe(BigInt(0.5 * UNIT));
    // The request counts what the payer sent, not what was left after the fee.
    const rows = await listDeposits({ source: new BlockfrostSource(STORE_URL), walletAddress: record.wallet.address, assetUnit: unit, treasuryAddress: treasury.address });
    expect(rows.find((r) => r.txHash === paidHash)?.amount).toBe(BigInt(100 * UNIT));

    // The administrator tops up free.
    await submit(admin, await buildWith(provider, admin, await deposit(admin, 10 * UNIT)));
    expect(await held()).toBe(BigInt(609.5 * UNIT));
    expect(await owned(treasury.address)).toBe(BigInt(0.5 * UNIT));

    // A payment runs the spending rules only.
    const slot = unixTimeToEnclosingSlot(await chainNowMs(), slots);
    expect(datumSpenderHashes(await wallet())).not.toContain(record.desk.hashes.collectionFee);
    const payment = buildPaymentParts({
      desk,
      refs,
      walletUtxo: await wallet(),
      settingsUtxo: await currentSettingsUtxo(provider, record),
      currentState: readDeskState(desk, await wallet()),
      supplierAddress: supplier.address,
      amount: 100 * UNIT,
      feeBps: 50,
      invoiceHash: "ab".repeat(32),
      invoiceId: "INV-OUT",
      signers: [a1.keyHash, a2.keyHash],
      validFrom: slots.zeroTime + (slot - slots.zeroSlot) * slots.slotLength,
      windowMs: 100 * slots.slotLength,
    });
    let signed = await buildWith(provider, a1, payment.parts);
    signed = await a1.wallet.signTx(signed, true);
    await submit(a2, signed);
    expect(await held()).toBe(BigInt(509 * UNIT));

    // A rule change keeps the collection rule listed.
    const change = await buildRulesChange({
      record,
      provider,
      build: (parts, who) => buildWith(provider, { ...admin, ...who } as typeof admin, parts, who.utxos),
      admin: { address: admin.address, utxos: await admin.wallet.getUtxos() },
      suppliers: [supplier.address, supplier2.address],
    });
    expect(change.changed).toEqual(["recipients"]);
    await submit(admin, change.tx);
    expect(datumScriptHashes(await wallet())).toContain(record.desk.hashes.collectionFee);
  }, 900_000);

  // The worst case for the ADA the wizard asks for: two currencies, so two more scripts.
  it("can be made from the app's own form, within the ADA the wizard asks for, and closed", async () => {
    const need = REQUIRED_LOVELACE + SECOND_CURRENCY_LOVELACE;
    const owner = await fundedAccount(provider, [Number(need) / 1e6 + 1]);
    const [treasury, supplier] = [await fundedAccount(provider, [5]), await fundedAccount(provider, [5])];
    const record = await deployDesk({
      network: "devnet",
      networkId: 0,
      provider,
      build: (payer, parts, utxos) => buildWith(provider, payer, parts, utxos),
      txServices: { fetcher: provider, submitter: provider },
      state: {},
      save: () => {},
      log: () => {},
      owner,
      form: {
        approvers: [{ address: owner.address, keyHash: owner.keyHash }],
        threshold: 1,
        suppliers: [supplier.address],
        treasuryAddress: treasury.address,
        asset: { policy: "ab".repeat(28), name: "5553444378" },
        second: { asset: { policy: "cd".repeat(28), name: "74455552" }, tokenCapUnits: 500 * UNIT, depositUnits: 0 },
        tokenCapUnits: 500 * UNIT,
        adaCapLovelace: 50_000_000,
        maxFeeLovelace: 3_000_000,
        feeBps: 50,
        depositUnits: 0,
      },
    });
    expect(record.desk.config.collection).toEqual({ feeBps: COLLECTION_FEE_BPS, owners: [owner.keyHash] });
    expect(Object.keys(record.desk.hashes)).toContain("collectionFee2");
    const left = (await owner.wallet.getUtxos()).flatMap((u) => u.output.amount).filter((a) => a.unit === "lovelace").reduce((n, a) => n + Number(a.quantity), 0);
    console.log(`making the desk took ${(Number(need) + 1e6 - left) / 1e6} ADA of the ${Number(need) / 1e6} asked for`);
    expect(loadDeployment(JSON.parse(JSON.stringify(record))).desk.hashes).toEqual(record.desk.hashes);
    const close = await buildCloseDesk({
      record,
      provider,
      build: (parts, who) => buildWith(provider, owner, parts, who.utxos),
      admin: { address: owner.address, utxos: await owner.wallet.getUtxos() },
    });
    await waitForTx(provider, await owner.wallet.submitTx(await owner.wallet.signTx(close.tx, false)));
    expect((await provider.fetchAddressUTxOs(record.wallet.address)).length).toBe(0);
  }, 900_000);
});
