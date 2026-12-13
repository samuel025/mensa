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
import { currentSettingsUtxo as settingsUtxoOf, currentWalletUtxo } from "./chain.js";
import { type DeployState, runDeploy } from "./deploy.js";
import { buildCloseDesk, deskHoldings } from "./close.js";
import { buildRecoverStorage, deskClosed, storageOutputs } from "./recover.js";
import { deployDesk, type NewDeskForm, REQUIRED_LOVELACE, SECOND_CURRENCY_LOVELACE, storageAddress } from "./selfServe.js";
import { readDeskState, refusingRule } from "./build.js";
import {
  applyDeskVersion,
  buildRulesChange,
  buildRulesReferences,
  type DeskVersion,
  findReferenceOutputs,
  type RulesChange,
  resolveLiveDesk,
  versionAfter,
} from "./versions.js";
import { currenciesOf, loadDeployment, type DeploymentRecord } from "./record.js";
import { walletUpdatePermissionsParts } from "@contracts-library/meshjs";
import { deskDatum, INITIAL_DESK_STATE } from "../desk.js";
import { withChanges } from "../supplierChange.js";
import { buildDepositParts } from "../deposit.js";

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
    const payTo = async (live: DeploymentRecord, to: string, units = 5) => {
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
        amount: units * UNIT,
        feeBps: live.desk.config.feeBps,
        invoiceHash: "ef".repeat(32),
        invoiceId: "INV-NEW-SUPPLIER",
        signers: [a1.keyHash, a2.keyHash],
        validFrom: slots.zeroTime + (sl - slots.zeroSlot) * slots.slotLength,
        windowMs: 100 * slots.slotLength,
      });
    };
    await expect(buildWith(provider, a1, (await payTo(record, supplier2.address)).parts)).rejects.toThrow(record.desk.hashes.recipients);

    // A change is two admin transactions: swap the changed scripts, then publish them.
    const applyChange = async (from: DeploymentRecord, change: RulesChange) => {
      const planned = await buildRulesChange({ record: from, provider, build: buildAsAdmin, admin: await asAdmin(), ...change });
      const changeHash = await submitAs(admin, planned.tx);
      const refs = await buildRulesReferences({ record: from, build: buildAsAdmin, admin: await asAdmin(), ...change });
      expect(refs.changed).toEqual(planned.changed);
      const refHash = await submitAs(admin, refs.tx);
      expect(changeHash).not.toBe(refHash);
      const version = versionAfter(from, change, planned.changed, await findReferenceOutputs(provider, refHash, from, planned.changed.length));
      return { planned, version };
    };

    const grown = [...record.desk.config.suppliers, supplier2.address];
    const { planned, version } = await applyChange(record, { suppliers: grown });
    expect(planned.supplierDiff).toEqual({ added: [supplier2.address], removed: [], kept: record.desk.config.suppliers });
    expect(planned.changed).toEqual(["recipients"]); // only the allow-list script was swapped

    // A junk version listed first is ignored; the real one is picked because the chain lists its hashes.
    const junk: DeskVersion = { ...version, suppliers: [supplier2.address], hashes: { ...version.hashes, recipients: "00".repeat(28) } };
    const after = await currentWalletUtxo(provider, record);
    const live = resolveLiveDesk(record, [junk, version], after);
    expect(live.verified).toBe(true);
    expect(live.version).toEqual(version);
    // The record as deployed no longer matches the chain, and says so.
    expect(resolveLiveDesk(record, [], after).verified).toBe(false);
    expect(() => applyDeskVersion(record, { ...version, hashes: { ...version.hashes, recipients: "11".repeat(28) } })).toThrow(/claims/);

    // The cap state survived the swap, and the new supplier is paid using only the resolved record.
    expect(readDeskState(loadDeployment(live.record).desk, after).token.accSpend).toBeGreaterThan(0);
    // Two payments built against the same wallet output cannot both land: the wallet is a
    // single UTxO, so the second one spends an output that is already gone. Both are
    // signed; the first is submitted, then the second is refused by the node.
    const second = await payTo(live.record, supplier2.address);
    const rival = await payTo(live.record, supplier2.address, 6);
    let signed2 = await buildWith(provider, a1, second.parts);
    let signedRival = await buildWith(provider, a1, rival.parts);
    for (const s of [a1, a2]) {
      signed2 = await s.wallet.signTx(signed2, true);
      signedRival = await s.wallet.signTx(signedRival, true);
    }
    const secondHash = await a1.wallet.submitTx(signed2);
    await waitForTx(provider, secondHash);
    await expect(a1.wallet.submitTx(signedRival)).rejects.toThrow();
    const got = (await provider.fetchUTxOs(secondHash))
      .filter((u) => u.output.address === supplier2.address)
      .flatMap((u) => u.output.amount)
      .filter((x) => x.unit === record.asset.unit)
      .reduce((n, x) => n + BigInt(x.quantity), 0n);
    expect(got).toBe(BigInt(5 * UNIT));

    // --- Changing the spending limit, on top of the supplier change. ----------
    // The new cap script names the one it replaces and may only be added with that
    // script's exact count, so what was already spent in the period is kept.
    const spentNow = readDeskState(loadDeployment(live.record).desk, await currentWalletUtxo(provider, live.record)).token.accSpend;
    expect(spentNow).toBeGreaterThan(55 * UNIT);
    // A replacement that names its predecessor but tries to start from zero is refused by the chain.
    {
      const old = loadDeployment(live.record);
      const cheat = withChanges(old.desk, { limits: { tokenMax: 60 * UNIT } });
      const cheatParts = walletUpdatePermissionsParts({
        script: old.wallet,
        walletUtxo: await currentWalletUtxo(provider, live.record),
        newDatum: deskDatum(cheat, { ...readDeskState(old.desk, await currentWalletUtxo(provider, live.record)), token: INITIAL_DESK_STATE.token }),
        admin: { kind: "key", hash: record.roles.admin.keyHash },
        registerScripts: [cheat.scripts.tokenCap],
        deregisterScripts: [old.desk.scripts.tokenCap],
      });
      await expect(buildAsAdmin(cheatParts, await asAdmin())).rejects.toThrow(cheat.hashes.tokenCap);
    }
    const lowered = await applyChange(live.record, { limits: { tokenMax: 60 * UNIT } });
    expect(lowered.planned.changed).toEqual(["tokenCap"]);
    expect(lowered.version.tokenPrevious).toBe(live.record.desk.hashes.tokenCap);
    const afterLowerUtxo = await currentWalletUtxo(provider, record);
    const afterLower = resolveLiveDesk(record, [lowered.version, version], afterLowerUtxo);
    expect(afterLower.verified).toBe(true);
    expect(afterLower.record.desk.config.tokenCap.maxSpend).toBe(60 * UNIT);
    expect(afterLower.record.desk.config.suppliers).toEqual(grown); // the earlier supplier change is still in force
    expect(readDeskState(loadDeployment(afterLower.record).desk, afterLowerUtxo).token.accSpend).toBe(spentNow); // nothing handed back
    // The new limit is enforced on what is already spent: 10 more would pass 60 and is
    // refused by the new cap script; 3 more goes through.
    const payAmount = async (rec: DeploymentRecord, units: number) => {
      const p = await payTo(rec, supplier2.address, units);
      return buildWith(provider, a1, p.parts);
    };
    await expect(payAmount(afterLower.record, 10)).rejects.toThrow(afterLower.record.desk.hashes.tokenCap);
    const small = await payAmount(afterLower.record, 3);
    let smallSigned = small;
    for (const s of [a1, a2]) smallSigned = await s.wallet.signTx(smallSigned, true);
    await waitForTx(provider, await a1.wallet.submitTx(smallSigned));

    // Raise it again: the version built on top of the previous one still holds together,
    // and the count carries over a second time.
    const beforeRaise = readDeskState(loadDeployment(afterLower.record).desk, await currentWalletUtxo(provider, record)).token.accSpend;
    const raised = await applyChange(afterLower.record, { limits: { tokenMax: 200 * UNIT } });
    const afterRaise = resolveLiveDesk(record, [raised.version, lowered.version, version], await currentWalletUtxo(provider, record));
    expect(afterRaise.verified).toBe(true);
    expect(afterRaise.record.desk.config.tokenCap.maxSpend).toBe(200 * UNIT);
    expect(afterRaise.record.desk.config.tokenCap.previous).toBe(afterLower.record.desk.hashes.tokenCap);
    expect(readDeskState(loadDeployment(afterRaise.record).desk, await currentWalletUtxo(provider, record)).token.accSpend).toBe(beforeRaise);
    const big = await payAmount(afterRaise.record, 10);
    let bigSigned = big;
    for (const s of [a1, a2]) bigSigned = await s.wallet.signTx(bigSigned, true);
    await waitForTx(provider, await a1.wallet.submitTx(bigSigned));

    // Money in: an outsider (the supplier's own wallet, which holds no key of the desk) deposits
    // into the wallet. The balance grows by exactly that much, every rule and every spending
    // counter is untouched, and the desk still pays afterwards.
    {
      const live2 = afterRaise.record;
      const l2 = loadDeployment(live2);
      const unit = live2.asset.unit;
      const balanceOf = (u: Awaited<ReturnType<typeof currentWalletUtxo>>) => BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
      const before = await currentWalletUtxo(provider, live2);
      const parts = buildDepositParts({
        desk: l2.desk,
        refs: l2.refs,
        walletUtxo: before,
        currentState: readDeskState(l2.desk, before),
        amount: 7n * BigInt(UNIT),
        requestId: "req-test-1",
        reference: "INV-IN-1",
      });
      const depositTx = await buildWith(provider, supplier, parts);
      const depositHash = await supplier.wallet.submitTx(await supplier.wallet.signTx(depositTx, false));
      await waitForTx(provider, depositHash);
      const after2 = await currentWalletUtxo(provider, live2);
      expect(balanceOf(after2) - balanceOf(before)).toBe(7n * BigInt(UNIT));
      expect(readDeskState(l2.desk, after2)).toEqual(readDeskState(l2.desk, before)); // counters untouched
      expect(resolveLiveDesk(record, [raised.version, lowered.version, version], after2).verified).toBe(true); // rules untouched
    }

    // Pause: the admin swaps the supplier list for an empty one. Nobody is payable, so
    // even a payment to a supplier that was listed a moment ago is refused by the allow-list.
    const listed = afterRaise.record.desk.config.suppliers;
    const pausedChange = await applyChange(afterRaise.record, { suppliers: [] });
    expect(pausedChange.planned.changed).toEqual(["recipients"]);
    const pausedLive = resolveLiveDesk(record, [pausedChange.version, raised.version, lowered.version, version], await currentWalletUtxo(provider, record));
    expect(pausedLive.verified).toBe(true);
    expect(pausedLive.record.desk.config.suppliers).toEqual([]);
    await expect(payAmount(pausedLive.record, 1)).rejects.toThrow(pausedLive.record.desk.hashes.recipients);
    // Resume with the list that was in force before.
    const resumed = await applyChange(pausedLive.record, { suppliers: listed });
    const resumedLive = resolveLiveDesk(record, [resumed.version, pausedChange.version, raised.version, lowered.version, version], await currentWalletUtxo(provider, record));
    expect(resumedLive.verified).toBe(true);
    expect(resumedLive.record.desk.config.suppliers).toEqual(listed);
    const afterResume = await payAmount(resumedLive.record, 1);
    let afterResumeSigned = afterResume;
    for (const s of [a1, a2]) afterResumeSigned = await s.wallet.signTx(afterResumeSigned, true);
    await waitForTx(provider, await a1.wallet.submitTx(afterResumeSigned));
  }, 900_000);

  it("a customer's desk: one wallet is administrator and payer, starting from a single coin", async () => {
    // One coin of 400 ADA and nothing else: the common state of a fresh wallet.
    const owner = await fundedAccount(provider, [400]);
    const [a2, treasury, supplier] = [await fundedAccount(provider, [5]), await fundedAccount(provider, [5]), await fundedAccount(provider, [5])];
    const token = { policy: "ab".repeat(28), name: "5553444378" };
    const form: NewDeskForm = {
      approvers: [
        { address: owner.address, keyHash: owner.keyHash },
        { address: a2.address, keyHash: a2.keyHash },
      ],
      threshold: 2,
      suppliers: [supplier.address],
      treasuryAddress: treasury.address,
      asset: token,
      tokenCapUnits: 500 * UNIT,
      adaCapLovelace: 50_000_000,
      maxFeeLovelace: 3_000_000,
      feeBps: 50,
      depositUnits: 0,
    };
    const state: DeployState = {};
    const logs: string[] = [];
    const record = await deployDesk({
      network: "devnet",
      networkId: 0,
      provider,
      build: (payer, parts, utxos) => buildWith(provider, payer, parts, utxos),
      txServices: { fetcher: provider, submitter: provider },
      state,
      save: () => {},
      log: (m) => logs.push(m),
      owner,
      form,
    });
    expect(record.roles.admin.address).toBe(owner.address);
    expect(record.roles.refHolder.address).toBe(storageAddress(0, { keyHash: owner.keyHash }));
    expect(record.asset.mock).toBe(false);
    expect(record.references.desk).toHaveLength(7);
    // The record rebuilds the same scripts, and the wallet holds ADA only (no token to deposit).
    const loaded = loadDeployment(JSON.parse(JSON.stringify(record)) as DeploymentRecord);
    expect(loaded.walletAddress).toBe(record.wallet.address);
    const walletUtxo = await currentWalletUtxo(provider, record);
    expect(walletUtxo.output.amount.find((a) => a.unit === "lovelace")).toBeTruthy();
    // The seeds were set aside before anything else and were not spent by the script uploads.
    expect(state.prepTx).toBeTruthy();
    expect(logs[0]).toMatch(/coins aside/);

    // The administrator can take the storage deposit back. A stranger's wallet cannot build the spend.
    const held = async () => (await owner.wallet.getUtxos()).reduce((n, u) => n + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
    expect((await storageOutputs(record, provider)).length).toBe(8);
    const before = await held();
    const rec = await buildRecoverStorage({ record, provider, admin: { address: owner.address, utxos: await owner.wallet.getUtxos() } });
    expect(rec.outputs).toBe(8);
    expect(rec.recovered).toBeGreaterThan(80_000_000n);
    const hash = await owner.wallet.submitTx(await owner.wallet.signTx(rec.tx, true));
    await waitForTx(provider, hash);
    expect((await held()) - before).toBeGreaterThan(rec.recovered - 2_000_000n);
    // Spent outputs are gone, and a second recovery is refused.
    await expect(buildRecoverStorage({ record, provider, admin: { address: owner.address, utxos: await owner.wallet.getUtxos() } })).rejects.toThrow();
  }, 900_000);

  it("a customer's two-currency desk fits in what the wizard asks for, and gives its deposit back", async () => {
    // Exactly the coins the app insists on, in one piece.
    const owner = await fundedAccount(provider, [Number(REQUIRED_LOVELACE + SECOND_CURRENCY_LOVELACE) / 1e6 + 1]);
    const other = await fundedAccount(provider, [5]);
    const held = async () => (await owner.wallet.getUtxos()).reduce((n, u) => n + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
    const start = await held();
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
        suppliers: [other.address],
        treasuryAddress: other.address,
        asset: { policy: "ab".repeat(28), name: "5553444378" },
        second: { asset: { policy: "cd".repeat(28), name: "74455552" }, tokenCapUnits: 80 * UNIT, depositUnits: 0 },
        tokenCapUnits: 500 * UNIT,
        adaCapLovelace: 50_000_000,
        maxFeeLovelace: 3_000_000,
        feeBps: 50,
        depositUnits: 0,
      },
    });
    expect(currenciesOf(record).map((c) => c.symbol)).toEqual(["USDCx", "tEUR"]);
    expect(record.references.desk).toHaveLength(10);
    console.log(`two-currency desk cost ${Number(start - (await held())) / 1e6} ADA`);

    const rec = await buildRecoverStorage({ record, provider, admin: { address: owner.address, utxos: await owner.wallet.getUtxos() } });
    expect(rec.outputs).toBe(11);
    const before = await held();
    await waitForTx(provider, await owner.wallet.submitTx(await owner.wallet.signTx(rec.tx, true)));
    expect((await held()) - before).toBeGreaterThan(rec.recovered - 2_000_000n);
  }, 900_000);

  it("refuses a wallet that cannot pay for a desk, before sending anything", async () => {
    const poor = await fundedAccount(provider, [60]);
    const state: DeployState = {};
    await expect(
      deployDesk({
        network: "devnet",
        networkId: 0,
        provider,
        build: (payer, parts, utxos) => buildWith(provider, payer, parts, utxos),
        txServices: { fetcher: provider, submitter: provider },
        state,
        save: () => {},
        log: () => {},
        owner: poor,
        form: {
          approvers: [{ address: poor.address, keyHash: poor.keyHash }],
          threshold: 1,
          suppliers: [poor.address],
          treasuryAddress: poor.address,
          asset: { policy: "ab".repeat(28), name: "5553444378" },
          tokenCapUnits: 1,
          adaCapLovelace: 1_000_000,
          maxFeeLovelace: 3_000_000,
          feeBps: 50,
          depositUnits: 0,
        },
      }),
    ).rejects.toThrow(/holds 60 test ADA/);
    expect(state.prepTx).toBeUndefined();
  });

  it("holds two currencies in one wallet: each pays under its own cap and fee", async () => {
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
    let record = await runDeploy({
      network: "devnet",
      networkId: 0,
      provider,
      build: (payer, parts, utxos) => buildWith(provider, payer as typeof admin, parts, utxos),
      txServices: { fetcher: provider, submitter: provider },
      accounts: { admin, approvers: [a1, a2, a3], requester, treasury, suppliers: [supplier], refHolder },
      threshold: 2,
      moreCurrencies: [{ mockName: "tEUR", capUnits: 80 * UNIT, depositUnits: 300 * UNIT }],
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
      state: {},
      save: () => {},
      log: () => {},
    });
    const [usd, eur] = currenciesOf(record);
    expect([usd.symbol, eur.symbol]).toEqual(["USDCx", "tEUR"]);
    expect(record.references.desk).toHaveLength(8);
    let loaded = loadDeployment(JSON.parse(JSON.stringify(record)) as DeploymentRecord);
    expect(loaded.desk.hashes).toEqual(record.desk.hashes);

    const pay = async (unit: string, amount: number, feeBps = 50) => {
      const walletUtxo = await currentWalletUtxo(provider, record);
      const settingsUtxo = await settingsUtxoOf(provider, record);
      const slot = unixTimeToEnclosingSlot(await chainNowMs(), slots);
      const built = buildPaymentParts({
        desk: loaded.desk,
        refs: loaded.refs,
        walletUtxo,
        settingsUtxo,
        currentState: readDeskState(loaded.desk, walletUtxo),
        supplierAddress: supplier.address,
        unit,
        amount,
        feeBps,
        invoiceHash: "cd".repeat(32),
        invoiceId: "INV-2C",
        signers: [a1.keyHash, a2.keyHash],
        validFrom: slots.zeroTime + (slot - slots.zeroSlot) * slots.slotLength,
        windowMs: 100 * slots.slotLength,
      });
      let tx = await buildWith(provider, a1, built.parts);
      for (const s of [a1, a2]) tx = await s.wallet.signTx(tx, true);
      const hash = await a1.wallet.submitTx(tx);
      await waitForTx(provider, hash);
      const redeemers = (await (await fetch(`${process.env.INDEXER_URL}txs/${hash}/redeemers`)).json()) as { unit_mem: string; unit_steps: string }[];
      const info = (await (await fetch(`${process.env.INDEXER_URL}txs/${hash}`)).json()) as { fees: string };
      console.log("cost", { fee: info.fees, scripts: redeemers.length, mem: redeemers.reduce((n, r) => n + Number(r.unit_mem), 0), steps: redeemers.reduce((n, r) => n + Number(r.unit_steps), 0) });
      return { bytes: tx.length / 2 };
    };

    const first = await pay(eur.unit, 50 * UNIT);
    const second = await pay(usd.unit, 100 * UNIT);
    console.log("two-currency payment bytes", first.bytes, second.bytes);
    const after = readDeskState(loaded.desk, await currentWalletUtxo(provider, record));
    expect(after.token.accSpend).toBe(100 * UNIT + UNIT / 2);
    expect(after.more?.[0].accSpend).toBe(50 * UNIT + UNIT / 4);

    // The euro cap is its own: 80 a period, 50.25 used, though the dollar cap has room.
    const refusedBy = async (p: Promise<unknown>) => refusingRule(await p.then(() => "accepted", (e) => String(e?.message ?? JSON.stringify(e))), record);
    expect(await refusedBy(pay(eur.unit, 40 * UNIT))).toBe("spending cap for the second currency");
    // And its fee rule is its own too.
    expect(await refusedBy(pay(eur.unit, 10 * UNIT, 0))).toBe("treasury fee for the second currency");

    // The admin raises the euro limit; what was already spent in the period stays counted.
    const change = { limits: { tokenMax2: 200 * UNIT } };
    const asAdmin = async (tx: string) => {
      const h = await admin.wallet.submitTx(await admin.wallet.signTx(tx, true));
      await waitForTx(provider, h);
      return h;
    };
    const build = (parts: Parameters<typeof buildWith>[2]) => buildWith(provider, admin, parts);
    const payer = async () => ({ address: admin.address, utxos: await admin.wallet.getUtxos() });
    const planned = await buildRulesChange({ record, provider, build, admin: await payer(), ...change });
    expect(planned.changed).toEqual(["tokenCap2"]);
    await asAdmin(planned.tx);
    const published = await buildRulesReferences({ record, build, admin: await payer(), ...change });
    const refsTx = await asAdmin(published.tx);
    const version = versionAfter(record, change, published.changed, await findReferenceOutputs(provider, refsTx, record, published.changed.length));
    const changed = resolveLiveDesk(record, [version], await currentWalletUtxo(provider, record));
    expect(changed.verified).toBe(true);
    expect(changed.version).toEqual(version);
    const before = readDeskState(loadDeployment(changed.record).desk, await currentWalletUtxo(provider, record));
    expect(before.more?.[0].accSpend).toBe(50 * UNIT + UNIT / 4);
    record = changed.record;
    loaded = loadDeployment(record);
    await pay(eur.unit, 40 * UNIT);
    const raised = readDeskState(loaded.desk, await currentWalletUtxo(provider, record));
    expect(raised.more?.[0].accSpend).toBe(90 * UNIT + UNIT / 4 + UNIT / 5);

    // The administrator takes everything out: both currencies and the ADA, with no
    // approver, no limit and no fee. Eight rules are unregistered in one transaction.
    expect(await deskClosed(record, provider)).toBe(false);
    const inDesk = await deskHoldings(record, provider);
    const tokens = async (address: string, unit: string) =>
      (await provider.fetchAddressUTxOs(address)).reduce((n, u) => n + BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? "0"), 0n);
    const [usdBefore, eurBefore] = [await tokens(admin.address, usd.unit), await tokens(admin.address, eur.unit)];
    // Someone who is not the administrator cannot.
    await expect((async () => {
      const tx = (await buildCloseDesk({ record, provider, build: (parts) => buildWith(provider, a1, parts), admin: { address: a1.address, utxos: await a1.wallet.getUtxos() } })).tx;
      return a1.wallet.submitTx(await a1.wallet.signTx(tx, true));
    })()).rejects.toThrow();
    const closing = await buildCloseDesk({ record, provider, build, admin: await payer() });
    await asAdmin(closing.tx);
    expect((await tokens(admin.address, usd.unit)) - usdBefore).toBe(inDesk.currencies[0].units);
    expect((await tokens(admin.address, eur.unit)) - eurBefore).toBe(inDesk.currencies[1].units);
    expect(inDesk.currencies.every((c) => c.units > 0n)).toBe(true);
    await expect(currentWalletUtxo(provider, record)).rejects.toThrow(/not found/);
    expect(await deskClosed(record, provider)).toBe(true);
    console.log("close bytes", closing.tx.length / 2);
  }, 600_000);
});
