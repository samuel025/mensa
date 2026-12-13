import { useEffect, useMemo, useRef, useState } from "react";

import { hashFile, lookupReceipt } from "@mensa/audit";
import { BATCH_LINE_LOVELACE, MAX_BATCH_LINES, parseBatch, totalOf } from "@mensa/batch";

import { Notice } from "../components/bits";
import { CurrencySelect } from "../components/CurrencySelect";
import { ada, DeskAda } from "../components/DeskAda";
import { Arrow, Reveal } from "../components/ui";
import { api } from "../lib/api";
import { currencyOf, money } from "../lib/currency";
import { deployment } from "../lib/deployment";
import { DESK_ADA_KEPT } from "../lib/depositFlow";
import { useDirectory } from "../lib/directory";
import { short, units } from "../lib/format";
import { loadLiveDeskCached } from "../lib/liveDesk";
import { providerReady, receiptSource } from "../lib/provider";
import { go, Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";
import { Local } from "../components/Local";

/** What travels with the fee's output. */
const FEE_OUTPUT_LOVELACE = 2_000_000n;

export function NewBatchPage({ query, wallet }: { query: URLSearchParams; wallet: Wallet | null }) {
  const { nameOf } = useDirectory();
  const desks = useAsync(() => api.desks(), []);
  const deskId = query.get("desk") ?? localStorage.getItem("mensa.desk") ?? desks.value?.[0]?.id ?? "";
  // The desk on the network: its list in force, its limits and what it holds.
  const live = useAsync(() => loadLiveDeskCached(), [], () => 15_000);
  const suppliers = live.value?.record.desk.config.suppliers ?? deployment?.desk.config.suppliers ?? [];

  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; hash: string; text: string } | null>(null);
  const [number, setNumber] = useState("");
  const [unit, setUnit] = useState("");
  const [due, setDue] = useState(() => new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Has this exact file already been paid? Read from the chain, not from our records.
  const [paid, setPaid] = useState<{ txHash: string } | null>(null);
  const [override, setOverride] = useState(false);

  useEffect(() => {
    setPaid(null);
    setOverride(false);
    if (!file || !deployment || !providerReady) return;
    let on = true;
    lookupReceipt({ source: receiptSource(), fileHash: file.hash, walletAddress: deployment.wallet.address })
      .then((r) => on && setPaid(r.receipt ? { txHash: r.receipt.txHash } : null))
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [file?.hash]); // eslint-disable-line react-hooks/exhaustive-deps

  async function take(f: File | undefined) {
    if (!f) return;
    setErr(null);
    if (f.size > 64 * 1024) return setErr("That file is too large for a list of payments.");
    const bytes = await f.arrayBuffer();
    setFile({ name: f.name, hash: await hashFile(bytes), text: new TextDecoder().decode(bytes) });
    if (!number) setNumber(f.name.replace(/\.[^.]+$/, "").slice(0, 40));
  }

  const parsed = useMemo(
    () => (file ? parseBatch(file.text, suppliers.map((address) => ({ address, name: nameOf(address) }))) : null),
    [file, suppliers, nameOf],
  );
  const lines = parsed && parsed.problems.length === 0 ? parsed.lines : null;
  const total = lines ? totalOf(lines) : 0n;
  const monthlyDue = live.value?.status.monthlyDue ?? 0n;
  const fee = deployment ? (total * BigInt(deployment.desk.config.feeBps)) / 10_000n + monthlyDue : 0n;

  // What the desk can cover. The network refuses anything beyond this anyway; this says so before approvers are asked.
  const status = live.value?.status;
  const cap = status?.currencies.find((c) => c.unit === currencyOf(unit).unit);
  const adaOut = lines ? BATCH_LINE_LOVELACE * BigInt(lines.length) + FEE_OUTPUT_LOVELACE : 0n;
  const blockers: string[] = [];
  if (lines && cap && status) {
    if (total + fee > cap.balance) blockers.push(`The desk holds ${money(cap.balance, unit)}, and this needs ${money(total + fee, unit)}.`);
    if (total + fee > cap.limit - cap.used) blockers.push(`Only ${money(cap.limit - cap.used, unit)} of today's limit is left, and this needs ${money(total + fee, unit)}.`);
    if (adaOut > status.ada.limit - status.ada.used) blockers.push(`This sends ${ada(adaOut)} along with the money, and only ${ada(status.ada.limit - status.ada.used)} of the desk's daily ADA limit is left. Use a shorter file.`);
  }
  const needAda = adaOut + DESK_ADA_KEPT;
  const lowAda = Boolean(lines && status && status.ada.held < needAda);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !lines) return;
    setBusy(true);
    setErr(null);
    try {
      const inv = await api.createInvoice({
        deskId,
        invoiceNumber: number.trim(),
        fileHash: file.hash,
        supplierAddress: lines[0].supplierAddress,
        amount: total.toString(),
        lines,
        unit,
        dueDate: due,
      });
      go(`/desk/invoice/${inv.id}`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not save the batch.");
    } finally {
      setBusy(false);
    }
  }

  const example = `supplier,amount,reference\n${suppliers.slice(0, 2).map((a, i) => `"${nameOf(a).replaceAll('"', '""')}",${i ? "80" : "125.50"},INV-10${i + 1}`).join("\n")}\n`;

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 780 }}>
        <Reveal>
          <div className="app-head">
            <div>
              <div className="eyebrow" style={{ marginBottom: 12 }}>
                <Link to="/desk/payments">Payments</Link> / Batch
              </div>
              <h1>Pay several at once</h1>
              <p className="subtle" style={{ marginTop: 12 }}>
                Upload a CSV file with up to {MAX_BATCH_LINES} payments. Your approvers approve them together, once, and they are paid in one transaction: all of them or none.
              </p>
            </div>
          </div>
        </Reveal>
        <form className="card form" onSubmit={submit} style={{ gap: 22 }}>
          <div className="field">
            <label>The file</label>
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
              <input ref={input} type="file" accept=".csv,text/csv" hidden onChange={(e) => (void take(e.target.files?.[0]), (e.target.value = ""))} />
              <strong style={{ fontWeight: 600 }}>{file ? `✓ ${file.name}` : "Drop the CSV file here, or click to choose it"}</strong>
              <span className="slate">Three columns: supplier, amount, reference. A supplier is named as on your Suppliers page, or by address.</span>
            </div>
            <span className="help">
              <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(example)}`} download="mensa-batch-example.csv">
                Download an example file
              </a>
            </span>
          </div>

          {parsed && parsed.problems.length > 0 && (
            <Notice kind="bad" title="This file cannot be paid yet">
              {parsed.problems.slice(0, 8).map((p) => (
                <div key={p}>{p}</div>
              ))}
              {parsed.problems.length > 8 && <div>…and {parsed.problems.length - 8} more.</div>}
            </Notice>
          )}

          {lines && (
            <div style={{ overflowX: "auto" }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Supplier</th>
                    <th>Reference</th>
                    <th style={{ textAlign: "right" }}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={i}>
                      <td>
                        {nameOf(l.supplierAddress)}
                        <span className="mono help" style={{ display: "block" }}>{short(l.supplierAddress, 14, 6)}</span>
                      </td>
                      <td>{l.reference || "—"}</td>
                      <td style={{ textAlign: "right", fontWeight: 600 }}>{units(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="help" style={{ marginTop: 10 }}>
                {lines.length} payment{lines.length > 1 ? "s" : ""}, {money(total, unit)} in all. Mensa adds a fee of {money(fee, unit)}, so {money(total + fee, unit)} leaves the desk.
                {monthlyDue > 0n && ` The fee includes this month's charge of ${money(monthlyDue, unit)}.`}
                <Local amount={total + fee} unit={unit} prefix="That is about " />
              </p>
            </div>
          )}

          <div className="row2">
            <div className="field">
              <label htmlFor="num">Batch name or number</label>
              <input id="num" className="input" value={number} onChange={(e) => setNumber(e.target.value)} required maxLength={64} placeholder="DECEMBER-SUPPLIERS" />
            </div>
            <div className="field">
              <label htmlFor="due">Due date</label>
              <input id="due" className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} required />
            </div>
          </div>
          <div className="field">
            <label>Currency of the amounts</label>
            <div>
              <CurrencySelect unit={unit} onChange={setUnit} />
            </div>
          </div>

          {blockers.map((b) => (
            <Notice key={b} kind="bad">{b}</Notice>
          ))}
          {lowAda && live.value && (
            <Notice kind="warn" title="The desk needs more ADA first">
              This batch needs about {ada(needAda)} in the desk, to travel with the {lines!.length} payments.
              <div style={{ marginTop: 8 }}>
                <DeskAda live={live.value} wallet={wallet} need={needAda} onDone={() => void live.reload()} />
              </div>
            </Notice>
          )}
          {paid && (
            <Notice kind="warn" title="This file looks already paid">
              The network shows a payment from your desk for this exact file. Paying it again would send the money twice. <Link to={`/verify?tx=${paid.txHash}`}>See that payment</Link>
              <label style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center" }}>
                <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Pay it again anyway
              </label>
            </Notice>
          )}
          {err && <Notice kind="bad">{err}</Notice>}
          <div>
            <button className="btn btn-aqua btn-lg" disabled={busy || !lines || !deskId || blockers.length > 0 || lowAda || (paid !== null && !override)} aria-busy={Boolean(busy)}>
              {busy ? "Saving…" : "Continue"} <Arrow />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
