import { useEffect, useRef, useState } from "react";

import { money } from "../lib/currency";
import { deployment } from "../lib/deployment";
import { loadDeposits } from "../lib/deposits";
import { providerReady, receiptSource } from "../lib/provider";

// "Money came in", while the app is open. A cheap look at the desk's latest
// transactions every half minute; only a new one is read in full. A browser
// notification too, if the person asked for them.

const canNotify = () => typeof Notification !== "undefined";
type Note = { id: string; text: string };

export function PaymentNotices() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [permission, setPermission] = useState(canNotify() ? Notification.permission : "denied");
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    const wallet = deployment?.wallet.address;
    if (!wallet || !providerReady) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    async function look() {
      try {
        const rows = await receiptSource().addressTxPage(wallet!, 1);
        // The first answer is the past; an empty one is the public index having a bad moment.
        if (rows.length > 0 && !seen.current) seen.current = new Set(rows.map((r) => r.txHash));
        const fresh = rows.filter((r) => seen.current && !seen.current.has(r.txHash));
        if (fresh.length > 0) {
          const deposits = await loadDeposits();
          const found = deposits.filter((d) => fresh.some((r) => r.txHash === d.txHash));
          for (const d of deposits) seen.current!.add(d.txHash);
          for (const r of fresh) seen.current!.add(r.txHash);
          const added = found.map((d) => ({ id: d.txHash, text: `${money(d.amount, d.unit)} received for ${d.reference || d.requestId}` }));
          if (!stop && added.length > 0) {
            setNotes((n) => [...added, ...n].slice(0, 3));
            if (canNotify() && Notification.permission === "granted") for (const a of added) new Notification("Payment received", { body: a.text, tag: a.id });
          }
        }
      } catch {
        // Try again next time.
      }
      if (!stop) timer = setTimeout(() => void look(), 30_000);
    }
    void look();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, []);

  return (
    <div style={{ position: "fixed", right: 16, bottom: 16, zIndex: 50, display: "grid", gap: 8, maxWidth: 340 }} role="status">
      {notes.map((n) => (
        <div key={n.id} className="card" style={{ padding: 14, display: "flex", gap: 12, alignItems: "center", boxShadow: "0 8px 30px rgba(0,0,0,0.15)" }}>
          <span>
            <b>Payment received</b>
            <span className="help" style={{ display: "block" }}>{n.text}</span>
          </span>
          <button className="btn btn-cloud btn-sm" onClick={() => setNotes((all) => all.filter((x) => x.id !== n.id))}>OK</button>
        </div>
      ))}
      {permission === "default" && notes.length > 0 && (
        <button className="btn btn-graphite btn-sm" onClick={() => void Notification.requestPermission().then(setPermission)}>
          Also tell me when this tab is in the background
        </button>
      )}
    </div>
  );
}
