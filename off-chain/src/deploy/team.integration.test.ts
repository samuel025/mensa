// Changing who approves, on a devnet: announce, wait out the delay, apply, then
// pay with someone who was not on the desk when it was made. Run for a desk with
// one administrator and for one whose administrator is shared.
import { type SlotConfig, unixTimeToEnclosingSlot } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { buildWith, chainNowMs, devnetSlotConfig, fundedAccount, makeProvider, REACHABLE, waitForTx } from "../../test-support/devnet.js";
import type { AdminSigning } from "../adminPolicy.js";
import { buildPaymentParts } from "../payment.js";
import { readDeskState } from "./build.js";
import { currentSettingsUtxo, currentWalletUtxo } from "./chain.js";
import { type DeployState, runDeploy } from "./deploy.js";
import { type DeploymentRecord, loadDeployment } from "./record.js";
import { buildTeamApply, buildTeamProposal, checkTeamProposal, readTeam, withTeam } from "./team.js";
import { buildRulesReferences, findReferenceOutputs, resolveLiveDesk, versionAfter } from "./versions.js";

const UNIT = 1_000_000;
const DELAY_MS = 4_000;

describe.skipIf(!REACHABLE)("changing the team on a devnet", () => {
  const provider = makeProvider();
  let slots: SlotConfig;
  beforeAll(async () => {
    slots = await devnetSlotConfig();
  });

  it.each([["one administrator", false], ["a shared administrator", true]] as const)("with %s", async (_, isShared) => {
    const [admin, co, a2, a3, joiner, treasury, supplier] = [
      await fundedAccount(provider, [600, 600, 600]),
      await fundedAccount(provider, [50, 10]),
      await fundedAccount(provider, [20]),
      await fundedAccount(provider, [20]),
      await fundedAccount(provider, [50, 10]),
      await fundedAccount(provider, [5]),
      await fundedAccount(provider, [5]),
    ];
    const state: DeployState = {};
    const deployed = await runDeploy({
      network: "devnet",
      networkId: 0,
      provider,
      build: (payer, parts, utxos) => buildWith(provider, payer, parts, utxos),
      txServices: { fetcher: provider, submitter: provider },
      currentSlot: async () => unixTimeToEnclosingSlot(await chainNowMs(), slots),
      accounts: { admin, approvers: [admin, a2, a3], requester: admin, treasury, suppliers: [supplier], refHolder: co },
      ...(isShared ? { sharedAdmin: { threshold: 2, keyHashes: [admin.keyHash, co.keyHash], setupSlots: 150 } } : {}),
      threshold: 2,
      params: {
        tokenCapUnits: 500 * UNIT,
        tokenCapIntervalMs: Math.round(1_000_000 * slots.slotLength),
        adaCapLovelace: 50_000_000,
        maxFeeLovelace: 3_000_000,
        feeBps: 50,
        applyDelayMs: DELAY_MS,
        depositUnits: 500 * UNIT,
        depositLovelace: 100_000_000n,
      },
      state,
      save: () => {},
      log: () => {},
    });

    const signing: AdminSigning | undefined = isShared ? { signers: [admin.keyHash, co.keyHash] } : undefined;
    const buildAsAdmin = (parts: Parameters<typeof buildWith>[2], payer: { address: string; utxos: Parameters<typeof buildWith>[3] }) =>
      buildWith(provider, admin, parts, payer.utxos);
    const asAdmin = async () => ({ address: admin.address, utxos: await admin.wallet.getUtxos() });
    const submit = async (tx: string) => {
      let signed = await admin.wallet.signTx(tx, true);
      if (isShared) signed = await co.wallet.signTx(signed, true);
      const hash = await admin.wallet.submitTx(signed);
      await waitForTx(provider, hash);
      return hash;
    };

    // a3 leaves and a new person joins: announced together with the change to
    // the addresses the desk lets take change, in one transaction.
    const team = { members: [admin.keyHash, a2.keyHash, joiner.keyHash], threshold: 2 };
    const addresses = [admin.address, a2.address, joiner.address];
    const oldSettings = await currentSettingsUtxo(provider, deployed);
    const announceInput = { record: deployed, provider, build: buildAsAdmin, admin: await asAdmin(), signing, team, now: await chainNowMs(), slackMs: 5_000, ttlMs: 30_000 };
    await expect(buildTeamProposal({ ...announceInput, addresses: [admin.address, a2.address, supplier.address] })).rejects.toThrow(/not the approvers' own/);
    const proposal = await buildTeamProposal({ ...announceInput, addresses });
    expect(proposal.changed).toEqual(["recipients"]);
    if (isShared) {
      const announce = { ...team, addresses, nextApply: proposal.nextApply };
      const check = (d: typeof announce) => checkTeamProposal({ record: deployed, provider, tx: proposal.tx, me: co.keyHash, announce: d });
      expect(await check(announce)).toEqual([]);
      for (const wrong of [{ ...announce, threshold: 1 }, { ...announce, nextApply: proposal.nextApply + 1000 }]) {
        expect(await check(wrong)).toContain("The team it leaves behind is not the one described.");
      }
      // An address that is not the approver's would be somewhere the desk could send money.
      expect(await check({ ...announce, addresses: [admin.address, a2.address, supplier.address] })).toContain("The addresses given are not the approvers' own.");
    }
    await submit(proposal.tx);
    const refs = await buildRulesReferences({ record: deployed, build: buildAsAdmin, admin: await asAdmin(), payers: addresses });
    const refHash = await admin.wallet.submitTx(await admin.wallet.signTx(refs.tx, true));
    await waitForTx(provider, refHash);
    const version = versionAfter(deployed, { payers: addresses }, refs.changed, await findReferenceOutputs(provider, refHash, deployed, refs.changed.length));
    const listed = resolveLiveDesk(deployed, [version], await currentWalletUtxo(provider, deployed));
    expect(listed).toMatchObject({ verified: true, version: { payers: addresses } });
    const waiting = await readTeam(provider, listed.record);
    expect(waiting.utxo.input.txHash).not.toBe(oldSettings.input.txHash);
    expect(waiting.current.members).toEqual([admin.keyHash, a2.keyHash, a3.keyHash]);
    expect(waiting.next).toEqual(team);
    expect(waiting.nextApply).toBe(proposal.nextApply);
    await expect(buildTeamApply({ record: listed.record, provider, build: buildAsAdmin, admin: await asAdmin(), signing, now: await chainNowMs(), slackMs: 5_000 })).rejects.toThrow(/can be applied from/);

    while ((await chainNowMs()) < proposal.nextApply + 5_000) await new Promise((r) => setTimeout(r, 2_000));
    const applied = await buildTeamApply({ record: listed.record, provider, build: buildAsAdmin, admin: await asAdmin(), signing, now: await chainNowMs(), slackMs: 5_000 });
    expect(applied.team).toEqual(team);
    if (isShared) {
      expect(await checkTeamProposal({ record: listed.record, provider, tx: applied.tx, me: co.keyHash })).toEqual([]);
      // The announcement is not an application of it.
      expect((await checkTeamProposal({ record: listed.record, provider, tx: proposal.tx, me: co.keyHash })).length).toBeGreaterThan(0);
    }
    await submit(applied.tx);
    const now = await readTeam(provider, listed.record);
    expect(now).toMatchObject({ current: team, next: null, nextApply: null });

    // The new person pays the fee and approves; the one who left no longer counts.
    const live: DeploymentRecord = withTeam(listed.record, now.current, version.payers!);
    expect(live.roles.approvers.map((a) => a.address)).toEqual([admin.address, a2.address, joiner.address]);
    const pay = async (signers: string[]) => {
      const l = loadDeployment(live);
      const walletUtxo = await currentWalletUtxo(provider, live);
      const slot = unixTimeToEnclosingSlot(await chainNowMs(), slots);
      return buildPaymentParts({
        desk: l.desk,
        refs: l.refs,
        walletUtxo,
        settingsUtxo: await currentSettingsUtxo(provider, live),
        currentState: readDeskState(l.desk, walletUtxo),
        supplierAddress: supplier.address,
        amount: 10 * UNIT,
        feeBps: live.desk.config.feeBps,
        invoiceHash: "ab".repeat(32),
        invoiceId: "INV-NEW-TEAM",
        signers,
        validFrom: slots.zeroTime + (slot - slots.zeroSlot) * slots.slotLength,
        windowMs: 100 * slots.slotLength,
      });
    };
    await expect(buildWith(provider, joiner, (await pay([a3.keyHash, joiner.keyHash])).parts)).rejects.toThrow();
    const tx = await buildWith(provider, joiner, (await pay([a2.keyHash, joiner.keyHash])).parts);
    const hash = await joiner.wallet.submitTx(await a2.wallet.signTx(await joiner.wallet.signTx(tx, true), true));
    await waitForTx(provider, hash);
  }, 900_000);
});
