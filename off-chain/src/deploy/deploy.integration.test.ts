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
  }, 480_000);
});
