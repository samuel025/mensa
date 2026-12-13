import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { hashFile } from "@mensa/audit";
import type { VerifyResult } from "@mensa/verify";

import { Loading, Notice } from "../components/bits";
import { Person } from "../components/people";
import { Arrow, Reveal } from "../components/ui";
import { config } from "../config";
import { deployment } from "../lib/deployment";
import { short, units, when } from "../lib/format";
import { providerKind } from "../lib/provider";
import { Link } from "../lib/router";

// Check a payment from its transaction id, from the chain alone. The page asks
// the chain index for the transaction and for the wallet output it spent, and
// works out the answer itself; Mensa's backend only forwards the read requests.

export function ProofTabs({ on }: { on: "verify" | "audit" }) {
  return (
    <div className="seg" role="tablist" aria-label="How to find a payment">
      <Link to="/verify" aria-current={on === "verify" ? "page" : undefined}>
        By payment reference
      </Link>
      <Link to="/audit" aria-current={on === "audit" ? "page" : undefined}>
        By invoice file
      </Link>
    </div>
  );
}

const MARK = { pass: "✓", fail: "!", info: "i" } as const;

export function VerifyPage({ query }: { query: URLSearchParams }) {
  const input = useRef<HTMLInputElement>(null);
  const [tx, setTx] = useState(query.get("tx")?.trim().toLowerCase() ?? "");
  const [file, setFile] = useState<{ name: string; hash: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [over, setOver] = useState(false);
  const [makeReceipt, setMakeReceipt] = useState<((r: VerifyResult) => string) | null>(null);

  const valid = /^[0-9a-f]{64}$/.test(tx);
  const supported = providerKind === "koios";

  async function run(hash = tx) {
    if (!deployment) return;
    setBusy(true);
    setErr(null);
    setResult(null);
    try {
      const { contextFromRecord, verifyPayment, receiptFile } = await import("@mensa/verify");
      const ctx = contextFromRecord(deployment);
      setMakeReceipt(() => (r: VerifyResult) => JSON.stringify(receiptFile(r, ctx), null, 2));
      setResult(
        await verifyPayment(hash, ctx, {
          baseUrl: `${config.apiUrl}/api/chain`,
          expectInvoiceHash: file?.hash,
        }),
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The check could not be completed.");
    } finally {
      setBusy(false);
    }
  }

  const auto = useRef(false);
  useEffect(() => {
    if (!auto.current && query.get("tx") && valid && deployment && supported) {
      auto.current = true;
      void run();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function take(f: File | undefined) {
    if (!f) return;
    setFile({ name: f.name, hash: await hashFile(await f.arrayBuffer()) });
    setResult(null);
  }

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 820 }}>
        <Reveal>
          <div className="app-head">
            <div>
              <div className="eyebrow" style={{ marginBottom: 12 }}>
                Proof of payment
              </div>
              <h1>Check a payment.</h1>
              <p className="subtle" style={{ marginTop: 12, maxWidth: 580 }}>
                Paste the payment reference (the transaction id). Mensa reads it straight from the Cardano network and checks it against the desk's rules, without trusting anything we have stored.
              </p>
            </div>
          </div>
          <div style={{ marginBottom: 20 }}>
            <ProofTabs on="verify" />
          </div>
        </Reveal>

        {!deployment && <Notice kind="warn" title="No desk is set up in this app">There is no desk to check payments against.</Notice>}
        {!supported && (
          <Notice kind="warn" title="This check needs the default network connection">
            It reads through the Mensa backend's connection to Koios. Switch the app back to the default provider to use it, or run <span className="mono">npm run verify</span> from the repository.
          </Notice>
        )}

        <div className="card" style={{ display: "grid", gap: 18, marginTop: 16 }}>
          <div className="field">
            <label htmlFor="tx">Payment reference</label>
            <input
              id="tx"
              className="input mono"
              value={tx}
              onChange={(e) => (setTx(e.target.value.trim().toLowerCase()), setResult(null))}
              placeholder="64 characters, for example 7cebc842…"
              spellCheck={false}
            />
            {tx && !valid && <span className="help" style={{ color: "#b3262b" }}>A payment reference is 64 letters and digits (0-9, a-f).</span>}
          </div>
          <details className="more" open={Boolean(file) || undefined}>
            <summary>Also check it is the payment for a particular invoice file</summary>
            <div>
              <div
                className={`drop ${over ? "over" : ""}`}
                role="button"
                tabIndex={0}
                onClick={() => input.current?.click()}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
                onDragOver={(e) => (e.preventDefault(), setOver(true))}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => (e.preventDefault(), setOver(false), void take(e.dataTransfer.files[0]))}
              >
                <input ref={input} type="file" hidden onChange={(e) => void take(e.target.files?.[0])} />
                <strong style={{ fontWeight: 600 }}>{file ? `✓ ${file.name}` : "Drop the invoice here, or click to choose it"}</strong>
                <span className="slate">It stays on your computer. Only its fingerprint is compared.</span>
              </div>
            </div>
          </details>
          <div>
            <button className="btn btn-aqua btn-lg" disabled={!valid || busy || !deployment || !supported} onClick={() => void run()} aria-busy={Boolean(busy)}>
              {busy ? "Checking…" : "Check this payment"} <Arrow />
            </button>
          </div>
        </div>

        <div style={{ marginTop: 24 }} aria-live="polite">
          {busy && <Loading label="Reading the payment from the network" />}
          {err && <Notice kind="bad" title="Could not complete the check">{err}</Notice>}
          {result && <Outcome r={result} makeReceipt={makeReceipt} />}
        </div>

        <p className="help" style={{ marginTop: 28, lineHeight: 1.6 }}>
          A verified payment means the desk's wallet paid in a transaction that carried all of its own rules, with the signatures and the fee the desk requires. It does not mean the goods were delivered or that the invoice was honest. To check without this page, run{" "}
          <span className="mono">npm run verify -- {valid ? tx.slice(0, 12) + "…" : "&lt;payment reference&gt;"}</span> from the repository.
        </p>
      </div>
    </div>
  );
}

function Outcome({ r, makeReceipt }: { r: VerifyResult; makeReceipt: ((r: VerifyResult) => string) | null }) {
  const ok = r.verdict === "verified";
  const p = r.payment;
  return (
    <motion.div className="card" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} style={{ display: "grid", gap: 22 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <motion.span
          className="verdict-mark"
          data-ok={ok}
          initial={{ scale: 0, rotate: -16 }}
          animate={{ scale: 1, rotate: 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 16, delay: 0.1 }}
        >
          {ok ? "✓" : "!"}
        </motion.span>
        <div>
          <div className="section-title" style={{ fontSize: 28, margin: 0 }}>
            {ok ? (r.kind === "deposit" ? "Verified deposit" : "Verified") : r.verdict === "not_found" ? "Not found" : "Does not check out"}
          </div>
          <div className="subtle">
            {ok
              ? r.kind === "deposit"
                ? "Money was paid into the desk, and nothing else about the desk changed."
                : "This payment followed every rule of the desk."
              : r.verdict === "not_found"
                ? "The network has no transaction with this reference."
                : "At least one check below failed, so do not rely on this payment."}
          </div>
        </div>
      </div>

      {r.deposit && (
        <div className="sumrows">
          <div>
            <span>Paid into the desk</span>
            <span>{units(r.deposit.amount)} {r.symbol}</span>
          </div>
          <div>
            <span>For request</span>
            <span>{r.deposit.reference ?? r.deposit.requestId.slice(0, 8)}</span>
          </div>
          {r.at && (
            <div>
              <span>When</span>
              <span>{when(r.at * 1000)}</span>
            </div>
          )}
        </div>
      )}

      {p && (
        <div className="sumrows">
          {p.payees.length > 1 ? (
            p.payees.map((x, i) => (
              <div key={i}>
                <Person id={x.address} size={32} />
                <span>{units(x.amount)} {r.symbol}</span>
              </div>
            ))
          ) : (
            <div>
              <span>Paid to</span>
              <Person id={p.supplier} size={32} />
            </div>
          )}
          <div>
            <span>{p.payees.length > 1 ? "Suppliers received" : "Supplier received"}</span>
            <span>{units(p.amount)} {r.symbol}</span>
          </div>
          <div>
            <span>Mensa fee</span>
            <span>{units(p.fee)} {r.symbol}</span>
          </div>
          <div className="total">
            <span>Left the desk</span>
            <span>{units(p.total)} {r.symbol}</span>
          </div>
          {r.at && (
            <div>
              <span>When</span>
              <span>{when(r.at * 1000)}</span>
            </div>
          )}
        </div>
      )}

      <ul className="checks">
        {r.checks.map((c, i) => (
          <motion.li key={c.id} className={c.state === "fail" ? "bad" : c.state === "info" ? "wait" : ""} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.15 + i * 0.05 }}>
            <span className="mark">{MARK[c.state]}</span>
            <span>
              {c.label}
              {c.detail && <span className="help" style={{ display: "block" }}>{c.detail}</span>}
            </span>
          </motion.li>
        ))}
      </ul>

      {r.verdict !== "not_found" && makeReceipt && (
        <div className="no-print" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <button
            className="btn btn-lg"
            onClick={() => {
              const url = URL.createObjectURL(new Blob([makeReceipt(r)], { type: "application/json" }));
              const a = document.createElement("a");
              a.href = url;
              a.download = `mensa-receipt-${r.txHash.slice(0, 12)}.json`;
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            Download receipt
          </button>
          <button className="btn btn-lg" onClick={() => window.print()}>Print or save as PDF</button>
          <span className="help" style={{ alignSelf: "center" }}>A record to hand to an auditor. They can repeat the check without Mensa.</span>
        </div>
      )}

      <details className="more">
        <summary>Technical details</summary>
        <div style={{ display: "grid", gap: 6 }}>
          <span className="help">
            Transaction <span className="mono" style={{ wordBreak: "break-all" }}>{r.txHash}</span>
          </span>
          {r.block && <span className="help">Block {r.block}</span>}
          <span className="help">
            Approver keys that signed: {r.approvedBy.length ? r.approvedBy.map((k) => short(k, 8, 6)).join(", ") : "none"}
          </span>
        </div>
      </details>
    </motion.div>
  );
}
