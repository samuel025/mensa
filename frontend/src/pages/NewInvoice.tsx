import { useRef, useState } from "react";

import { hashFile } from "@mensa/audit";

import { Notice } from "../components/bits";
import { Arrow, Reveal, ScrambleHex } from "../components/ui";
import { api } from "../lib/api";
import { parseUnits } from "../lib/format";
import { go } from "../lib/router";

export function NewInvoicePage({ query }: { query: URLSearchParams }) {
  const deskId = query.get("desk") ?? localStorage.getItem("mensa.desk") ?? "";
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; hash: string } | null>(null);
  const [number, setNumber] = useState("");
  const [supplier, setSupplier] = useState("");
  const [amount, setAmount] = useState("");
  const [due, setDue] = useState(() => new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  async function take(f: File | undefined) {
    if (!f) return;
    setFile({ name: f.name, hash: await hashFile(await f.arrayBuffer()) });
  }

  const units = parseUnits(amount);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !units) return;
    setBusy(true);
    setErr(null);
    try {
      const inv = await api.createInvoice({
        deskId,
        invoiceNumber: number.trim(),
        fileHash: file.hash,
        supplierAddress: supplier.trim(),
        amount: units.toString(),
        dueDate: due,
      });
      go(`/desk/invoice/${inv.id}`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not register the invoice.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 760 }}>
        <Reveal>
          <div className="app-head">
            <div>
              <div className="eyebrow" style={{ marginBottom: 12 }}>
                New invoice
              </div>
              <h1>Register an invoice.</h1>
            </div>
          </div>
        </Reveal>
        {!deskId && (
          <div style={{ marginBottom: 16 }}>
            <Notice kind="warn">Open a desk first, then choose New invoice.</Notice>
          </div>
        )}
        <form className="card form" onSubmit={submit}>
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
            <strong style={{ fontWeight: 600 }}>{file ? file.name : "Drop the invoice file"}</strong>
            <span className="slate">It is hashed here in the browser. Only the fingerprint is stored.</span>
          </div>
          {file && (
            <div className="hashbox" aria-live="polite">
              <span className="dim">sha256</span>
              <br />
              <ScrambleHex key={file.hash} value={file.hash} run />
            </div>
          )}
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
            <label htmlFor="sup">Supplier address</label>
            <input id="sup" className="input mono" value={supplier} onChange={(e) => setSupplier(e.target.value)} required placeholder="addr_test1…" spellCheck={false} />
          </div>
          <div className="field">
            <label htmlFor="amt">Amount (USDCx)</label>
            <input id="amt" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required placeholder="50.00" style={{ maxWidth: 200 }} />
            {amount && !units && <span style={{ color: "#b3262b", fontSize: 12 }}>Enter a positive amount with up to six decimals.</span>}
          </div>
          {err && <Notice kind="bad">{err}</Notice>}
          <div>
            <button className="btn btn-aqua" disabled={busy || !file || !units || !deskId}>
              {busy ? "Registering…" : "Register invoice"} <Arrow />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
