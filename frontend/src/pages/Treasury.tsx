import { useMemo } from "react";

import { listPayments } from "@mensa/audit";

import { Loading, Notice } from "../components/bits";
import { Person } from "../components/people";
import { Reveal } from "../components/ui";
import { config } from "../config";
import { deployment } from "../lib/deployment";
import { short, timeUntil, units, when } from "../lib/format";
import { loadDeposits } from "../lib/deposits";
import { loadLiveDeskCached } from "../lib/liveDesk";
import { currencies, currencyOf, money, multiCurrency } from "../lib/currency";
import { providerReady, receiptSource } from "../lib/provider";
import { go, Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import { Local } from "../components/Local";

// A page to share with members, auditors or investors. It needs no wallet and
// no login. Everything on it is read from the chain: the wallet's datum for the
// rules in force, the wallet's transactions for the payments. The history of
// policy changes comes from the backend's list, which is only a set of
// candidates; the page says which one the network confirms is in force.

const ada = (l: number) => (l / 1e6).toLocaleString(undefined, { maximumFractionDigits: 6 });

export function TreasuryPage() {
  const live = useAsync(() => loadLiveDeskCached(true), []);
  const pays = useAsync(
    async () =>
      deployment && providerReady
        ? listPayments({ source: receiptSource(), walletAddress: deployment.wallet.address, treasuryAddress: config.treasuryAddress, assetUnit: config.assetUnit, moreUnits: (deployment.moreAssets ?? []).map((a) => a.unit) })
        : null,
    [],
  );

  const deps = useAsync(() => loadDeposits(), []);
  const l = live.value;

  // Spend per UTC day and currency, against that currency's limit.
  const days = useMemo(() => {
    const by = new Map<string, { day: string; unit: string; total: bigint }>();
    for (const p of pays.value?.payments ?? []) {
      const day = new Date(p.blockTime * 1000).toISOString().slice(0, 10);
      const row = by.get(`${day} ${p.unit}`) ?? { day, unit: p.unit, total: 0n };
      row.total += p.amount + p.fee;
      by.set(`${day} ${p.unit}`, row);
    }
    return [...by.values()];
  }, [pays.value]);

  // Policy changes, newest first, each with the transactions that published the new rules.
  const changes = useMemo(() => {
    if (!l) return [];
    const dated = l.versions.filter((v) => v.createdAt);
    return dated.map((v, i) => {
      const prevHashes = dated[i + 1]?.hashes ?? deployment?.desk.hashes ?? v.hashes;
      const prev = dated[i + 1] ?? { suppliers: l.baseline.suppliers, limits: l.baseline.limits };
      const notes: string[] = [];
      if (v.limits.tokenMax !== prev.limits.tokenMax) notes.push(`Daily limit ${units(prev.limits.tokenMax)} → ${money(v.limits.tokenMax)}`);
      const second = v.limits.tokenMax2;
      if (second !== undefined && second !== prev.limits.tokenMax2) notes.push(`${currencies[1]?.symbol ?? "Second currency"} daily limit ${units(prev.limits.tokenMax2 ?? 0)} → ${units(second)}`);
      if (v.limits.maxFee !== prev.limits.maxFee) notes.push(`Network fee ceiling ${ada(prev.limits.maxFee)} → ${ada(v.limits.maxFee)} ADA`);
      const added = v.suppliers.filter((a) => !prev.suppliers.includes(a)).length;
      const removed = prev.suppliers.filter((a) => !v.suppliers.includes(a)).length;
      if (added) notes.push(`${added} supplier${added > 1 ? "s" : ""} added`);
      if (removed) notes.push(`${removed} supplier${removed > 1 ? "s" : ""} removed`);
      const rules = Object.keys(v.refs) as (keyof typeof v.refs)[];
      const txs = [...new Set(rules.filter((k) => v.hashes[k] !== prevHashes[k]).map((k) => v.refs[k]!.txHash))];
      const inForce = Object.keys(v.hashes).every((k) => v.hashes[k] === l.record.desk.hashes[k]);
      return { at: v.createdAt as string, text: notes.join(" · ") || "Settings updated", txs, inForce };
    });
  }, [l]);

  if (!deployment) {
    return <Shell><Notice kind="warn" title="No desk">This build is not connected to a desk.</Notice></Shell>;
  }
  if (live.loading) return <Shell><Loading label="Reading the treasury from the network" /></Shell>;
  if (live.error || !l) {
    return <Shell><Notice kind="bad" title="Could not read the network">{String((live.error as Error | undefined)?.message ?? "Try again in a minute.")}</Notice></Shell>;
  }
  const cfg = l.record.desk.config;
  const st = l.status;
  const limitOf = (unit: string) => st.currencies.find((c) => c.unit === unit)?.limit ?? st.limit;
  const maxDay = (unit: string) => days.filter((d) => d.unit === unit).reduce((m, d) => (d.total > m ? d.total : m), limitOf(unit));

  return (
    <Shell>
      <Reveal>
        <div className="app-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: 12 }}>Public treasury · test network</div>
            <h1>How this treasury is run.</h1>
            <p className="subtle" style={{ marginTop: 12, maxWidth: 600 }}>
              The rules below are enforced by the treasury's wallet on the Cardano network, and everything on this page is read from the network, not from Mensa's records.
            </p>
            {cfg.suppliers.length === 0 && <p style={{ marginTop: 10 }}><b>Payments are paused.</b> The wallet refuses every payment until the administrator resumes them.</p>}
            <p className="help mono" style={{ marginTop: 8, wordBreak: "break-all" }}>{l.record.wallet.address}</p>
          </div>
        </div>
      </Reveal>

      <div style={{ display: "grid", gap: 24 }}>
        <Reveal>
          <div className={multiCurrency ? "figures pairs" : "figures"}>
            {st.currencies.map((c) => {
              const pct = c.limit > 0n ? Number((c.used * 100n) / c.limit) : 0;
              const currency = currencyOf(c.unit);
              return [
                <div className="figure" key={`balance-${c.unit}`}>
                  <small>Balance</small>
                  <b>{money(c.balance, c.unit)}</b>
                  <Local amount={c.balance} unit={c.unit} block />
                  <span>{currency.mock ? "Mock token on the test network" : "On the test network"}</span>
                </div>,
                <div className="figure" key={`limit-${c.unit}`}>
                  <small>{multiCurrency ? `Today's ${currency.symbol} limit` : "Today's spending limit"}</small>
                  <b>{units(c.used)} of {units(c.limit)}</b>
                  <div className={`meter ${pct >= 100 ? "full" : pct >= 80 ? "warn" : ""}`}><i style={{ width: `${Math.min(100, pct)}%` }} /></div>
                  <span>Resets {timeUntil(c.resetsAt)}</span>
                </div>,
              ];
            })}
            <div className="figure">
              <small>Approvals needed</small>
              <b>{l.record.settings.threshold} of {l.record.roles.approvers.length}</b>
              <span>
                Mensa fee {cfg.feeBps / 100}% on every payment{cfg.monthly ? `, plus ${units(BigInt(cfg.monthly.fee))} every 30 days with payments` : ""}{cfg.collection ? `; ${cfg.collection.feeBps / 100}% on money others pay in` : ""}
              </span>
            </div>
          </div>
        </Reveal>

        <Reveal>
          <div className="card" style={{ display: "grid", gap: 18 }}>
            <h2 className="section-title">The rules</h2>
            <div className="sumrows">
              <div><span>Daily spending limit</span><span>{st.currencies.map((c) => money(c.limit, c.unit)).join(" and ")}{multiCurrency ? " (each on its own)" : ""}</span></div>
              <div><span>Network funds limit</span><span>{ada(cfg.adaCap.maxSpend)} ADA a day</span></div>
              <div><span>Network fee ceiling</span><span>{ada(cfg.maxFee)} ADA per payment</span></div>
              {st.currencies.map((c) => (
                <div key={c.unit}><span>Approved asset</span><span>{currencyOf(c.unit).symbol} (policy {short(currencyOf(c.unit).policy, 8, 6)})</span></div>
              ))}
            </div>
            <div>
              <div className="help" style={{ marginBottom: 8 }}>Approved suppliers ({cfg.suppliers.length})</div>
              <div style={{ display: "grid", gap: 8 }}>{cfg.suppliers.map((a) => <Person key={a} id={a} sub={short(a, 16, 8)} size={32} />)}</div>
            </div>
            <div>
              <div className="help" style={{ marginBottom: 8 }}>Approvers ({l.record.settings.threshold} must agree)</div>
              <div style={{ display: "grid", gap: 8 }}>{l.record.roles.approvers.map((a) => <Person key={a.keyHash} id={a.address} sub={short(a.address, 16, 8)} size={32} />)}</div>
            </div>
            <p className="help">{l.verified ? "Confirmed on the network: the wallet lists exactly these rules." : "The network's list of rules differs from the record this page holds, so figures here may be out of date."}</p>
          </div>
        </Reveal>

        <Reveal>
          <div className="card" style={{ display: "grid", gap: 14 }}>
            <h2 className="section-title">Spending by day</h2>
            {pays.loading && <Loading label="Reading payments" />}
            {days.length === 0 && !pays.loading && <p className="subtle">No payments yet.</p>}
            {days.map((d) => (
              <div key={`${d.day} ${d.unit}`} style={{ display: "grid", gap: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
                  <span>{d.day}</span>
                  <span>{money(d.total, d.unit)}{d.total > limitOf(d.unit) ? " (a lower or higher limit applied that day)" : ""}</span>
                </div>
                <div className="meter"><i style={{ width: `${Math.min(100, Number((d.total * 100n) / (maxDay(d.unit) || 1n)))}%` }} /></div>
              </div>
            ))}
            <p className="help">Each day counts what left the wallet to suppliers and to Mensa, against today's limit for that currency.</p>
          </div>
        </Reveal>

        {(deps.value ?? []).length > 0 && (
          <Reveal>
            <div className="card" style={{ display: "grid", gap: 4 }}>
              <h2 className="section-title">Money received</h2>
              {(deps.value ?? []).map((d) => (
                <div key={d.txHash} className="tx-line open" onClick={() => go(`/verify?tx=${d.txHash}`)}>
                  <span>
                    <b>{d.reference ?? "Deposit"}</b>
                    <span className="help" style={{ display: "block" }}>{when(d.blockTime * 1000)}</span>
                  </span>
                  <span />
                  <span>{money(d.amount, d.unit)}<Local amount={d.amount} unit={d.unit} block /></span>
                  <Link to={`/verify?tx=${d.txHash}`}>Check</Link>
                </div>
              ))}
              <p className="help" style={{ marginTop: 8 }}>Deposits into the treasury that name a payment request. Anyone can pay in{cfg.collection ? `, and ${cfg.collection.feeBps / 100}% of it goes to Mensa unless the administrator sent it` : ""}; only the rules above govern what goes out.</p>
            </div>
          </Reveal>
        )}

        <Reveal>
          <div className="card" style={{ display: "grid", gap: 4 }}>
            <h2 className="section-title">Payments</h2>
            {pays.error ? <Notice kind="bad">The payment list could not be read: {String((pays.error as Error).message)}</Notice> : null}
            {(pays.value?.payments ?? []).map((p) => (
              <div key={p.txHash} className="tx-line open" onClick={() => go(`/verify?tx=${p.txHash}`)}>
                <span>
                  <b>{p.invoiceId ?? "Payment"}</b>
                  <span className="help" style={{ display: "block" }}>{when(p.blockTime * 1000)}</span>
                </span>
                {p.payees.length > 1 ? <span>{p.payees.length} payments</span> : <Person id={p.supplier} size={28} />}
                <span>{money(p.amount, p.unit)} <span className="help">+ {units(p.fee)} fee</span><Local amount={p.amount} unit={p.unit} block /></span>
                <Link to={`/verify?tx=${p.txHash}`}>Check</Link>
              </div>
            ))}
            {pays.value && pays.value.payments.length === 0 && <p className="subtle">No payments yet.</p>}
            {pays.value?.truncated && <p className="help">Showing the most recent payments.</p>}
            <p className="help" style={{ marginTop: 8 }}>
              Payments the rules refuse are rejected before they are sent, so they leave nothing on the network and cannot be listed here.
            </p>
          </div>
        </Reveal>

        <Reveal>
          <div className="card" style={{ display: "grid", gap: 10 }}>
            <h2 className="section-title">Changes to the rules</h2>
            {changes.length === 0 && <p className="subtle">The rules are as they were when the treasury was set up.</p>}
            {changes.map((c) => (
              <div key={c.at} style={{ display: "grid", gap: 2, padding: "10px 0", borderTop: "1px solid var(--cloud)" }}>
                <b style={{ fontWeight: 600 }}>{c.text}{c.inForce ? " · in force now" : ""}</b>
                <span className="help">{when(c.at)}</span>
                {c.txs.map((t) => <span key={t} className="help mono" style={{ wordBreak: "break-all" }}>published in transaction {t}</span>)}
              </div>
            ))}
            <p className="help">
              Each change replaces a rule script, so the old and new rules have different identities on the network. Only the version the wallet lists today is trusted; this list is a record kept by the app.
            </p>
          </div>
        </Reveal>
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 880 }}>{children}</div>
    </div>
  );
}

