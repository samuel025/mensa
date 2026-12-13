// A Business desk on a local devnet: the chain itself refuses a month's first
// payment without the monthly charge, takes it once, and then only the percentage.
import { type SlotConfig, unixTimeToEnclosingSlot } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { buildDepositParts } from "../deposit.js";
import { buildPaymentParts } from "../payment.js";
import { BUSINESS_PLAN } from "../planFee.js";
import { buildWith, chainNowMs, devnetSlotConfig, fundedAccount, makeProvider, REACHABLE, waitForTx } from "../../test-support/devnet.js";
import { readDeskState } from "./build.js";
import { currentSettingsUtxo, currentWalletUtxo } from "./chain.js";
import { type DeployState, runDeploy } from "./deploy.js";
import { loadDeployment } from "./record.js";
import { deployDesk, REQUIRED_LOVELACE } from "./selfServe.js";

const UNIT = 1_000_000;

describe.skipIf(!REACHABLE)("a Business desk on a devnet", () => {
  const provider = makeProvider();
  let slots: SlotConfig;
  beforeAll(async () => {
    slots = await devnetSlotConfig();
  });

  it("charges the month once, on the first payment, and cannot be paid from without it", async () => {
    const [admin, a1, a2, requester, treasury, supplier, refHolder] = [
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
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
        feeBps: BUSINESS_PLAN.feeBps,
        monthly: BUSINESS_PLAN.monthly,
        applyDelayMs: 4_000,
        depositUnits: 500 * UNIT,
        depositLovelace: 100_000_000n,
      },
      state,
      save: () => {},
      log: () => {},
    });
    const { desk, refs } = loadDeployment(record);
    const stateNow = async () => readDeskState(desk, await currentWalletUtxo(provider, record));
    expect((await stateNow()).plan).toEqual({ paidUntil: 0 });

    const build = async (claimPaidUntil?: number) => {
      const walletUtxo = await currentWalletUtxo(provider, record);
      const current = readDeskState(desk, walletUtxo);
      const slot = unixTimeToEnclosingSlot(await chainNowMs(), slots);
      return buildPaymentParts({
        desk,
        refs,
        walletUtxo,
        settingsUtxo: await currentSettingsUtxo(provider, record),
        currentState: claimPaidUntil === undefined ? current : { ...current, plan: { paidUntil: claimPaidUntil } },
        supplierAddress: supplier.address,
        amount: 100 * UNIT,
        feeBps: record.desk.config.feeBps,
        invoiceHash: "ab".repeat(32),
        invoiceId: "INV-PLAN",
        signers: [a1.keyHash, a2.keyHash],
        validFrom: slots.zeroTime + (slot - slots.zeroSlot) * slots.slotLength,
        windowMs: 100 * slots.slotLength,
      });
    };
    const send = async (parts: Awaited<ReturnType<typeof build>>["parts"]) => {
      let signed = await buildWith(provider, a1, parts);
      for (const s of [a1, a2]) signed = await s.wallet.signTx(signed, true);
      const hash = await a1.wallet.submitTx(signed);
      await waitForTx(provider, hash);
      return hash;
    };
    const paidTo = async (hash: string, address: string) =>
      (await provider.fetchUTxOs(hash))
        .filter((u) => u.output.address === address)
        .flatMap((u) => u.output.amount)
        .filter((x) => x.unit === record.asset.unit)
        .reduce((n, x) => n + BigInt(x.quantity), 0n);

    // Pretending the month is already paid: the fee rule refuses the transaction.
    const cheat = await build(Number.MAX_SAFE_INTEGER);
    expect(cheat.charge).toBe(0);
    await expect(buildWith(provider, a1, cheat.parts)).rejects.toThrow(record.desk.hashes.treasuryFee);

    const first = await build();
    expect(first.charge).toBe(149 * UNIT);
    expect(first.fee).toBe(149 * UNIT + UNIT / 10);
    const firstHash = await send(first.parts);
    expect(await paidTo(firstHash, treasury.address)).toBe(BigInt(first.fee));
    const afterFirst = await stateNow();
    expect(afterFirst.plan).toEqual(first.nextState.plan);
    expect(afterFirst.plan!.paidUntil).toBeGreaterThan(Date.now());

    // A deposit leaves what has been paid for alone.
    const deposit = buildDepositParts({
      desk,
      refs,
      walletUtxo: await currentWalletUtxo(provider, record),
      currentState: afterFirst,
      amount: 5n * BigInt(UNIT),
      requestId: "plan-deposit",
      reference: "INV-IN-PLAN",
    });
    const depositTx = await buildWith(provider, admin, deposit);
    await waitForTx(provider, await admin.wallet.submitTx(await admin.wallet.signTx(depositTx, false)));
    expect(await stateNow()).toEqual(afterFirst);

    const second = await build();
    expect(second.charge).toBe(0);
    expect(second.fee).toBe(UNIT / 10);
    const secondHash = await send(second.parts);
    expect(await paidTo(secondHash, treasury.address)).toBe(BigInt(UNIT / 10));
    expect((await stateNow()).plan).toEqual(afterFirst.plan);
  }, 900_000);

  it("can be made from the app's own form, within the ADA the wizard asks for", async () => {
    const owner = await fundedAccount(provider, [Number(REQUIRED_LOVELACE) / 1e6 + 1]);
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
        tokenCapUnits: 500 * UNIT,
        adaCapLovelace: 50_000_000,
        maxFeeLovelace: 3_000_000,
        feeBps: BUSINESS_PLAN.feeBps,
        monthly: { ...BUSINESS_PLAN.monthly },
        depositUnits: 0,
      },
    });
    expect(record.desk.config.monthly).toEqual(BUSINESS_PLAN.monthly);
    expect(loadDeployment(JSON.parse(JSON.stringify(record))).desk.hashes).toEqual(record.desk.hashes);
  }, 900_000);
});
