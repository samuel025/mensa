import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";

import { GlowCard, Reveal } from "../components/ui";

type Line = { ok: boolean; text: string; note?: string };
type Rule = {
  id: string;
  name: string;
  summary: string;
  breach: string;
  good: Line[];
  bad: Line[];
};

const RULES: Rule[] = [
  {
    id: "approvals",
    name: "Approvals",
    summary: "A payment needs signatures from enough of the named approvers: two of three, or whatever the desk is set to. The approver list lives in a Settings output the wallet reads on every spend.",
    breach: "One approver signs and tries to send alone. The chain refuses the transaction because the quorum is missing.",
    good: [
      { ok: true, text: "signed by", note: "A, B" },
      { ok: true, text: "quorum", note: "2 of 3" },
    ],
    bad: [
      { ok: true, text: "signed by", note: "A" },
      { ok: false, text: "quorum", note: "1 of 3, needs 2" },
    ],
  },
  {
    id: "suppliers",
    name: "Supplier allow-list",
    summary: "Every output of a payment must go to a listed supplier, to the treasury for the fee, or back to the wallet. A new supplier is a deliberate, approved change to the list, not a field someone types into a form.",
    breach: "An invoice is edited so the money goes to a different account. That address is not on the list, so the wallet refuses to spend.",
    good: [
      { ok: true, text: "output 0", note: "supplier, listed" },
      { ok: true, text: "output 1", note: "treasury" },
      { ok: true, text: "output 2", note: "back to wallet" },
    ],
    bad: [
      { ok: false, text: "output 0", note: "addr1q…x8k, not listed" },
      { ok: true, text: "output 1", note: "treasury" },
    ],
  },
  {
    id: "asset",
    name: "Asset allow-list",
    summary: "The desk pays in USDCx and nothing else. Other tokens and NFTs held by the wallet cannot leave in a payment, however the transaction is built.",
    breach: "A transaction tries to carry out some other token along with the payment. The asset list does not include it, so it fails.",
    good: [
      { ok: true, text: "USDCx leaves", note: "50.25" },
      { ok: true, text: "other assets", note: "none" },
    ],
    bad: [
      { ok: true, text: "USDCx leaves", note: "50.25" },
      { ok: false, text: "other assets", note: "1 foreign token" },
    ],
  },
  {
    id: "cap",
    name: "Spending cap",
    summary: "A ceiling per period, for example 500 USDCx a day. The running total is kept in the wallet's own datum and the rule checks that the new total is exactly the old one plus this payment, so a transaction cannot write a smaller number.",
    breach: "A payment would take the day's total to 501. A falsified total that claims less was spent is rejected too. Both are checked on the devnet.",
    good: [
      { ok: true, text: "spent today", note: "320.00" },
      { ok: true, text: "this payment", note: "+ 50.25" },
      { ok: true, text: "total", note: "370.25 ≤ 500" },
    ],
    bad: [
      { ok: true, text: "spent today", note: "460.00" },
      { ok: true, text: "this payment", note: "+ 50.25" },
      { ok: false, text: "total", note: "510.25 > 500" },
    ],
  },
  {
    id: "treasury",
    name: "Treasury fee",
    summary: "Every payment must carry a 0.5% fee to the treasury in the same transaction. A script reads the outputs and requires it, so there is no way to pay a supplier without paying the fee. (That is the Starter plan. A Business desk pays 0.1% and a monthly charge, required the same way by its own script.)",
    breach: "A payment leaves out the fee, or pays 0.49% instead of 0.5%. The chain refuses it, and this is tested on the devnet.",
    good: [
      { ok: true, text: "paid to suppliers", note: "50.00" },
      { ok: true, text: "fee ≥ 0.5%", note: "0.25 to treasury" },
    ],
    bad: [
      { ok: true, text: "paid to suppliers", note: "50.00" },
      { ok: false, text: "fee ≥ 0.5%", note: "0.00 to treasury" },
    ],
  },
  {
    id: "fee",
    name: "Network fee ceiling",
    summary: "A spend may not pay more than a set network fee. A transaction cannot be padded with a huge fee to drain the ADA that pays for it.",
    breach: "A transaction arrives with an inflated fee. The fee-ceiling script compares it with the limit and the transaction is invalid. The figures here are an example; the limit is set when the desk is created.",
    good: [
      { ok: true, text: "network fee", note: "0.19 ₳" },
      { ok: true, text: "ceiling", note: "3.00 ₳" },
    ],
    bad: [
      { ok: false, text: "network fee", note: "9.00 ₳" },
      { ok: true, text: "ceiling", note: "3.00 ₳" },
    ],
  },
];

export function Rules() {
  const [i, setI] = useState(0);
  const [bad, setBad] = useState(false);
  const r = RULES[i];
  const lines = bad ? r.bad : r.good;
  return (
    <section className="section" id="rules">
      <div className="wrap">
        <Reveal>
          <div className="sec-head">
            <h2 className="display">
              Six rules.
              <br />
              Enforced by the wallet.
            </h2>
            <div>
              <p>The rules are not settings in a web app. They are scripts the wallet runs on every spend, so a payment that breaks one is not a bad request, it is an invalid transaction.</p>
              <p>Pick a rule, then switch to a payment that breaks it.</p>
            </div>
          </div>
        </Reveal>

        <div className="rules-grid">
          <Reveal>
            <div className="rule-list" role="tablist" aria-label="Rules">
              {RULES.map((x, n) => (
                <button
                  key={x.id}
                  className="rule-pick"
                  role="tab"
                  aria-selected={n === i}
                  onClick={() => {
                    setI(n);
                    setBad(false);
                  }}
                >
                  <span className="num">0{n + 1}</span>
                  <span className="tile" />
                  {x.name}
                </button>
              ))}
            </div>
          </Reveal>

          <Reveal delay={0.1}>
            <div className="panel" role="tabpanel">
              <AnimatePresence mode="wait">
                <motion.div
                  key={r.id}
                  initial={{ opacity: 0, y: 14 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.28 }}
                  style={{ display: "grid", gap: 20 }}
                >
                  <h3 className="feature-heading">{r.name}</h3>
                  <p>{r.summary}</p>
                  <p className="breach">{r.breach}</p>
                </motion.div>
              </AnimatePresence>

              <GlowCard className="codecard">
                <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
                  <button className={`btn btn-sm ${!bad ? "btn-aqua" : "btn-ghost-dark"}`} style={{ padding: "8px 12px" }} onClick={() => setBad(false)}>
                    A valid payment
                  </button>
                  <button className={`btn btn-sm ${bad ? "btn-aqua" : "btn-ghost-dark"}`} style={{ padding: "8px 12px" }} onClick={() => setBad(true)}>
                    A payment that breaks it
                  </button>
                </div>
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.div key={`${r.id}-${bad}`} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -12 }} transition={{ duration: 0.22 }}>
                    {lines.map((l, n) => (
                      <motion.div className="ln" key={n} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: n * 0.08 }}>
                        <span className={l.ok ? "ok" : "no"}>{l.ok ? "✓" : "✕"}</span>
                        <span>{l.text}</span>
                        {l.note && <span className="dim">{l.note}</span>}
                      </motion.div>
                    ))}
                    <div className="ln" style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid rgba(255,255,255,0.08)" }}>
                      <span className={bad ? "no" : "ok"}>{bad ? "✕" : "✓"}</span>
                      <span>{bad ? "transaction rejected by the wallet" : "transaction accepted"}</span>
                    </div>
                  </motion.div>
                </AnimatePresence>
              </GlowCard>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
