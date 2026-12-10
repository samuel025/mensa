import { Reveal } from "../components/ui";

const EDGES = [
  {
    t: "The owner can close the wallet.",
    p: "The wallet has an admin key, set when it is created. It can change the rules and withdraw everything. Mensa is a control for payments, not protection from the person who holds that key.",
    f: "Put the admin key behind its own multi-signature.",
  },
  {
    t: "Approvers have to read what they sign.",
    p: "The screen decodes the transaction for them, but a person who clicks through without reading defeats it. The wallet's rules still hold the line on amount, supplier and cap.",
    f: "Keep the cap low enough that a mistake is survivable.",
  },
  {
    t: "A receipt is not proof of delivery.",
    p: "The hash proves a payment was made against that exact file. It does not prove the goods arrived or that the invoice was honest. Look-alike metadata on other transactions is flagged, not trusted.",
    f: "Match receipts to delivery in your own process.",
  },
];

export function Edges() {
  return (
    <section className="section">
      <div className="wrap">
        <Reveal>
          <div className="sec-head">
            <h2 className="display">
              What it does
              <br />
              not do.
            </h2>
            <div>
              <p>A control is only useful if you know where it stops. These are the limits, written down before anyone asks.</p>
            </div>
          </div>
        </Reveal>
        <div className="edges">
          {EDGES.map((e, i) => (
            <Reveal key={e.t} delay={i * 0.08}>
              <div className="edge" style={{ height: "100%" }}>
                <span className="tile" />
                <h4>{e.t}</h4>
                <p>{e.p}</p>
                <p className="fix">{e.f}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
