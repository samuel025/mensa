import { motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";

import { checkAgainstInvoice, type CheckResult, type DecodedTx } from "@mensa/rules";

import { Dots, ErrorNotice, Loading, Notice, StatusBadge } from "../components/bits";
import { Arrow, Check, Reveal } from "../components/ui";
import { config, deskConfigured } from "../config";
import { api, type DeskRecord, type InvoiceView } from "../lib/api";
import { short, units, when } from "../lib/format";
import { go, Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";
import { deployment } from "../lib/deployment";

export function InvoicePage({ id, wallet }: { id: string; wallet: Wallet | null }) {
  const inv = useAsync(() => api.invoice(id), [id], (v) => (v && (v.status === "awaiting_approval" || v.status === "ready") ? 4000 : null));
  const desks = useAsync(() => api.desks(), []);
  const desk = desks.value?.find((d) => d.id === inv.value?.deskId);

  if (inv.loading || desks.loading) return <Shell><Loading /></Shell>;
  if (inv.error) return <Shell><ErrorNotice error={inv.error} /></Shell>;
  if (!inv.value || !desk) return <Shell><Notice kind="bad">That invoice or its desk was not found.</Notice></Shell>;
  return <Detail inv={inv.value} desk={desk} wallet={wallet} reload={inv.reload} />;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <div className="wrap">{children}</div>
    </div>
  );
}

type Decoded = { tx: DecodedTx } | { error: string } | null;

function Detail({ inv, desk, wallet, reload }: { inv: InvoiceView; desk: DeskRecord; wallet: Wallet | null; reload: () => Promise<void> }) {
  const [decoded, setDecoded] = useState<Decoded>(null);
  const [change, setChange] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setDecoded(null);
    if (!inv.unsignedTx) return;
    import("@mensa/decodeTx")
      .then((m) => live && setDecoded({ tx: m.decodeTx(inv.unsignedTx as string) }))
      .catch((e: unknown) => live && setDecoded({ error: `This transaction could not be decoded: ${e instanceof Error ? e.message : String(e)}` }));
    return () => {
      live = false;
    };
  }, [inv.unsignedTx]);

  const [check, setCheck] = useState<CheckResult | null>(null);
  const ctx = useMemo(
    () => ({
      walletAddress: config.walletAddress,
      treasuryAddress: config.treasuryAddress,
      assetUnit: config.assetUnit,
      payerAddresses: [...change],
      format: (n: bigint) => `${units(n)} USDCx`,
    }),
    [change],
  );
  useEffect(() => {
    if (!decoded || !("tx" in decoded) || !deskConfigured) return setCheck(null);
    setCheck(
      checkAgainstInvoice(decoded.tx, ctx, {
        supplierAddress: inv.supplierAddress,
        amount: BigInt(inv.amount),
        fileHash: inv.fileHash,
        invoiceNumber: inv.invoiceNumber,
        feeBps: config.feeBps,
      }),
    );
  }, [decoded, ctx, inv]);

  const mine = wallet?.keyHash;
  const iAmRequired = Boolean(mine && inv.requiredSigners.includes(mine));
  const iSigned = Boolean(mine && inv.progress.signed.includes(mine));
  const expired = inv.validUntil !== null && inv.validUntil <= Date.now();

  async function act(name: string, fn: () => Promise<unknown>) {
    setBusy(name);
    setErr(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(null);
    }
  }

  const sign = () =>
    act("sign", async () => {
      if (!wallet || !inv.unsignedTx) return;
      const witness = await wallet.api.signTx(inv.unsignedTx, true);
      await api.approve(inv.id, witness);
    });

  const submit = () =>
    act("submit", async () => {
      if (!wallet) return;
      const signed = await api.signed(inv.id);
      const hash = await wallet.api.submitTx(signed.tx);
      await api.paid(inv.id, hash);
    });

  const canSign = Boolean(check?.ok) && iAmRequired && !iSigned && !expired && inv.status === "awaiting_approval";
  const whyNot = !wallet
    ? "Connect your wallet to sign."
    : !deskConfigured
      ? "The desk's addresses are not configured, so the transaction cannot be verified."
      : !check
        ? "Decoding the transaction…"
        : !check.ok
          ? "The transaction does not match the invoice."
          : !iAmRequired
            ? "Your key is not one of the required signers."
            : iSigned
              ? "You have already signed."
              : expired
                ? "The approval window has closed."
                : null;

  const label = (addr: string) =>
    addr === config.walletAddress ? "Desk wallet" : addr === config.treasuryAddress ? "Treasury (fee)" : addr === inv.supplierAddress ? "Supplier" : "Other address";

  return (
    <Shell>
      <Reveal>
        <div className="app-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: 12 }}>
              <Link to="/desk">{desk.name}</Link> / Invoice
            </div>
            <h1>{inv.invoiceNumber}</h1>
          </div>
          <StatusBadge status={inv.status} />
        </div>
      </Reveal>

      <div className="split">
        <div style={{ display: "grid", gap: 24 }}>
          <Reveal>
            <div className="card">
              <dl style={{ margin: 0 }}>
                {[
                  ["Supplier", <span className="mono" key="s">{short(inv.supplierAddress, 18, 8)}</span>],
                  ["Amount", `${units(inv.amount)} USDCx`],
                  ["Mensa fee", `${units((BigInt(inv.amount) * BigInt(config.feeBps)) / 10_000n)} USDCx (${config.feeBps / 100}%)`],
                  ["Due", inv.dueDate],
                  ["File sha256", <span className="mono" key="h">{short(inv.fileHash, 14, 8)}</span>],
                ].map(([k, v]) => (
                  <div className="out-row" key={String(k)}>
                    <small style={{ margin: 0 }}>{k}</small>
                    <span>{v}</span>
                  </div>
                ))}
              </dl>
            </div>
          </Reveal>

          {inv.status === "registered" && <Build inv={inv} desk={desk} wallet={wallet} reload={reload} />}
          {inv.status === "registered" && <Attach inv={inv} desk={desk} reload={reload} />}

          {inv.unsignedTx && (
            <Reveal>
              <div className="card" style={{ display: "grid", gap: 16 }}>
                <div>
                  <div className="feature-heading" style={{ fontSize: 24 }}>
                    What this transaction does
                  </div>
                  <div className="slate" style={{ marginTop: 4 }}>
                    Decoded from the transaction itself in this browser, not taken from the backend.
                  </div>
                </div>
                {!decoded && <Loading label="Decoding" />}
                {decoded && "error" in decoded && <Notice kind="bad">{decoded.error}</Notice>}
                {decoded && "tx" in decoded && (
                  <div>
                    {decoded.tx.outputs.map((o, n) => {
                      const q = o.assets.filter((a) => a.unit === config.assetUnit).reduce((s, a) => s + a.quantity, 0n);
                      const who = label(o.address);
                      const stranger = who === "Other address" && q === 0n;
                      return (
                        <div className="out-row" key={n}>
                          <div>
                            <small>{who}</small>
                            <span className="mono">{short(o.address, 18, 8)}</span>
                            {stranger && (
                              <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6, fontSize: 12, color: "var(--charcoal)" }}>
                                <input
                                  type="checkbox"
                                  checked={change.has(o.address)}
                                  onChange={(e) =>
                                    setChange((s) => {
                                      const x = new Set(s);
                                      if (e.target.checked) x.add(o.address);
                                      else x.delete(o.address);
                                      return x;
                                    })
                                  }
                                />
                                I recognise this as the fee payer's change address
                              </label>
                            )}
                          </div>
                          <b>{q > 0n ? `${units(q)} USDCx` : `${units(o.lovelace)} ₳`}</b>
                        </div>
                      );
                    })}
                    <div className="out-row">
                      <div>
                        <small>Receipt in metadata</small>
                        <span className="mono">{decoded.tx.receipt ? `${short(decoded.tx.receipt.hash, 12, 6)} · ${decoded.tx.receipt.id}` : "none"}</span>
                      </div>
                    </div>
                  </div>
                )}
                {!deskConfigured && (
                  <Notice kind="warn" title="Cannot verify yet">
                    Set <span className="mono">VITE_WALLET_ADDRESS</span>, <span className="mono">VITE_TREASURY_ADDRESS</span> and <span className="mono">VITE_ASSET_UNIT</span> in{" "}
                    <span className="mono">frontend/.env.local</span>. Without them the app will not let anyone sign.
                  </Notice>
                )}
                {check && (
                  <motion.div key={String(check.ok)} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
                    {check.ok ? (
                      <Notice kind="good" title="Matches the invoice">
                        One supplier payment, the right fee, the invoice's hash in the receipt, and no outputs to addresses you have not recognised.
                      </Notice>
                    ) : (
                      <Notice kind="bad" title="Does not match the invoice. Do not sign.">
                        <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                          {check.problems.map((p) => (
                            <li key={p}>{p}</li>
                          ))}
                        </ul>
                      </Notice>
                    )}
                  </motion.div>
                )}
              </div>
            </Reveal>
          )}

          {err && <Notice kind="bad">{err}</Notice>}
        </div>

        <div style={{ display: "grid", gap: 24 }}>
          {inv.unsignedTx && (
            <Reveal delay={0.05}>
              <div className="card card-cloud" style={{ display: "grid", gap: 16 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div className="feature-heading" style={{ fontSize: 24 }}>
                    Approvals
                  </div>
                  <Dots signed={inv.progress.signed.length} needed={inv.progress.required.length} />
                </div>
                <div className="slate">
                  {inv.progress.signed.length} of {inv.progress.required.length} required signatures
                  {inv.validUntil && (
                    <>
                      {" · "}
                      {expired ? "window closed" : `open until ${when(inv.validUntil)}`}
                    </>
                  )}
                </div>
                <ul className="timeline plain">
                  {inv.progress.required.map((k) => {
                    const signed = inv.progress.signed.includes(k);
                    return (
                      <li key={k} style={{ gridTemplateColumns: "20px 1fr" }}>
                        <span className={`avatar ${signed ? "on" : ""}`} style={{ width: 18, height: 18, fontSize: 0 }}>
                          {signed && <Check size={10} />}
                        </span>
                        <span className="mono" style={{ fontSize: 12 }}>
                          {short(k, 10, 6)}
                          {k === mine && <b style={{ fontFamily: "var(--font-body)", marginLeft: 8 }}>you</b>}
                        </span>
                      </li>
                    );
                  })}
                </ul>

                {inv.status === "awaiting_approval" && (
                  <div style={{ display: "grid", gap: 8 }}>
                    <button className="btn btn-aqua" style={{ justifyContent: "center" }} disabled={!canSign || busy !== null} onClick={() => void sign()}>
                      {busy === "sign" ? "Waiting for your wallet…" : "Sign this payment"} <Arrow />
                    </button>
                    {whyNot && <span className="slate" style={{ fontSize: 12 }}>{whyNot}</span>}
                  </div>
                )}
                {inv.status === "ready" && (
                  <div style={{ display: "grid", gap: 8 }}>
                    <button className="btn btn-aqua" style={{ justifyContent: "center" }} disabled={!wallet || busy !== null || expired} onClick={() => void submit()}>
                      {busy === "submit" ? "Submitting…" : "Submit to the chain"} <Arrow />
                    </button>
                    <span className="slate" style={{ fontSize: 12 }}>
                      Everyone has signed. Any connected wallet can submit; the wallet's rules are checked by the chain.
                    </span>
                  </div>
                )}
                {inv.status === "paid" && inv.txHash && (
                  <div style={{ display: "grid", gap: 8 }}>
                    <Notice kind="good" title="Paid">
                      <span className="mono" style={{ wordBreak: "break-all" }}>{inv.txHash}</span>
                    </Notice>
                    <Link to={`/audit?hash=${inv.fileHash}`} className="btn btn-cloud" style={{ justifyContent: "center" }}>
                      Verify on the audit page
                    </Link>
                  </div>
                )}
                {inv.status !== "paid" && (expired || inv.status === "ready") && (
                  <button className="btn btn-cloud btn-sm" onClick={() => void act("reset", () => api.reset(inv.id))} disabled={busy !== null}>
                    Discard this transaction and start again
                  </button>
                )}
              </div>
            </Reveal>
          )}

          <Reveal delay={0.1}>
            <div className="card">
              <div className="feature-heading" style={{ fontSize: 24, marginBottom: 12 }}>
                History
              </div>
              <ul className="timeline">
                {inv.log.map((l, n) => (
                  <li key={n}>
                    <span>
                      <time>{when(l.at)}</time>
                      {l.event.replace(/_/g, " ")}
                      {l.detail && l.event !== "tx_attached" ? <span className="slate mono"> {short(l.detail, 10, 6)}</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>
        </div>
      </div>
    </Shell>
  );
}

function Build({ inv, desk, wallet, reload }: { inv: InvoiceView; desk: DeskRecord; wallet: Wallet | null; reload: () => Promise<void> }) {
  const [hours, setHours] = useState(2);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!deployment) return null;

  const isApprover = Boolean(wallet && deployment.roles.approvers.some((a) => a.address === wallet.address));
  const wrongNetwork = wallet !== null && wallet.networkId !== deployment.networkId;
  const fee = (BigInt(inv.amount) * BigInt(deployment.desk.config.feeBps)) / 10_000n;
  const why = !wallet
    ? "Connect a wallet that holds one of the approver keys. It pays the network fee."
    : wrongNetwork
      ? "Your wallet is on a different network. Switch it to the Cardano preprod test network."
      : !isApprover
        ? "The connected address is not one of the desk's approvers. The desk lists approver addresses as the only allowed fee payers, so build from an approver's wallet."
        : null;

  async function build() {
    if (!wallet) return;
    setBusy(true);
    setErr(null);
    try {
      const { buildFromRecord } = await import("../lib/chain");
      const built = await buildFromRecord({
        supplierAddress: inv.supplierAddress,
        amount: Number(inv.amount),
        invoiceHash: inv.fileHash,
        invoiceId: inv.invoiceNumber,
        signers: desk.approvers.slice(0, desk.threshold),
        payerAddress: wallet.address,
        windowMs: hours * 3_600_000,
      });
      await api.attachTx(inv.id, {
        unsignedTx: built.tx,
        requiredSigners: desk.approvers.slice(0, desk.threshold),
        validUntil: built.validUntil,
      });
      await reload();
    } catch (e) {
      const m = e instanceof Error ? e.message : "Could not build the payment.";
      if (m.includes("script evaluation failed") && deployment) {
        const { refusingRule } = await import("@mensa/deploy/build");
        const rule = refusingRule(m, deployment);
        setErr(`The desk's ${rule ? `${rule} rule` : "rules"} refuse this payment, so it cannot be built.`);
      } else {
        setErr(m);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Reveal>
      <div className="card form">
        <div>
          <div className="feature-heading" style={{ fontSize: 24 }}>
            Build the payment
          </div>
          <div className="slate" style={{ marginTop: 4, lineHeight: 1.5 }}>
            Builds one transaction from the deployed desk: {units(inv.amount)} USDCx to the supplier, {units(fee)} USDCx fee to the treasury, and the invoice hash as a receipt. The desk's six rules are run before it is offered for signing, so a payment they refuse never reaches the approvers. The spending caps reset at 00:00 UTC and a payment must be signed inside one period, so a window that would cross the reset is shortened to end before it.
          </div>
        </div>
        <div className="field">
          <label htmlFor="bhrs">Approval window (hours)</label>
          <input id="bhrs" className="input" type="number" min={1} max={72} value={hours} onChange={(e) => setHours(Number(e.target.value))} style={{ maxWidth: 120 }} />
        </div>
        {err && <Notice kind="bad">{err}</Notice>}
        <div style={{ display: "grid", gap: 8 }}>
          <div>
            <button className="btn btn-aqua" disabled={busy || why !== null} onClick={() => void build()}>
              {busy ? "Building and checking the rules…" : "Build and open for approval"} <Arrow />
            </button>
          </div>
          {why && <span className="slate" style={{ fontSize: 12 }}>{why}</span>}
        </div>
      </div>
    </Reveal>
  );
}

function Attach({ inv, desk, reload }: { inv: InvoiceView; desk: DeskRecord; reload: () => Promise<void> }) {
  const [tx, setTx] = useState("");
  const [signers, setSigners] = useState<Set<string>>(new Set(desk.approvers.slice(0, desk.threshold)));
  const [hours, setHours] = useState(2);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.attachTx(inv.id, { unsignedTx: tx.trim(), requiredSigners: [...signers], validUntil: Date.now() + hours * 3_600_000 });
      await reload();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not attach the transaction.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Reveal>
      <form className="card form" onSubmit={submit}>
        <div>
          <div className="feature-heading" style={{ fontSize: 24 }}>
            Attach a transaction you built yourself
          </div>
          <div className="slate" style={{ marginTop: 4, lineHeight: 1.5 }}>
            Or paste an unsigned payment built elsewhere. The same checks run on it before anyone can sign.
          </div>
        </div>
        <div className="field">
          <label htmlFor="tx">Unsigned transaction (hex)</label>
          <textarea id="tx" className="textarea" value={tx} onChange={(e) => setTx(e.target.value)} required spellCheck={false} />
        </div>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
          <legend className="slate" style={{ fontSize: 13, marginBottom: 8, padding: 0 }}>
            Signatures required ({desk.threshold} at least)
          </legend>
          {desk.approvers.map((k) => (
            <label key={k} style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <input
                type="checkbox"
                checked={signers.has(k)}
                onChange={(e) =>
                  setSigners((s) => {
                    const x = new Set(s);
                    if (e.target.checked) x.add(k);
                    else x.delete(k);
                    return x;
                  })
                }
              />
              <span className="mono" style={{ fontSize: 12 }}>{short(k, 14, 8)}</span>
            </label>
          ))}
        </fieldset>
        <div className="field">
          <label htmlFor="hrs">Approval window (hours)</label>
          <input id="hrs" className="input" type="number" min={1} max={72} value={hours} onChange={(e) => setHours(Number(e.target.value))} style={{ maxWidth: 120 }} />
        </div>
        {err && <Notice kind="bad">{err}</Notice>}
        <div>
          <button className="btn btn-aqua" disabled={busy || !tx.trim() || signers.size < desk.threshold}>
            {busy ? "Attaching…" : "Attach and open for approval"} <Arrow />
          </button>
        </div>
      </form>
    </Reveal>
  );
}

export function goInvoice(id: string) {
  go(`/desk/invoice/${id}`);
}
