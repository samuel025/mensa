import { BUSINESS_PLAN, COLLECTION_FEE_BPS } from "@mensa/plan";

import { Arrow, Reveal } from "../components/ui";
import { committedDeployment } from "../lib/deployment";
import { Link } from "../lib/router";

// The two plans and what else it costs. Every rate here is one a desk's own rules enforce.

const starterBps = committedDeployment?.desk.config.feeBps ?? 50;
const monthly = BUSINESS_PLAN.monthly.fee / 1e6;
/** Monthly supplier payments above which Business costs less than Starter. */
const breakEven = Math.round(monthly / ((starterBps - BUSINESS_PLAN.feeBps) / 10_000));

const PLANS = [
  {
    tag: "Small or occasional payments",
    name: "Starter",
    price: `${starterBps / 100}%`,
    text: "of every supplier payment. No monthly charge, so a month without payments costs nothing. Holds up to two currencies.",
    cta: { to: "/start", label: "Make a Starter desk" },
  },
  {
    tag: `Over ${breakEven.toLocaleString("en-US")} USDCx a month`,
    name: "Business",
    price: `${BUSINESS_PLAN.feeBps / 100}% + ${monthly}`,
    text: `of every supplier payment, plus ${monthly} USDCx with the first payment in each 30 days. No payments, no charge. One currency.`,
    cta: { to: "/start?plan=business", label: "Make a Business desk" },
  },
];

export function Pricing() {
  return (
    <section className="section" id="pricing">
      <div className="wrap">
        <Reveal>
          <div className="sec-head">
            <h2 className="display">
              Pricing.
              <br />
              Paid by the rules.
            </h2>
            <div>
              <p>No invoices from us and no card on file. Each fee is a rule of the desk, taken inside the transaction it belongs to.</p>
              <p>You choose the plan when you make a desk.</p>
            </div>
          </div>
        </Reveal>
        <div className="roles-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
          {PLANS.map((p, i) => (
            <Reveal key={p.name} delay={i * 0.05}>
              <div className="role-card" style={{ height: "100%" }}>
                <span className="tag">{p.tag}</span>
                <h3>{p.name}</h3>
                <b style={{ fontSize: 40, lineHeight: 1.1 }}>{p.price}</b>
                <p>{p.text}</p>
                <Link to={p.cta.to} className="btn btn-cloud btn-sm" style={{ justifySelf: "start" }}>
                  {p.cta.label} <Arrow />
                </Link>
              </div>
            </Reveal>
          ))}
        </div>
        <Reveal delay={0.1}>
          <p style={{ marginTop: 24, maxWidth: 760, fontSize: 16 }}>
            <b>Getting paid, on both plans: {COLLECTION_FEE_BPS / 100}%</b> of money others pay into your desk, taken from what arrives. Your administrator's own top-ups are free, and so is withdrawing.
          </p>
          <p className="slate" style={{ marginTop: 8, maxWidth: 760, fontSize: 14 }}>
            The Cardano network has its own costs, which are not ours: making a desk takes about 160 test ADA, most of it a deposit you get back by closing the desk, and each payment spends a few ADA. This is the test network, so no real money is charged.
          </p>
        </Reveal>
      </div>
    </section>
  );
}
