// Devnet end-to-end test of the whole payment desk: a 2-of-3 approver set, a
// supplier allow-list, a USDCx period cap, a fee output to the treasury, and
// the three rejections the demo shows. Setup follows the contracts-library e2e
// suite (Apache-2.0); the desk, the payment and the assertions are ours.
import {
  launchParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  walletConfigToData,
} from "@contracts-library/meshjs";
import {
  resolveScriptHash,
  type SlotConfig,
  unixTimeToEnclosingSlot,
  type UTxO,
} from "@meshsdk/core";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { beforeAll, describe, expect, it } from "vitest";

import { mkdirSync, writeFileSync } from "node:fs";

import { BlockfrostSource, describePayment, lookupReceipt } from "./audit.js";
import { checkAgainstInvoice, decodeTx } from "./decodeTx.js";
import { supplierChangeParts, supplierDiff, withSuppliers } from "./supplierChange.js";
import { createApp } from "./server/app.js";
import { Store } from "./server/db.js";
import { meshSignatures } from "./server/signatures.js";

import {
  buildDesk,
  buildPaymentParts,
  deployReferenceParts,
  type DeskRefs,
  deskDepositParts,
  deskMintParts,
  refScriptOf,
  deskDatum,
  type DeskState,
  INITIAL_DESK_STATE,
} from "./index.js";
import {
  type Account,
  buildWith,
  chainNowMs,
  devnetSlotConfig,
  fundedAccount,
  makeProvider,
  NETWORK_ID,
  REACHABLE,
  STORE_URL,
  scriptOutputOf,
  waitForTx,
} from "../test-support/devnet.js";
import { ALWAYS_TRUE, mintTestToken } from "../test-support/fixtures.js";

const WALLET_TOKEN_NAME = "57414c4c4554"; // hex "WALLET"
const ADA = 1_000_000n;
const UNIT = 1_000_000; // 6 decimals
const TOKEN_NAME = "5553444378"; // hex "USDCx" (a mock of the same shape)
const TOKEN_POLICY = resolveScriptHash(ALWAYS_TRUE.cbor, "V3");
const TOKEN_UNIT = TOKEN_POLICY + TOKEN_NAME;
const INVOICE_HASH = "ab".repeat(32);

describe.skipIf(!REACHABLE)("payment desk on a devnet", () => {
  const provider = makeProvider();
  let slotConfig: SlotConfig;

  beforeAll(async () => {
    slotConfig = await devnetSlotConfig();
  });

  /** Sum of one unit across the outputs of `txHash` sitting at `address`. */
  async function received(txHash: string, address: string, unit: string) {
    const outs = await provider.fetchUTxOs(txHash);
    return outs
      .filter((u) => u.output.address === address)
      .flatMap((u) => u.output.amount)
      .filter((a) => a.unit === unit)
      .reduce((n, a) => n + BigInt(a.quantity), 0n);
  }

  /** Every approver in `signers` signs; the first one pays and submits. */
  async function cosignAndSubmit(tx: string, signers: Account[]) {
    let signed = tx;
    for (const s of signers) signed = await s.wallet.signTx(signed, true);
    const hash = await signers[0].wallet.submitTx(signed);
    await waitForTx(provider, hash);
    return hash;
  }

  it("pays an approved supplier with a fee, and the chain refuses the rest", async () => {
    const [admin, a1, a2, a3, supplier, treasury, stranger, refHolder] = [
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
    ];

    // Settings: three approvers, two required.
    const settingsSeed = (await admin.wallet.getUtxos())[0];
    const settings = settingsScript({
      seedUtxo: settingsSeed.input,
      proposeAuth: { kind: "key", hash: admin.keyHash },
      applyAuth: { kind: "key", hash: admin.keyHash },
      applyDelay: 4_000,
      settingsTokenName: SETTINGS_TOKEN_NAME,
    });
    const settingsDatum: SettingsDatum = {
      current: walletConfigToData({
        members: [a1.keyHash, a2.keyHash, a3.keyHash],
        threshold: 2,
      }),
      next: null,
      nextApply: null,
    };
    const settingsTx = await buildWith(
      provider,
      admin,
      launchParts({
        script: settings,
        seedUtxo: settingsSeed,
        datum: settingsDatum,
        applyAuth: { kind: "key", hash: admin.keyHash },
        // Three approvers make the datum bigger than the 1.5 ADA default.
        minUtxoLovelace: 3_000_000n,
      }),
    );
    const settingsHash = await admin.wallet.submitTx(
      await admin.wallet.signTx(settingsTx, true),
    );
    await waitForTx(provider, settingsHash);
    const settingsUtxo = await scriptOutputOf(
      provider,
      settingsHash,
      settingsScriptAddress(settings, NETWORK_ID),
    );

    // The wallet and the desk's delegated scripts.
    const walletSeed = (await admin.wallet.getUtxos())[0];
    const wallet = smartWalletScript({
      seedUtxo: walletSeed.input,
      settingsPolicy: resolveScriptHash(settings.code, settings.version),
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: WALLET_TOKEN_NAME,
      admin: { kind: "key", hash: admin.keyHash },
    });
    const walletAddr = smartWalletScriptAddress(wallet, NETWORK_ID);
    const walletHash = resolveScriptHash(wallet.code, wallet.version);

    const interval = Math.round(1_000_000 * slotConfig.slotLength);
    let desk = buildDesk({
      walletHash,
      walletTokenName: WALLET_TOKEN_NAME,
      suppliers: [supplier.address],
      treasuryAddress: treasury.address,
      payerAddresses: [a1.address, a2.address, a3.address],
      asset: { policy: TOKEN_POLICY, name: TOKEN_NAME },
      tokenCap: { interval, maxSpend: 100 * UNIT },
      adaCap: { interval, maxSpend: 50_000_000 },
      maxFee: 3_000_000,
      feeBps: 50,
    });

    // Deploy the wallet and desk scripts once as reference outputs, at an
    // address no fee payer uses, in batches of three to stay under 16 KB.
    const toDeploy = [wallet, ...desk.all];
    const refUtxos: UTxO[] = [];
    for (let i = 0; i < toDeploy.length; i += 3) {
      const batch = toDeploy.slice(i, i + 3);
      // `stranger` pays, so admin's seed UTxO and the holder's reference
      // outputs are never selected as inputs.
      const tx = await buildWith(
        provider,
        stranger,
        deployReferenceParts(batch, refHolder.address),
      );
      const hash = await stranger.wallet.submitTx(
        await stranger.wallet.signTx(tx, true),
      );
      await waitForTx(provider, hash);
      const outs = (await provider.fetchUTxOs(hash)).filter(
        (u) => u.output.address === refHolder.address,
      );
      outs.sort((x, y) => x.input.outputIndex - y.input.outputIndex);
      refUtxos.push(...outs);
    }
    const refs: DeskRefs = {
      wallet: refScriptOf(refUtxos[0], wallet),
      desk: desk.all.map((s, i) => refScriptOf(refUtxos[i + 1], s)),
    };

    const initialDatum = deskDatum(desk, INITIAL_DESK_STATE);
    const mintTx = await buildWith(
      provider,
      admin,
      deskMintParts({
        wallet,
        walletTokenName: WALLET_TOKEN_NAME,
        seedUtxo: walletSeed,
        datum: initialDatum,
        admin: { kind: "key", hash: admin.keyHash },
        refs,
        walletLovelace: 3_000_000n,
      }),
    );
    const mintHash = await admin.wallet.submitTx(
      await admin.wallet.signTx(mintTx, true),
    );
    await waitForTx(provider, mintHash);
    const minted = await scriptOutputOf(provider, mintHash, walletAddr);

    // Fund it with 500 mock USDCx and 100 ADA.
    await mintTestToken(provider, admin, BigInt(500 * UNIT), TOKEN_POLICY, TOKEN_NAME);
    const depositTx = await buildWith(
      provider,
      admin,
      deskDepositParts({
        refs,
        walletUtxo: minted,
        datum: initialDatum,
        deposit: [
          { unit: TOKEN_UNIT, quantity: String(500 * UNIT) },
          { unit: "lovelace", quantity: (100n * ADA).toString() },
        ],
      }),
    );
    const depositHash = await admin.wallet.submitTx(
      await admin.wallet.signTx(depositTx, true),
    );
    await waitForTx(provider, depositHash);
    let walletUtxo: UTxO = await scriptOutputOf(provider, depositHash, walletAddr);
    let state: DeskState = INITIAL_DESK_STATE;

    const startMs = (slot: number) =>
      slotConfig.zeroTime + (slot - slotConfig.zeroSlot) * slotConfig.slotLength;

    /** Parts for a payment of `amount` units to `to`, signed by `signers`. */
    async function payment(to: string, amount: number, signers: Account[], feeBps = 50) {
      const nowMs = await chainNowMs();
      const slot = unixTimeToEnclosingSlot(nowMs, slotConfig);
      const built = buildPaymentParts({
        desk,
        refs,
        walletUtxo,
        settingsUtxo,
        currentState: state,
        supplierAddress: to,
        amount,
        feeBps,
        invoiceHash: INVOICE_HASH,
        invoiceId: "INV-001",
        signers: signers.map((s) => s.keyHash),
        validFrom: startMs(slot),
        windowMs: 100 * slotConfig.slotLength,
      });
      const tx = await buildWith(provider, signers[0], built.parts);
      return { tx, ...built };
    }

    // 1. Happy path: 50 USDCx to the listed supplier. The two approvers do not
    //    meet: each signs in their own wallet and posts the witness to the
    //    backend, which merges them and checks who signed.
    const ok = await payment(supplier.address, 50 * UNIT, [a1, a2]);
    expect(ok.fee).toBe(250_000); // 0.5% of 50 USDCx, rounded down

    // What an approver sees: the transaction decoded from its own CBOR and
    // compared with the invoice. A tampered expectation must be caught.
    const ctx = {
      walletAddress: walletAddr,
      treasuryAddress: treasury.address,
      payerAddresses: [a1.address, a2.address, a3.address],
      assetUnit: TOKEN_UNIT,
    };
    const facts = {
      supplierAddress: supplier.address,
      amount: BigInt(50 * UNIT),
      fileHash: INVOICE_HASH,
      invoiceNumber: "INV-001",
      feeBps: 50,
    };
    const decoded = decodeTx(ok.tx);
    if (process.env.MENSA_WRITE_FIXTURES) {
      mkdirSync("test-fixtures", { recursive: true });
      writeFileSync(
        "test-fixtures/payment-tx.json",
        JSON.stringify(
          { tx: ok.tx, ...ctx, ...facts, amount: facts.amount.toString(), requiredSigners: [a1.keyHash, a2.keyHash] },
          null,
          2,
        ),
      );
    }
    expect(checkAgainstInvoice(decoded, ctx, facts).problems).toEqual([]);
    expect(decoded.requiredSigners.sort()).toEqual([a1.keyHash, a2.keyHash].sort());
    expect(checkAgainstInvoice(decoded, ctx, { ...facts, supplierAddress: stranger.address }).ok).toBe(false);
    expect(checkAgainstInvoice(decoded, ctx, { ...facts, amount: BigInt(51 * UNIT) }).ok).toBe(false);
    expect(checkAgainstInvoice(decoded, ctx, { ...facts, fileHash: "00".repeat(32) }).ok).toBe(false);

    const store = Store.memory();
    const app = createApp({ store, signatures: meshSignatures });
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const api = async (method: string, path: string, body?: object) => {
      const res = await fetch(
        `http://localhost:${(server.address() as AddressInfo).port}${path}`,
        { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) },
      );
      return { status: res.status, body: (await res.json()) as any };
    };
    try {
      const deskRow = (await api("POST", "/api/desks", {
        name: "Treasury",
        approvers: [a1.keyHash, a2.keyHash, a3.keyHash],
        threshold: 2,
      })).body;
      const invoice = (await api("POST", "/api/invoices", {
        deskId: deskRow.id,
        invoiceNumber: "INV-001",
        fileHash: INVOICE_HASH,
        supplierAddress: supplier.address,
        amount: String(50 * UNIT),
        dueDate: "2026-12-31",
      })).body;
      const attached = await api("PUT", `/api/invoices/${invoice.id}/tx`, {
        unsignedTx: ok.tx,
        requiredSigners: [a1.keyHash, a2.keyHash],
        validUntil: Date.now() + 60_000,
      });
      expect(attached.status).toBe(200);

      // A witness from a key outside the desk is refused.
      const strangerWitness = await stranger.wallet.signTx(ok.tx, true);
      expect((await api("POST", `/api/invoices/${invoice.id}/approvals`, { witness: strangerWitness })).status).toBe(403);

      // A witness for a different transaction does not verify.
      const other = await payment(supplier.address, 5 * UNIT, [a1, a2]);
      const wrongTxWitness = await a1.wallet.signTx(other.tx, true);
      expect((await api("POST", `/api/invoices/${invoice.id}/approvals`, { witness: wrongTxWitness })).status).toBe(400);

      const w1 = await a1.wallet.signTx(ok.tx, true);
      expect((await api("POST", `/api/invoices/${invoice.id}/approvals`, { witness: w1 })).body.status).toBe("awaiting_approval");
      const w2 = await a2.wallet.signTx(ok.tx, true);
      expect((await api("POST", `/api/invoices/${invoice.id}/approvals`, { witness: w2 })).body.status).toBe("ready");

      const signed = (await api("GET", `/api/invoices/${invoice.id}/signed`)).body;
      expect(signed.complete).toBe(true);
      const okHash = await a1.wallet.submitTx(signed.tx);
      await waitForTx(provider, okHash);
      expect((await api("POST", `/api/invoices/${invoice.id}/paid`, { txHash: okHash })).body.status).toBe("paid");

      expect(await received(okHash, supplier.address, TOKEN_UNIT)).toBe(BigInt(50 * UNIT));
      expect(await received(okHash, treasury.address, TOKEN_UNIT)).toBe(250_000n);
      walletUtxo = await scriptOutputOf(provider, okHash, walletAddr);
      state = ok.nextState;

      // Audit: the invoice file's hash leads back to this payment on chain.
      const source = new BlockfrostSource(STORE_URL);
      const found = await lookupReceipt({ source, fileHash: INVOICE_HASH, walletAddress: walletAddr });
      expect(found.receipt?.txHash).toBe(okHash);
      expect(found.receipt?.invoiceId).toBe("INV-001");
      const paid = describePayment(found.receipt!, {
        walletAddress: walletAddr,
        treasuryAddress: treasury.address,
        assetUnit: TOKEN_UNIT,
      });
      expect(paid.suppliers).toEqual([{ address: supplier.address, amount: BigInt(50 * UNIT) }]);
      expect(paid.fee).toBe(250_000n);
      // Looked up against another wallet, the same hash is not a receipt.
      const elsewhere = await lookupReceipt({ source, fileHash: INVOICE_HASH, walletAddress: admin.address });
      expect(elsewhere.receipt).toBeNull();
      expect(elsewhere.lookalikes).toEqual([]);
      // A file that was never paid has none.
      expect((await lookupReceipt({ source, fileHash: "00".repeat(32), walletAddress: walletAddr })).receipt).toBeNull();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
    }

    // 2. Over budget: 50.25 already used, another 60 + fee passes 100.
    await expect(payment(supplier.address, 60 * UNIT, [a1, a2])).rejects.toThrow();

    // 3. Unlisted supplier is refused even for a small amount.
    await expect(payment(stranger.address, 1 * UNIT, [a1, a2])).rejects.toThrow();

    // 4. Too few signatures: one approver is below the 2-of-3 threshold.
    await expect(payment(supplier.address, 1 * UNIT, [a1])).rejects.toThrow();

    // The treasury fee is enforced by the wallet, not only checked by people:
    // a payment with no fee, or with 0.49% instead of 0.5%, is refused.
    // The error names the script that failed, so the refusal is the fee script's.
    await expect(payment(supplier.address, 10 * UNIT, [a1, a2], 0)).rejects.toThrow(desk.hashes.treasuryFee);
    await expect(payment(supplier.address, 10 * UNIT, [a1, a2], 49)).rejects.toThrow(desk.hashes.treasuryFee);

    // 5. Control: the same builder with a legal payment still succeeds, so the
    //    three rejections above came from the rules, not from the setup.
    const again = await payment(supplier.address, 40 * UNIT, [a1, a3]);
    const againHash = await cosignAndSubmit(again.tx, [a1, a3]);
    expect(await received(againHash, supplier.address, TOKEN_UNIT)).toBe(BigInt(40 * UNIT));
    walletUtxo = await scriptOutputOf(provider, againHash, walletAddr);
    state = again.nextState;

    // 6. Changing the supplier list. A new supplier is refused until the admin
    //    swaps the allow-list script; the swap keeps the cap state, and a
    //    removed supplier stops being payable.
    const supplier2 = await fundedAccount(provider);
    await expect(payment(supplier2.address, 5 * UNIT, [a1, a2])).rejects.toThrow(desk.hashes.recipients);

    async function applySuppliers(suppliers: string[]) {
      const next = withSuppliers(desk, suppliers);
      const parts = supplierChangeParts({
        wallet,
        oldDesk: desk,
        newDesk: next,
        walletUtxo,
        currentState: state,
        admin: { kind: "key", hash: admin.keyHash },
      });
      const tx = await buildWith(provider, admin, parts);
      const hash = await admin.wallet.submitTx(await admin.wallet.signTx(tx, true));
      await waitForTx(provider, hash);
      walletUtxo = await scriptOutputOf(provider, hash, walletAddr);
      // The new allow-list script needs its own reference output for payments.
      const deployTx = await buildWith(provider, stranger, deployReferenceParts([next.scripts.recipients], refHolder.address));
      const deployHash = await stranger.wallet.submitTx(await stranger.wallet.signTx(deployTx, true));
      await waitForTx(provider, deployHash);
      const [ref] = (await provider.fetchUTxOs(deployHash)).filter((u) => u.output.address === refHolder.address);
      refs.desk[0] = refScriptOf(ref, next.scripts.recipients);
      desk = next;
    }

    const grown = [supplier.address, supplier2.address];
    expect(supplierDiff(desk.config.suppliers, grown)).toEqual({
      added: [supplier2.address],
      removed: [],
      kept: [supplier.address],
    });
    await applySuppliers(grown);

    const second = await payment(supplier2.address, 5 * UNIT, [a1, a2]);
    const secondHash = await cosignAndSubmit(second.tx, [a1, a2]);
    expect(await received(secondHash, supplier2.address, TOKEN_UNIT)).toBe(BigInt(5 * UNIT));
    walletUtxo = await scriptOutputOf(provider, secondHash, walletAddr);
    state = second.nextState;

    // The period total survived the swap: 50 + 40 + 5 plus fees is already
    // above 90 of the 100 cap, so 11 more is refused although a fresh state
    // would have allowed it.
    await expect(payment(supplier2.address, 11 * UNIT, [a1, a2])).rejects.toThrow(desk.hashes.tokenCap);

    // Remove the first supplier: it is no longer payable, the second still is.
    await applySuppliers([supplier2.address]);
    await expect(payment(supplier.address, 1 * UNIT, [a1, a2])).rejects.toThrow(desk.hashes.recipients);
    const third = await payment(supplier2.address, 1 * UNIT, [a1, a2]);
    const thirdHash = await cosignAndSubmit(third.tx, [a1, a2]);
    expect(await received(thirdHash, supplier2.address, TOKEN_UNIT)).toBe(BigInt(1 * UNIT));
  }, 420_000);
});
