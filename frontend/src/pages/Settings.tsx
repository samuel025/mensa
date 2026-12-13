import { CoSigners } from "../components/CoSigners";
import { PendingChanges } from "../components/PendingChanges";
import { creatorAloneUntil, defaultCoSigners, isAdminKey } from "../lib/admins";
import { api } from "../lib/api";
import { announceProposals } from "../lib/applyChange";
import { useEffect, useMemo, useState } from "react";

import { Loading, Notice } from "../components/bits";
import { Person } from "../components/people";
import { Arrow, Reveal } from "../components/ui";
import { config } from "../config";
import { applyRulesChange, friendlyError, previewRulesChange, stepsFor, type Step } from "../lib/applyChange";
import { currencies, currencyOf, money, multiCurrency } from "../lib/currency";
import { useDirectory } from "../lib/directory";
import { parseUnits, short, timeUntil, units, when } from "../lib/format";
import { loadLiveDeskCached, type LiveDesk } from "../lib/liveDesk";
import { builderProvider } from "../lib/provider";
import { Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import { useFollow } from "../lib/useFollow";
import type { Wallet } from "../lib/wallet";

// The desk's protections in plain words, and the limits the administrator can
// change. A limit is a parameter of a rule script on chain, so a change swaps
// that script (two admin transactions) and leaves the other rules, and the
// spending so far in the period, exactly as they are.

const ADA = 1_000_000;
const ada = (lovelace: number) => (lovelace / ADA).toLocaleString(undefined, { maximumFractionDigits: 6 });

function parseAda(text: string): number | null {
  const v = parseUnits(text, 6);
  return v === null ? null : Number(v);
}

export function SettingsPage({ wallet }: { wallet: Wallet | null }) {
  const live = useAsync(() => loadLiveDeskCached(), []);
  if (live.loading) return <Shell><Loading label="Reading the desk's settings from the network" /></Shell>;
  if (live.error) return <Shell><Notice kind="bad" title="Could not read the network">{String((live.error as Error).message ?? live.error)}</Notice></Shell>;
  if (!live.value) return <Shell><Notice kind="warn" title="No desk found">This build is not connected to a desk.</Notice></Shell>;
  return <Editor live={live.value} wallet={wallet} reload={live.reload} />;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 880 }}>{children}</div>
    </div>
  );
}

function Rule({ title, value, note, action }: { title: string; value: React.ReactNode; note: string; action?: React.ReactNode }) {
  return (
    <div className="rowitem" style={{ alignItems: "flex-start" }}>
      <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
        <b style={{ fontSize: 15 }}>{title}</b>
        <span className="help">{note}</span>
      </div>
      <div style={{ textAlign: "right", display: "grid", gap: 6, justifyItems: "end", flex: "none" }}>
        <span style={{ fontFamily: "var(--font-display)", fontSize: 22, letterSpacing: "-0.02em" }}>{value}</span>
        {action}
      </div>
    </div>
  );
}

function Editor({ live, wallet, reload }: { live: LiveDesk; wallet: Wallet | null; reload: () => Promise<void> }) {
  const { nameOf } = useDirectory();
  const record = live.record;
  const cfg = record.desk.config;
  const [daily, setDaily] = useState(units(cfg.tokenCap.maxSpend));
  const [feeCeil, setFeeCeil] = useState(ada(cfg.maxFee));
  // A second currency has its own limit; `second` is undefined on a one-currency desk.
  const second = cfg.moreCurrencies?.[0];
  const [daily2, setDaily2] = useState(second ? units(second.tokenCap.maxSpend) : "");
  useFollow(units(cfg.tokenCap.maxSpend), setDaily);
  useFollow(ada(cfg.maxFee), setFeeCeil);
  useFollow(second ? units(second.tokenCap.maxSpend) : "", setDaily2);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const entered = useMemo(() => {
    const tokenMax = parseUnits(daily.replace(/,/g, ""));
    const adaMax: number | null = cfg.adaCap.maxSpend; // fixed: the wallet's ADA count cannot be carried over
    const maxFee = parseAda(feeCeil.replace(/,/g, ""));
    const tokenMax2 = second ? parseUnits(daily2.replace(/,/g, "")) : undefined;
    if (tokenMax === null || adaMax === null || maxFee === null || tokenMax2 === null) return null;
    return { tokenMax: Number(tokenMax), adaMax, maxFee, ...(tokenMax2 === undefined ? {} : { tokenMax2: Number(tokenMax2) }) };
  }, [daily, daily2, feeCeil, cfg.adaCap.maxSpend, second]);

  const differs = Boolean(entered && (entered.tokenMax !== cfg.tokenCap.maxSpend || entered.adaMax !== cfg.adaCap.maxSpend || entered.maxFee !== cfg.maxFee || entered.tokenMax2 !== second?.tokenCap.maxSpend));
  const [preview, setPreview] = useState<{ changed: string[]; resumable: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    setPreview(null);
    if (!entered || !differs) return;
    previewRulesChange(live, { limits: entered })
      .then((p) => alive && setPreview({ changed: p.changed, resumable: p.resumable }))
      .catch(() => alive && setPreview(null));
    return () => {
      alive = false;
    };
  }, [entered?.tokenMax, entered?.tokenMax2, entered?.adaMax, entered?.maxFee, differs, live]); // eslint-disable-line react-hooks/exhaustive-deps

  const isAdmin = isAdminKey(record, wallet?.keyHash);
  const shared = record.roles.admin.shared;
  const [picked, setPicked] = useState<string[] | null>(null);
  const coSigners = picked ?? defaultCoSigners(record, wallet?.keyHash ?? "");
  const [proposed, setProposed] = useState(false);
  const aloneUntil = creatorAloneUntil(record);
  const why = !wallet
    ? "Connect the administrator's wallet to save changes."
    : !isAdmin
      ? "Only the desk's administrator can change these limits. Connect the administrator's wallet."
      : !live.verified && !preview?.resumable
        ? "The settings on the network do not match what this app has on record, so it will not change them. Reload the page."
        : !entered
          ? "Enter each limit as a number, for example 500 or 1,000.50."
          : !differs
            ? "No changes to save."
            : shared && !preview?.resumable && coSigners.length < shared.threshold - 1
              ? "Pick who else will sign."
            : preview === null
              ? "Checking…"
              : null;

  async function save() {
    if (!wallet || !entered) return;
    setBusy(true);
    setErr(null);
    setDone(false);
    setProposed(false);
    setSteps(stepsFor(live, preview?.resumable).map((label) => ({ label, state: "todo" })));
    try {
      const outcome = await applyRulesChange({
        wallet,
        live,
        change: { limits: entered },
        coSigners,
        mark: (i, state, detail) => setSteps((s) => s && s.map((x, n) => (n === i ? { ...x, state, detail } : x))),
      });
      setDone(true);
      if (outcome === "proposed") setProposed(true);
      else await reload();
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  // Each version against the one before it (the record as deployed for the oldest).
  const history = useMemo(() => {
    const base = { suppliers: live.baseline.suppliers, limits: live.baseline.limits };
    return live.versions
      .filter((v) => v.createdAt)
      .map((v, i, all) => {
        const prev = all[i + 1] ?? base;
        const notes: string[] = [];
        if (v.limits.tokenMax !== prev.limits.tokenMax) notes.push(`Daily limit ${units(prev.limits.tokenMax)} → ${money(v.limits.tokenMax)}`);
        const next2 = v.limits.tokenMax2;
        if (next2 !== undefined && next2 !== prev.limits.tokenMax2) notes.push(`${currencies[1]?.symbol ?? "Second currency"} daily limit ${units(prev.limits.tokenMax2 ?? 0)} → ${units(next2)}`);
        if (v.limits.adaMax !== prev.limits.adaMax) notes.push(`Network funds limit ${ada(prev.limits.adaMax)} → ${ada(v.limits.adaMax)} ADA`);
        if (v.limits.maxFee !== prev.limits.maxFee) notes.push(`Network fee ceiling ${ada(prev.limits.maxFee)} → ${ada(v.limits.maxFee)} ADA`);
        const added = v.suppliers.filter((a) => !prev.suppliers.includes(a)).length;
        const removed = prev.suppliers.filter((a) => !v.suppliers.includes(a)).length;
        if (added) notes.push(`${added} supplier${added > 1 ? "s" : ""} added`);
        if (removed) notes.push(`${removed} supplier${removed > 1 ? "s" : ""} removed`);
        return { at: v.createdAt as string, text: notes.join(" · ") || "Settings updated" };
      });
  }, [live]);

  const approvers = record.roles.approvers.length;

  return (
    <Shell>
      <Reveal>
        <div className="app-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: 12 }}>
              Settings
            </div>
            <h1>How your desk is protected.</h1>
            <p className="subtle" style={{ marginTop: 12, maxWidth: 580 }}>
              These rules are built into the desk's wallet on the network. Nobody, including Mensa, can pay out in a way they do not allow.
            </p>
          </div>
        </div>
      </Reveal>

      <div style={{ display: "grid", gap: 24 }}>
        <PendingChanges live={live} wallet={wallet} onDone={reload} />
        <Reveal>
          <div className="card" style={{ display: "grid", gap: 4 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <h2 className="section-title">The rules</h2>
              {live.verified ? (
                <span className="pill" style={{ background: "#e3f6e3", color: "#1a6b2a" }}>✓ Confirmed on the network</span>
              ) : (
                <span className="pill" style={{ background: "#fde4e4", color: "#b3262b" }}>Could not be confirmed</span>
              )}
            </div>
            <div className="rowlist">
              <Rule
                title="Approvals needed"
                value={`${record.settings.threshold} of ${approvers}`}
                note="Every payment needs this many approvers to say yes in their own wallet."
                action={<Link to="/desk/team" className="help">See the team</Link>}
              />
              {live.status.currencies.map((c) => (
                <Rule
                  key={c.unit}
                  title={multiCurrency ? `Daily ${currencyOf(c.unit).symbol} limit` : "Daily spending limit"}
                  value={money(c.limit, c.unit)}
                  note={`${units(c.used)} used so far today. It starts again ${timeUntil(c.resetsAt)}.`}
                />
              ))}
              <Rule
                title="Who can be paid"
                value={`${cfg.suppliers.length} supplier${cfg.suppliers.length === 1 ? "" : "s"}`}
                note="Money only goes to suppliers on your approved list."
                action={<Link to="/desk/suppliers" className="help">Manage suppliers</Link>}
              />
              <Rule title="What can be paid" value={multiCurrency ? currencies.map((c) => c.symbol).join(" and ") : `${currencyOf().symbol} only`} note="The desk cannot move any other token out of the wallet." />
              <Rule
                title="Mensa fee"
                value={`${config.feeBps / 100}%`}
                note="Added to each payment and sent to the Mensa treasury. It is set when the desk is created and is not changed here."
              />
              <Rule title="Network funds limit" value={`${ada(cfg.adaCap.maxSpend)} ADA a day`} note="A cap on the ADA the wallet can spend, so a mistake cannot drain it." />
              <Rule title="Network fee ceiling" value={`${ada(cfg.maxFee)} ADA`} note="The most the desk allows a single payment to pay in network fees." />
              <Rule
                title={shared ? "Administrators" : "Administrator"}
                value={shared ? `${shared.threshold} of ${shared.keyHashes.length}` : <Person id={record.roles.admin.keyHash} size={32} />}
                note={
                  shared
                    ? `Changing the limits or suppliers, or closing the desk, takes ${shared.threshold} of: ${shared.keyHashes.map((k) => nameOf(k)).join(", ")}.${
                        aloneUntil ? ` Until ${when(aloneUntil)} ${nameOf(shared.creator)}, who created the desk, can still do so alone.` : ""
                      }`
                    : "Can change the limits and the supplier list, and close the desk, without anyone else. Approvers cannot."
                }
              />
            </div>
          </div>
        </Reveal>

        <Reveal delay={0.05}>
          <PauseCard live={live} wallet={wallet} isAdmin={isAdmin} reload={reload} />
        </Reveal>

        <Reveal delay={0.05}>
          <CloseCard live={live} wallet={wallet} isAdmin={isAdmin} />
        </Reveal>

        <Reveal delay={0.05}>
          <div className="card" style={{ display: "grid", gap: 18 }}>
            <div>
              <h2 className="section-title">Change the limits</h2>
              <p className="subtle">Only the administrator can do this. What has already been spent today still counts against the new daily limit, so lowering it takes effect straight away and raising it does not hand back anything.</p>
            </div>
            <div className="row2">
              <div className="field">
                <label htmlFor="daily">{multiCurrency ? `Daily ${currencyOf().symbol} limit` : "Daily spending limit"}</label>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <input id="daily" className="input" inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} />
                  <span className="subtle">{currencyOf().symbol}</span>
                </div>
              </div>
              {second && (
                <div className="field">
                  <label htmlFor="daily2">Daily {currencies[1]?.symbol} limit</label>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <input id="daily2" className="input" inputMode="decimal" value={daily2} onChange={(e) => setDaily2(e.target.value)} />
                    <span className="subtle">{currencies[1]?.symbol}</span>
                  </div>
                </div>
              )}
              <div className="field">
                <label htmlFor="feeceil">Network fee ceiling</label>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <input id="feeceil" className="input" inputMode="decimal" value={feeCeil} onChange={(e) => setFeeCeil(e.target.value)} />
                  <span className="subtle">ADA per payment</span>
                </div>
              </div>
            </div>
            <p className="help">The ADA limit on the wallet is fixed at {ada(cfg.adaCap.maxSpend)} ADA a day: that rule comes from the shared library and cannot keep its count when replaced.</p>

            {preview?.resumable && (
              <Notice kind="info" title="A change was left half done">
                The first part already went through. Saving will pick up where it stopped.
              </Notice>
            )}
            {differs &&
              (shared ? (
                isAdmin && !preview?.resumable && <CoSigners record={record} me={wallet!.keyHash} value={coSigners} onChange={setPicked} />
              ) : (
                <Notice kind="warn" title="Only the administrator can do this">
                  The administrator's wallet will be asked to confirm twice.
                </Notice>
              ))}
            {steps && (
              <ol className="checks" style={{ margin: 0 }}>
                {steps.map((st, i) => (
                  <li key={i} className={st.state === "failed" ? "bad" : st.state === "done" ? "" : "wait"}>
                    <span className="mark">{st.state === "done" ? "✓" : st.state === "failed" ? "!" : st.state === "doing" ? "…" : i + 1}</span>
                    <span>
                      {st.label}
                      {st.detail && <span className="help"> · {st.detail}</span>}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {err && <Notice kind="bad">{err}</Notice>}
            {done && !proposed && <Notice kind="good" title="Settings updated">New payments now follow the new limits.</Notice>}
            {done && proposed && <Notice kind="good" title="Waiting for the others">Nothing changes until everyone you picked has signed. They will find it at the top of this page.</Notice>}
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <button className="btn btn-aqua btn-lg" disabled={busy || why !== null} onClick={() => void save()} aria-busy={Boolean(busy)}>
                {busy ? "Working…" : "Save changes"} <Arrow />
              </button>
              {differs && (
                <button
                  className="btn btn-cloud"
                  disabled={busy}
                  onClick={() => (setDaily(units(cfg.tokenCap.maxSpend)), setFeeCeil(ada(cfg.maxFee)))}
                >
                  Discard
                </button>
              )}
            </div>
            {why && <span className="help">{why}</span>}
          </div>
        </Reveal>

        {history.length > 0 && (
          <Reveal delay={0.08}>
            <div className="card">
              <h2 className="section-title" style={{ marginBottom: 14 }}>
                Change history
              </h2>
              <ul className="timeline">
                {history.map((h) => (
                  <li key={h.at}>
                    <span>
                      <time>{when(h.at)}</time>
                      {h.text}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>
        )}

        <Reveal delay={0.1}>
          <details className="more">
            <summary>Technical details</summary>
            <div style={{ display: "grid", gap: 6 }}>
              {Object.entries(record.desk.hashes).map(([k, h]) => (
                <span className="help" key={k}>
                  {k}: <span className="mono">{short(h, 12, 8)}</span>
                </span>
              ))}
              <span className="help">Admin: {nameOf(record.roles.admin.keyHash)} · <span className="mono">{short(record.roles.admin.address, 14, 8)}</span></span>
            </div>
          </details>
        </Reveal>
      </div>
    </Shell>
  );
}

/** Pause: swap the supplier list for an empty one, so nobody can be paid until it is restored. */
function PauseCard({ live, wallet, isAdmin, reload }: { live: LiveDesk; wallet: Wallet | null; isAdmin: boolean; reload: () => Promise<void> }) {
  const paused = live.record.desk.config.suppliers.length === 0;
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shared = live.record.roles.admin.shared;
  const [picked, setPicked] = useState<string[] | null>(null);
  const coSigners = picked ?? defaultCoSigners(live.record, wallet?.keyHash ?? "");
  // What to restore: the newest list that was not empty, from the history, else the one first deployed.
  const before = useMemo(() => live.versions.find((v) => v.createdAt && v.suppliers.length > 0)?.suppliers ?? live.baseline.suppliers, [live]);

  async function go() {
    if (!wallet) return;
    setBusy(true);
    setErr(null);
    setSteps(stepsFor(live).map((label) => ({ label, state: "todo" })));
    try {
      const outcome = await applyRulesChange({
        wallet,
        live,
        change: { suppliers: paused ? before : [] },
        coSigners,
        mark: (i, state, detail) => setSteps((s) => s && s.map((x, n) => (n === i ? { ...x, state, detail } : x))),
      });
      if (outcome === "applied") await reload();
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  const blocked = !wallet ? "Connect the administrator's wallet to do this." : !isAdmin ? "Only the administrator can pause or resume payments." : !live.verified ? "The settings on the network do not match this app's record. Reload the page." : null;
  return (
    <div className="card" style={{ display: "grid", gap: 14 }}>
      <div>
        <h2 className="section-title">{paused ? "Payments are paused" : "Pause payments"}</h2>
        <p className="subtle">
          {paused
            ? "No supplier can be paid right now: the desk's own rules refuse every payment. Resuming restores the supplier list that was in force before."
            : "An emergency stop. The desk's rules will refuse every payment, to anyone, until you resume. Money stays in the wallet and nothing is lost."}
        </p>
      </div>
      {steps && (
        <ul className="checks">
          {steps.map((x) => (
            <li key={x.label} className={x.state === "failed" ? "bad" : x.state === "todo" || x.state === "doing" ? "wait" : ""}>
              <span className="mark">{x.state === "done" ? "✓" : x.state === "failed" ? "!" : "…"}</span>
              <span>{x.label}{x.detail ? <span className="help" style={{ display: "block" }}>{x.detail}</span> : null}</span>
            </li>
          ))}
        </ul>
      )}
      {err && <Notice kind="bad">{err}</Notice>}
      {blocked && <span className="help">{blocked}</span>}
      {shared && !blocked && <CoSigners record={live.record} me={wallet!.keyHash} value={coSigners} onChange={setPicked} />}
      <div>
        <button className={paused ? "btn btn-aqua btn-lg" : "btn btn-lg"} disabled={busy || Boolean(blocked) || (paused && before.length === 0) || Boolean(shared && coSigners.length < shared.threshold - 1)} onClick={() => void go()} aria-busy={Boolean(busy)}>
          {busy ? "Waiting for your wallet…" : paused ? "Resume payments" : "Pause payments"}
        </button>
      </div>
    </div>
  );
}

// Taking back the storage deposit. A desk made in the app keeps its scripts at an address only
// its administrator can spend from; spending them returns the ADA and ends the desk.
function CloseCard({ live, wallet, isAdmin }: { live: LiveDesk; wallet: Wallet | null; isAdmin: boolean }) {
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const shared = live.record.roles.admin.shared;
  const [picked, setPicked] = useState<string[] | null>(null);
  const coSigners = picked ?? defaultCoSigners(live.record, wallet?.keyHash ?? "");
  const [proposed, setProposed] = useState(false);
  const held = useAsync(async () => {
    const [{ storageOutputs }, provider] = await Promise.all([import("@mensa/deploy/recover"), builderProvider()]);
    try {
      const outs = await storageOutputs(live.record, provider as never);
      return { ok: true as const, lovelace: outs.reduce((n, u) => n + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n), count: outs.length };
    } catch (e) {
      return { ok: false as const, why: e instanceof Error ? e.message : "Not available." };
    }
  }, [live.record.wallet.address]);

  async function recover() {
    if (!wallet) return;
    setBusy(true);
    setErr(null);
    try {
      const [{ buildRecoverStorage }, provider, mesh] = await Promise.all([import("@mensa/deploy/recover"), builderProvider(), import("@meshsdk/core")]);
      const utxos = await provider.fetchAddressUTxOs(wallet.address);
      const signers = shared ? [wallet.keyHash, ...coSigners] : undefined;
      const { tx } = await buildRecoverStorage({ record: live.record, provider: provider as never, admin: { address: wallet.address, utxos }, ...(signers ? { signing: { signers } } : {}) });
      const witness = await wallet.api.signTx(tx, true);
      if (signers) {
        const p = await api.propose({ kind: "recover", change: null, unsignedTx: tx, signers, createdBy: wallet.keyHash });
        await api.signProposal(p.id, witness);
        setProposed(true);
        announceProposals();
        return;
      }
      setDone(await wallet.api.submitTx(await mesh.addWitnesses(tx, witness)));
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  const v = held.value;
  const holding = live.status.currencies.filter((c) => c.balance > 0n);
  const blocked =
    holding.length > 0
      ? `This desk still holds ${holding.map((c) => money(c.balance, c.unit)).join(" and ")}. Pay it out before closing, or it will be left behind.`
      : !wallet
        ? "Connect the administrator's wallet to do this."
        : !isAdmin
          ? "Only the administrator can close the desk."
          : null;
  return (
    <div className="card" style={{ display: "grid", gap: 14 }}>
      <div>
        <h2 className="section-title">Close the desk</h2>
        <p className="subtle">
          When a desk is no longer wanted, the administrator can take back the ADA that stores its rules on the network.{" "}
          {v?.ok ? <b>About {(Number(v.lovelace) / 1e6).toFixed(1)} ADA comes back.</b> : null}{" "}
          Afterwards the desk can no longer pay anyone, so it can only be closed once it holds no {currencies.map((c) => c.symbol).join(" or ")}. The small amount of ADA in the desk itself stays behind.
        </p>
      </div>
      {v && !v.ok && <span className="help">{v.why}</span>}
      {done && <Notice kind="good" title="Sent">The deposit is on its way back to your wallet once the network confirms it ({done.slice(0, 12)}…).</Notice>}
      {err && <Notice kind="bad">{err}</Notice>}
      {blocked && <span className="help">{blocked}</span>}
      {proposed && <Notice kind="good" title="Waiting for the others">The desk stays open until they sign and it is sent. You will find it at the top of this page.</Notice>}
      {shared && !blocked && !proposed && v?.ok && v.count > 0 && <CoSigners record={live.record} me={wallet!.keyHash} value={coSigners} onChange={setPicked} />}
      {v?.ok && v.count > 0 && !done && !proposed && (
        <>
          <label className="help" style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I understand this ends the desk and cannot be undone.
          </label>
          <div>
            <button className="btn btn-lg" disabled={busy || !sure || blocked !== null || Boolean(shared && coSigners.length < shared.threshold - 1)} onClick={() => void recover()} aria-busy={Boolean(busy)}>
              {busy ? "Waiting for your wallet…" : "Take back the deposit and close"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
