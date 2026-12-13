import { useState } from "react";

import { ErrorNotice, Loading, Notice } from "../components/bits";
import { PendingChanges } from "../components/PendingChanges";
import { Person } from "../components/people";
import { Arrow, Reveal } from "../components/ui";
import { CurrencyFigures } from "../components/CurrencyFigures";
import { CurrencySelect } from "../components/CurrencySelect";
import { api, type DeskRecord, type InvoiceView } from "../lib/api";
import { friendlyError } from "../lib/applyChange";
import { deployment, isDemoDesk } from "../lib/deployment";
import type { LiveDesk } from "../lib/liveDesk";
import { depositError, sendDeposit } from "../lib/depositFlow";
import { DeskAda } from "../components/DeskAda";
import { useDirectory } from "../lib/directory";
import { currencies, multiCurrency } from "../lib/currency";
import { parseUnits, short, timeUntil, units } from "../lib/format";
import { loadLiveDeskCached } from "../lib/liveDesk";
import { go, Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";
import { YourDesks } from "../components/YourDesks";
import { CreateDesk } from "./Desk";
import { Restore } from "./Restore";

// Where a person lands. What they see depends on who they are: the wallet they
// connected is compared with the desk's administrator and approvers.

const SEL = "mensa.desk";
const flag = (k: string) => localStorage.getItem(`mensa.setup.${k}`) === "1";

export function HomePage({ wallet }: { wallet: Wallet | null }) {
  const desks = useAsync(() => api.desks(), []);
  const desk = desks.value?.find((d) => d.id === localStorage.getItem(SEL)) ?? desks.value?.[0];
  if (desks.loading) return <Shell><Loading /></Shell>;
  if (desks.error) return <Shell><ErrorNotice error={desks.error} /></Shell>;
  if (!desk && !isDemoDesk()) return <Shell><Restore onDone={() => void desks.reload()} /></Shell>;
  if (!desk) return <Shell><CreateDesk onDone={(d) => (localStorage.setItem(SEL, d.id), void desks.reload())} /></Shell>;
  return <Home desk={desk} wallet={wallet} />;
}

function Home({ desk, wallet }: { desk: DeskRecord; wallet: Wallet | null }) {
  const { roleOf } = useDirectory();
  const role = wallet ? roleOf(wallet.keyHash) : null;
  const live = useAsync(() => loadLiveDeskCached(), []);
  const invoices = useAsync(() => api.invoices(desk.id), [desk.id], (v) => (v?.some((i) => i.status === "awaiting_approval" || i.status === "ready") ? 6000 : null));
  const list = invoices.value ?? [];
  const st = live.value?.status;
  const paused = Boolean(live.value && live.value.record.desk.config.suppliers.length === 0);
  const need = wallet ? list.filter((i) => i.status === "awaiting_approval" && i.progress.required.includes(wallet.keyHash) && !i.progress.signed.includes(wallet.keyHash)) : [];

  const who = !wallet ? "visitor" : role?.kind === "admin" ? "admin" : role?.kind === "approver" ? "approver" : "outsider";

  return (
    <Shell>
      <Reveal>
        <div className="app-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: 12 }}>
              {who === "admin" ? live.value?.record.roles.admin.shared ? "You are an administrator" : "You are the administrator" : who === "approver" ? "You are an approver" : "Welcome"}
            </div>
            <h1>{desk.name}</h1>
            <p className="subtle" style={{ marginTop: 10, maxWidth: 600 }}>
              {who === "visitor" && "A payment desk with rules built into its wallet. Connect your wallet to see what you can do here."}
              {who === "admin" && (role?.kind === "admin" && role.approver ? "You set the rules and manage the team, and you are also an approver, so you can review and approve payments yourself. The desk's wallet enforces the rules." : "You set the rules and manage the team. Approvers sign each payment; the desk's wallet enforces the rules.")}
              {who === "approver" && "You review payments and approve them in your wallet. The desk's wallet enforces the rules either way."}
              {who === "outsider" && "This wallet is not part of this desk."}
            </p>
          </div>
          {(who === "admin" || who === "approver") && (
            <button className="btn btn-aqua btn-lg" onClick={() => go(`/desk/new?desk=${desk.id}`)}>
              New payment <Arrow />
            </button>
          )}
        </div>
      </Reveal>

      <YourDesks wallet={wallet} />

      {isDemoDesk() && (
        <div style={{ marginBottom: 20 }}>
          <Notice kind="info" title="You are looking at the demo desk">
            It runs on test money so you can try everything. To run payments for your own team, <Link to="/start">make a desk of your own</Link>.
          </Notice>
        </div>
      )}

      {paused && (
        <div style={{ marginBottom: 20 }}>
          <Notice kind="warn" title="Payments are paused">
            The desk's rules refuse every payment until the administrator resumes them. <Link to="/desk/settings">Open settings</Link>
          </Notice>
        </div>
      )}

      {live.value?.record.roles.admin.shared && (
        <div style={{ marginBottom: 20 }}>
          <PendingChanges live={live.value} wallet={wallet} onDone={live.reload} />
        </div>
      )}

      {who === "visitor" && <Welcome />}
      {who === "outsider" && wallet && <Outsider address={wallet.address} />}

      {need.length > 0 && (
        <Reveal>
          <div className="card" style={{ marginBottom: 20, background: "#fff9e6", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
            <div>
              <b style={{ fontSize: 16 }}>{need.length === 1 ? "1 payment needs your approval" : `${need.length} payments need your approval`}</b>
              <div className="subtle">Review the details, then approve in your wallet.</div>
            </div>
            <button className="btn btn-graphite" onClick={() => go(`/desk/invoice/${need[0].id}`)}>
              Review now <Arrow />
            </button>
          </div>
        </Reveal>
      )}

      {who === "admin" && <Setup desk={desk} live={live.value} list={list} loading={live.loading || invoices.loading} />}

      <Reveal delay={0.04}>
        <div className={multiCurrency ? "figures pairs" : "figures"} style={{ marginBottom: 24 }}>
          <CurrencyFigures status={st} failed={Boolean(live.error)} />
          <div className="figure">
            <small>In progress</small>
            <b>{list.filter((i) => i.status === "awaiting_approval" || i.status === "ready").length}</b>
            <span>
              {list.filter((i) => i.status === "awaiting_approval").length} waiting for approval · {list.filter((i) => i.status === "ready").length} ready to send
            </span>
          </div>
        </div>
      </Reveal>

      {(who === "admin" || who === "approver") && wallet && (
        <Reveal delay={0.06}>
          <AddFunds wallet={wallet} live={live.value} onDone={() => void live.reload()} />
        </Reveal>
      )}

      <Reveal delay={0.08}>
        <div className="card" style={{ display: "grid", gap: 6, marginTop: 24 }}>
          <h2 className="section-title">Everything in one place</h2>
          <div className="linkgrid">
            <Link to="/desk/payments"><b>Payments</b><small>Invoices to pay, and who approved what</small></Link>
            <Link to="/desk/receive"><b>Get paid</b><small>Ask a customer to pay you</small></Link>
            <Link to="/desk/suppliers"><b>Suppliers</b><small>Who the desk may pay</small></Link>
            <Link to="/desk/team"><b>Team</b><small>Names and approvers</small></Link>
            <Link to="/desk/settings"><b>Settings</b><small>Limits and the emergency pause</small></Link>
            <Link to="/treasury"><b>Public page</b><small>Share with members or auditors</small></Link>
            <Link to="/verify"><b>Check a payment</b><small>Prove a payment from the network</small></Link>
          </div>
        </div>
      </Reveal>
      <p className="help" style={{ marginTop: 16 }}>
        {desk.threshold} of {desk.approvers.length} approvers must approve every payment.
      </p>
    </Shell>
  );
}

function Welcome() {
  return (
    <Reveal>
      <div className="card" style={{ marginBottom: 24, display: "grid", gap: 18 }}>
        <h2 className="section-title">Get started in two steps</h2>
        <div className="checklist">
          <div className="item">
            <span className="num">1</span>
            <span>
              <b>Connect your wallet</b>
              <small>Use “Connect wallet” at the top right (Lace or Eternl, set to the Cardano test network). Nothing is sent when you connect.</small>
            </span>
          </div>
          <div className="item">
            <span className="num">2</span>
            <span>
              <b>We show you what you can do</b>
              <small>An administrator sees setup steps, an approver sees payments to approve. A wallet that is not on the desk sees how to be added.</small>
            </span>
          </div>
        </div>
        <div className="subtle">
          Want your own? <Link to="/start">Make a desk</Link>. Just looking? <Link to="/treasury">See the public treasury page</Link> or <Link to="/verify">check a payment</Link>. Paying an invoice? Use the link you were sent.
        </div>
      </div>
    </Reveal>
  );
}

function Outsider({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Reveal>
      <div className="card" style={{ marginBottom: 24, display: "grid", gap: 14 }}>
        <h2 className="section-title">This wallet is not on the desk</h2>
        <p className="subtle">To approve payments here, ask the administrator to add you as an approver. Send them this address:</p>
        <div className="mono" style={{ wordBreak: "break-all", background: "var(--cloud)", padding: 14, borderRadius: 12 }}>{address}</div>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <button className="btn" onClick={() => void navigator.clipboard.writeText(address).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))}>{copied ? "Copied" : "Copy address"}</button>
          <span className="help">You can still look around: <Link to="/treasury">public page</Link>.</span>
        </div>
      </div>
    </Reveal>
  );
}

type Setup = { id: string; title: string; text: string; done: boolean; action?: React.ReactNode };

function Setup({ desk, live, list, loading }: { desk: DeskRecord; live: Awaited<ReturnType<typeof loadLiveDeskCached>> | undefined; list: InvoiceView[]; loading: boolean }) {
  const { chosen } = useDirectory();
  const [, tick] = useState(0);
  const mark = (k: string) => (localStorage.setItem(`mensa.setup.${k}`, "1"), tick((n) => n + 1));
  const named = Boolean(deployment) && deployment!.roles.approvers.every((a) => chosen(a.address));
  const changed = Boolean(live && live.versions.some((v) => v.createdAt));
  const steps: Setup[] = [
    { id: "live", title: "Your desk is live on the network", text: live ? `Wallet ${short(live.record.wallet.address, 14, 8)}. The rules are enforced by it, not by us.` : "Checking the network…", done: Boolean(live?.verified) },
    {
      id: "team",
      title: "Name your team",
      text: "Give each approver a name, so payments read “Approved by Priya”, not a string of letters.",
      done: named,
      action: <Link to="/desk/team" className="btn btn-cloud btn-sm">Team</Link>,
    },
    {
      id: "suppliers",
      title: "Check your suppliers",
      text: "The desk pays only the suppliers on its list. Add the ones you really pay.",
      done: flag("suppliers") || changed,
      action: (
        <span style={{ display: "flex", gap: 8 }}>
          <Link to="/desk/suppliers" className="btn btn-cloud btn-sm">Suppliers</Link>
          <button className="btn btn-sm" onClick={() => mark("suppliers")}>Looks right</button>
        </span>
      ),
    },
    {
      id: "limits",
      title: "Check your limits",
      text: "A daily spending limit and a network-fee ceiling protect the desk from mistakes.",
      done: flag("limits") || changed,
      action: (
        <span style={{ display: "flex", gap: 8 }}>
          <Link to="/desk/settings" className="btn btn-cloud btn-sm">Settings</Link>
          <button className="btn btn-sm" onClick={() => mark("limits")}>Looks right</button>
        </span>
      ),
    },
    { id: "funds", title: "Put money in the desk", text: "Add funds below, or ask customers to pay you from Get paid.", done: Boolean(live && live.status.currencies.some((c) => c.balance > 0n)) },
    {
      id: "first",
      title: "Send your first payment",
      text: "Upload an invoice and choose the supplier. Approvers review it before any money moves.",
      done: list.some((i) => i.status === "paid"),
      action: <button className="btn btn-aqua btn-sm" onClick={() => go(`/desk/new?desk=${desk.id}`)}>New payment</button>,
    },
  ];
  const done = steps.filter((s) => s.done).length;
  if (!loading && done === steps.length) return null;
  return (
    <Reveal>
      <div className="card" style={{ marginBottom: 24, display: "grid", gap: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
          <h2 className="section-title">Set up your desk</h2>
          <span className="subtle">{done} of {steps.length} done</span>
        </div>
        <div className="meter"><i style={{ width: `${(done / steps.length) * 100}%` }} /></div>
        <div className="checklist">
          {steps.map((s, i) => (
            <div key={s.id} className={`item ${s.done ? "done" : ""}`}>
              <span className="num">{s.done ? "✓" : i + 1}</span>
              <span>
                <b>{s.title}</b>
                <small>{s.text}</small>
              </span>
              {!s.done && s.action}
            </div>
          ))}
        </div>
      </div>
    </Reveal>
  );
}

function AddFunds({ wallet, live, onDone }: { wallet: Wallet; live?: LiveDesk | null; onDone: () => void }) {
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "good" | "bad" | "info"; text: string } | null>(null);
  const value = parseUnits(amount);
  async function add() {
    if (!value) return;
    setBusy(true);
    setMsg(null);
    try {
      await sendDeposit({ wallet, amount: value, unit, requestId: "top-up", reference: "Top-up", step: (s) => s === "signing" && setMsg({ kind: "info", text: "Confirm in your wallet…" }) });
      setMsg({ kind: "good", text: "Sent. The balance updates once the network confirms it, usually within a minute." });
      setAmount("");
      setTimeout(onDone, 30_000);
    } catch (e) {
      setMsg({ kind: "bad", text: depositError(e, friendlyError) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card" style={{ display: "grid", gap: 12 }}>
      <div>
        <h2 className="section-title">Add funds</h2>
        <p className="subtle">Put {currencies.map((c) => c.symbol).join(" or ") || "USDCx"} from your connected wallet into the desk so it can pay suppliers. Customers paying you arrive in the same place.{live?.record.desk.config.collection ? ` The desk's administrator adds money free; from any other wallet, ${live.record.desk.config.collection.feeBps / 100}% is taken as the Mensa fee.` : ""}</p>
      </div>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <input className="input" style={{ maxWidth: 180 }} inputMode="decimal" placeholder="100.00" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount to add" />
        <CurrencySelect unit={unit} onChange={setUnit} />
        <button className="btn btn-aqua" disabled={busy || !value} onClick={() => void add()} aria-busy={Boolean(busy)}>{busy ? "Working…" : "Add funds"}</button>
      </div>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <span className="help"><Person id={wallet.address} size={22} /></span>
      {live && (
        <div style={{ borderTop: "1px solid rgba(0,0,0,0.08)", paddingTop: 12 }}>
          <DeskAda live={live} wallet={wallet} onDone={() => setTimeout(onDone, 30_000)} />
        </div>
      )}
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 960 }}>{children}</div>
    </div>
  );
}
