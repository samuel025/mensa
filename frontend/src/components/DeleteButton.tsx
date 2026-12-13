import { useState } from "react";

import { api } from "../lib/api";

/** Removes a payment that was never sent. Asks first; the button stays off while it works. */
export function DeleteButton({ id, approved, onDeleted, small }: { id: string; approved: boolean; onDeleted: () => void; small?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    const warning = approved ? " Signatures already collected are dropped." : "";
    if (!window.confirm(`Delete this payment? Nothing has been sent from the desk for it.${warning}`)) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteInvoice(id);
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete it.");
      setBusy(false);
    }
  }

  return (
    <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button type="button" className={small ? "btn btn-cloud btn-sm" : "btn btn-cloud"} disabled={busy} aria-busy={busy} onClick={() => void remove()}>
        {busy ? "Deleting…" : small ? "Delete" : "Delete this payment"}
      </button>
      {error && <span className="help" style={{ display: "block", color: "#b3262b" }}>{error}</span>}
    </span>
  );
}
