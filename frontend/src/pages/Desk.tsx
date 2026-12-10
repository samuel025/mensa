import { motion } from "motion/react";
import { useState } from "react";

import { deployment } from "../lib/deployment";

import { Dots, ErrorNotice, Loading, Notice, StatusBadge } from "../components/bits";
import { Arrow, Reveal } from "../components/ui";
import { api, type DeskRecord, type InvoiceView } from "../lib/api";
import { short, units } from "../lib/format";
import { go, Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";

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
  if (!desk) return <Shell><CreateDesk wallet={wallet} onDone={(d) => (localStorage.setItem(SEL, d.id), setPicked(d.id), void desks.reload())} /></Shell>;

  const list = invoices.value ?? [];
  const waiting = list.filter((i) => i.status === "awaiting_approval").length;
  const ready = list.filter((i) => i.status === "ready").length;
  const open = list.filter((i) => i.status !== "paid").reduce((n, i) => n + BigInt(i.amount), 0n);

  return (
    <Shell>
      <Reveal>
        <div className="app-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: 12 }}>
              {desk.threshold} of {desk.approvers.length} approvals
              {desks.value && desks.value.length > 1 && (
                <>
                  {" · "}
                  <select
                    aria-label="Choose a desk"
                    value={desk.id}
                    onChange={(e) => (localStorage.setItem(SEL, e.target.value), setPicked(e.target.value))}
                    style={{ font: "inherit", background: "none", border: 0, color: "inherit" }}
                  >
                    {desks.value.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </div>
            <h1>{desk.name}</h1>
          </div>
          <div style={{ display: "flex", gap: 10 }}>
            <Link to="/desk/suppliers" className="btn btn-cloud">
              Suppliers
            </Link>
            <button className="btn btn-aqua" onClick={() => go(`/desk/new?desk=${desk.id}`)}>
              New invoice <Arrow />
            </button>
          </div>
        </div>
      </Reveal>

      <Reveal delay={0.05}>
        <div className="stat-grid" style={{ marginBottom: 24 }}>
          <div className="stat">
            <small>Waiting for approval</small>
            <b>{waiting}</b>
          </div>
          <div className="stat">
            <small>Ready to submit</small>
            <b>{ready}</b>
          </div>
          <div className="stat">
            <small>Open invoices</small>
            <b>{units(open)} USDCx</b>
          </div>
        </div>
      </Reveal>

      <Reveal delay={0.1}>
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
            <div style={{ padding: 48, textAlign: "center", color: "var(--slate)" }}>
              <div className="feature-heading" style={{ color: "var(--ink)", marginBottom: 8 }}>
                No invoices yet
              </div>
              Register the first one to start collecting approvals.
            </div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Supplier</th>
                  <th style={{ textAlign: "right" }}>Amount</th>
                  <th>Due</th>
                  <th>Approvals</th>
                  <th>Status</th>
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
                    <td>{i.invoiceNumber}</td>
                    <td className="mono">{short(i.supplierAddress, 10, 6)}</td>
                    <td style={{ textAlign: "right" }}>{units(i.amount)} USDCx</td>
                    <td>{i.dueDate}</td>
                    <td>
                      <Dots signed={i.progress.signed.length} needed={desk.threshold} />
                    </td>
                    <td>
                      <StatusBadge status={i.status} />
                    </td>
                  </motion.tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Reveal>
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

function CreateDesk({ wallet, onDone }: { wallet: Wallet | null; onDone: (d: DeskRecord) => void }) {
  const [name, setName] = useState(deployment ? "Preprod payment desk" : "");
  const [keys, setKeys] = useState(deployment ? deployment.roles.approvers.map((a) => a.keyHash).join("\n") : "");
  const [threshold, setThreshold] = useState(deployment?.settings.threshold ?? 2);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const list = keys.split(/[\s,]+/).filter(Boolean);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      onDone(await api.createDesk({ name: name.trim(), approvers: list, threshold }));
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not create the desk.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 640 }}>
      <Reveal>
        <div className="eyebrow" style={{ marginBottom: 12 }}>
          Get started
        </div>
        <h1 className="display" style={{ marginBottom: 12 }}>
          Register your desk.
        </h1>
        <p className="lede" style={{ marginBottom: 32 }}>
          The backend keeps invoices and collects signatures. It never holds keys, and the approvers below must match the ones in the desk's Settings output on chain.
        </p>
      </Reveal>
      <form className="card form" onSubmit={submit}>
        {deployment && (
          <Notice kind="good" title="Prefilled from the preprod deployment">
            These are the {deployment.roles.approvers.length} approvers in the deployed desk's Settings output, {deployment.settings.threshold} required.
          </Notice>
        )}
        <div className="field">
          <label htmlFor="name">Desk name</label>
          <input id="name" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="Accounts payable" />
        </div>
        <div className="field">
          <label htmlFor="keys">Approver key hashes</label>
          <textarea id="keys" className="textarea" value={keys} onChange={(e) => setKeys(e.target.value)} placeholder={"One 56-character key hash per line"} required spellCheck={false} />
          {wallet && !keys.includes(wallet.keyHash) && (
            <button type="button" className="btn btn-cloud btn-sm" style={{ justifySelf: "start" }} onClick={() => setKeys((k) => (k ? `${k}\n` : "") + wallet.keyHash)}>
              Add my key
            </button>
          )}
        </div>
        <div className="field">
          <label htmlFor="th">Approvals needed</label>
          <input id="th" className="input" type="number" min={1} max={Math.max(1, list.length)} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} style={{ maxWidth: 120 }} />
          <span className="slate" style={{ fontSize: 12 }}>
            {threshold} of {list.length || "N"} approvers must sign each payment.
          </span>
        </div>
        {err && <Notice kind="bad">{err}</Notice>}
        <div>
          <button className="btn btn-aqua" disabled={busy || list.length === 0}>
            {busy ? "Creating…" : "Create the desk"} <Arrow />
          </button>
        </div>
      </form>
    </div>
  );
}
