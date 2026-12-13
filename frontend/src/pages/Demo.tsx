// A walkthrough of the product for visitors without a wallet. Everything on this page is pretend and lives in
// this tab's memory: it calls no server, no wallet and no blockchain. The rules and fees follow the real ones.
import { type ReactNode, useEffect, useRef, useState } from "react";

import { Dots, Notice, StatusBadge } from "../components/bits";
import { Arrow } from "../components/ui";
import { Link } from "../lib/router";

type Tab = "start" | "home" | "pay" | "receive" | "suppliers" | "team" | "settings" | "check";
type Line = { supplier: string; cents: number; invoice: string };
type Payment = { id: string; lines: Line[]; fee: number; planFee: number; signed: string[]; status: "awaiting_approval" | "ready" | "paid"; ref?: string; hash?: string };
type Order = { id: string; who: string; cents: number; via: "link" | "button" | "address"; got: number; status: "waiting" | "collecting" | "paid" | "short" };
type Change = { id: string; label: string; signed: string[]; apply: (s: Desk) => Partial<Desk> };
type Desk = {
  name: string;
  approvers: string[];
  threshold: number;
  limit: number;
  business: boolean;
  planPaid: boolean;
  balance: number;
  spent: number;
  paused: boolean;
  shared: boolean;
  closed: boolean;
  suppliers: string[];
  payments: Payment[];
  orders: Order[];
  changes: Change[];
  events: { id: string; text: string; hook: string }[];
  tried: string[];
};

const NEW_DESK: Desk = {
  name: "Accounts payable",
  approvers: ["Amara", "Chidi", "Tunde"],
  threshold: 2,
  limit: 500_00,
  business: false,
  planPaid: false,
  balance: 1000_00,
  spent: 0,
  paused: false,
  shared: false,
  closed: false,
  suppliers: ["Lagos Print Co", "Kumasi Logistics", "Nairobi Cloud"],
  payments: [],
  orders: [],
  changes: [],
  events: [],
  tried: [],
};

const STRANGER = "An account not on the list";
const money = (c: number) => `${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDCx`;
const rate = (cents: number, per10k: number) => Math.ceil((cents * per10k) / 10_000);
const ref = () => "demo-" + Math.random().toString(16).slice(2, 10);
const total = (p: { lines: Line[]; fee: number; planFee: number }) => p.lines.reduce((n, l) => n + l.cents, 0) + p.fee + p.planFee;
const toCents = (v: string) => Math.round(Number(v) * 100);

/** Why the desk's wallet would refuse this payment, or nothing when it is allowed. */
function refusal(d: Desk, lines: Line[]): string | undefined {
  if (d.closed) return "This desk has been closed.";
  if (d.paused) return "Payments are paused. The desk's rules refuse every payment until they are resumed.";
  const stranger = lines.find((l) => !d.suppliers.includes(l.supplier));
  if (stranger) return `${stranger.supplier === STRANGER ? "That account" : stranger.supplier} is not on the supplier list, so the wallet refuses to send it money.`;
  const out = total({ lines, ...fees(d, lines) });
  if (d.spent + out > d.limit) return `This needs ${money(out)} but only ${money(d.limit - d.spent)} of today's ${money(d.limit)} limit is left.`;
  if (out > d.balance) return `This needs ${money(out)} but the desk holds ${money(d.balance)}.`;
}

function fees(d: Desk, lines: Line[]) {
  const sum = lines.reduce((n, l) => n + l.cents, 0);
  return { fee: rate(sum, d.business ? 10 : 50), planFee: d.business && !d.planPaid ? 149_00 : 0 };
}

export function DemoPage() {
  const [desk, setDesk] = useState<Desk>(NEW_DESK);
  const [tab, setTab] = useState<Tab>("home");
  const [toast, setToast] = useState<string>();
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(undefined), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const update = (f: (d: Desk) => Partial<Desk>) => setDesk((d) => ({ ...d, ...f(d) }));
  const tried = (key: string) => update((d) => ({ tried: d.tried.includes(key) ? d.tried : [...d.tried, key] }));
  const event = (text: string, hook: string) => {
    setToast(text);
    update((d) => ({ events: [{ id: ref(), text, hook }, ...d.events].slice(0, 8) }));
  };
  const later = (ms: number, f: () => void) => timers.current.push(window.setTimeout(f, ms));
  /** A rule change: at once, or collected from two approvers when the administrator role is shared. */
  const change = (label: string, apply: Change["apply"]) => {
    if (desk.shared) {
      update((d) => ({ changes: [...d.changes, { id: ref(), label, signed: [], apply }] }));
      setToast("Waiting for approvals. See the top of the page.");
    } else {
      update(apply);
      setToast(`Saved: ${label}`);
    }
  };
  const approveChange = (c: Change, who: string) => {
    const signed = [...c.signed, who];
    if (signed.length >= desk.threshold) {
      update((d) => ({ ...c.apply(d), changes: d.changes.filter((x) => x.id !== c.id) }));
      setToast(`Applied: ${c.label}`);
    } else update((d) => ({ changes: d.changes.map((x) => (x.id === c.id ? { ...x, signed } : x)) }));
  };

  const ctx = { desk, update, event, later, change, tried, setTab, setToast };
  const tabs: [Tab, string][] = [["start", "Create a desk"], ["home", "Home"], ["pay", "Pay suppliers"], ["receive", "Get paid"], ["suppliers", "Suppliers"], ["team", "Team"], ["settings", "Settings"], ["check", "Check a payment"]];

  return (
    <div className="app">
      <div className="wrap" style={{ display: "grid", gap: 20 }}>
        <Notice kind="warn" title="Simulated demo">
          Nothing here touches a wallet, a server or the blockchain, and every name, amount and reference is made up. It shows how Mensa looks and behaves. For the real thing on Cardano's test network, <Link to="/start">make a desk</Link>. Reloading the page starts over.
        </Notice>

        <div role="tablist" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {tabs.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={`btn btn-sm ${tab === id ? "btn-graphite" : "btn-cloud"}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>

        {desk.changes.map((c) => (
          <div className="card" key={c.id} style={{ background: "#fff9e6", display: "grid", gap: 10 }}>
            <b>Rule change waiting: {c.label}</b>
            <Dots signed={c.signed.length} needed={desk.threshold} />
            <Approve names={desk.approvers} signed={c.signed} onSign={(who) => approveChange(c, who)} />
          </div>
        ))}

        {tab === "start" && <StartTab {...ctx} />}
        {tab === "home" && <HomeTab {...ctx} />}
        {tab === "pay" && <PayTab {...ctx} />}
        {tab === "receive" && <ReceiveTab {...ctx} />}
        {tab === "suppliers" && <SuppliersTab {...ctx} />}
        {tab === "team" && <TeamTab {...ctx} />}
        {tab === "settings" && <SettingsTab {...ctx} />}
        {tab === "check" && <CheckTab {...ctx} />}
      </div>
      {toast && (
        <div role="status" className="card" style={{ position: "fixed", right: 16, bottom: 16, maxWidth: 340, zIndex: 50, background: "#18181b", color: "#fff" }}>
          {toast}
        </div>
      )}
    </div>
  );
}

type Ctx = {
  desk: Desk;
  update: (f: (d: Desk) => Partial<Desk>) => void;
  event: (text: string, hook: string) => void;
  later: (ms: number, f: () => void) => void;
  change: (label: string, apply: Change["apply"]) => void;
  tried: (key: string) => void;
  setTab: (t: Tab) => void;
  setToast: (t: string) => void;
};

const Head = ({ title, children }: { title: string; children: ReactNode }) => (
  <div>
    <h1 style={{ fontSize: 34 }}>{title}</h1>
    <p className="subtle" style={{ marginTop: 8, maxWidth: 640 }}>{children}</p>
  </div>
);
const Row = ({ label, children }: { label: ReactNode; children: ReactNode }) => (
  <div style={{ display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap", alignItems: "center", padding: "10px 0", borderTop: "1px solid var(--cloud)" }}>
    <span>{label}</span>
    <span style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>{children}</span>
  </div>
);
const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="field">
    <span style={{ fontSize: 13, fontWeight: 500 }}>{label}</span>
    {children}
  </label>
);

function Approve({ names, signed, onSign }: { names: string[]; signed: string[]; onSign: (who: string) => void }) {
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      {names.map((n) => (
        <button key={n} className="btn btn-sm btn-cloud" disabled={signed.includes(n)} onClick={() => onSign(n)}>
          {signed.includes(n) ? `✓ ${n} approved` : `Approve as ${n}`}
        </button>
      ))}
    </div>
  );
}

function StartTab({ desk, update, setTab, setToast }: Ctx) {
  const [name, setName] = useState(desk.name);
  const [people, setPeople] = useState(desk.approvers.join(", "));
  const [threshold, setThreshold] = useState(desk.threshold);
  const [limit, setLimit] = useState(String(desk.limit / 100));
  const [business, setBusiness] = useState(desk.business);
  const approvers = [...new Set(people.split(",").map((p) => p.trim()).filter(Boolean))];
  const ok = name.trim() && approvers.length > 0 && toCents(limit) > 0;
  return (
    <>
      <Head title="Create a desk in five answers.">For real, your wallet signs once or twice and the rules are written onto the blockchain.</Head>
      <div className="card form" style={{ maxWidth: 560, display: "grid", gap: 14 }}>
        <Field label="1. Name your desk"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="2. Who approves payments? (names, separated by commas)"><input className="input" value={people} onChange={(e) => setPeople(e.target.value)} /></Field>
        <Field label="3. How many must approve each payment?">
          <select className="select" value={Math.min(threshold, approvers.length || 1)} onChange={(e) => setThreshold(Number(e.target.value))}>
            {approvers.map((_, i) => <option key={i} value={i + 1}>{i + 1} of {approvers.length}</option>)}
          </select>
        </Field>
        <Field label="4. Daily spending limit (USDCx)"><input className="input" type="number" min="1" value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>
        <Field label="5. Plan">
          <select className="select" value={business ? "b" : "s"} onChange={(e) => setBusiness(e.target.value === "b")}>
            <option value="s">Starter: 0.5% of each payment</option>
            <option value="b">Business: 0.1% plus 149 USDCx every 30 days</option>
          </select>
        </Field>
        <button className="btn btn-aqua" disabled={!ok} onClick={() => {
          update(() => ({ ...NEW_DESK, name: name.trim(), approvers, threshold: Math.min(threshold, approvers.length), limit: toCents(limit), business }));
          setToast("Desk created, with 1,000 pretend USDCx in it.");
          setTab("home");
        }}>Create my desk <Arrow /></button>
      </div>
    </>
  );
}

function HomeTab({ desk, update, setTab, event }: Ctx) {
  const open = desk.payments.filter((p) => p.status !== "paid").length;
  const todo: [string, string, Tab][] = [
    ["paid", "Pay a supplier, approving as two different people", "pay"],
    ["refused", "Try to pay an account that is not on the list", "pay"],
    ["batch", "Pay three suppliers at once", "pay"],
    ["collected", "Get paid by a customer who only sends money", "receive"],
    ["checked", "Check the proof of a payment", "check"],
  ];
  return (
    <>
      <Head title={desk.name}>{desk.threshold} of {desk.approvers.length} approvers must approve every payment. The wallet enforces it.</Head>
      {desk.closed && <Notice kind="bad" title="This desk is closed">All money was withdrawn. Create a new one on the first tab.</Notice>}
      {desk.paused && <Notice kind="warn" title="Payments are paused">Every payment is refused until the desk is resumed in Settings.</Notice>}
      <div className="figures">
        <div className="figure"><small>Balance</small><b>{money(desk.balance)}</b><span>about ₦{((desk.balance / 100) * 1500).toLocaleString("en-US")} at a sample rate</span></div>
        <div className="figure"><small>Left to spend today</small><b>{money(Math.max(0, desk.limit - desk.spent))}</b><span>of {money(desk.limit)}</span></div>
        <div className="figure"><small>In progress</small><b>{open}</b><span>payments waiting</span></div>
      </div>
      <div className="card">
        <h2 className="section-title">Try these</h2>
        {todo.map(([key, label, to]) => (
          <Row key={key} label={<>{desk.tried.includes(key) ? "✓" : "○"} {label}</>}>
            <button className="btn btn-sm" onClick={() => setTab(to)}>Go <Arrow /></button>
          </Row>
        ))}
      </div>
      <div className="card" style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <b>Add money</b>
        <button className="btn btn-sm btn-cloud" disabled={desk.closed} onClick={() => {
          update((d) => ({ balance: d.balance + 500_00 }));
          event("500.00 USDCx added to the desk", "deposit.received");
        }}>Add 500 USDCx</button>
        <span className="help">Your own top-ups are free.</span>
      </div>
      <Activity desk={desk} />
    </>
  );
}

function Activity({ desk }: { desk: Desk }) {
  if (desk.events.length === 0) return null;
  return (
    <div className="card">
      <h2 className="section-title">Notifications and webhooks</h2>
      <p className="help">You see a pop-up, and your own system receives a signed message.</p>
      {desk.events.map((e) => (
        <Row key={e.id} label={e.text}><span className="mono help">POST your-shop.example/webhook · {e.hook}</span></Row>
      ))}
    </div>
  );
}

function PayTab({ desk, update, event, tried, setTab }: Ctx) {
  const [supplier, setSupplier] = useState(desk.suppliers[0] ?? STRANGER);
  const [amount, setAmount] = useState("50");
  const [invoice, setInvoice] = useState("INV-0042");
  const [hash, setHash] = useState<string>();
  const [refused, setRefused] = useState<string>();

  const propose = (lines: Line[]) => {
    const why = refusal(desk, lines);
    setRefused(why);
    if (why) return tried("refused");
    update((d) => ({ payments: [{ id: ref(), lines, ...fees(d, lines), signed: [], status: "awaiting_approval", hash: lines.length === 1 ? hash : undefined }, ...d.payments] }));
  };
  const sign = (p: Payment, who: string) => {
    const signed = [...p.signed, who];
    update((d) => ({ payments: d.payments.map((x) => (x.id === p.id ? { ...x, signed, status: signed.length >= d.threshold ? "ready" : "awaiting_approval" } : x)) }));
  };
  const send = (p: Payment) => {
    // Checked again when sent: the limit, the list or the balance may have changed since it was proposed.
    const why = refusal(desk, p.lines);
    setRefused(why);
    if (why) return;
    const now = fees(desk, p.lines);
    const out = total({ lines: p.lines, ...now });
    update((d) => ({
      balance: d.balance - out,
      spent: d.spent + out,
      planPaid: d.planPaid || now.planFee > 0,
      payments: d.payments.map((x) => (x.id === p.id ? { ...x, ...now, status: "paid", ref: ref() } : x)),
    }));
    tried("paid");
    if (p.lines.length > 1) tried("batch");
    event(`${money(out)} left the desk`, "payment.paid");
  };

  return (
    <>
      <Head title="Pay a supplier.">The rules are checked before anyone is asked to sign. Left to spend today: {money(Math.max(0, desk.limit - desk.spent))}.</Head>
      {refused && <Notice kind="bad" title="Refused by the desk's rules">{refused}</Notice>}
      <div className="card form" style={{ display: "grid", gap: 14, maxWidth: 560 }}>
        <Field label="Supplier">
          <select className="select" value={supplier} onChange={(e) => setSupplier(e.target.value)}>
            {[...desk.suppliers, STRANGER].map((s) => <option key={s}>{s}</option>)}
          </select>
        </Field>
        <div className="row2">
          <Field label="Amount (USDCx)"><input className="input" type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Invoice number"><input className="input" value={invoice} onChange={(e) => setInvoice(e.target.value)} /></Field>
        </div>
        <Field label="Invoice file (optional, its fingerprint is worked out in your browser)">
          <input className="input" type="file" onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return setHash(undefined);
            const digest = await crypto.subtle.digest("SHA-256", await f.arrayBuffer());
            setHash([...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join(""));
          }} />
        </Field>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <button className="btn btn-aqua" disabled={!(toCents(amount) > 0)} onClick={() => propose([{ supplier, cents: toCents(amount), invoice }])}>Send for approval <Arrow /></button>
          <button className="btn btn-cloud" disabled={desk.suppliers.length === 0} onClick={() => propose([0, 1, 2].map((i) => ({ supplier: desk.suppliers[i % desk.suppliers.length], cents: [40_00, 25_00, 60_00][i], invoice: `INV-10${i + 1}` })))}>
            Use a sample CSV of 3 payments
          </button>
        </div>
      </div>

      {desk.payments.map((p) => (
        <div className="card" key={p.id} style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <b>{p.lines.length > 1 ? `Batch of ${p.lines.length} payments` : `${p.lines[0].supplier} · ${p.lines[0].invoice}`}</b>
            <StatusBadge status={p.status} />
          </div>
          <div>
            {p.lines.map((l) => <Row key={l.invoice + l.supplier} label={`${l.supplier} · ${l.invoice}`}>{money(l.cents)}</Row>)}
            <Row label="Mensa fee">{money(p.fee)}</Row>
            {p.planFee > 0 && <Row label="Business plan, this 30 days">{money(p.planFee)}</Row>}
            <Row label={<b>Leaves the desk</b>}><b>{money(total(p))}</b></Row>
          </div>
          {p.status !== "paid" && (
            <>
              <Dots signed={p.signed.length} needed={desk.threshold} />
              <Approve names={desk.approvers} signed={p.signed} onSign={(who) => sign(p, who)} />
              {p.status === "ready" && <button className="btn btn-aqua" style={{ justifySelf: "start" }} onClick={() => send(p)}>Send payment <Arrow /></button>}
            </>
          )}
          {p.status === "paid" && (
            <button className="btn btn-sm" style={{ justifySelf: "start" }} onClick={() => setTab("check")}>See the proof <Arrow /></button>
          )}
        </div>
      ))}
    </>
  );
}

function ReceiveTab({ desk, update, event, later, tried }: Ctx) {
  const [who, setWho] = useState("Ada's Bakery");
  const [amount, setAmount] = useState("25");
  const [via, setVia] = useState<Order["via"]>("address");
  const [key, setKey] = useState(false);

  const receive = (o: Order, cents: number) => {
    const got = o.got + cents;
    const set = (patch: Partial<Order>) => update((d) => ({ orders: d.orders.map((x) => (x.id === o.id ? { ...x, ...patch } : x)) }));
    set({ got, status: "collecting" });
    later(1800, () => {
      update((d) => ({ balance: d.balance + cents - rate(cents, 50) }));
      const paid = got >= o.cents;
      set({ status: paid ? "paid" : "short" });
      if (paid && o.via === "address") tried("collected");
      event(paid ? `${o.who} paid ${money(o.cents)}` : `${o.who} sent only ${money(got)} of ${money(o.cents)}`, paid ? "order.paid" : "deposit.received");
    });
  };
  const how = { link: "Payment link", button: "Button on your website", address: "Send from any wallet" };

  return (
    <>
      <Head title="Get paid.">Ask a customer for money. Mensa takes 0.5% of what arrives and puts the rest in your desk.</Head>
      <div className="card form" style={{ display: "grid", gap: 14, maxWidth: 560 }}>
        <div className="row2">
          <Field label="Customer"><input className="input" value={who} onChange={(e) => setWho(e.target.value)} /></Field>
          <Field label="Amount (USDCx)"><input className="input" type="number" min="1" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        </div>
        <Field label="How will they pay?">
          <select className="select" value={via} onChange={(e) => setVia(e.target.value as Order["via"])}>
            <option value="address">Send money to an address for this order</option>
            <option value="link">Payment link, paid from their connected wallet</option>
            <option value="button">Pay button on your website</option>
          </select>
        </Field>
        <button className="btn btn-aqua" disabled={desk.closed || !(toCents(amount) >= 100) || !who.trim()} onClick={() => update((d) => ({ orders: [{ id: `ORDER-${1001 + d.orders.length}`, who: who.trim(), cents: toCents(amount), via, got: 0, status: "waiting" }, ...d.orders] }))}>
          Create the order <Arrow />
        </button>
      </div>

      {desk.orders.map((o) => (
        <div className="card" key={o.id} style={{ display: "grid", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <b>{o.id} · {o.who} · {money(o.cents)}</b>
            <span className="help">{how[o.via]} · {o.status === "paid" ? "✓ Paid" : o.status === "collecting" ? "Money arrived, collecting…" : o.status === "short" ? "Not enough yet" : "Waiting"}</span>
          </div>
          {o.status !== "paid" && (
            <div style={{ background: "var(--cloud)", borderRadius: 12, padding: 14, display: "grid", gap: 10 }}>
              <span className="help">What your customer sees</span>
              {o.via === "address" ? (
                <>
                  <span>Send <b>{money(o.cents - o.got)}</b> to this address. It is for this order only.</span>
                  <span className="mono">demo-address-for-{o.id.toLowerCase()}-do-not-send</span>
                </>
              ) : o.via === "link" ? (
                <span className="mono">your-mensa-site/#/pay/demo-{o.id.toLowerCase()}</span>
              ) : (
                <span>Your shop's page, with a <b>Pay with Mensa</b> button that opens the checkout.</span>
              )}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className="btn btn-sm btn-graphite" disabled={o.status === "collecting"} onClick={() => receive(o, o.cents - o.got)}>
                  {o.via === "address" ? "Pretend the customer sends it" : "Pretend the customer pays"}
                </button>
                {o.via === "address" && o.got === 0 && (
                  <button className="btn btn-sm btn-cloud" disabled={o.status === "collecting"} onClick={() => receive(o, Math.floor(o.cents / 2))}>Pretend they send only half</button>
                )}
              </div>
            </div>
          )}
          {o.status === "short" && <Notice kind="warn" title="Money arriving is not the same as paid">The order stays open until the full price has reached your desk.</Notice>}
        </div>
      ))}

      <div className="card" style={{ display: "grid", gap: 10 }}>
        <h2 className="section-title">For your own server</h2>
        <p className="subtle">A secret key lets your shop create order addresses. It cannot move or take money.</p>
        {key ? <span className="mono">demo_key_not_real_1234</span> : <button className="btn btn-sm btn-cloud" style={{ justifySelf: "start" }} onClick={() => setKey(true)}>Make a secret key</button>}
      </div>
      <Activity desk={desk} />
    </>
  );
}

function SuppliersTab({ desk, change }: Ctx) {
  const [name, setName] = useState("");
  return (
    <>
      <Head title="Who the desk may pay.">Money can only go to names on this list. Only the administrator can change it.</Head>
      <div className="card">
        {desk.suppliers.map((s) => (
          <Row key={s} label={s}>
            <button className="btn btn-sm btn-cloud" onClick={() => change(`remove ${s}`, (d) => ({ suppliers: d.suppliers.filter((x) => x !== s) }))}>Remove</button>
          </Row>
        ))}
        {desk.suppliers.length === 0 && <p className="subtle">Nobody is on the list, so every payment is refused.</p>}
      </div>
      <div className="card form" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <input className="input" aria-label="Supplier name" placeholder="New supplier's name" value={name} onChange={(e) => setName(e.target.value)} style={{ maxWidth: 320 }} />
        <button className="btn btn-aqua" disabled={!name.trim() || desk.suppliers.includes(name.trim())} onClick={() => {
          const n = name.trim();
          change(`add ${n}`, (d) => ({ suppliers: [...d.suppliers, n] }));
          setName("");
        }}>Add supplier</button>
      </div>
    </>
  );
}

function TeamTab({ desk, change }: Ctx) {
  const [name, setName] = useState("");
  return (
    <>
      <Head title="Who approves payments.">The administrator changes the team and the rules. Approvers sign payments.</Head>
      <div className="card">
        {desk.approvers.map((a) => (
          <Row key={a} label={a}>
            <button className="btn btn-sm btn-cloud" disabled={desk.approvers.length <= desk.threshold} onClick={() => change(`remove ${a} from the approvers`, (d) => ({ approvers: d.approvers.filter((x) => x !== a) }))}>Remove</button>
          </Row>
        ))}
        <Row label="Approvals needed">
          <select className="select" aria-label="Approvals needed" value={desk.threshold} onChange={(e) => {
            const n = Number(e.target.value);
            change(`require ${n} approvals`, () => ({ threshold: n }));
          }}>
            {desk.approvers.map((_, i) => <option key={i} value={i + 1}>{i + 1} of {desk.approvers.length}</option>)}
          </select>
        </Row>
      </div>
      <div className="card form" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <input className="input" aria-label="Approver name" placeholder="New approver's name" value={name} onChange={(e) => setName(e.target.value)} style={{ maxWidth: 320 }} />
        <button className="btn btn-aqua" disabled={!name.trim() || desk.approvers.includes(name.trim())} onClick={() => {
          const n = name.trim();
          change(`add ${n} as an approver`, (d) => ({ approvers: [...d.approvers, n] }));
          setName("");
        }}>Add approver</button>
      </div>
      <div className="card" style={{ display: "grid", gap: 10 }}>
        <h2 className="section-title">Share the administrator role</h2>
        <p className="subtle">{desk.shared ? "Every rule change now needs the approvers to agree." : "So that no single person can change the rules."}</p>
        <button className="btn btn-sm btn-cloud" style={{ justifySelf: "start" }} disabled={desk.shared} onClick={() => change("share the administrator role", () => ({ shared: true }))}>{desk.shared ? "✓ Shared" : "Share it"}</button>
      </div>
    </>
  );
}

function SettingsTab({ desk, change, update }: Ctx) {
  const [limit, setLimit] = useState(String(desk.limit / 100));
  return (
    <>
      <Head title="Limits and the emergency pause.">{desk.business ? "Business plan: 0.1% of payments plus 149 USDCx every 30 days." : "Starter plan: 0.5% of each payment."}</Head>
      <div className="card">
        <Row label="Daily spending limit (USDCx)">
          <input className="input" type="number" min="1" aria-label="Daily spending limit" value={limit} onChange={(e) => setLimit(e.target.value)} style={{ width: 140 }} />
          <button className="btn btn-sm" disabled={!(toCents(limit) > 0)} onClick={() => change(`set the daily limit to ${money(toCents(limit))}`, () => ({ limit: toCents(limit) }))}>Save</button>
        </Row>
        <Row label={desk.paused ? "Payments are paused" : "Emergency pause"}>
          <button className="btn btn-sm btn-graphite" onClick={() => change(desk.paused ? "resume payments" : "pause all payments", () => ({ paused: !desk.paused }))}>{desk.paused ? "Resume payments" : "Pause all payments"}</button>
        </Row>
        <Row label="Start a new day (the real limit resets by itself)">
          <button className="btn btn-sm btn-cloud" onClick={() => update(() => ({ spent: 0 }))}>Reset today's spending</button>
        </Row>
        <Row label="Withdraw everything and close the desk">
          <button className="btn btn-sm btn-cloud" disabled={desk.closed} onClick={() => change("withdraw everything and close the desk", () => ({ closed: true, balance: 0 }))}>Close desk</button>
        </Row>
      </div>
    </>
  );
}

function CheckTab({ desk, tried }: Ctx) {
  const paid = desk.payments.filter((p) => p.status === "paid");
  const [shown, setShown] = useState<string>();
  const p = paid.find((x) => x.id === shown);
  return (
    <>
      <Head title="Check a payment.">The real page reads the payment from the blockchain, so an auditor does not have to trust Mensa's records.</Head>
      {paid.length === 0 && <Notice kind="info" title="Nothing paid yet">Pay a supplier first, then come back.</Notice>}
      {paid.length > 0 && (
        <div className="card">
          {paid.map((x) => (
            <Row key={x.id} label={<span className="mono">{x.ref}</span>}>
              <button className="btn btn-sm" onClick={() => (setShown(x.id), tried("checked"))}>Check it <Arrow /></button>
            </Row>
          ))}
        </div>
      )}
      {p && (
        <div className="card">
          <h2 className="section-title">✓ Verified (simulated)</h2>
          {p.lines.map((l) => <Row key={l.invoice + l.supplier} label={`${l.supplier} · ${l.invoice}`}>{money(l.cents)}</Row>)}
          <Row label="Mensa fee">{money(p.fee + p.planFee)}</Row>
          <Row label="Approved by">{p.signed.join(", ")}</Row>
          {p.hash && <Row label="Invoice fingerprint"><span className="mono" style={{ wordBreak: "break-all" }}>{p.hash}</span></Row>}
        </div>
      )}
      <p className="help">To see a real one, <Link to="/verify?tx=985fa9b410118737e1e6a3ca8225b83d5baae5fed40e463befa3cb665e2d1173">check a real test-network payment</Link>.</p>
    </>
  );
}
