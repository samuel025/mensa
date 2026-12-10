import { motion } from "motion/react";
import { useState } from "react";

import { Reveal } from "../components/ui";
import { units } from "../lib/format";

// Sample figures: 500 USDCx a day, 320 already spent, 0.5% fee.
const CAP = 500_000_000n;
const SPENT = 320_000_000n;
const BPS = 50n;
const R = 108;
const C = 2 * Math.PI * R;

export function CapGauge() {
  const [pay, setPay] = useState(60);
  const amount = BigInt(pay) * 1_000_000n;
  const fee = (amount * BPS) / 10_000n;
  const total = amount + fee;
  const after = SPENT + total;
  const over = after > CAP;

  const spentFrac = Number(SPENT) / Number(CAP);
  const payFrac = Math.min(Number(total) / Number(CAP), 1 - spentFrac + (over ? 0.06 : 0));

  return (
    <section className="section">
      <div className="wrap">
        <Reveal>
          <div className="sec-head">
            <h2 className="display">
              A ceiling the
              <br />
              wallet remembers.
            </h2>
            <div>
              <p>The cap counts the payment and its fee together, and the running total is stored in the wallet itself. Nothing in a database can be edited to make room.</p>
              <p>Drag the slider. Sample figures: a 500 USDCx daily cap with 320 already spent.</p>
            </div>
          </div>
        </Reveal>

        <div className="gauge-wrap">
          <Reveal>
            <div className="gauge-card">
              <svg width="300" height="300" viewBox="0 0 300 300" role="img" aria-label={`Cap used: ${units(after)} of ${units(CAP)}`}>
                <circle cx="150" cy="150" r={R} fill="none" stroke="#d4d4d8" strokeWidth="22" opacity="0.6" />
                <motion.circle
                  cx="150"
                  cy="150"
                  r={R}
                  fill="none"
                  stroke="#27272a"
                  strokeWidth="22"
                  strokeLinecap="butt"
                  transform="rotate(-90 150 150)"
                  initial={{ strokeDasharray: `0 ${C}` }}
                  whileInView={{ strokeDasharray: `${spentFrac * C} ${C}` }}
                  viewport={{ once: true }}
                  transition={{ duration: 1.1, ease: [0.2, 0.8, 0.2, 1] }}
                />
                <motion.circle
                  cx="150"
                  cy="150"
                  r={R}
                  fill="none"
                  strokeWidth="22"
                  transform={`rotate(${-90 + spentFrac * 360} 150 150)`}
                  animate={{ strokeDasharray: `${payFrac * C} ${C}`, stroke: over ? "#e5484d" : "#07cddf" }}
                  transition={{ type: "spring", stiffness: 140, damping: 22 }}
                />
              </svg>
              <div className="gauge-center">
                <div>
                  <b>{over ? "Over" : units(CAP - after).replace(/\.00$/, "")}</b>
                  <span className="slate" style={{ fontSize: 13 }}>
                    {over ? `by ${units(after - CAP)}` : "left today"}
                  </span>
                </div>
              </div>
            </div>
          </Reveal>

          <Reveal delay={0.1}>
            <div className="panel" style={{ minHeight: 0, height: "100%", alignContent: "space-between" }}>
              <div>
                <label htmlFor="pay" className="eyebrow">
                  Payment to a supplier
                </label>
                <div style={{ fontFamily: "var(--font-display)", fontSize: 56, letterSpacing: "-0.05em", lineHeight: 1.1, margin: "8px 0 16px" }}>
                  {pay}.00 <span className="slate" style={{ fontSize: 24 }}>USDCx</span>
                </div>
                <input id="pay" className="range" type="range" min={0} max={250} step={5} value={pay} onChange={(e) => setPay(Number(e.target.value))} />
              </div>

              <div className="stat-grid">
                <div className="stat">
                  <small>0.5% fee</small>
                  <b>{units(fee)}</b>
                </div>
                <div className="stat">
                  <small>Counted against cap</small>
                  <b>{units(total)}</b>
                </div>
                <div className="stat">
                  <small>Day total after</small>
                  <b style={{ color: over ? "#b3262b" : undefined }}>{units(after)}</b>
                </div>
              </div>

              <motion.div
                key={String(over)}
                className={`notice ${over ? "bad" : "good"}`}
                initial={{ opacity: 0, x: over ? [-8, 8, -6, 6, 0] : 0 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.4 }}
              >
                <strong style={{ fontWeight: 600 }}>{over ? "The wallet refuses." : "The wallet accepts."}</strong>
                <span>
                  {over
                    ? `${units(after)} would be over the ${units(CAP)} cap, so no valid transaction exists for this payment today.`
                    : `${units(after)} is within the ${units(CAP)} cap.`}
                </span>
              </motion.div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
