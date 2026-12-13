import { useState } from "react";

import { Loading, Notice } from "../components/bits";
import { Arrow, Reveal } from "../components/ui";
import { deployment } from "../lib/deployment";
import { api, type PaymentRequestView } from "../lib/api";
import { loadDeposits, settled } from "../lib/deposits";
import { currencies, money } from "../lib/currency";
import { CurrencySelect } from "../components/CurrencySelect";
import { parseUnits, units, when } from "../lib/format";
import { go, Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import { Local } from "../components/Local";

// Money coming in. The owner asks a customer for an amount; the customer pays from
// a link into the desk's wallet; whether it was paid is read from the chain.

export function payLink(id: string) {
  const wallet = deployment?.wallet.address;
  return `${window.location.origin}${window.location.pathname}#/pay/${id}${wallet ? `?d=${wallet}` : ""}`;
}

export function GetPaidPage() {
  const requests = useAsync(() => api.requests(), []);
  const deposits = useAsync(() => loadDeposits(), []);
  const [customer, setCustomer] = useState("");
  const [reference, setReference] = useState("");
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState("");
  const [due, setDue] = useState(() => new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [made, setMade] = useState<PaymentRequestView | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const value = parseUnits(amount);
  const list = requests.value ?? [];
  const deps = deposits.value ?? [];
  // Each currency is totalled on its own: there is no exchange rate here.
  const received = currencies.map((c) => ({ unit: c.unit, total: deps.filter((d) => d.unit === c.unit).reduce((n, d) => n + d.amount, 0n) }));
  const waiting = list.filter((r) => !settled(r.id, BigInt(r.amount), deps, r.unit).paid);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!value) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api.createRequest({ customer: customer.trim(), reference: reference.trim(), amount: value.toString(), unit, dueDate: due });
      setMade(r);
      setCustomer("");
      setReference("");
      setAmount("");
      await requests.reload();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not save the request.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(id: string) {
    await navigator.clipboard.writeText(payLink(id));
    setCopied(id);
    setTimeout(() => setCopied(null), 2000);
  }

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 880 }}>
        <Reveal>
          <div className="app-head">
            <div>
              <div className="eyebrow" style={{ marginBottom: 12 }}>Get paid</div>
              <h1>Ask a customer to pay you.</h1>
              <p className="subtle" style={{ marginTop: 12, maxWidth: 600 }}>
                Create a request and send the customer its link. They pay from their own wallet, straight into your desk, and the request marks itself paid when the payment shows up on the network.
              </p>
              <p className="help" style={{ marginTop: 8 }}>
                Selling on your own website? <Link to="/docs">Add a checkout button to it</Link>. Buyers who only send money? <Link to="/desk/accounts">Give each order its own address</Link>.
              </p>
            </div>
          </div>
        </Reveal>

        <div style={{ display: "grid", gap: 24 }}>
          <Reveal>
            <div className="figures">
              <div className="figure">
                <small>Received so far</small>
                <b>{deposits.loading ? "…" : received.filter((c, i) => i === 0 || c.total > 0n).map((c) => money(c.total, c.unit)).join(" + ")}</b>
                <span>Read from the network</span>
              </div>
              <div className="figure">
                <small>Waiting to be paid</small>
                <b>{requests.loading || deposits.loading ? "…" : waiting.length}</b>
                <span>{waiting.length === 1 ? "request" : "requests"}</span>
              </div>
            </div>
          </Reveal>

          <Reveal>
            <form className="card form" onSubmit={create} style={{ gap: 18 }}>
              <h2 className="section-title">New request</h2>
              <div className="row2">
                <div className="field">
                  <label htmlFor="cust">Who is paying?</label>
                  <input id="cust" className="input" value={customer} onChange={(e) => setCustomer(e.target.value)} required maxLength={80} placeholder="Acme Ltd" />
                </div>
                <div className="field">
                  <label htmlFor="ref">Invoice number</label>
                  <input id="ref" className="input" value={reference} onChange={(e) => setReference(e.target.value)} required maxLength={60} placeholder="INV-0107" />
                </div>
              </div>
              <div className="row2">
                <div className="field">
                  <label htmlFor="amt">Amount</label>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <input id="amt" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required placeholder="250.00" />
                    <CurrencySelect unit={unit} onChange={setUnit} />
                  </div>
                  {amount && !value && <span style={{ color: "#b3262b", fontSize: 12 }}>Enter an amount such as 250 or 250.50.</span>}
                </div>
                <div className="field">
                  <label htmlFor="due">Due date</label>
                  <input id="due" className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} required />
                </div>
              </div>
              {err && <Notice kind="bad">{err}</Notice>}
              <div>
                <button className="btn btn-aqua btn-lg" disabled={busy || !value} aria-busy={Boolean(busy)}>
                  {busy ? "Saving…" : "Create request"} <Arrow />
                </button>
              </div>
              {made && (
                <Notice kind="good" title="Request created">
                  Send this link to {made.customer}:
                  <span className="mono" style={{ display: "block", wordBreak: "break-all", marginTop: 6 }}>{payLink(made.id)}</span>
                </Notice>
              )}
            </form>
          </Reveal>

          <Reveal>
            <div className="card" style={{ display: "grid", gap: 4 }}>
              <h2 className="section-title">Requests</h2>
              {requests.loading && <Loading label="Loading requests" />}
              {requests.error ? <Notice kind="bad">The requests could not be loaded.</Notice> : null}
              {!requests.loading && list.length === 0 && <p className="subtle">No requests yet.</p>}
              {list.map((r) => {
                const s = settled(r.id, BigInt(r.amount), deps, r.unit);
                return (
                  <div key={r.id} className="tx-line open" onClick={() => go(`/pay/${r.id}`)}>
                    <span>
                      <b>{r.reference}</b>
                      <span className="help" style={{ display: "block" }}>{r.customer} · due {r.dueDate}</span>
                    </span>
                    <span>{money(r.amount, r.unit)}<Local amount={r.amount} unit={r.unit} block /></span>
                    <span>
                      {deposits.loading ? <span className="help">checking…</span> : s.paid ? <span className="badge paid">Paid</span> : s.received > 0n ? <span className="badge awaiting_approval">Part paid ({units(s.received)})</span> : <span className="badge registered">Waiting</span>}
                      {s.mine[0] && <span className="help" style={{ display: "block" }}>{when(s.mine[0].blockTime * 1000)}</span>}
                    </span>
                    <span style={{ display: "flex", gap: 10, alignItems: "center" }} onClick={(e) => e.stopPropagation()}>
                      <Link to={`/pay/${r.id}`}>Open</Link>
                      <button type="button" className="btn" onClick={() => void copy(r.id)}>{copied === r.id ? "Copied" : "Copy link"}</button>
                      {s.mine[0] && <Link to={`/verify?tx=${s.mine[0].txHash}`}>Chain</Link>}
                    </span>
                  </div>
                );
              })}
              <p className="help" style={{ marginTop: 8 }}>
                Paid means the network shows a deposit into your desk that names this request. Customers must pay through the link: sending money to the desk's address directly would leave it stuck.
              </p>
            </div>
          </Reveal>
        </div>
      </div>
    </div>
  );
}
