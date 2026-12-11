import { useEffect, useState } from "react";

import { Loading, Notice } from "../components/bits";
import { Arrow, Reveal } from "../components/ui";
import { api } from "../lib/api";
import { friendlyError } from "../lib/applyChange";
import { config } from "../config";
import { deployment } from "../lib/deployment";
import { loadDeposits, settled } from "../lib/deposits";
import { short, units, when } from "../lib/format";
import { loadLiveDeskCached } from "../lib/liveDesk";
import { builderProvider } from "../lib/provider";
import { Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";

// What a customer sees. They pay the amount of one request, from their own wallet,
// into the desk. The page needs no account: the request id in the link is all it has.

export function PayPage({ id, wallet }: { id: string; wallet: Wallet | null }) {
  const req = useAsync(() => api.request(id), [id]);
  const deposits = useAsync(() => loadDeposits(), [id]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [step, setStep] = useState<"idle" | "building" | "signing" | "waiting">("idle");

  const r = req.value;
  const amount = r ? BigInt(r.amount) : 0n;
  const state = r ? settled(r.id, amount, deposits.value ?? []) : null;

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
      if (wallet.networkId !== 0) throw new Error("Switch your wallet to the Cardano preprod test network, then try again.");
      setStep("building");
      const live = await loadLiveDeskCached(true);
      if (!live) throw new Error("This page is not connected to a desk.");
      const [{ buildDeposit }, provider, mesh] = await Promise.all([import("@mensa/deploy/build"), builderProvider(), import("@meshsdk/core")]);
      const utxos = await provider.fetchAddressUTxOs(wallet.address);
      const held = utxos.flatMap((u) => u.output.amount).filter((a) => a.unit === config.assetUnit).reduce((n, a) => n + BigInt(a.quantity), 0n);
      if (utxos.length === 0) throw new Error("Your wallet has no test ADA on preprod to pay the network fee.");
      if (held < amount) throw new Error(`Your wallet holds ${units(held)} USDCx on preprod, and this request is for ${units(amount)}.`);
      const { tx } = await buildDeposit({
        record: live.record,
        provider: provider as never,
        amount,
        requestId: r.id,
        reference: r.reference,
        payer: { address: wallet.address, utxos },
      });
      setStep("signing");
      const witness = await wallet.api.signTx(tx, true);
      await wallet.api.submitTx(await mesh.addWitnesses(tx, witness));
      setStep("waiting");
    } catch (e) {
      setStep("idle");
      const m = e instanceof Error ? e.message : "";
      setErr(/UTxO|spent|BadInputs|conflict/i.test(m) ? "The desk was busy with another payment at that moment. Please press Pay again." : friendlyError(e));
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
                <h1 style={{ fontSize: 34 }}>{units(r.amount)} USDCx</h1>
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
                    <div><span>You pay</span><span>{units(r.amount)} USDCx</span></div>
                    <div><span>Into</span><span className="mono">{short(deployment?.wallet.address ?? "", 14, 8)}</span></div>
                    <div><span>Network</span><span>Cardano test network (preprod)</span></div>
                  </div>
                  {state && state.received > 0n && <Notice kind="info">{units(state.received)} USDCx of this has already arrived.</Notice>}
                  {!wallet && <Notice kind="info" title="Connect your wallet first">Use “Connect wallet” at the top of the page. It must be a Cardano wallet on the test network holding USDCx and a little test ADA.</Notice>}
                  {err && <Notice kind="bad">{err}</Notice>}
                  {step === "waiting" && <Notice kind="info" title="Sent. Waiting for the network">This usually takes under a minute. You can leave this page open.</Notice>}
                  <div>
                    <button className="btn btn-aqua btn-lg" disabled={!wallet || busy || step === "waiting" || !deployment} onClick={() => void pay()}>
                      {step === "building" ? "Preparing…" : step === "signing" ? "Confirm in your wallet…" : step === "waiting" ? "Waiting…" : `Pay ${units(r.amount)} USDCx`} <Arrow />
                    </button>
                  </div>
                  <p className="help">
                    Pay only with this button. Sending money to the desk's address from your wallet directly would leave it stuck. Your wallet shows exactly what you sign: the amount above, plus a small network fee.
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
