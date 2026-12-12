import { Reveal } from "../components/ui";
import { Link } from "../lib/router";

// Who does what. A first-time visitor should be able to tell, in a minute, which of these they are.

const ROLES = [
  {
    tag: "You set it up",
    name: "Administrator",
    text: "Makes the desk, chooses the approvers and the supplier list, and sets the daily limit. Can pause every payment with one action. Needs a wallet and a little test ADA.",
    cta: { to: "/start", label: "Make a desk" },
  },
  {
    tag: "You sign off",
    name: "Approver",
    text: "Sees each payment as the network will, checks the supplier, amount and fee against the invoice, and approves in their own wallet. The desk needs enough of them to agree.",
    cta: { to: "/desk", label: "See the approver view" },
  },
  {
    tag: "You pay in",
    name: "Customer",
    text: "Gets a link from the desk, connects a wallet and pays an invoice in USDCx. No account, no sign-up. The desk marks it paid when the network shows it.",
    cta: { to: "/audit", label: "How a payment is checked" },
  },
  {
    tag: "You check",
    name: "Auditor or member",
    text: "Opens the public page to see the balance, rules and every payment, and checks any payment against the network without trusting us. Needs no wallet.",
    cta: { to: "/treasury", label: "Open the public page" },
  },
];

export function Roles() {
  return (
    <section className="section" id="roles">
      <div className="wrap">
        <Reveal>
          <div className="sec-head">
            <h2 className="display">
              Four ways
              <br />
              to use a desk.
            </h2>
            <div>
              <p>One desk, four kinds of people. Pick the one that sounds like you.</p>
            </div>
          </div>
        </Reveal>
        <div className="roles-grid">
          {ROLES.map((r, i) => (
            <Reveal key={r.name} delay={i * 0.05}>
              <div className="role-card">
                <span className="tag">{r.tag}</span>
                <h3>{r.name}</h3>
                <p>{r.text}</p>
                <Link to={r.cta.to} className="btn btn-cloud btn-sm" style={{ justifySelf: "start" }}>
                  {r.cta.label}
                </Link>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
