import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";

import { checkAgainstInvoice, type DecodedTx, type InvoiceFacts, type PaymentContext } from "@mensa/rules";

import { Check, GlowCard, Reveal } from "../components/ui";
import { isDemoDesk } from "../lib/deployment";
import { short, units } from "../lib/format";
import { Link } from "../lib/router";

// Sample data. The checks are the same function the approval screen runs on a
// real transaction decoded from its CBOR; here the transaction is made up.

// A payment on the demo desk, made from the web app with two approvers.
const SAMPLE_TX = "985fa9b410118737e1e6a3ca8225b83d5baae5fed40e463befa3cb665e2d1173";
const UNIT = "usdcx";
const WALLET = "addr_test1wz9mensadesk000000000000000000000000000000000000wallet";
const TREASURY = "addr_test1qz7mensatreasury0000000000000000000000000000000000fee";
const SUPPLIER = "addr_test1qp4acmesupplies00000000000000000000000000000000000pay";
const IMPOSTOR = "addr_test1qr0x8kimpostor00000000000000000000000000000000000000k";
const APPROVER = "addr_test1qa1approverchange00000000000000000000000000000000000";
const FILE_HASH = "9f2c1a7be41a5d3c8e0f7a62b94d1c3ee5a07b8d6f4c2a91d03b7e58c6a4f1e2";

const ctx: PaymentContext = {
  walletAddress: WALLET,
  treasuryAddress: TREASURY,
  payerAddresses: [APPROVER],
  assetUnit: UNIT,
  format: (n) => `${units(n)} USDCx`,
};
const facts: InvoiceFacts = { supplierAddress: SUPPLIER, amount: 50_000_000n, fileHash: FILE_HASH, invoiceNumber: "INV-0042", feeBps: 50 };

const TOGGLES = [
  { id: "swap", label: "Swap the supplier" },
  { id: "more", label: "Pay 5 USDCx extra" },
  { id: "fee", label: "Drop the fee" },
  { id: "extra", label: "Add a hidden output" },
  { id: "file", label: "Attach a different file" },
] as const;
type Toggle = (typeof TOGGLES)[number]["id"];

function build(on: Set<Toggle>): DecodedTx {
  const amount = on.has("more") ? 55_000_000n : 50_000_000n;
  const fee = on.has("fee") ? 0n : 250_000n;
  const outputs: DecodedTx["outputs"] = [
    { address: on.has("swap") ? IMPOSTOR : SUPPLIER, lovelace: 2_000_000n, assets: [{ unit: UNIT, quantity: amount }] },
    { address: TREASURY, lovelace: 2_000_000n, assets: fee > 0n ? [{ unit: UNIT, quantity: fee }] : [] },
    { address: WALLET, lovelace: 90_000_000n, assets: [{ unit: UNIT, quantity: 449_750_000n }] },
    { address: APPROVER, lovelace: 8_000_000n, assets: [] },
  ];
  if (on.has("extra")) outputs.push({ address: IMPOSTOR, lovelace: 5_000_000n, assets: [] });
  return {
    outputs,
    feeLovelace: 190_000n,
    requiredSigners: [],
    receipt: { hash: on.has("file") ? "00".repeat(32) : FILE_HASH, id: "INV-0042" },
    validUntilSlot: null,
  };
}

export function TryBreak() {
  const [on, setOn] = useState<Set<Toggle>>(new Set());
  const result = useMemo(() => checkAgainstInvoice(build(on), ctx, facts), [on]);
  const tx = useMemo(() => build(on), [on]);

  const flip = (id: Toggle) =>
    setOn((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const label = (addr: string) =>
    addr === SUPPLIER ? "Supplier" : addr === TREASURY ? "Treasury" : addr === WALLET ? "Desk wallet" : addr === APPROVER ? "Approver change" : "Unknown address";

  return (
    <section className="section band-ink" id="try">
      <div className="wrap">
        <Reveal>
          <div className="sec-head">
            <h2 className="display-inverse">
              Try to slip
              <br />a bad payment through.
            </h2>
            <div>
              <p>Before anyone signs, the approval screen reads the transaction itself, not the invoice form and not the backend, and compares it with the invoice.</p>
              <p>Tamper with the transaction below and watch the check. This runs the same function the app uses, on made-up data.</p>
            </div>
          </div>
        </Reveal>

        <div className="lab">
          <Reveal>
            <GlowCard className="lab-card">
              <h3>The invoice</h3>
              <p className="sub">What the approver expects to pay</p>
              <dl style={{ margin: 0 }}>
                <div className="kv">
                  <dt>Supplier</dt>
                  <dd>{short(SUPPLIER, 14, 6)}</dd>
                </div>
                <div className="kv">
                  <dt>Amount</dt>
                  <dd>{units(facts.amount)} USDCx</dd>
                </div>
                <div className="kv">
                  <dt>Fee</dt>
                  <dd>0.5% → {units((facts.amount * 50n) / 10_000n)} USDCx</dd>
                </div>
                <div className="kv">
                  <dt>File</dt>
                  <dd>sha256 {short(FILE_HASH, 10, 6)}</dd>
                </div>
              </dl>
              <p className="sub" style={{ marginTop: 20, marginBottom: 8 }}>
                Tamper with the transaction
              </p>
              <div className="toggles">
                {TOGGLES.map((t) => (
                  <button key={t.id} className="toggle" aria-pressed={on.has(t.id)} onClick={() => flip(t.id)}>
                    {t.label}
                  </button>
                ))}
              </div>
            </GlowCard>
          </Reveal>

          <Reveal delay={0.1}>
            <GlowCard className="lab-card">
              <h3>Decoded from the transaction</h3>
              <p className="sub">What the approver would be signing</p>
              <div>
                <AnimatePresence initial={false}>
                  {tx.outputs.map((o) => {
                    const token = o.assets.reduce((n, a) => n + a.quantity, 0n);
                    const stranger = label(o.address) === "Unknown address";
                    return (
                      <motion.div
                        key={`${o.address}${token}`}
                        layout
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        className="kv"
                        style={{ gridTemplateColumns: "1fr auto", alignItems: "center", overflow: "hidden" }}
                      >
                        <dt style={{ color: stranger ? "#ff8b8f" : "#fff" }}>
                          {label(o.address)}
                          <span className="mono" style={{ display: "block", color: "rgba(255,255,255,0.4)", fontSize: 11 }}>
                            {short(o.address, 14, 6)}
                          </span>
                        </dt>
                        <dd>{token > 0n ? `${units(token)} USDCx` : `${units(o.lovelace, 6)} ₳`}</dd>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
                <div className="kv" style={{ gridTemplateColumns: "1fr auto" }}>
                  <dt>Receipt hash</dt>
                  <dd>{short(tx.receipt?.hash ?? "none", 10, 6)}</dd>
                </div>
              </div>

              <AnimatePresence mode="wait" initial={false}>
                <motion.div key={result.ok ? "ok" : "bad"} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
                  <div className={`verdict ${result.ok ? "safe" : "unsafe"}`}>
                    {result.ok ? <Check size={18} /> : <span aria-hidden>✕</span>}
                    {result.ok ? "Matches the invoice. Safe to sign." : "Does not match. Do not sign."}
                  </div>
                  {!result.ok && (
                    <div style={{ marginTop: 8 }}>
                      {result.problems.map((p) => (
                        <div className="problem" key={p}>
                          {p}
                        </div>
                      ))}
                    </div>
                  )}
                </motion.div>
              </AnimatePresence>
            </GlowCard>
          </Reveal>
        </div>

        <Reveal>
          <div className="sec-head" style={{ marginTop: 40, marginBottom: 0, display: "block", maxWidth: 760 }}>
            <p>
              <b>That is the approver’s check, run on made-up data.</b> Separately, the wallet’s own scripts on chain refuse a spend that lacks enough
              approvals, pays an unlisted address, moves another asset, goes over the period’s cap, skips the 0.5% fee or pays too high a network fee.
              The chain does not know about invoices: matching the amount, the chosen supplier and the file is the app’s job.
            </p>
            <p>
              {isDemoDesk() ? (
                <Link to={`/verify?tx=${SAMPLE_TX}`} style={{ color: "#fff", textDecoration: "underline" }}>
                  Check a real payment made on preprod
                </Link>
              ) : (
                <a href={`https://preprod.cardanoscan.io/transaction/${SAMPLE_TX}`} target="_blank" rel="noreferrer" style={{ color: "#fff", textDecoration: "underline" }}>
                  See a real payment made on preprod
                </a>
              )}
            </p>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
