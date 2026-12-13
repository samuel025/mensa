import { motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";

import { checkAgainstInvoice, type CheckResult, type DecodedTx, paysLines } from "@mensa/rules";

import { ErrorNotice, Loading, Notice } from "../components/bits";
import { BatchTable } from "../components/BatchTable";
import { DeleteButton } from "../components/DeleteButton";
import { Person } from "../components/people";
import { Arrow, Reveal } from "../components/ui";
import { config, deskConfigured } from "../config";
import { currencies, currencyOf, money } from "../lib/currency";
import { api, type DeskRecord, type InvoiceStatus, type InvoiceView } from "../lib/api";
import { deployment } from "../lib/deployment";
import { useDirectory } from "../lib/directory";
import { short, timeUntil, units, when } from "../lib/format";
import { loadLiveDeskCached } from "../lib/liveDesk";
import { go, Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";
import { eventWord, REFUSAL, STAGES, stageOf, STATUS_HINT, STATUS_WORD } from "../lib/words";
import { Local, LocalNote } from "../components/Local";

export function InvoicePage({ id, wallet }: { id: string; wallet: Wallet | null }) {
  const inv = useAsync(() => api.invoice(id), [id], (v) => (v && (v.status === "awaiting_approval" || v.status === "ready") ? 4000 : null));
  // Reading the chain first lets the server hear of a team change before the list is read.
  const desks = useAsync(async () => (await loadLiveDeskCached().catch(() => null), api.desks()), []);
  const desk = desks.value?.find((d) => d.id === inv.value?.deskId);

  if (inv.loading || desks.loading) return <Shell><Loading /></Shell>;
  if (inv.error) return <Shell><ErrorNotice error={inv.error} /></Shell>;
  if (!inv.value || !desk) return <Shell><Notice kind="bad">That payment or its desk was not found.</Notice></Shell>;
  return <Detail inv={inv.value} desk={desk} wallet={wallet} reload={inv.reload} />;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <div className="wrap">{children}</div>
    </div>
  );
}

function Badge({ status }: { status: InvoiceStatus }) {
  return <span className={`badge ${status}`}>{STATUS_WORD[status]}</span>;
}

function Stepper({ status }: { status: InvoiceStatus }) {
  const at = stageOf(status);
  return (
    <ol className="stepper" style={{ margin: 0, padding: 0 }} aria-label="Progress">
      {STAGES.map((s, i) => (
        <li key={s} className={i < at || status === "paid" ? "on" : i === at ? "now" : ""}>
          <span className="dot">{i < at || status === "paid" ? "✓" : i + 1}</span>
          {s}
        </li>
      ))}
    </ol>
  );
}

type Decoded = { tx: DecodedTx } | { error: string } | null;

function Detail({ inv, desk, wallet, reload }: { inv: InvoiceView; desk: DeskRecord; wallet: Wallet | null; reload: () => Promise<void> }) {
  const { nameOf } = useDirectory();
  const [decoded, setDecoded] = useState<Decoded>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setDecoded(null);
    if (!inv.unsignedTx) return;
    import("@mensa/decodeTx")
      .then((m) => live && setDecoded({ tx: m.decodeTx(inv.unsignedTx as string) }))
      .catch((e: unknown) => live && setDecoded({ error: `This payment could not be read: ${e instanceof Error ? e.message : String(e)}` }));
    return () => {
      live = false;
    };
  }, [inv.unsignedTx]);

  // Whoever pays the network fee gets the change back. The wallet's own rules only
  // let that be one of the desk's approvers, so those addresses are not strangers.
  const approverAddresses = useMemo(() => deployment?.roles.approvers.map((a) => a.address) ?? [], []);
  const ctx = useMemo(
    () => ({
      walletAddress: config.walletAddress,
      treasuryAddress: config.treasuryAddress,
      // The check is made in the invoice's currency; the desk's others must not move to anyone.
      assetUnit: inv.unit || config.assetUnit,
      otherUnits: currencies.map((c) => c.unit).filter((u) => u !== (inv.unit || config.assetUnit)),
      payerAddresses: approverAddresses,
      format: (n: bigint) => money(n, inv.unit),
    }),
    [approverAddresses, inv.unit],
  );
  const [check, setCheck] = useState<CheckResult | null>(null);
  useEffect(() => {
    if (!decoded || !("tx" in decoded) || !deskConfigured) return setCheck(null);
    setCheck(
      checkAgainstInvoice(decoded.tx, ctx, {
        supplierAddress: inv.supplierAddress,
        amount: BigInt(inv.amount),
        fileHash: inv.fileHash,
        invoiceNumber: inv.invoiceNumber,
        feeBps: config.feeBps,
        ...(deployment?.desk.config.monthly ? { monthlyFee: BigInt(deployment.desk.config.monthly.fee) } : {}),
        ...(inv.lines ? { lines: inv.lines.map((l) => ({ supplierAddress: l.supplierAddress, amount: BigInt(l.amount) })) } : {}),
      }),
    );
  }, [decoded, ctx, inv]);

  const mine = wallet?.keyHash;
  const iAmRequired = Boolean(mine && inv.requiredSigners.includes(mine));
  const iSigned = Boolean(mine && inv.progress.signed.includes(mine));
  const expired = inv.validUntil !== null && inv.validUntil <= Date.now();
  const outdated = useOutdated(inv);
  /** Who is paid, in words: one supplier's name, or how many payments a batch makes. */
  const supplier = inv.lines ? `${inv.lines.length} suppliers' payments` : nameOf(inv.supplierAddress);
  // On the Business plan the first payment of a month also carries the monthly charge: show what the built payment does.
  const share = (BigInt(inv.amount) * BigInt(config.feeBps)) / 10_000n;
  const monthly = BigInt(deployment?.desk.config.monthly?.fee ?? 0);
  const charged = monthly > 0n && check?.reading.feePaid === share + monthly;
  const fee = charged ? share + monthly : share;

  async function act(name: string, fn: () => Promise<unknown>) {
    setBusy(name);
    setErr(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setErr(friendly(e));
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

  const send = () =>
    act("send", async () => {
      if (!wallet) return;
      const signed = await api.signed(inv.id);
      const hash = await wallet.api.submitTx(signed.tx);
      await api.paid(inv.id, hash);
    });

  const canSign = Boolean(check?.ok) && iAmRequired && !iSigned && !expired && !outdated && inv.status === "awaiting_approval";
  const whyNot = !wallet
    ? "Connect your wallet to approve."
    : !deskConfigured
      ? "This desk is not set up in the app, so the payment cannot be checked."
      : !check
        ? "Checking the payment…"
        : !check.ok
          ? "This payment does not match the invoice, so it cannot be approved."
          : !iAmRequired
            ? "Your wallet is not one of the approvers for this payment."
            : iSigned
              ? "You have already approved this payment."
              : expired
                ? "The time to approve this payment has run out."
                : outdated
                  ? "The desk's team changed after this was prepared, so it can no longer be sent. Start it again."
                : null;

  return (
    <Shell>
      <Reveal>
        <div className="app-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: 12 }}>
              <Link to="/desk/payments">Payments</Link> / {inv.invoiceNumber}
            </div>
            <h1>{inv.lines ? `Pay ${inv.lines.length} at once` : `Pay ${supplier}`}</h1>
          </div>
          <Badge status={inv.status} />
        </div>
      </Reveal>

      <Reveal delay={0.03}>
        <div className="card" style={{ marginBottom: 24, padding: "24px 32px 22px" }}>
          <Stepper status={inv.status} />
          <p className="subtle" style={{ textAlign: "center", marginTop: 16 }}>
            {STATUS_HINT[inv.status]}
          </p>
        </div>
      </Reveal>

      <div className="split">
        <div style={{ display: "grid", gap: 24 }}>
          <Reveal>
            <div className="card" style={{ display: "grid", gap: 22 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 16, flexWrap: "wrap" }}>
                <div className="hero-amount">
                  {units(inv.amount)}
                  <small>{currencyOf(inv.unit).symbol}</small>
                  <Local amount={inv.amount} unit={inv.unit} block />
                </div>
                {inv.lines ? <span className="subtle">{inv.lines.length} payments</span> : <Person id={inv.supplierAddress} sub="Supplier" size={44} />}
              </div>
              <div className="sumrows">
                <div>
                  <span>{inv.lines ? "Batch" : "Invoice"}</span>
                  <span>{inv.invoiceNumber}</span>
                </div>
                <div>
                  <span>Due</span>
                  <span>{inv.dueDate}</span>
                </div>
                <div>
                  <span>{inv.lines ? "Suppliers receive" : "Supplier receives"}</span>
                  <span>{money(inv.amount, inv.unit)}<Local amount={inv.amount} unit={inv.unit} /></span>
                </div>
                <div>
                  <span>Mensa fee ({config.feeBps / 100}%{charged ? ` + ${money(monthly, inv.unit)} for the month` : ""})</span>
                  <span>{money(fee, inv.unit)}<Local amount={fee} unit={inv.unit} /></span>
                </div>
                <div className="total">
                  <span>Leaves the desk wallet</span>
                  <span>{money(BigInt(inv.amount) + fee, inv.unit)}<Local amount={BigInt(inv.amount) + fee} unit={inv.unit} /></span>
                </div>
              </div>
              {monthly > 0n && !inv.unsignedTx && inv.status !== "paid" && (
                <span className="help">If this is the desk's first payment in 30 days, the monthly charge of {money(monthly, inv.unit)} is added when the payment is prepared.</span>
              )}
              <LocalNote />
            </div>
          </Reveal>

          {inv.lines && (
            <Reveal>
              <BatchTable lines={inv.lines} unit={inv.unit} />
            </Reveal>
          )}

          {inv.status === "registered" && <Build inv={inv} desk={desk} wallet={wallet} reload={reload} />}

          {inv.unsignedTx && (
            <Reveal>
              <Review inv={inv} decoded={decoded} check={check} fee={fee} />
            </Reveal>
          )}

          {inv.status === "registered" && (
            <Reveal>
              <details className="more">
                <summary>Advanced: use a payment built elsewhere</summary>
                <div>
                  <Attach inv={inv} desk={desk} reload={reload} />
                </div>
              </details>
            </Reveal>
          )}
          {err && <Notice kind="bad">{err}</Notice>}
        </div>

        <div style={{ display: "grid", gap: 24, alignContent: "start" }}>
          {inv.unsignedTx && (
            <Reveal delay={0.05}>
              <div className="card card-cloud" style={{ display: "grid", gap: 18 }}>
                <div>
                  <h2 className="section-title">Approvals</h2>
                  <p className="subtle">
                    {inv.progress.signed.length} of {inv.progress.required.length} approvals received
                    {inv.validUntil && inv.status !== "paid" && (
                      <>
                        {" · "}
                        {expired ? "time to approve has run out" : `approve before ${when(inv.validUntil)}`}
                      </>
                    )}
                  </p>
                </div>
                <div className="rowlist">
                  {inv.progress.required.map((k) => {
                    const done = inv.progress.signed.includes(k);
                    return (
                      <div className="rowitem" key={k} style={{ padding: "10px 0" }}>
                        <Person id={k} done={done} you={k === mine} sub={done ? "Approved" : "Waiting"} />
                      </div>
                    );
                  })}
                </div>

                {inv.status === "awaiting_approval" && (
                  <div style={{ display: "grid", gap: 8 }}>
                    <button className="btn btn-aqua btn-lg" style={{ justifyContent: "center" }} disabled={!canSign || busy !== null} onClick={() => void sign()} aria-busy={busy === "sign"}>
                      {busy === "sign" ? "Check your wallet…" : "Approve this payment"} <Arrow />
                    </button>
                    {whyNot && <span className="help">{whyNot}</span>}
                    {canSign && <span className="help">Your wallet will ask you to confirm. Approving does not send any money yet.</span>}
                  </div>
                )}
                {inv.status === "ready" && (
                  <div style={{ display: "grid", gap: 8 }}>
                    <button className="btn btn-aqua btn-lg" style={{ justifyContent: "center" }} disabled={!wallet || busy !== null || expired || outdated} onClick={() => void send()} aria-busy={busy === "send"}>
                      {busy === "send" ? "Sending…" : inv.lines ? `Send ${money(inv.amount, inv.unit)} in ${inv.lines.length} payments` : `Send ${money(inv.amount, inv.unit)} to ${supplier}`} <Arrow />
                    </button>
                    <span className="help">Everyone has approved. Anyone on the desk can send it, and the desk's rules are checked once more as it goes.</span>
                  </div>
                )}
                {inv.status === "paid" && inv.txHash && (
                  <div style={{ display: "grid", gap: 10 }}>
                    <Notice kind="good" title="Payment sent">
                      {money(inv.amount, inv.unit)} went to {inv.lines ? "the suppliers listed" : supplier}. The network usually confirms it within a minute; balances update then.
                    </Notice>
                    <Link to={`/audit?hash=${inv.fileHash}`} className="btn btn-cloud" style={{ justifyContent: "center" }}>
                      See the proof of payment
                    </Link>
                  </div>
                )}
                {inv.status !== "paid" && (expired || outdated || inv.status === "ready") && (
                  <button className="btn btn-cloud btn-sm" onClick={() => void act("reset", () => api.reset(inv.id))} disabled={busy !== null}>
                    Withdraw this request and start again
                  </button>
                )}
                {inv.status !== "paid" && <DeleteButton id={inv.id} approved={inv.progress.signed.length > 0} onDeleted={() => go("/desk/payments")} />}
              </div>
            </Reveal>
          )}

          <Reveal delay={0.1}>
            <div className="card">
              <h2 className="section-title" style={{ marginBottom: 14 }}>
                Activity
              </h2>
              <ul className="timeline">
                {inv.log.map((l, n) => (
                  <li key={n}>
                    <span>
                      <time>{when(l.at)}</time>
                      {eventWord(l.event, l.event === "approved" ? nameOf(l.detail) : undefined)}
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

/** Turn a wallet or network failure into something a person can act on. */
function friendly(e: unknown): string {
  const m = e instanceof Error ? e.message : typeof e === "object" && e && "info" in e ? String((e as { info: unknown }).info) : "";
  if (/declin|cancel|reject|denied|user/i.test(m)) return "You cancelled in your wallet, so nothing was done.";
  return m || "That did not work. Please try again.";
}

function Review({ inv, decoded, check, fee }: { inv: InvoiceView; decoded: Decoded; check: CheckResult | null; fee: bigint }) {
  const { nameOf } = useDirectory();
  const supplier = nameOf(inv.supplierAddress);
  const lines = inv.lines?.map((l) => ({ supplierAddress: l.supplierAddress, amount: BigInt(l.amount) })) ?? null;
  const currency = currencyOf(inv.unit);
  const tx = decoded && "tx" in decoded ? decoded.tx : null;
  const r = check?.reading;
  // What this payment does to today's limit, read from the wallet on the network.
  const [room, setRoom] = useState<{ left: bigint; limit: bigint; resetsAt: number } | null>(null);
  useEffect(() => {
    loadLiveDeskCached()
      .then((l) => {
        // Each currency has its own limit.
        const s = l && l.status.currencies.find((c) => c.unit === (inv.unit || l.record.asset.unit));
        if (s) setRoom({ left: s.limit - s.used - BigInt(inv.amount) - fee, limit: s.limit, resetsAt: s.resetsAt });
      })
      .catch(() => undefined);
  }, [inv.amount, inv.unit, fee]);
  const items: { state: "ok" | "bad" | "wait"; text: string }[] = !tx || !r
    ? [{ state: "wait", text: "Reading the payment…" }]
    : [
        lines
          ? paysLines(r.supplierPaid, lines)
            ? { state: "ok", text: `All ${lines.length} payments are exactly as listed, ${money(inv.amount, inv.unit)} in all` }
            : { state: "bad", text: "The payments are not the ones listed" }
          : r.supplierPaid.length === 1 && r.supplierPaid[0].address === inv.supplierAddress && r.supplierPaid[0].amount === BigInt(inv.amount)
            ? { state: "ok", text: `${supplier} is paid exactly ${money(inv.amount, inv.unit)}` }
            : { state: "bad", text: `The amount or the supplier is not what the invoice says` },
        r.feePaid === fee
          ? { state: "ok", text: `The Mensa fee is ${money(fee, inv.unit)}, as agreed` }
          : { state: "bad", text: `The Mensa fee is ${money(r.feePaid, inv.unit)}, expected ${units(fee)}` },
        tx.receipt && tx.receipt.hash.toLowerCase() === inv.fileHash.toLowerCase() && tx.receipt.id === inv.invoiceNumber
          ? { state: "ok", text: "The invoice is recorded with the payment, so anyone can prove it later" }
          : { state: "bad", text: "The invoice is not recorded correctly with the payment" },
        r.strangers.length === 0
          ? { state: "ok", text: "No money goes to anyone else" }
          : { state: "bad", text: `Money would also go to ${r.strangers.length} address${r.strangers.length > 1 ? "es" : ""} you do not know` },
        ...(room && inv.status !== "paid"
          ? [
              room.left >= 0n
                ? { state: "ok" as const, text: `${units(room.left)} of the ${money(room.limit, inv.unit)} daily limit is left after this payment (it starts again ${timeUntil(room.resetsAt)})` }
                : { state: "bad" as const, text: `This is over today's limit by ${money(-room.left, inv.unit)}: the wallet will refuse it until the limit starts again ${timeUntil(room.resetsAt)}` },
            ]
          : []),
      ];
  const asset = inv.unit || deployment?.asset.unit;
  const payees = new Set(lines?.map((l) => l.supplierAddress) ?? [inv.supplierAddress]);
  const supplierOuts = tx ? tx.outputs.filter((o) => payees.has(o.address)) : [];
  const supplierOnlyAsset = supplierOuts.length > 0 && supplierOuts.every((o) => o.assets.length > 0 && o.assets.every((a) => a.unit === asset));
  const paid = r && r.supplierPaid.length === 1 ? r.supplierPaid[0] : null;
  const maxFee = deployment?.desk.config.maxFee;
  const ada = (l: bigint) => `${(Number(l) / 1e6).toFixed(3)} ADA`;
  const rows: { what: string; invoice: string; actual: string; same: boolean | null }[] =
    tx && r
      ? [
          ...(lines
            ? [
                { what: "Payments", invoice: `${lines.length}`, actual: `${r.supplierPaid.length}`, same: paysLines(r.supplierPaid, lines) },
                { what: "Amount to suppliers", invoice: money(inv.amount, inv.unit), actual: money(r.supplierPaid.reduce((n, p) => n + p.amount, 0n), inv.unit), same: r.supplierPaid.reduce((n, p) => n + p.amount, 0n) === BigInt(inv.amount) },
              ]
            : [
                { what: "Supplier", invoice: supplier, actual: paid ? nameOf(paid.address) : "not one supplier", same: paid?.address === inv.supplierAddress },
                { what: "Amount to supplier", invoice: money(inv.amount, inv.unit), actual: paid ? money(paid.amount, inv.unit) : "-", same: paid ? paid.amount === BigInt(inv.amount) : false },
              ]),
          {
            what: "Asset",
            invoice: currency.symbol,
            actual: supplierOnlyAsset ? currency.symbol : "a different asset",
            same: supplierOnlyAsset,
          },
          { what: "Mensa fee", invoice: money(fee, inv.unit), actual: money(r.feePaid, inv.unit), same: r.feePaid === fee },
          {
            what: "Network fee",
            invoice: maxFee ? `up to ${ada(BigInt(maxFee))}` : "-",
            actual: ada(tx.feeLovelace),
            same: maxFee ? tx.feeLovelace <= BigInt(maxFee) : null,
          },
          ...(room && inv.status !== "paid"
            ? [{ what: "Daily limit left after this", invoice: `${money(room.limit, inv.unit)} a day`, actual: money(room.left < 0n ? 0n : room.left, inv.unit), same: room.left >= 0n }]
            : []),
        ]
      : [];
  const differs = rows.some((x) => x.same === false);
  return (
    <div className="card" style={{ display: "grid", gap: 18 }}>
      <div>
        <h2 className="section-title">Review before you approve</h2>
        <p className="subtle">Mensa read the payment itself, in this browser, and compared it with the invoice.</p>
      </div>
      {decoded && "error" in decoded && <Notice kind="bad">{decoded.error}</Notice>}
      {rows.length > 0 && (
        <div>
          <table className="compare">
            <thead>
              <tr>
                <th></th>
                <th>The invoice says</th>
                <th>The payment does</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.what} className={x.same === false ? "bad" : ""}>
                  <td>{x.what}</td>
                  <td>{x.invoice}</td>
                  <td>{x.actual}</td>
                  <td>{x.same === null ? "" : x.same ? "✓" : "!"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="help" style={{ marginTop: 10 }}>
            {differs ? "The payment differs from what was proposed. Do not approve it." : "The payment is the same as the one proposed: nothing has changed since the invoice was registered."}
          </p>
        </div>
      )}
      <ul className="checks">
        {items.map((it, i) => (
          <motion.li key={i} className={it.state === "bad" ? "bad" : it.state === "wait" ? "wait" : ""} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.06 }}>
            <span className="mark">{it.state === "ok" ? "✓" : it.state === "bad" ? "!" : "…"}</span>
            <span>{it.text}</span>
          </motion.li>
        ))}
      </ul>
      {check && !check.ok && (
        <Notice kind="bad" title="Do not approve this payment">
          It does not match the invoice. Ask whoever prepared it to withdraw it and start again.
        </Notice>
      )}
      {check?.ok && (
        <Notice kind="good" title="This matches the invoice">
          The desk's own rules are checked again by the network when the payment is sent.
        </Notice>
      )}
      {!deskConfigured && (
        <Notice kind="warn" title="This desk is not set up in the app">
          The app does not know the desk's addresses yet, so it will not let anyone approve.
        </Notice>
      )}
      {tx && (
        <details className="more">
          <summary>Technical details</summary>
          <div style={{ display: "grid", gap: 10 }}>
            {tx.outputs.map((o, n) => {
              const held = (currencies.length ? currencies.map((c) => c.unit) : [config.assetUnit])
                .map((u) => ({ unit: u, q: o.assets.filter((a) => a.unit === u).reduce((s, a) => s + a.quantity, 0n) }))
                .filter((x) => x.q > 0n);
              return (
                <div className="out-row" key={n}>
                  <div>
                    <small>{nameOf(o.address)}</small>
                    <span className="mono">{short(o.address, 18, 8)}</span>
                  </div>
                  <b>{held.length > 0 ? held.map((x) => money(x.q, x.unit)).join(" + ") : `${units(o.lovelace)} ₳`}</b>
                </div>
              );
            })}
            <div className="out-row">
              <div>
                <small>Invoice fingerprint</small>
                <span className="mono">{tx.receipt ? short(tx.receipt.hash, 16, 8) : "none"}</span>
              </div>
            </div>
          </div>
        </details>
      )}
    </div>
  );
}

const WINDOWS = [
  { h: 1, label: "1 hour" },
  { h: 2, label: "2 hours" },
  { h: 4, label: "4 hours" },
  { h: 24, label: "1 day" },
];

/** Whether the prepared payment reads desk settings that have since been replaced. */
function useOutdated(inv: InvoiceView): boolean {
  const [outdated, setOutdated] = useState(false);
  useEffect(() => {
    setOutdated(false);
    if (!inv.unsignedTx || inv.status === "paid") return;
    void Promise.all([loadLiveDeskCached(), import("@meshsdk/core-cst")])
      .then(([live, cst]) => {
        const refs = cst.deserializeTx(inv.unsignedTx!).body().referenceInputs()?.values() ?? [];
        if (live) setOutdated(!refs.some((r) => `${r.transactionId()}#${r.index()}` === live.settingsRef));
      })
      .catch(() => undefined);
  }, [inv.unsignedTx, inv.status]);
  return outdated;
}

function Build({ inv, desk, wallet, reload }: { inv: InvoiceView; desk: DeskRecord; wallet: Wallet | null; reload: () => Promise<void> }) {
  const { roleOf } = useDirectory();
  const [hours, setHours] = useState(2);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!deployment) return null;

  const role = roleOf(wallet?.keyHash);
  const isApprover = role?.kind === "approver" || (role?.kind === "admin" && role.approver);
  const wrongNetwork = wallet !== null && wallet.networkId !== deployment.networkId;
  const why = !wallet
    ? "Connect your wallet first. Use the wallet of one of the approvers."
    : wrongNetwork
      ? "Your wallet is on the wrong network. Switch it to the Cardano preprod test network."
      : !isApprover
        ? "Only an approver can send a payment for approval. Connect an approver's wallet."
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
        unit: inv.unit,
        lines: inv.lines,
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
      const m = e instanceof Error ? e.message : "Could not prepare the payment.";
      if (m.includes("script evaluation failed") && deployment) {
        const { refusingRule } = await import("@mensa/deploy/build");
        const rule = refusingRule(m, deployment);
        setErr(rule && REFUSAL[rule] ? `The desk's rules refuse this payment. ${REFUSAL[rule]}` : "The desk's rules refuse this payment.");
      } else if (/out of date/i.test(m)) {
        setErr("The supplier list was changed and this page has not caught up. Reload the page and try again.");
      } else {
        setErr(friendly(e));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Reveal>
      <div className="card" style={{ display: "grid", gap: 18 }}>
        <div>
          <h2 className="section-title">Send for approval</h2>
          <p className="subtle">
            Mensa checks this payment against the desk's rules first, so one the rules would refuse never reaches the approvers. {desk.threshold} of {desk.approvers.length} approvers then need to approve it.
          </p>
        </div>
        <div className="field">
          <label htmlFor="bhrs">How long can approvers take?</label>
          <select id="bhrs" className="input" value={hours} onChange={(e) => setHours(Number(e.target.value))} style={{ maxWidth: 220 }}>
            {WINDOWS.map((w) => (
              <option key={w.h} value={w.h}>
                {w.label}
              </option>
            ))}
          </select>
          <span className="help">The desk's daily limit resets at midnight UTC, so a request is shortened if it would run past that.</span>
        </div>
        {err && <Notice kind="bad">{err}</Notice>}
        <div style={{ display: "grid", gap: 8 }}>
          <div>
            <button className="btn btn-aqua btn-lg" disabled={busy || why !== null} onClick={() => void build()} aria-busy={Boolean(busy)}>
              {busy ? "Checking the rules…" : "Send for approval"} <Arrow />
            </button>
          </div>
          {why && <span className="help">{why}</span>}
        </div>
      </div>
    </Reveal>
  );
}

function Attach({ inv, desk, reload }: { inv: InvoiceView; desk: DeskRecord; reload: () => Promise<void> }) {
  const { nameOf } = useDirectory();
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
      setErr(e2 instanceof Error ? e2.message : "Could not attach the payment.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit}>
      <p className="subtle">For developers: paste an unsigned transaction built by other software. The same checks run on it before anyone can approve.</p>
      <div className="field">
        <label htmlFor="tx">Unsigned transaction (hex)</label>
        <textarea id="tx" className="textarea" value={tx} onChange={(e) => setTx(e.target.value)} required spellCheck={false} />
      </div>
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 8 }}>
        <legend className="help" style={{ marginBottom: 8, padding: 0 }}>
          Who must approve (at least {desk.threshold})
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
            {nameOf(k)}
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor="hrs">Hours to approve</label>
        <input id="hrs" className="input" type="number" min={1} max={72} value={hours} onChange={(e) => setHours(Number(e.target.value))} style={{ maxWidth: 120 }} />
      </div>
      {err && <Notice kind="bad">{err}</Notice>}
      <div>
        <button className="btn btn-cloud" disabled={busy || !tx.trim() || signers.size < desk.threshold} aria-busy={Boolean(busy)}>
          {busy ? "Attaching…" : "Attach and send for approval"}
        </button>
      </div>
    </form>
  );
}

export function goInvoice(id: string) {
  go(`/desk/invoice/${id}`);
}
