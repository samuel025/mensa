import { useState } from "react";

import { Loading, Notice } from "../components/bits";
import { Arrow } from "../components/ui";
import { WebhookCard } from "../components/Webhook";
import { api, type AccountView } from "../lib/api";
import { API_URL } from "../lib/apiBase";
import { friendlyError } from "../lib/applyChange";
import { money } from "../lib/currency";
import { collectAccount, depositError } from "../lib/depositFlow";
import { loadDeposits, settled } from "../lib/deposits";
import { parseUnits, short } from "../lib/format";
import { builderProvider } from "../lib/provider";
import { Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";

// Virtual accounts: an address for each order. A buyer only sends money to it, from
// any wallet; the contract at that address lets the money move into this desk and
// nowhere else. What arrived and what was collected are read from the chain.

/** What is waiting at each address, in the desk's currency. */
async function waitingAt(accounts: AccountView[]): Promise<Map<string, bigint>> {
  const provider = await builderProvider();
  const { config } = await import("../config");
  const out = new Map<string, bigint>();
  for (const a of accounts.slice(0, 20)) {
    const utxos = await provider.fetchAddressUTxOs(a.address);
    out.set(a.address, utxos.flatMap((u) => u.output.amount).filter((x) => x.unit === config.assetUnit).reduce((n, x) => n + BigInt(x.quantity), 0n));
  }
  return out;
}

export function AccountsPage({ wallet }: { wallet: Wallet | null }) {
  const accounts = useAsync(() => api.accounts(), []);
  const relayer = useAsync(() => api.relayer().catch(() => ({ address: null })), []);
  const list = accounts.value ?? [];
  const waiting = useAsync(() => waitingAt(list), [list.map((a) => a.address).join()], () => 15000);
  const deposits = useAsync(() => loadDeposits(), [], () => 20000);

  const [order, setOrder] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(text);
    setTimeout(() => setCopied(null), 1500);
  }

  async function create() {
    const units = parseUnits(amount);
    setErr(null);
    if (!units || units <= 0n) return setErr("Enter an amount such as 25.00.");
    setBusy("create");
    try {
      await api.createAccount({ order: order.trim(), amount: units.toString() });
      setOrder("");
      setAmount("");
      accounts.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not create the account.");
    } finally {
      setBusy(null);
    }
  }

  async function collect(a: AccountView) {
    if (!wallet) return setErr("Connect your wallet first: it pays the network fee for collecting.");
    setErr(null);
    setDone(null);
    setBusy(a.order);
    try {
      const hash = await collectAccount({ wallet, order: a.order });
      setDone(hash);
    } catch (e) {
      setErr(depositError(e, friendlyError));
    } finally {
      setBusy(null);
    }
  }

  async function newKey() {
    setErr(null);
    try {
      setKey((await api.accountKey()).key);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not make a key.");
    }
  }

  const example = `curl -X POST ${API_URL}/api/accounts \\
  -H "Authorization: Bearer ${key ?? "<your secret key>"}" \\
  -H "Content-Type: application/json" \\
  -d '{"order":"ORDER-1042","amount":"25000000"}'`;

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 880, display: "grid", gap: 24, gridTemplateColumns: "minmax(0, 1fr)" }}>
        <div>
          <div className="eyebrow" style={{ marginBottom: 12 }}>Virtual accounts</div>
          <h1>An address for every order.</h1>
          <p className="subtle" style={{ marginTop: 12, maxWidth: 620 }}>
            Your buyer just sends the money, with no wallet to connect. It can only move from that address into this desk, less Mensa's 0.5%. No key can take it anywhere else.{" "}
            <Link to="/desk/receive">Back to Get paid</Link>.
          </p>
          {relayer.value?.address && <p className="help" style={{ marginTop: 8 }}>Mensa collects for you: money of 1.00 or more moves into the desk by itself, usually within a minute or two.</p>}
        </div>

        {err && <Notice kind="bad">{err}</Notice>}
        {done && (
          <Notice kind="good" title="Sent to the desk">
            It appears here once the network includes it, usually under a minute. <Link to={`/verify?tx=${done}&d=${list[0]?.wallet ?? ""}`}>Check it</Link>.
          </Notice>
        )}

        <div className="card" style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "end" }}>
          <label style={{ flex: "1 1 200px" }}>
            <span className="help">Order id</span>
            <input className="input" value={order} maxLength={60} onChange={(e) => setOrder(e.target.value)} placeholder="ORDER-1042" />
          </label>
          <label style={{ flex: "1 1 140px" }}>
            <span className="help">Amount (USDCx)</span>
            <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="25.00" />
          </label>
          <button className="btn btn-aqua" disabled={busy !== null || !order.trim() || !amount} onClick={() => void create()}>
            {busy === "create" ? "Creating…" : "Create account"} <Arrow />
          </button>
        </div>

        <div className="card" style={{ display: "grid", gap: 4 }}>
          {accounts.loading && <Loading />}
          {!accounts.loading && list.length === 0 && <p className="subtle">No accounts yet.</p>}
          {list.map((a) => {
            const here = waiting.value?.get(a.address) ?? 0n;
            const got = settled(a.order, BigInt(a.amount), deposits.value ?? []);
            // No price: a checkout page asked for this address, and the shop knows what the order costs.
            const priced = a.amount !== "0";
            const status = here > 0n ? `${money(here)}${priced ? ` of ${money(BigInt(a.amount))}` : ""} arrived, not yet collected` : !priced ? (got.received > 0n ? `${money(got.received)} in the desk` : "Waiting for the buyer") : got.paid ? "Paid and in the desk" : got.received > 0n ? `${money(got.received)} in the desk so far` : "Waiting for the buyer";
            return (
              <div key={a.order} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", padding: "12px 0", borderBottom: "1px solid var(--line, #eee)" }}>
                <span style={{ minWidth: 0 }}>
                  <b>{a.order}</b> · {a.amount === "0" ? "from checkout" : money(BigInt(a.amount))}
                  <span className="help mono" style={{ display: "block" }}>{short(a.address, 16, 8)}</span>
                  <span className="help" style={{ display: "block" }}>{status}</span>
                </span>
                <span style={{ display: "flex", gap: 8 }}>
                  <button className="btn btn-cloud btn-sm" onClick={() => void copy(a.address)}>{copied === a.address ? "Copied" : "Copy address"}</button>
                  {here > 0n && (
                    <button className="btn btn-graphite btn-sm" disabled={busy !== null} onClick={() => void collect(a)}>
                      {busy === a.order ? "Collecting…" : "Collect into desk"}
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>

        <div className="card" style={{ display: "grid", gap: 12, gridTemplateColumns: "minmax(0, 1fr)" }}>
          <h2 className="section-title">For your own server</h2>
          <p className="help">A secret key lets your shop create accounts. It cannot move or take money. Only the desk's administrator can make one, and a new key retires the old.</p>
          {key && (
            <Notice kind="warn" title="Copy this now: it is not shown again">
              <span className="mono" style={{ wordBreak: "break-all" }}>{key}</span>{" "}
              <button className="btn btn-cloud btn-sm" onClick={() => void copy(key)}>{copied === key ? "Copied" : "Copy"}</button>
            </Notice>
          )}
          <div>
            <button className="btn btn-cloud" onClick={() => void newKey()}>Make a secret key</button>
          </div>
          <pre style={{ margin: 0, padding: 16, borderRadius: 12, background: "var(--ink)", color: "#fff", overflowX: "auto", fontSize: 13 }}>{example}</pre>
          <p className="help">The amount is in millionths: 25000000 is 25.00.</p>
        </div>

        <WebhookCard />
      </div>
    </div>
  );
}
