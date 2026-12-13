import { useEffect, useRef, useState } from "react";

import { hashFile, lookupReceipt } from "@mensa/audit";

import { Notice } from "../components/bits";
import { Arrow, Reveal } from "../components/ui";
import { api } from "../lib/api";
import { money } from "../lib/currency";
import { deployment } from "../lib/deployment";
import { useDirectory } from "../lib/directory";
import { parseUnits } from "../lib/format";
import { loadLiveDeskCached } from "../lib/liveDesk";
import { receiptSource, providerReady } from "../lib/provider";
import { go, Link } from "../lib/router";
import { CurrencySelect } from "../components/CurrencySelect";
import { Local } from "../components/Local";

export function NewInvoicePage({ query }: { query: URLSearchParams }) {
  const { nameOf } = useDirectory();
  const [firstDesk, setFirstDesk] = useState("");
  const deskId = query.get("desk") ?? localStorage.getItem("mensa.desk") ?? firstDesk;
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; hash: string } | null>(null);
  const [number, setNumber] = useState("");
  const [supplier, setSupplier] = useState("");
  const [suppliers, setSuppliers] = useState<string[]>(deployment?.desk.config.suppliers ?? []);
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState("");
  const [due, setDue] = useState(() => new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  useEffect(() => {
    api.desks().then((d) => d[0] && setFirstDesk(d[0].id)).catch(() => undefined);
  }, []);
  // The list in force may differ from the one first deployed.
  useEffect(() => {
    loadLiveDeskCached()
      .then((l) => l && setSuppliers(l.record.desk.config.suppliers))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!supplier && suppliers.length > 0) setSupplier(suppliers[0]);
  }, [suppliers, supplier]);

  // Has this exact invoice file already been paid by the desk? Read from the chain, not from our records.
  const [paid, setPaid] = useState<{ txHash: string; invoiceId: string | null } | "unknown" | null>(null);
  const [override, setOverride] = useState(false);
  useEffect(() => {
    setPaid(null);
    setOverride(false);
    if (!file || !deployment || !providerReady) return;
    let live = true;
    lookupReceipt({ source: receiptSource(), fileHash: file.hash, walletAddress: deployment.wallet.address })
      .then((r) => live && setPaid(r.receipt ? { txHash: r.receipt.txHash, invoiceId: r.receipt.invoiceId } : r.truncated ? "unknown" : null))
      .catch(() => live && setPaid("unknown"));
    return () => {
      live = false;
    };
  }, [file?.hash]); // eslint-disable-line react-hooks/exhaustive-deps

  async function take(f: File | undefined) {
    if (!f) return;
    setFile({ name: f.name, hash: await hashFile(await f.arrayBuffer()) });
    if (!number) setNumber(f.name.replace(/\.[^.]+$/, "").slice(0, 40));
  }

  const value = parseUnits(amount);
  const [monthlyDue, setMonthlyDue] = useState(0n);
  useEffect(() => {
    loadLiveDeskCached()
      .then((l) => l && setMonthlyDue(l.status.monthlyDue))
      .catch(() => undefined);
  }, []);
  const fee = value && deployment ? (value * BigInt(deployment.desk.config.feeBps)) / 10_000n + monthlyDue : 0n;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !value) return;
    setBusy(true);
    setErr(null);
    try {
      const inv = await api.createInvoice({
        deskId,
        invoiceNumber: number.trim(),
        fileHash: file.hash,
        supplierAddress: supplier,
        amount: value.toString(),
        unit,
        dueDate: due,
      });
      go(`/desk/invoice/${inv.id}`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not save the payment.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 720 }}>
        <Reveal>
          <div className="app-head">
            <div>
              <div className="eyebrow" style={{ marginBottom: 12 }}>
                <Link to="/desk/payments">Payments</Link> / New
              </div>
              <h1>New payment</h1>
              <p className="subtle" style={{ marginTop: 12 }}>
                Add the invoice you want to pay. Nothing is sent yet: your approvers review it first. Paying several at once? <Link to={deskId ? `/desk/batch?desk=${deskId}` : "/desk/batch"}>Upload a CSV file</Link>.
              </p>
            </div>
          </div>
        </Reveal>
        {suppliers.length === 0 && deployment && (
          <div style={{ marginBottom: 16 }}>
            <Notice kind="warn" title="Payments are paused">
              The desk is not paying anyone right now. You can prepare a payment, but it will be refused until the administrator resumes payments in <Link to="/desk/settings">settings</Link>.
            </Notice>
          </div>
        )}
        {!deskId && !firstDesk && (
          <div style={{ marginBottom: 16 }}>
            <Notice kind="warn">Set up your desk first, then add a payment.</Notice>
          </div>
        )}
        <form className="card form" onSubmit={submit} style={{ gap: 22 }}>
          <div className="field">
            <label>The invoice</label>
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
              <span className="slate">PDF, image or any file. It stays on your computer: only a fingerprint of it is kept, so you can prove later which invoice was paid.</span>
            </div>
          </div>
          <div className="row2">
            <div className="field">
              <label htmlFor="num">Invoice number</label>
              <input id="num" className="input" value={number} onChange={(e) => setNumber(e.target.value)} required maxLength={64} placeholder="INV-0042" />
            </div>
            <div className="field">
              <label htmlFor="due">Due date</label>
              <input id="due" className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} required />
            </div>
          </div>
          <div className="field">
            <label htmlFor="sup">Who are you paying?</label>
            <select id="sup" className="input" value={supplier} onChange={(e) => setSupplier(e.target.value)} required>
              {suppliers.map((a) => (
                <option key={a} value={a}>
                  {nameOf(a)}
                </option>
              ))}
            </select>
            <span className="help">
              Only suppliers on your approved list can be paid. <Link to="/desk/suppliers">Manage suppliers</Link>
            </span>
          </div>
          <div className="field">
            <label htmlFor="amt">Amount</label>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <input id="amt" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required placeholder="50.00" style={{ maxWidth: 200 }} />
              <CurrencySelect unit={unit} onChange={setUnit} />
            </div>
            {amount && !value && <span style={{ color: "#b3262b", fontSize: 12 }}>Enter an amount such as 50 or 50.25.</span>}
            {value && (
              <span className="help">
                The supplier receives {money(value, unit)}. Mensa adds a fee of {money(fee, unit)}, so {money(value + fee, unit)} leaves the desk.
                {monthlyDue > 0n && ` The fee includes this month's charge of ${money(monthlyDue, unit)}, paid with the first payment in 30 days.`}
                <Local amount={value + fee} unit={unit} prefix="That is about " />
              </span>
            )}
          </div>
          {paid && paid !== "unknown" && (
            <Notice kind="warn" title="This invoice looks already paid">
              The network shows a payment from your desk for this exact file{paid.invoiceId ? ` (${paid.invoiceId})` : ""}. Paying it again would send the money twice.{" "}
              <Link to={`/verify?tx=${paid.txHash}`}>See that payment</Link>
              <label style={{ display: "flex", gap: 8, marginTop: 10, alignItems: "center" }}>
                <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> This is a different payment for the same file, continue anyway
              </label>
            </Notice>
          )}
          {paid === "unknown" && (
            <Notice kind="info">We could not tell whether this invoice has been paid before. Check the Proof of payment page if you are unsure.</Notice>
          )}
          {err && <Notice kind="bad">{err}</Notice>}
          <div>
            <button className="btn btn-aqua btn-lg" disabled={busy || !file || !value || !deskId || !supplier || (paid !== null && paid !== "unknown" && !override)} aria-busy={Boolean(busy)}>
              {busy ? "Saving…" : "Continue"} <Arrow />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
