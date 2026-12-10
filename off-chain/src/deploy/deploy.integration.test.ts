// Dress rehearsal of the preprod deployment on a local devnet: the same
// `runDeploy` the preprod command uses, then everything that follows is done
// from the written record alone, as the payment tools and the app will.
import { type SlotConfig, unixTimeToEnclosingSlot } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { buildPaymentParts } from "../payment.js";
import {
  buildWith,
  chainNowMs,
  devnetSlotConfig,
  fundedAccount,
  makeProvider,
  REACHABLE,
  waitForTx,
} from "../../test-support/devnet.js";
import { currentWalletUtxo, settingsUtxo as settingsUtxoOf } from "./chain.js";
import { type DeployState, runDeploy } from "./deploy.js";
import { readDeskState } from "./build.js";
import {
  applySupplierVersion,
  buildRecipientsReference,
  buildSupplierChange,
  findReferenceOutput,
  resolveLiveDesk,
  type SupplierVersion,
} from "./suppliers.js";
import { loadDeployment, type DeploymentRecord } from "./record.js";

const UNIT = 1_000_000;

describe.skipIf(!REACHABLE)("deployment rehearsal on a devnet", () => {
  const provider = makeProvider();
  let slots: SlotConfig;
  beforeAll(async () => {
    slots = await devnetSlotConfig();
  });

  it("deploys, reloads from the record, pays from the record, and resumes without repeating", async () => {
    const [admin, a1, a2, a3, requester, treasury, supplier, refHolder] = [
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
    ];
    const state: DeployState = {};
    const logs: string[] = [];
    const ctx = {
      network: "devnet" as const,
      networkId: 0 as const,
      provider,
      build: (payer: typeof admin, parts: Parameters<typeof buildWith>[2], utxos?: Parameters<typeof buildWith>[3]) =>
        buildWith(provider, payer, parts, utxos),
      txServices: { fetcher: provider, submitter: provider },
      accounts: { admin, approvers: [a1, a2, a3], requester, treasury, suppliers: [supplier], refHolder },
      threshold: 2,
      params: {
        tokenCapUnits: 500 * UNIT,
        tokenCapIntervalMs: Math.round(1_000_000 * slots.slotLength),
        adaCapLovelace: 50_000_000,
        maxFeeLovelace: 3_000_000,
        feeBps: 50,
        applyDelayMs: 4_000,
        depositUnits: 500 * UNIT,
        depositLovelace: 100_000_000n,
      },
      state,
      save: () => {},
      log: (m: string) => logs.push(m),
    };

    const record = await runDeploy(ctx);
    expect(record.asset.mock).toBe(true);
    expect(record.references.desk).toHaveLength(6);

    // The record is plain JSON and rebuilds the same scripts.
    const loaded = loadDeployment(JSON.parse(JSON.stringify(record)) as DeploymentRecord);
    expect(loaded.desk.hashes).toEqual(record.desk.hashes);

    // Running it again resumes from the state: no new transaction, same record.
    const logCount = logs.length;
    const again = await runDeploy(ctx);
    expect(again.transactions).toEqual(record.transactions);
    expect(logs.length).toBe(logCount);

    // A payment built from the record alone.
    const walletUtxo = await currentWalletUtxo(provider, record);
    const settingsUtxo = await settingsUtxoOf(provider, record);

    const slot = unixTimeToEnclosingSlot(await chainNowMs(), slots);
    const built = buildPaymentParts({
      desk: loaded.desk,
      refs: loaded.refs,
      walletUtxo,
      settingsUtxo,
      currentState: { token: { period: 0, accSpend: 0 }, ada: { period: 0, accSpend: 0 } },
      supplierAddress: supplier.address,
      amount: 50 * UNIT,
      feeBps: record.desk.config.feeBps,
      invoiceHash: "cd".repeat(32),
      invoiceId: "INV-REHEARSAL",
      signers: [a1.keyHash, a2.keyHash],
      validFrom: slots.zeroTime + (slot - slots.zeroSlot) * slots.slotLength,
      windowMs: 100 * slots.slotLength,
    });
    const tx = await buildWith(provider, a1, built.parts);
    let signed = tx;
    for (const s of [a1, a2]) signed = await s.wallet.signTx(signed, true);
    const hash = await a1.wallet.submitTx(signed);
    await waitForTx(provider, hash);
    const outs = await provider.fetchUTxOs(hash);
    const paid = outs
      .filter((u) => u.output.address === supplier.address)
      .flatMap((u) => u.output.amount)
      .filter((x) => x.unit === record.asset.unit)
      .reduce((n, x) => n + BigInt(x.quantity), 0n);
    expect(paid).toBe(BigInt(50 * UNIT));

    // --- Changing the supplier list from the record, as the app does. ---------
    const supplier2 = await fundedAccount(provider);
    const submitAs = async (who: typeof admin, tx: string) => {
      const h = await who.wallet.submitTx(await who.wallet.signTx(tx, true));
      await waitForTx(provider, h);
      return h;
    };
    const buildAsAdmin = async (parts: Parameters<typeof buildWith>[2], payer: { address: string; utxos: Parameters<typeof buildWith>[3] }) =>
      buildWith(provider, admin, parts, payer.utxos);
    const asAdmin = async () => ({ address: admin.address, utxos: await admin.wallet.getUtxos() });

    // Before: the new supplier is not payable, and the record as deployed is the live desk.
    const before = resolveLiveDesk(record, [], await currentWalletUtxo(provider, record));
    expect(before).toMatchObject({ version: null, verified: true });
    const payTo = async (live: DeploymentRecord, to: string) => {
      const l = loadDeployment(live);
      const wu = await currentWalletUtxo(provider, live);
      const sl = unixTimeToEnclosingSlot(await chainNowMs(), slots);
      return buildPaymentParts({
        desk: l.desk,
        refs: l.refs,
        walletUtxo: wu,
        settingsUtxo: await settingsUtxoOf(provider, live),
        currentState: readDeskState(l.desk, wu),
        supplierAddress: to,
        amount: 5 * UNIT,
        feeBps: live.desk.config.feeBps,
        invoiceHash: "ef".repeat(32),
        invoiceId: "INV-NEW-SUPPLIER",
        signers: [a1.keyHash, a2.keyHash],
        validFrom: slots.zeroTime + (sl - slots.zeroSlot) * slots.slotLength,
        windowMs: 100 * slots.slotLength,
      });
    };
    await expect(buildWith(provider, a1, (await payTo(record, supplier2.address)).parts)).rejects.toThrow(record.desk.hashes.recipients);

    // Step 1 and 2: the admin swaps the allow-list script, then publishes the new one.
    const grown = [...record.desk.config.suppliers, supplier2.address];
    const planned = await buildSupplierChange({ record, provider, build: buildAsAdmin, admin: await asAdmin(), suppliers: grown });
    expect(planned.diff).toEqual({ added: [supplier2.address], removed: [], kept: record.desk.config.suppliers });
    const changeHash = await submitAs(admin, planned.tx);
    const refTx = await buildRecipientsReference({ record, build: buildAsAdmin, admin: await asAdmin(), suppliers: grown });
    expect(refTx.recipientsHash).toBe(planned.newRecipientsHash);
    const refHash = await submitAs(admin, refTx.tx);
    const version: SupplierVersion = {
      suppliers: grown,
      recipientsHash: planned.newRecipientsHash,
      ref: await findReferenceOutput(provider, refHash, record),
    };
    expect(changeHash).not.toBe(refHash);

    // A junk version listed first is ignored; the real one is picked because the chain lists its hash.
    const junk: SupplierVersion = { ...version, suppliers: [supplier2.address], recipientsHash: "00".repeat(28) };
    const after = await currentWalletUtxo(provider, record);
    const live = resolveLiveDesk(record, [junk, version], after);
    expect(live.verified).toBe(true);
    expect(live.version).toEqual(version);
    // The record as deployed no longer matches the chain, and says so.
    expect(resolveLiveDesk(record, [], after).verified).toBe(false);
    expect(() => applySupplierVersion(record, { ...version, recipientsHash: "11".repeat(28) })).toThrow(/claims/);

    // The cap state survived the swap, and the new supplier is paid using only the resolved record.
    expect(readDeskState(loadDeployment(live.record).desk, after).token.accSpend).toBeGreaterThan(0);
    const second = await payTo(live.record, supplier2.address);
    let signed2 = await buildWith(provider, a1, second.parts);
    for (const s of [a1, a2]) signed2 = await s.wallet.signTx(signed2, true);
    const secondHash = await a1.wallet.submitTx(signed2);
    await waitForTx(provider, secondHash);
    const got = (await provider.fetchUTxOs(secondHash))
      .filter((u) => u.output.address === supplier2.address)
      .flatMap((u) => u.output.amount)
      .filter((x) => x.unit === record.asset.unit)
      .reduce((n, x) => n + BigInt(x.quantity), 0n);
    expect(got).toBe(BigInt(5 * UNIT));
  }, 900_000);
});
