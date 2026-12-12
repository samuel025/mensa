import { defaultCoSigners } from "./admins";
import { api } from "./api";
import { announceProposals, applyRulesChange, chainTools, previewRulesChange } from "./applyChange";
import { rememberAnnounced } from "./deployment";
import { loadLiveDeskCached, recordsPayers, type LiveDesk } from "./liveDesk";
import type { Wallet } from "./wallet";

// Changing who approves, from the browser, with an administrator's wallet. One
// transaction announces the team (and lets the new approvers' wallets take
// change); after the desk's delay a second puts it in force.

export type NewTeam = { members: string[]; threshold: number; addresses: string[] };
export type Say = (what: string) => void;

const signers = (live: LiveDesk, wallet: Wallet, coSigners?: string[]) =>
  live.record.roles.admin.shared ? [wallet.keyHash, ...(coSigners ?? defaultCoSigners(live.record, wallet.keyHash))] : null;

/**
 * Finish the desk side of an announced team: publish the recipient rule the
 * announcement swapped in, so payments work again, and save which addresses are
 * approvers'. `suppliers` is the list from before the change: the rule names
 * both, so only the saved version says which is which.
 */
export async function finishTeam(wallet: Wallet, addresses: string[], suppliers: string[], say: Say): Promise<void> {
  const change = { payers: addresses, suppliers };
  const until = Date.now() + 120_000;
  let fresh = await loadLiveDeskCached(true);
  for (;;) {
    if (!fresh) throw new Error("Could not read the desk.");
    if (recordsPayers(fresh, addresses)) return;
    const preview = await previewRulesChange(fresh, change);
    if (preview.resumable) {
      await applyRulesChange({ wallet, live: fresh, change, mark: (_, state, detail) => state === "doing" && say(detail ?? "Waiting for the network…") });
      return;
    }
    // An earlier version already published these very scripts: only the labels need saving.
    if (preview.changed.length === 0 && fresh.verified) {
      const { versionAfter } = await import("@mensa/deploy/versions");
      await api.addDeskVersion(versionAfter(fresh.record, change, [], []));
      await loadLiveDeskCached(true);
      return;
    }
    // The indexer can be a moment behind the transaction that made the change.
    if (Date.now() > until) throw new Error("The network has not shown the change yet. Come back in a minute to finish publishing.");
    await new Promise((r) => setTimeout(r, 4000));
    fresh = await loadLiveDeskCached(true);
  }
}

export async function announceTeam(opts: { wallet: Wallet; live: LiveDesk; team: NewTeam; coSigners?: string[]; say: Say }): Promise<"announced" | "proposed"> {
  const { wallet, live, team, say } = opts;
  say("Preparing the change…");
  const [lib, tools] = await Promise.all([import("@mensa/deploy/team"), chainTools(wallet)]);
  const who = signers(live, wallet, opts.coSigners);
  const suppliers = live.record.desk.config.suppliers;
  const built = await lib.buildTeamProposal({
    record: live.record,
    provider: tools.provider,
    build: tools.build,
    admin: await tools.admin(),
    signing: who ? { signers: who } : undefined,
    team: { members: team.members, threshold: team.threshold },
    addresses: team.addresses,
  });
  say("Check your wallet…");
  const witness = await wallet.api.signTx(built.tx, true);
  rememberAnnounced(live.record.wallet.address, { addresses: team.addresses, suppliers });
  if (who) {
    say("Asking the others to sign…");
    const change = { ...team, suppliers, nextApply: built.nextApply };
    const proposal = await api.propose({ kind: "team", change, unsignedTx: built.tx, signers: who, createdBy: wallet.keyHash });
    await api.signProposal(proposal.id, witness);
    announceProposals();
    return "proposed";
  }
  say("Sending…");
  const hash = await wallet.api.submitTx(await tools.mesh.addWitnesses(built.tx, witness));
  say("Waiting for the network…");
  await tools.waitFor(hash);
  await finishTeam(wallet, team.addresses, suppliers, say);
  await loadLiveDeskCached(true);
  return "announced";
}

export async function applyWaitingTeam(opts: { wallet: Wallet; live: LiveDesk; coSigners?: string[]; say: Say }): Promise<"applied" | "proposed"> {
  const { wallet, live, say } = opts;
  say("Preparing…");
  const [lib, tools] = await Promise.all([import("@mensa/deploy/team"), chainTools(wallet)]);
  const who = signers(live, wallet, opts.coSigners);
  const built = await lib.buildTeamApply({ record: live.record, provider: tools.provider, build: tools.build, admin: await tools.admin(), signing: who ? { signers: who } : undefined });
  say("Check your wallet…");
  const witness = await wallet.api.signTx(built.tx, true);
  if (who) {
    say("Asking the others to sign…");
    const proposal = await api.propose({ kind: "team-apply", change: null, unsignedTx: built.tx, signers: who, createdBy: wallet.keyHash });
    await api.signProposal(proposal.id, witness);
    announceProposals();
    return "proposed";
  }
  say("Sending…");
  const hash = await wallet.api.submitTx(await tools.mesh.addWitnesses(built.tx, witness));
  say("Waiting for the network…");
  await tools.waitFor(hash);
  await loadLiveDeskCached(true);
  return "applied";
}
