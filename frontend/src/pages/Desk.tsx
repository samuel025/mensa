import { motion } from "motion/react";
import { useEffect, useState } from "react";

import { ErrorNotice, Loading, Notice } from "../components/bits";
import { Person } from "../components/people";
import { Arrow, Reveal } from "../components/ui";
import { CurrencyFigures } from "../components/CurrencyFigures";
import { DeleteButton } from "../components/DeleteButton";
import { money, multiCurrency } from "../lib/currency";
import { api, type DeskRecord, type InvoiceStatus, type InvoiceView } from "../lib/api";
import { deployment, isDemoDesk } from "../lib/deployment";
import { useDirectory } from "../lib/directory";
import { short, timeUntil, units } from "../lib/format";
import { loadLiveDeskCached } from "../lib/liveDesk";
import { go, Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";
import { STATUS_WORD } from "../lib/words";
import { Restore } from "./Restore";
import { Local } from "../components/Local";

const SEL = "mensa.desk";

export function DeskPage({ wallet }: { wallet: Wallet | null }) {
  const desks = useAsync(() => api.desks(), []);
  const [picked, setPicked] = useState(localStorage.getItem(SEL) ?? "");
  const desk = desks.value?.find((d) => d.id === picked) ?? desks.value?.[0];

  const invoices = useAsync(() => (desk ? api.invoices(desk.id) : Promise.resolve([] as InvoiceView[])), [desk?.id], (v) =>
    v?.some((i) => i.status === "awaiting_approval" || i.status === "ready") ? 6000 : null,
  );

  if (desks.loading) return <Shell><Loading /></Shell>;
  if (desks.error) return <Shell><ErrorNotice error={desks.error} /></Shell>;
  if (!desk && !isDemoDesk()) return <Shell><Restore onDone={() => void desks.reload()} /></Shell>;
  if (!desk) return <Shell><CreateDesk onDone={(d) => (localStorage.setItem(SEL, d.id), setPicked(d.id), void desks.reload())} /></Shell>;

  return <Dashboard desk={desk} wallet={wallet} invoices={invoices} />;
}

function Dashboard({ desk, wallet, invoices }: { desk: DeskRecord; wallet: Wallet | null; invoices: ReturnType<typeof useAsync<InvoiceView[]>> }) {
  const list = invoices.value ?? [];
  const mine = wallet?.keyHash;
  const needMe = list.filter((i) => i.status === "awaiting_approval" && mine && i.progress.required.includes(mine) && !i.progress.signed.includes(mine));
  const waiting = list.filter((i) => i.status === "awaiting_approval").length;
  const ready = list.filter((i) => i.status === "ready").length;
  const live = useAsync(() => loadLiveDeskCached(), []);
  const st = live.value?.status;


  return (
    <Shell>
      <Reveal>
        <div className="app-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: 12 }}>
              Payments
            </div>
            <h1>{desk.name}</h1>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button className="btn btn-cloud btn-lg" onClick={() => go(`/desk/batch?desk=${desk.id}`)}>
              Pay from a file
            </button>
            <button className="btn btn-aqua btn-lg" onClick={() => go(`/desk/new?desk=${desk.id}`)}>
              New payment <Arrow />
            </button>
          </div>
        </div>
      </Reveal>

      {live.value && live.value.record.desk.config.suppliers.length === 0 && (
        <div style={{ marginBottom: 20 }}>
          <Notice kind="warn" title="Payments are paused">
            The desk's rules refuse every payment until the administrator resumes them. <Link to="/desk/settings">Open settings</Link>
          </Notice>
        </div>
      )}

      {needMe.length > 0 && (
        <Reveal>
          <div className="card" style={{ marginBottom: 20, background: "#fff9e6", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
            <div>
              <b style={{ fontSize: 16 }}>
                {needMe.length === 1 ? "1 payment needs your approval" : `${needMe.length} payments need your approval`}
              </b>
              <div className="subtle">Review the details, then approve in your wallet.</div>
            </div>
            <button className="btn btn-graphite" onClick={() => go(`/desk/invoice/${needMe[0].id}`)}>
              Review now <Arrow />
            </button>
          </div>
        </Reveal>
      )}

      {(!wallet || list.length === 0) && !invoices.loading && (
        <Reveal>
          <div className="card" style={{ marginBottom: 20 }}>
            <h2 className="section-title">Getting started</h2>
            <div className="checklist">
              <div className={`item ${wallet ? "done" : ""}`}>
                <span className="num">{wallet ? "✓" : 1}</span>
                <span>
                  <b>Connect your wallet</b>
                  <small>It proves who you are and asks you to confirm each approval. Use the button at the top right.</small>
                </span>
              </div>
              <div className="item">
                <span className="num">2</span>
                <span>
                  <b>Check who you can pay</b>
                  <small>The desk only pays suppliers on its approved list.</small>
                </span>
                <Link to="/desk/suppliers" className="btn btn-cloud btn-sm">
                  Suppliers
                </Link>
              </div>
              <div className={`item ${list.length > 0 ? "done" : ""}`}>
                <span className="num">{list.length > 0 ? "✓" : 3}</span>
                <span>
                  <b>Add your first payment</b>
                  <small>Upload an invoice, choose the supplier and the amount. Approvers review it before any money moves.</small>
                </span>
              </div>
            </div>
          </div>
        </Reveal>
      )}

      <Reveal delay={0.04}>
        <div className={multiCurrency ? "figures pairs" : "figures"} style={{ marginBottom: 24 }}>
          <CurrencyFigures status={st} failed={Boolean(live.error)} held="in the desk wallet" />
          <div className="figure">
            <small>In progress</small>
            <b>{waiting + ready}</b>
            <span>
              {waiting} waiting for approval · {ready} ready to send
            </span>
          </div>
        </div>
      </Reveal>

      <Reveal delay={0.08}>
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          {invoices.error ? (
            <div style={{ padding: 24 }}>
              <ErrorNotice error={invoices.error} />
            </div>
          ) : invoices.loading ? (
            <div style={{ padding: "0 24px" }}>
              <Loading />
            </div>
          ) : list.length === 0 ? (
            <div className="empty">
              <div className="art">🧾</div>
              <h3>No payments yet</h3>
              <p>Add the first invoice you want to pay. Your approvers will review it before any money moves.</p>
              <button className="btn btn-aqua" onClick={() => go(`/desk/new?desk=${desk.id}`)}>
                Add a payment <Arrow />
              </button>
            </div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th>Invoice</th>
                  <th style={{ textAlign: "right" }}>Amount</th>
                  <th>Due</th>
                  <th>Approvals</th>
                  <th>Status</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {list.map((i, n) => (
                  <motion.tr
                    key={i.id}
                    className="row"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: n * 0.04 }}
                    onClick={() => go(`/desk/invoice/${i.id}`)}
                    tabIndex={0}
                    onKeyDown={(e) => e.key === "Enter" && go(`/desk/invoice/${i.id}`)}
                  >
                    <td>{i.lines ? <b>{i.lines.length === 1 ? "1 payment" : `${i.lines.length} payments`}</b> : <Person id={i.supplierAddress} size={32} />}</td>
                    <td>
                      <Link to={`/desk/invoice/${i.id}`}>{i.invoiceNumber}</Link>
                    </td>
                    <td style={{ textAlign: "right", fontWeight: 600 }}>{money(i.amount, i.unit)}<Local amount={i.amount} unit={i.unit} block /></td>
                    <td>{i.dueDate}</td>
                    <td className="subtle">{i.status === "registered" ? "—" : `${i.progress.signed.length} of ${desk.threshold}`}</td>
                    <td>
                      <span className={`badge ${i.status as InvoiceStatus}`}>{STATUS_WORD[i.status]}</span>
                    </td>
                    <td style={{ textAlign: "right" }}>
                      {i.status !== "paid" && <DeleteButton small id={i.id} approved={i.progress.signed.length > 0} onDeleted={() => void invoices.reload()} />}
                    </td>
                  </motion.tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Reveal>
      <p className="help" style={{ marginTop: 16 }}>
        {desk.threshold} of {desk.approvers.length} approvers must approve every payment.
        {!wallet && " Connect your wallet to approve payments."}
      </p>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <div className="wrap">{children}</div>
    </div>
  );
}

type Row = { name: string; address: string; keyHash: string };

/** First-run setup: name the desk and who approves, then pick how many must agree. */
export function CreateDesk({ onDone }: { onDone: (d: DeskRecord) => void }) {
  const { nameOf, rename } = useDirectory();
  const [name, setName] = useState(deployment ? "Accounts payable" : "");
  const [rows, setRows] = useState<Row[]>([]);
  const [threshold, setThreshold] = useState(deployment?.settings.threshold ?? 2);
  const [adding, setAdding] = useState("");
  const [addName, setAddName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!deployment) return;
    setRows(deployment.roles.approvers.map((a) => ({ name: nameOf(a.address), address: a.address, keyHash: a.keyHash })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function addRow(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    try {
      const { Address, resolvePaymentKeyHash } = await import("@meshsdk/core-cst");
      const a = Address.fromString(adding.trim());
      if (!a) throw new Error();
      const address = a.toBech32();
      const keyHash = resolvePaymentKeyHash(address);
      if (rows.some((r) => r.keyHash === keyHash)) return setErr("That person is already on the list.");
      setRows((r) => [...r, { name: addName.trim() || short(address, 10, 4), address, keyHash }]);
      setAdding("");
      setAddName("");
    } catch {
      setErr("That does not look like a Cardano wallet address.");
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      for (const r of rows) await rename(r.keyHash, r.name).catch(() => undefined);
      onDone(await api.createDesk({ name: name.trim(), approvers: rows.map((r) => r.keyHash), threshold }));
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not set up the desk.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 680 }}>
      <Reveal>
        <div className="eyebrow" style={{ marginBottom: 12 }}>
          Welcome
        </div>
        <h1 className="display" style={{ marginBottom: 12 }}>
          Set up your payment desk.
        </h1>
        <p className="lede" style={{ marginBottom: 28 }}>
          Three quick steps. You decide who can approve payments and how many of them must agree. Money only leaves once enough of them have said yes.
        </p>
      </Reveal>
      <form className="card form" onSubmit={submit} style={{ gap: 26 }}>
        {deployment && (
          <Notice kind="good" title="Already connected to your desk on the test network">
            We found your desk and filled in the people who can approve its payments. You only need to name them.
          </Notice>
        )}
        <div className="field">
          <label htmlFor="name">1. Name your desk</label>
          <input id="name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="Accounts payable" />
        </div>

        <div className="field">
          <label>2. Who approves payments?</label>
          <div className="rowlist">
            {rows.map((r, i) => (
              <div className="rowitem" key={r.keyHash}>
                <input
                  className="namefield"
                  aria-label="Name"
                  value={r.name}
                  onChange={(e) => setRows((x) => x.map((y, n) => (n === i ? { ...y, name: e.target.value } : y)))}
                />
                <span className="actions">
                  <span className="help mono">{short(r.address, 10, 6)}</span>
                  <button type="button" className="btn btn-cloud btn-sm" onClick={() => setRows((x) => x.filter((_, n) => n !== i))}>
                    Remove
                  </button>
                </span>
              </div>
            ))}
          </div>
          <div className="row2" style={{ marginTop: 8 }}>
            <input className="input" placeholder="Name, for example Priya" value={addName} onChange={(e) => setAddName(e.target.value)} aria-label="New approver name" />
            <input className="input" placeholder="Their wallet address" value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="New approver address" spellCheck={false} />
          </div>
          <div>
            <button type="button" className="btn btn-cloud btn-sm" onClick={addRow} disabled={!adding.trim()}>
              Add approver
            </button>
          </div>
        </div>

        <div className="field">
          <label htmlFor="th">3. How many must approve each payment?</label>
          <select id="th" className="input" value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} style={{ maxWidth: 220 }}>
            {Array.from({ length: Math.max(1, rows.length) }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n} of {rows.length || "…"}
              </option>
            ))}
          </select>
          <span className="help">More approvals means safer, but slower. Two is a common choice.</span>
        </div>
        {err && <Notice kind="bad">{err}</Notice>}
        <div>
          <button className="btn btn-aqua btn-lg" disabled={busy || rows.length === 0 || !name.trim() || threshold > rows.length} aria-busy={Boolean(busy)}>
            {busy ? "Setting up…" : "Create my desk"} <Arrow />
          </button>
        </div>
      </form>
    </div>
  );
}
