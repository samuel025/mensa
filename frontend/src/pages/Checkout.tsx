import { useEffect, useState } from "react";

import { Notice } from "../components/bits";
import { Transfer } from "../components/Transfer";
import { Arrow } from "../components/ui";
import { api } from "../lib/api";
import { friendlyError } from "../lib/applyChange";
import { money } from "../lib/currency";
import { deployment } from "../lib/deployment";
import { depositError, sendDeposit } from "../lib/depositFlow";
import { loadDeposits, settled } from "../lib/deposits";
import { parseUnits, short } from "../lib/format";
import { Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";

// The window another website opens to be paid into a desk (see public/embed.js).
// The desk, amount and order come from the link, so the buyer could change them:
// the shop has to check the transaction itself before it sends anything.

export function CheckoutPage({ query, wallet }: { query: URLSearchParams; wallet: Wallet | null }) {
  const desk = query.get("d") ?? "";
  const order = query.get("order") ?? "";
  const amount = parseUnits(query.get("amount") ?? "");
  const valid = Boolean(amount && amount > 0n && /^[A-Za-z0-9._-]{1,60}$/.test(order));
  // A desk the app could not load leaves the demo desk open: never take a payment for that one by mistake.
  const found = deployment?.wallet.address === desk;

  const deposits = useAsync(() => loadDeposits(), []);
  const [step, setStep] = useState<"idle" | "building" | "signing" | "waiting">("idle");
  const [sent, setSent] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const state = valid && found ? settled(order, amount!, deposits.value ?? []) : null;
  // What this window sent, or a payment already covering the order.
  const tx = (sent ? state?.mine.find((d) => d.txHash === sent)?.txHash : state?.paid ? state.mine[0]?.txHash : undefined) ?? null;

  useEffect(() => {
    if (step !== "waiting" || tx) return;
    const t = setInterval(() => void deposits.reload(), 6000);
    return () => clearInterval(t);
  }, [step, tx]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // Only public facts, and the shop's address is not known here.
    if (tx) (window.opener as Window | null)?.postMessage({ source: "mensa", type: "paid", order, tx }, "*");
  }, [tx, order]);

  const collection = deployment?.desk.config.collection;

  async function pay() {
    if (!wallet || !amount) return;
    setErr(null);
    setStep("building");
    try {
      setSent(await sendDeposit({ wallet, amount, requestId: order, reference: order, step: (s) => setStep(s === "submitted" ? "waiting" : s) }));
    } catch (e) {
      setStep("idle");
      setErr(depositError(e, friendlyError));
    }
  }

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 520 }}>
        {!valid ? (
          <Notice kind="bad" title="This checkout link is not complete">Go back to the shop and try again.</Notice>
        ) : !found ? (
          <Notice kind="bad" title="Could not open the shop's desk">The Mensa server did not answer, or no desk has that address. Nothing was charged. Reload this window to try again.</Notice>
        ) : (
          <div className="card" style={{ display: "grid", gap: 18 }}>
            <div>
              <div className="eyebrow" style={{ marginBottom: 10 }}>Checkout</div>
              <h1 style={{ fontSize: 34 }}>{money(amount!)}</h1>
              <p className="subtle" style={{ marginTop: 8 }}>Order <b>{order}</b></p>
            </div>
            {tx ? (
              <Notice kind="good" title="Paid. Thank you.">
                The network shows this payment. <Link to={`/verify?tx=${tx}&d=${desk}`}>Check it</Link>. You can close this window.
              </Notice>
            ) : (
              <>
                <div className="sumrows">
                  <div><span>You pay</span><span>{money(amount!)}</span></div>
                  <div><span>Into desk</span><span className="mono">{short(desk, 14, 8)}</span></div>
                  <div><span>Network</span><span>Cardano test network (preprod)</span></div>
                </div>
                {!wallet && <Notice kind="info" title="Connect your wallet first">Use “Connect wallet” at the top. It must be a Cardano wallet on the test network.</Notice>}
                {err && <Notice kind="bad">{err}</Notice>}
                {step === "waiting" && <Notice kind="info" title="Sent. Waiting for the network">This usually takes under a minute. Keep this window open.</Notice>}
                <button className="btn btn-aqua btn-lg" disabled={!wallet || step !== "idle"} onClick={() => void pay()}>
                  {step === "building" ? "Preparing…" : step === "signing" ? "Confirm in your wallet…" : step === "waiting" ? "Waiting…" : `Pay ${money(amount!)}`} <Arrow />
                </button>
                <p className="help">Your wallet shows exactly what you sign: the amount above, plus a small network fee{collection ? " and about 1.2 test ADA" : ""}.</p>
                {amount! >= 1_000_000n && <Transfer amount={amount! - (state?.received ?? 0n)} getAddress={() => api.checkoutAccount(order)} onOpen={() => void deposits.reload()} />}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
