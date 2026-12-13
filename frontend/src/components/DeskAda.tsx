import { useState } from "react";

import { OUTPUT_ADA_PER_PAYMENT } from "../lib/fees";
import { depositError, DESK_ADA_KEPT, sendAda } from "../lib/depositFlow";
import type { LiveDesk } from "../lib/liveDesk";
import type { Wallet } from "../lib/wallet";
import { Notice } from "./bits";

export const ada = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })} ADA`;

/** Single payments the desk's ADA still covers. */
export const paymentsLeft = (live: LiveDesk) => {
  const spare = live.status.ada.held - DESK_ADA_KEPT;
  return spare > 0n ? Number(spare / OUTPUT_ADA_PER_PAYMENT) : 0;
};

/** How much ADA the desk holds, and a way to add more from the connected wallet. */
export function DeskAda({ live, wallet, need, onDone }: { live: LiveDesk; wallet: Wallet | null; need?: bigint; onDone?: () => void }) {
  const short = need !== undefined && need > live.status.ada.held ? need - live.status.ada.held : 0n;
  const [amount, setAmount] = useState(() => String(Math.max(10, Math.ceil(Number(short) / 1e6))));
  const [step, setStep] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const lovelace = /^\d{1,7}$/.test(amount.trim()) ? BigInt(amount.trim()) * 1_000_000n : 0n;

  async function add() {
    if (!wallet || lovelace <= 0n) return;
    setErr(null);
    setSent(false);
    try {
      await sendAda({ wallet, lovelace, step: setStep });
      setSent(true);
      onDone?.();
    } catch (e) {
      setErr(depositError(e, (x) => (x instanceof Error ? x.message : "You cancelled in your wallet, so nothing was done.")));
    } finally {
      setStep(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <p className="subtle">
        The desk holds {ada(live.status.ada.held)}. Each payment sends a little ADA along with the money, as the network requires.
        {need === undefined ? ` Enough for about ${paymentsLeft(live)} more single payments.` : ""}
      </p>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <input className="input" inputMode="numeric" aria-label="ADA to add" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ maxWidth: 110 }} />
        <span className="subtle">ADA</span>
        <button type="button" className="btn btn-cloud btn-sm" disabled={!wallet || lovelace <= 0n || step !== null} onClick={() => void add()} aria-busy={step === "signing"}>
          {step === "signing" ? "Check your wallet…" : step ? "Adding…" : "Add ADA to the desk"}
        </button>
      </div>
      {!wallet && <span className="help">Connect a wallet to add ADA.</span>}
      {sent && <Notice kind="good">Sent. It shows here once the network confirms it, usually within a minute.</Notice>}
      {err && <Notice kind="bad">{err}</Notice>}
    </div>
  );
}
