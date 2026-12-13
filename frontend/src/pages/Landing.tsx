import { motion, useReducedMotion } from "motion/react";

import { HeroDiagram } from "../components/HeroDiagram";
import { Marquee } from "../components/Chrome";
import { Arrow, Reveal } from "../components/ui";
import { OwnDeskButton } from "../components/OpenDesk";
import { ownDesk } from "../lib/deployment";
import { go, Link } from "../lib/router";
import { config } from "../config";
import { AuditTeaser } from "../sections/AuditTeaser";
import { CapGauge } from "../sections/CapGauge";
import { Edges } from "../sections/Edges";
import { HowItWorks } from "../sections/HowItWorks";
import { Pricing } from "../sections/Pricing";
import { Roles } from "../sections/Roles";
import { Rules } from "../sections/Rules";
import { TryBreak } from "../sections/TryBreak";

const LINES = ["Pay suppliers.", "The wallet checks", "the rules."];

export function Landing() {
  const reduce = useReducedMotion();
  return (
    <>
      <section className="hero">
        <div className="wrap hero-grid">
          <div className="hero-copy">
            <h1 className="display-hero" aria-label={LINES.join(" ")}>
              {LINES.map((l, i) => (
                <span className="hero-title-line" key={l} aria-hidden>
                  <motion.span
                    initial={reduce ? false : { y: "105%" }}
                    animate={{ y: 0 }}
                    transition={{ duration: 0.9, delay: 0.12 * i, ease: [0.2, 0.8, 0.2, 1] }}
                  >
                    {i === 2 ? <span className="hl">the rules.</span> : l}
                  </motion.span>
                </span>
              ))}
            </h1>
            <motion.p
              className="lede"
              initial={reduce ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.55, duration: 0.7 }}
            >
              Mensa is a stablecoin payment desk for organisations on Cardano. Approvals, a supplier list, an asset list, a spending cap and the 0.5% fee
              are enforced by the wallet itself, so a payment that breaks them is not a mistake someone can make.
            </motion.p>
            <motion.div
              className="hero-actions"
              initial={reduce ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.7, duration: 0.7 }}
            >
              {ownDesk() ? (
                <>
                  <OwnDeskButton className="btn btn-aqua">
                    Open your desk <Arrow />
                  </OwnDeskButton>
                  <button className="btn btn-cloud" onClick={() => go("/start")}>
                    Make another desk
                  </button>
                </>
              ) : (
                <button className="btn btn-aqua" onClick={() => go("/start")}>
                  Make your own desk <Arrow />
                </button>
              )}
              <Link to="/demo" className="btn btn-cloud">
                Try the demo, no wallet
              </Link>
              <Link to="/audit" className="btn btn-cloud">
                Audit a payment
              </Link>
            </motion.div>
            <motion.div
              className="caps"
              initial={reduce ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ delay: 0.95, duration: 0.8 }}
            >
              {["M-of-N approvals", "Test USDCx (mock) on preprod", "Open source"].map((c) => (
                <span className="cap" key={c}>
                  <span className="tile" />
                  {c}
                </span>
              ))}
            </motion.div>
          </div>
          <motion.div initial={reduce ? false : { opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 0.25, duration: 1, ease: [0.2, 0.8, 0.2, 1] }}>
            <HeroDiagram />
            <p className="slate" style={{ textAlign: "center", fontSize: 12, margin: "8px 0 0" }}>
              Illustration with sample figures.
            </p>
          </motion.div>
        </div>
      </section>

      <Marquee />
      <TryBreak />
      <Roles />
      <Rules />
      <CapGauge />
      <AuditTeaser />
      <HowItWorks />
      <Pricing />
      <Edges />

      <section className="section-tight" style={{ paddingBottom: 96 }}>
        <div className="wrap">
          <Reveal>
            <div className="cta">
              <h2 className="display-inverse" style={{ maxWidth: 640, position: "relative", zIndex: 1 }}>
                Put the rules where the money is.
              </h2>
              <p style={{ color: "rgba(255,255,255,0.6)", fontSize: 16, maxWidth: 520, margin: "20px 0 32px", position: "relative", zIndex: 1 }}>
                The contracts, the backend and this app are open source. Read the specification, run the tests, or try a payment on your own devnet.
              </p>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", position: "relative", zIndex: 1 }}>
                {ownDesk() ? (
                  <OwnDeskButton className="btn btn-aqua">
                    Open your desk <Arrow />
                  </OwnDeskButton>
                ) : (
                  <Link to="/start" className="btn btn-aqua">
                    Make your own desk <Arrow />
                  </Link>
                )}
                <Link to="/demo" className="btn btn-ghost-dark">
                Try the demo, no wallet
              </Link>
                <a className="btn btn-ghost-dark" href={config.repoUrl} target="_blank" rel="noreferrer">
                  View the source
                </a>
              </div>
            </div>
          </Reveal>
        </div>
      </section>
    </>
  );
}
