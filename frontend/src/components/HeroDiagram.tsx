import { motion, useMotionValue, useReducedMotion, useSpring, useTransform } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { Check } from "./ui";

// The hero visual: overlapping technical sheets for an invoice, the approvers
// and the desk, with a payment moving through them in a loop. Sample figures.

const STEPS = 12;

function useStep(): number {
  const reduce = useReducedMotion();
  const [step, setStep] = useState(reduce ? 9 : 0);
  useEffect(() => {
    if (reduce) return;
    const id = setInterval(() => setStep((s) => (s + 1) % STEPS), 800);
    return () => clearInterval(id);
  }, [reduce]);
  return step;
}

function Layer({
  depth,
  children,
  float = 6,
  delay = 0,
  style,
  mx,
  my,
}: {
  depth: number;
  children: ReactNode;
  float?: number;
  delay?: number;
  style: React.CSSProperties;
  mx: ReturnType<typeof useSpring>;
  my: ReturnType<typeof useSpring>;
}) {
  const x = useTransform(mx, (v) => v * depth);
  const y = useTransform(my, (v) => v * depth);
  const reduce = useReducedMotion();
  return (
    <motion.div style={{ position: "absolute", x, y, ...style }}>
      <motion.div
        animate={reduce ? undefined : { y: [0, -float, 0] }}
        transition={{ duration: 6 + delay, repeat: Infinity, ease: "easeInOut", delay }}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}

export function HeroDiagram() {
  const step = useStep();
  const ref = useRef<HTMLDivElement>(null);
  const px = useMotionValue(0);
  const py = useMotionValue(0);
  const mx = useSpring(px, { stiffness: 90, damping: 18 });
  const my = useSpring(py, { stiffness: 90, damping: 18 });
  const reduce = useReducedMotion();

  const approvals = Math.min(2, Math.max(0, step - 1)); // steps 2 and 3 light A and B
  const rule = (i: number) => step >= 4 + i;
  const paid = step >= 9;

  const rules: [string, string][] = [
    ["2 of 3 approvers signed", ""],
    ["Supplier is on the allow-list", ""],
    ["Asset is USDCx", ""],
    ["Within the 24h cap", "50.25 / 500"],
    ["Network fee under ceiling", "0.19"],
  ];

  return (
    <div
      ref={ref}
      className="stage"
      onPointerMove={(e) => {
        if (reduce || !ref.current) return;
        const r = ref.current.getBoundingClientRect();
        px.set(((e.clientX - r.left) / r.width - 0.5) * 36);
        py.set(((e.clientY - r.top) / r.height - 0.5) * 28);
      }}
      onPointerLeave={() => {
        px.set(0);
        py.set(0);
      }}
      aria-label="Illustration of an invoice, approvers and the desk's rules checking a payment"
      role="img"
    >
      {/* route lines */}
      <svg className="route" viewBox="0 0 560 560" fill="none" aria-hidden>
        <defs>
          <linearGradient id="sweep" x1="0" y1="0" x2="1" y2="0">
            <stop offset="52%" stopColor="#07cddf" />
            <stop offset="100%" stopColor="#9eed15" />
          </linearGradient>
        </defs>
        {[
          "M130 196 C 130 240, 170 236, 190 262",
          "M440 180 C 440 230, 400 236, 372 262",
          "M200 470 C 200 490, 150 490, 120 512",
          "M360 470 C 360 490, 410 490, 440 512",
        ].map((d, i) => (
          <g key={i}>
            <path d={d} stroke="#d4d4d8" strokeWidth="1.5" strokeDasharray="3 5" />
            <motion.path
              d={d}
              stroke="url(#sweep)"
              strokeWidth="2.5"
              strokeLinecap="round"
              initial={{ pathLength: 0, opacity: 0 }}
              animate={{
                pathLength: i < 2 ? (step >= 1 ? 1 : 0) : paid ? 1 : 0,
                opacity: i < 2 ? (step >= 1 ? 1 : 0) : paid ? 1 : 0,
              }}
              transition={{ duration: 0.7, ease: "easeOut" }}
            />
          </g>
        ))}
      </svg>

      {/* invoice sheet */}
      <Layer depth={0.5} mx={mx} my={my} delay={0.3} style={{ left: 0, top: 44, width: 252, zIndex: 1 }}>
        <div className="sheet" style={{ transform: "rotate(-5deg)" }}>
          <div className="sheet-label">
            <span>Invoice</span>
            <span>INV-0042</span>
          </div>
          <div className="sheet-lines">
            <i style={{ width: "72%" }} />
            <i style={{ width: "90%" }} />
            <i style={{ width: "58%" }} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "end", marginTop: 16 }}>
            <div>
              <div className="slate" style={{ fontSize: 11 }}>
                Amount
              </div>
              <div style={{ fontFamily: "var(--font-display)", fontSize: 26, letterSpacing: "-0.04em" }}>50.00 USDCx</div>
            </div>
          </div>
          <div style={{ marginTop: 12 }}>
            <span className="chip">sha256 9f2c…e41a</span>
          </div>
        </div>
      </Layer>

      {/* approvals sheet */}
      <Layer depth={0.9} mx={mx} my={my} delay={0.8} style={{ right: 0, top: 24, width: 230, zIndex: 2 }}>
        <div className="sheet cloud" style={{ transform: "rotate(4deg)" }}>
          <div className="sheet-label">
            <span>Approvals</span>
            <span>2 of 3</span>
          </div>
          <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
            {["A", "B", "C"].map((n, i) => (
              <motion.div
                key={n}
                className={`avatar ${i < approvals ? "on" : ""}`}
                animate={i < approvals ? { scale: [1, 1.18, 1] } : { scale: 1 }}
                transition={{ duration: 0.5 }}
              >
                {i < approvals ? <Check size={13} /> : n}
              </motion.div>
            ))}
          </div>
          <div style={{ marginTop: 16, display: "flex", gap: 6, flexWrap: "wrap" }}>
            <span className="chip">window 2h</span>
            <span className={`chip ${approvals >= 2 ? "chip-aqua" : ""}`}>{approvals >= 2 ? "quorum" : "waiting"}</span>
          </div>
        </div>
      </Layer>

      {/* desk core */}
      <Layer depth={1.6} mx={mx} my={my} float={4} style={{ left: 64, top: 258, width: 336, zIndex: 4 }}>
        <div className="core">
          <div className="sheet-label" style={{ marginBottom: 8 }}>
            <span>Mensa desk</span>
            <span className="mono">{paid ? "accepted" : "checking"}</span>
          </div>
          {rules.map(([label, val], i) => (
            <div key={label} className={`rule-row ${rule(i) ? "on" : ""}`}>
              <span className="dot">{rule(i) && <Check size={10} />}</span>
              <span>{label}</span>
              {val && <span className="val">{val}</span>}
            </div>
          ))}
        </div>
      </Layer>

      {/* outputs */}
      <Layer depth={2.1} mx={mx} my={my} float={5} delay={0.5} style={{ left: 8, top: 496, zIndex: 5 }}>
        <motion.div className={`chip ${paid ? "chip-aqua" : ""}`} animate={{ scale: paid ? [1, 1.08, 1] : 1 }} style={{ padding: "8px 12px", fontSize: 12 }}>
          Supplier · 50.00
        </motion.div>
      </Layer>
      <Layer depth={2.1} mx={mx} my={my} float={5} delay={1.1} style={{ left: 406, top: 496, zIndex: 5 }}>
        <motion.div className={`chip ${paid ? "chip-aqua" : ""}`} animate={{ scale: paid ? [1, 1.08, 1] : 1 }} style={{ padding: "8px 12px", fontSize: 12 }}>
          Treasury · 0.25
        </motion.div>
      </Layer>
      <Layer depth={2.4} mx={mx} my={my} float={4} delay={0.2} style={{ left: 190, top: 510, zIndex: 5 }}>
        <motion.div className="chip chip-dark" animate={{ opacity: paid ? 1 : 0.35 }} style={{ padding: "8px 12px", fontSize: 12 }}>
          receipt · invoice hash
        </motion.div>
      </Layer>
    </div>
  );
}
