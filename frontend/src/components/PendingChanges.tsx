import { useCallback, useEffect, useRef, useState } from "react";

import { isAdminKey } from "../lib/admins";
import { api, type AnnouncedTeam, type ProposalView } from "../lib/api";
import { announceProposals, applyRulesChange, friendlyError, previewRulesChange, PROPOSALS_CHANGED } from "../lib/applyChange";
import { useDirectory } from "../lib/directory";
import { money } from "../lib/currency";
import { units } from "../lib/format";
import { loadLiveDeskCached, recordsPayers, type LiveDesk } from "../lib/liveDesk";
import { builderProvider } from "../lib/provider";
import type { Wallet } from "../lib/wallet";
import { finishTeam } from "../lib/teamChange";
import { Notice } from "./bits";
import { TeamDiff } from "./TeamDiff";

// Administrator changes waiting for signatures, on a desk whose administrator is
// shared. What a person is shown before signing is checked against the
// transaction itself and the chain, not taken from the server.

type Sent = "confirming" | "unpublished";

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const isInForce = (fresh: LiveDesk, t: AnnouncedTeam) =>
  fresh.record.settings.threshold === t.threshold && fresh.record.roles.approvers.map((a) => a.keyHash).join() === t.members.join();
/** How long a sent change is waited for before it is taken to have been dropped. */
const RECENT_MS = 3_600_000;

const ada = (lovelace: number | bigint) => (Number(lovelace) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 });

export function PendingChanges({ live, wallet, onDone }: { live: LiveDesk; wallet: Wallet | null; onDone?: () => Promise<void> | void }) {
  const shared = live.record.roles.admin.shared;
  const [list, setList] = useState<ProposalView[]>([]);
  // A sent change stays listed until the desk reflects it: first while the network
  // confirms it, then, if publishing was interrupted, until that is finished.
  const [sent, setSent] = useState<Record<string, Sent>>({});
  const [error, setError] = useState<string | null>(null);

  // What was listed last time, so the page is read again when a change takes effect,
  // whoever sent it.
  const listed = useRef<string[]>([]);
  const done = useRef(onDone);
  done.current = onDone;

  const read = useCallback(async () => {
    if (!shared) return;
    try {
      const all = await api.proposals();
      const now: Record<string, Sent> = {};
      const latest = all.find((x) => x.status === "submitted" && x.kind !== "recover");
      // A closed desk has nothing left to read, and nothing left to publish.
      const last = latest?.kind === "close" ? undefined : latest;
      if (last) {
        const fresh = await loadLiveDeskCached(true);
        const recent = Date.now() - Date.parse(last.createdAt) < RECENT_MS;
        if (last.kind === "team-apply") {
          if (fresh?.nextTeam && recent) now[last.id] = "confirming";
        } else if (last.kind === "team") {
          const t = last.change as AnnouncedTeam;
          const announced = fresh && (fresh.nextTeam?.from === t.nextApply || isInForce(fresh, t));
          if (announced && !recordsPayers(fresh, t.addresses)) now[last.id] = "unpublished";
          else if (!announced && recent) now[last.id] = "confirming";
        } else {
          const preview = fresh && (await previewRulesChange(fresh, last.change!).catch(() => null));
          if (preview?.resumable) now[last.id] = "unpublished";
          else if (preview && preview.changed.length > 0 && recent) now[last.id] = "confirming";
        }
      }
      setSent(now);
      const showing = all.filter((p) => p.status === "open" || p.id in now);
      setList(showing);
      const applied = all.some((p) => p.status === "submitted" && listed.current.includes(p.id) && !showing.some((x) => x.id === p.id));
      listed.current = showing.map((p) => p.id);
      if (applied) void done.current?.();
      setError(null);
    } catch (e) {
      setError(friendlyError(e, "Could not read the waiting changes."));
    }
  }, [shared]);

  useEffect(() => {
    void read();
    const t = setInterval(() => void read(), 10_000);
    window.addEventListener(PROPOSALS_CHANGED, read);
    return () => {
      clearInterval(t);
      window.removeEventListener(PROPOSALS_CHANGED, read);
    };
  }, [read]);

  if (!shared || (list.length === 0 && !error)) return null;
  return (
    <div className="card" style={{ display: "grid", gap: 16 }}>
      <div>
        <h2 className="section-title">Waiting for administrators</h2>
        <p className="subtle">
          Changing this desk takes {shared.threshold} of its {shared.keyHashes.length} administrators.
        </p>
      </div>
      {error && <Notice kind="warn">{error}</Notice>}
      {list.map((p) => (
        <Waiting key={p.id} p={p} live={live} wallet={wallet} sent={sent[p.id]} reload={read} />
      ))}
    </div>
  );
}

function Waiting({ p, live, wallet, sent, reload }: { p: ProposalView; live: LiveDesk; wallet: Wallet | null; sent?: Sent; reload: () => Promise<void> }) {
  const { nameOf } = useDirectory();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<{ problems: string[]; recipient?: string | null; lovelace?: bigint; assets?: Record<string, bigint> } | null>(null);

  const me = wallet?.keyHash;
  const admin = isAdminKey(live.record, me);
  const mine = Boolean(me && p.signers.includes(me) && !p.signed.includes(me));
  const complete = p.signers.every((k) => p.signed.includes(k));
  const unfinished = sent === "unpublished";

  // Leaving half way costs a second round of publishing.
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  async function run(label: string, f: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(friendlyError(e, "That did not work."));
    } finally {
      setBusy(null);
    }
  }

  const check = () =>
    run("Checking the transaction…", async () => {
      const provider = await builderProvider();
      if (p.kind === "team" || p.kind === "team-apply") {
        const { checkTeamProposal } = await import("@mensa/deploy/team");
        const announce = p.kind === "team" ? (p.change as AnnouncedTeam) : undefined;
        setReview({ problems: await checkTeamProposal({ record: live.record, provider: provider as never, tx: p.unsignedTx, me: me!, announce }) });
      } else if (p.kind === "rules") {
        const { checkRulesProposal } = await import("@mensa/deploy/versions");
        setReview({ problems: await checkRulesProposal({ record: live.record, provider: provider as never, change: p.change!, tx: p.unsignedTx, me: me! }) });
      } else if (p.kind === "close") {
        const { checkCloseProposal } = await import("@mensa/deploy/close");
        setReview(await checkCloseProposal({ record: live.record, provider: provider as never, tx: p.unsignedTx, me: me! }));
      } else {
        const { checkRecoveryProposal } = await import("@mensa/deploy/recover");
        setReview(await checkRecoveryProposal({ record: live.record, provider: provider as never, tx: p.unsignedTx, me: me! }));
      }
    });

  const sign = () =>
    run("Check your wallet…", async () => {
      await api.signProposal(p.id, await wallet!.api.signTx(p.unsignedTx, true));
      setReview(null);
      await reload();
    });

  /** Publishing the new rule scripts, after the change itself is on chain. */
  async function publish() {
    if (p.kind === "team") return finishTeam(wallet!, p.change!.addresses!, p.change!.suppliers ?? live.record.desk.config.suppliers, setBusy);
    const fresh = await loadLiveDeskCached(true);
    if (!fresh) throw new Error("Could not read the desk.");
    await applyRulesChange({ wallet: wallet!, live: fresh, change: p.change!, mark: (_, state, detail) => state === "doing" && setBusy(detail ?? "Waiting for the network…") });
  }

  const send = () =>
    run("Sending…", async () => {
      const [{ tx }, provider] = await Promise.all([api.signedProposal(p.id), builderProvider()]);
      const hash = await wallet!.api.submitTx(tx);
      await api.proposalSubmitted(p.id, hash);
      setBusy("Waiting for the network…");
      const until = Date.now() + 240_000;
      while (Date.now() < until && !(await provider.fetchUTxOs(hash).then((u) => u.length > 0, () => false))) await new Promise((r) => setTimeout(r, 3000));
      // Closed: the page has nothing left to show, so read it again from the start.
      if (p.kind === "close") return window.location.reload();
      if (p.kind === "rules" || p.kind === "team") await publish();
      if (p.kind !== "recover") await loadLiveDeskCached(true);
      announceProposals();
      await reload();
    });

  const cancel = () => run("Cancelling…", async () => void (await api.cancelProposal(p.id), await reload()));

  return (
    <div style={{ display: "grid", gap: 10, borderTop: "1px solid var(--cloud)", paddingTop: 14 }}>
      <Description p={p} live={live} />
      <span className="help">
        Proposed by {nameOf(p.createdBy)}. Signed by {p.signed.map((k) => nameOf(k)).join(", ") || "nobody yet"}
        {!complete && <>. Still needed: {p.signers.filter((k) => !p.signed.includes(k)).map((k) => nameOf(k)).join(", ")}</>}.
      </span>
      {review && review.problems.length > 0 && (
        <Notice kind="bad" title="Do not sign this">
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {review.problems.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Notice>
      )}
      {review && review.problems.length === 0 && (
        <Notice kind="good" title="The transaction does only what is described above">
          {p.kind === "close" && (
            <>
              It sends {[...Object.entries(review.assets ?? {}).map(([unit, q]) => money(q, unit)), `${ada(review.lovelace ?? 0n)} ADA`].join(" and ")} to <span className="mono" style={{ wordBreak: "break-all" }}>{review.recipient}</span>. Check that you know whose address this is.
            </>
          )}
          {p.kind === "recover" && (
            <>
              It sends {ada(review.lovelace ?? 0n)} ADA to <span className="mono" style={{ wordBreak: "break-all" }}>{review.recipient}</span>. Check that you know whose address this is.
            </>
          )}
        </Notice>
      )}
      {error && <Notice kind="bad">{error}</Notice>}
      {busy && <span className="help">{busy}</span>}
      {sent === "confirming" && !busy && <span className="help">Sent. Waiting for the network to confirm it.</span>}
      {unfinished && !busy && <span className="help">The change is on the network. Its new rules still need publishing before payments work again.</span>}
      {!admin && <span className="help">Connect an administrator's wallet to act on this.</span>}
      {admin && !busy && sent !== "confirming" && (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          {unfinished && <button className="btn btn-aqua" onClick={() => void run("Publishing…", async () => (await publish(), announceProposals(), await reload()))}>Finish publishing</button>}
          {!unfinished && mine && !review && <button className="btn btn-aqua" onClick={() => void check()}>Review</button>}
          {!unfinished && mine && review && review.problems.length === 0 && <button className="btn btn-aqua" onClick={() => void sign()}>Sign</button>}
          {!unfinished && complete && <button className="btn btn-aqua" onClick={() => void send()}>Send it to the network</button>}
          {!unfinished && <button className="btn btn-cloud" onClick={() => void cancel()}>Cancel this change</button>}
        </div>
      )}
    </div>
  );
}

/** What the change does, against the desk as it is now. Addresses are shown in full: names can be edited by anyone. */
function Description({ p, live }: { p: ProposalView; live: LiveDesk }) {
  const { nameOf } = useDirectory();
  if (p.kind === "close") return <b>Withdraw everything the desk holds and close it</b>;
  if (p.kind === "recover") return <b>Take back the deposit that stores the desk's rules</b>;
  if (p.kind === "team") {
    const t = p.change as AnnouncedTeam;
    const until = t.nextApply - live.record.settings.applyDelayMs;
    return (
      <div style={{ display: "grid", gap: 6 }}>
        <b>Announce a new team</b>
        <TeamDiff record={live.record} next={t} addresses={t.addresses} />
        <span className="help">
          It does not apply yet: it can be put in force from {clock(t.nextApply)}. Sign and send it before {clock(until)}.
        </span>
      </div>
    );
  }
  if (p.kind === "team-apply") {
    return (
      <div style={{ display: "grid", gap: 6 }}>
        <b>Put the announced team in force</b>
        {live.nextTeam && <TeamDiff record={live.record} next={live.nextTeam} addresses={live.nextTeam.addresses} />}
      </div>
    );
  }
  const cfg = live.record.desk.config;
  const change = p.change ?? {};
  const lines: React.ReactNode[] = [];
  if (change.suppliers) {
    const who = (a: string) => (
      <>
        {nameOf(a)} <span className="mono help" style={{ wordBreak: "break-all" }}>{a}</span>
      </>
    );
    if (change.suppliers.length === 0) lines.push("Pause: nobody can be paid");
    else {
      for (const a of change.suppliers.filter((x) => !cfg.suppliers.includes(x))) lines.push(<>Add supplier {who(a)}</>);
      for (const a of cfg.suppliers.filter((x) => !change.suppliers!.includes(x))) lines.push(<>Remove supplier {who(a)}</>);
    }
  }
  const l = change.limits ?? {};
  const second = cfg.moreCurrencies?.[0];
  if (l.tokenMax !== undefined && l.tokenMax !== cfg.tokenCap.maxSpend) lines.push(`Daily limit ${money(BigInt(cfg.tokenCap.maxSpend))} → ${money(BigInt(l.tokenMax))}`);
  if (l.tokenMax2 !== undefined && second && l.tokenMax2 !== second.tokenCap.maxSpend) lines.push(`Second currency's daily limit ${units(BigInt(second.tokenCap.maxSpend))} → ${units(BigInt(l.tokenMax2))}`);
  if (l.adaMax !== undefined && l.adaMax !== cfg.adaCap.maxSpend) lines.push(`Daily ADA limit ${ada(cfg.adaCap.maxSpend)} → ${ada(l.adaMax)} ADA`);
  if (l.maxFee !== undefined && l.maxFee !== cfg.maxFee) lines.push(`Network-fee ceiling ${ada(cfg.maxFee)} → ${ada(l.maxFee)} ADA`);
  return (
    <ul style={{ margin: 0, paddingLeft: 18 }}>
      {lines.length === 0 ? <li>Change the desk's rules</li> : lines.map((x, i) => <li key={i}>{x}</li>)}
    </ul>
  );
}
