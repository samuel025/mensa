// A batch of payments and an ADA top-up, on a devnet: the largest batch the app
// allows goes through as one transaction, approved once, under the desk's rules.
import { type SlotConfig, unixTimeToEnclosingSlot } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { buildWith, chainNowMs, devnetSlotConfig, fundedAccount, makeProvider, REACHABLE, waitForTx } from "../../test-support/devnet.js";
import { type BatchLine, MAX_BATCH_LINES, totalOf } from "../batch.js";
import { checkAgainstInvoice, decodeTx } from "../decodeTx.js";
import { buildDepositParts } from "../deposit.js";
import { buildPaymentParts } from "../payment.js";
import { readDeskState } from "./build.js";
import { currentSettingsUtxo, currentWalletUtxo } from "./chain.js";
import { type DeployState, runDeploy } from "./deploy.js";
import { loadDeployment } from "./record.js";

const UNIT = 1_000_000;

describe.skipIf(!REACHABLE)("a batch payment on a devnet", () => {
  const provider = makeProvider();
  let slots: SlotConfig;
  beforeAll(async () => {
    slots = await devnetSlotConfig();
  });

  it(`pays ${MAX_BATCH_LINES} lines in one transaction, after ADA is added to the desk`, async () => {
    const [admin, a2, a3, treasury, acme, bolt, holder] = [
      await fundedAccount(provider, [600, 600, 600]),
      await fundedAccount(provider, [50, 10]),
      await fundedAccount(provider, [100, 10]),
      await fundedAccount(provider, [5]),
      await fundedAccount(provider, [5]),
      await fundedAccount(provider, [5]),
      await fundedAccount(provider, [5]),
    ];
    const state: DeployState = {};
    const record = await runDeploy({
      network: "devnet",
      networkId: 0,
      provider,
      build: (payer, parts, utxos) => buildWith(provider, payer, parts, utxos),
      txServices: { fetcher: provider, submitter: provider },
      currentSlot: async () => unixTimeToEnclosingSlot(await chainNowMs(), slots),
      accounts: { admin, approvers: [admin, a2, a3], requester: admin, treasury, suppliers: [acme, bolt], refHolder: holder },
      threshold: 2,
      params: {
        tokenCapUnits: 1000 * UNIT,
        tokenCapIntervalMs: Math.round(1_000_000 * slots.slotLength),
        adaCapLovelace: 50_000_000,
        maxFeeLovelace: 3_000_000,
        feeBps: 50,
        applyDelayMs: 4_000,
        depositUnits: 900 * UNIT,
        // What a desk made in the app starts with: too little for a full batch.
        depositLovelace: 15_000_000n,
      },
      state,
      save: () => {},
      log: () => {},
    });
    const l = loadDeployment(record);
    const adaOf = async () => BigInt((await currentWalletUtxo(provider, record)).output.amount.find((a) => a.unit === "lovelace")!.quantity);

    const lines: BatchLine[] = Array.from({ length: MAX_BATCH_LINES }, (_, i) => ({ supplierAddress: (i % 2 ? bolt : acme).address, amount: String((i + 1) * UNIT), reference: `INV-${i}` }));
    const total = Number(totalOf(lines));
    const pay = async (batch: BatchLine[] | undefined, amount: number) => {
      const walletUtxo = await currentWalletUtxo(provider, record);
      const slot = unixTimeToEnclosingSlot(await chainNowMs(), slots);
      return buildPaymentParts({
        desk: l.desk,
        refs: l.refs,
        walletUtxo,
        settingsUtxo: await currentSettingsUtxo(provider, record),
        currentState: readDeskState(l.desk, walletUtxo),
        supplierAddress: acme.address,
        amount,
        lines: batch,
        feeBps: 50,
        invoiceHash: "cd".repeat(32),
        invoiceId: "BATCH-1",
        signers: [admin.keyHash, a2.keyHash],
        validFrom: slots.zeroTime + (slot - slots.zeroSlot) * slots.slotLength,
        windowMs: 100 * slots.slotLength,
      });
    };
    await expect(pay(lines, total + 1)).rejects.toThrow(/does not match its lines/);
    await expect(async () => buildWith(provider, admin, (await pay(lines, total)).parts)).rejects.toThrow();

    // Anyone can add ADA; the rules and the spending counters stay as they were.
    const before = await adaOf();
    const walletUtxo = await currentWalletUtxo(provider, record);
    const topUp = buildDepositParts({ desk: l.desk, refs: l.refs, walletUtxo, currentState: readDeskState(l.desk, walletUtxo), amount: 0n, lovelace: 30_000_000n, requestId: "", reference: "" });
    await waitForTx(provider, await a3.wallet.submitTx(await a3.wallet.signTx(await buildWith(provider, a3, topUp), true)));
    expect(await adaOf()).toBe(before + 30_000_000n);

    const built = await pay(lines, total);
    const tx = await buildWith(provider, admin, built.parts);
    const check = checkAgainstInvoice(
      decodeTx(tx),
      { walletAddress: record.wallet.address, treasuryAddress: treasury.address, assetUnit: record.asset.unit, payerAddresses: record.desk.config.payerAddresses },
      { supplierAddress: "", amount: BigInt(total), fileHash: "cd".repeat(32), invoiceNumber: "BATCH-1", feeBps: 50, lines: lines.map((x) => ({ supplierAddress: x.supplierAddress, amount: BigInt(x.amount) })) },
    );
    expect(check.problems).toEqual([]);
    console.log(`batch of ${MAX_BATCH_LINES}: ${tx.length / 2} bytes, network fee ${decodeTx(tx).feeLovelace} lovelace`);
    await waitForTx(provider, await admin.wallet.submitTx(await a2.wallet.signTx(await admin.wallet.signTx(tx, true), true)));
    expect(readDeskState(l.desk, await currentWalletUtxo(provider, record)).token.accSpend).toBe(total + built.fee);
    expect(built.fee).toBe(Math.floor((total * 50) / 10_000));
  }, 900_000);
});
