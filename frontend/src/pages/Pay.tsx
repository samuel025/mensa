import { useEffect, useState } from "react";

import { Loading, Notice } from "../components/bits";
import { Arrow, Reveal } from "../components/ui";
import { api } from "../lib/api";
import { friendlyError } from "../lib/applyChange";
import { deployment } from "../lib/deployment";
import { depositError, sendDeposit } from "../lib/depositFlow";
import { loadDeposits, settled } from "../lib/deposits";
import { currencyOf, money } from "../lib/currency";
import { short, when } from "../lib/format";
import { Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";
import { Local, LocalNote } from "../components/Local";

// What a customer sees. They pay the amount of one request, from their own wallet,
// into the desk. The page needs no account: the request id in the link is all it has.

/** Mirrors the desk's collection rule, rounding down. */
const collectionFeeOf = (c: { feeBps: number }, amount: bigint) => (amount * BigInt(c.feeBps)) / 10_000n;

export function PayPage({ id, wallet }: { id: string; wallet: Wallet | null }) {
  const req = useAsync(() => api.request(id), [id]);
  const deposits = useAsync(() => loadDeposits(), [id]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [step, setStep] = useState<"idle" | "building" | "signing" | "waiting">("idle");

  const r = req.value;
  const amount = r ? BigInt(r.amount) : 0n;
  const state = r ? settled(r.id, amount, deposits.value ?? [], r.unit) : null;
  const currency = currencyOf(r?.unit);
  // Taken out of what is paid in, not added: the payer pays the amount on the request.
  const collection = deployment?.desk.config.collection;

  // After submitting, watch the chain until the deposit appears.
  useEffect(() => {
    if (step !== "waiting") return;
    const t = setInterval(() => void deposits.reload(), 6000);
    return () => clearInterval(t);
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (state?.paid) setStep("idle");
  }, [state?.paid]);

  async function pay() {
    if (!wallet || !r || !deployment) return;
    setBusy(true);
    setErr(null);
    try {
      await sendDeposit({ wallet, amount, unit: r.unit, requestId: r.id, reference: r.reference, step: (x) => setStep(x === "submitted" ? "waiting" : x) });
    } catch (e) {
      setStep("idle");
      setErr(depositError(e, friendlyError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 640 }}>
        {req.loading && <Loading label="Opening the payment request" />}
        {req.error ? <Notice kind="bad" title="This payment link is not valid">Check the link you were sent, or ask the sender for a new one.</Notice> : null}
        {r && (
          <Reveal>
            <div className="card" style={{ display: "grid", gap: 20 }}>
              <div>
                <div className="eyebrow" style={{ marginBottom: 10 }}>Payment request</div>
                <h1 style={{ fontSize: 34 }}>{money(r.amount, r.unit)}</h1>
                <Local amount={r.amount} unit={r.unit} block />
                <LocalNote />
                <p className="subtle" style={{ marginTop: 8 }}>
                  Invoice <b>{r.reference}</b> · for {r.customer} · due {r.dueDate}
                </p>
              </div>

              {state?.paid ? (
                <Notice kind="good" title="Paid. Thank you.">
                  The network shows this payment{state.mine[0] ? ` (${when(state.mine[0].blockTime * 1000)})` : ""}. {state.mine[0] && <Link to={`/verify?tx=${state.mine[0].txHash}`}>See it on the network</Link>}
                </Notice>
              ) : (
                <>
                  <div className="sumrows">
                    <div><span>You pay</span><span>{money(r.amount, r.unit)}</span></div>
                    {collection && <div><span>Of which Mensa fee ({collection.feeBps / 100}%)</span><span>{money(collectionFeeOf(collection, amount), r.unit)}</span></div>}
                    <div><span>Into</span><span className="mono">{short(deployment?.wallet.address ?? "", 14, 8)}</span></div>
                    <div><span>Network</span><span>Cardano test network (preprod)</span></div>
                  </div>
                  {state && state.received > 0n && <Notice kind="info">{money(state.received, r.unit)} of this has already arrived.</Notice>}
                  {!wallet && <Notice kind="info" title="Connect your wallet first">Use “Connect wallet” at the top of the page. It must be a Cardano wallet on the test network holding {currency.mock ? "this demo’s mock " : ""}{currency.symbol} and a little test ADA.</Notice>}
                  {err && <Notice kind="bad">{err}</Notice>}
                  {step === "waiting" && <Notice kind="info" title="Sent. Waiting for the network">This usually takes under a minute. You can leave this page open.</Notice>}
                  <div>
                    <button className="btn btn-aqua btn-lg" disabled={!wallet || busy || step === "waiting" || !deployment} onClick={() => void pay()} aria-busy={step === "building"}>
                      {step === "building" ? "Preparing…" : step === "signing" ? "Confirm in your wallet…" : step === "waiting" ? "Waiting…" : `Pay ${money(r.amount, r.unit)}`} <Arrow />
                    </button>
                  </div>
                  <p className="help">
                    Pay only with this button. Sending money to the desk's address from your wallet directly would leave it stuck. Your wallet shows exactly what you sign: the amount above, plus a small network fee{collection ? " and about 1.2 test ADA that travels with the fee" : ""}.
                  </p>
                </>
              )}
            </div>
          </Reveal>
        )}
      </div>
    </div>
  );
}
