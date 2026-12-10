import { motion, useMotionValueEvent, useScroll, useSpring } from "motion/react";
import { useRef, useState } from "react";

import { Reveal } from "../components/ui";

const STEPS = [
  { t: "Register", p: "Someone attaches the invoice and its details. The file's SHA-256 is computed in the browser and stored with the amount and supplier.", who: "Requester" },
  { t: "Build", p: "The payment is built as one transaction: the supplier, the 0.5% fee to the treasury, and a receipt carrying the invoice hash.", who: "Requester" },
  { t: "Decode and sign", p: "Each approver's screen decodes the transaction itself and checks the payee, amount, fee and receipt against the invoice. Only then can they sign.", who: "Approvers" },
  { t: "Validate", p: "The wallet runs its five rules on submission. If the quorum, the lists, the cap or the network fee is wrong, the chain rejects it.", who: "The chain" },
  { t: "Receipt", p: "The payment is permanent and findable by the invoice's fingerprint, by anyone who holds the file.", who: "Anyone" },
];

export function HowItWorks() {
  const ref = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start 80%", "end 60%"] });
  const grow = useSpring(scrollYProgress, { stiffness: 90, damping: 24 });
  const [active, setActive] = useState(0);
  useMotionValueEvent(scrollYProgress, "change", (v) => setActive(Math.min(STEPS.length - 1, Math.max(0, Math.floor(v * STEPS.length * 1.02)))));

  return (
    <section className="section band-ink" id="how">
      <div className="wrap">
        <Reveal>
          <div className="sec-head">
            <h2 className="display-inverse">
              How a payment
              <br />
              moves through the desk.
            </h2>
            <div>
              <p>Five steps, and the last two are not a person's decision. They are the wallet's.</p>
            </div>
          </div>
        </Reveal>

        <div className="steps" ref={ref}>
          <div className="steps-line">
            <motion.div style={{ scaleX: grow }} />
          </div>
          {STEPS.map((s, i) => (
            <div key={s.t} className={`step ${i <= active ? "on" : ""}`} style={{ position: "relative" }}>
              <span className="n" style={{ top: -30 }}>
                {i + 1}
              </span>
              <h4>{s.t}</h4>
              <p>{s.p}</p>
              <div className="who">
                <span className={`chip ${i <= active ? "chip-aqua" : "chip-dark"}`} style={{ boxShadow: "none" }}>
                  {s.who}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
