import { useState } from "react";

import { Notice } from "../components/bits";
import { API_URL } from "../lib/apiBase";
import { config } from "../config";
import { deployment, isDemoDesk } from "../lib/deployment";
import { Link } from "../lib/router";

// How another site takes payments into a desk. The snippets carry the address of
// the desk the reader has open, so they can be pasted as they are.

function Code({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div style={{ position: "relative" }}>
      <pre style={{ margin: 0, padding: 16, borderRadius: 12, background: "var(--ink)", color: "#fff", overflowX: "auto", fontSize: 13, lineHeight: 1.55 }}>{children}</pre>
      <button
        type="button"
        className="btn btn-cloud btn-sm"
        style={{ position: "absolute", top: 8, right: 8 }}
        onClick={() => void navigator.clipboard.writeText(children).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function DocsPage() {
  const site = `${window.location.origin}${window.location.pathname}`;
  const desk = deployment?.wallet.address ?? "addr_test1…";

  const button = `<script src="${site}embed.js"></script>
<button id="pay">Pay with USDCx</button>
<script>
  document.getElementById("pay").onclick = () =>
    Mensa.pay({
      desk: "${desk}",
      amount: "25.00",
      order: "ORDER-1042",
      onPaid: ({ tx }) => {
        // show thanks, and send tx to your server to check
      },
    });
</script>`;

  const record = isDemoDesk()
    ? "# the demo desk's record ships with the source\ncp ../deployments/preprod.json desk.json"
    : `# your desk's record, once\ncurl -s ${API_URL}/api/deployments/${desk} | jq .record > desk.json`;
  const check = `${record}

# for each payment, from the off-chain folder of the source
npm run verify -- <tx> --record desk.json --order ORDER-1042 --amount 25.00`;

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 760, display: "grid", gap: 24, gridTemplateColumns: "minmax(0, 1fr)" }}>
        <div>
          <div className="eyebrow" style={{ marginBottom: 10 }}>Docs</div>
          <h1 style={{ fontSize: 34 }}>Take payments on your own site</h1>
          <p className="subtle" style={{ marginTop: 8 }}>
            Put a button on a shop or any other site. Buyers pay from their own Cardano wallet straight into your desk.{" "}
            <a href={`${site}shop.html`} target="_blank" rel="noreferrer">Try the demo shop</a>.
          </p>
        </div>

        {isDemoDesk() && (
          <Notice kind="info" title="The code below points at the demo desk">
            Open your own desk (or <Link to="/start">make one</Link>) and reload this page to get the code with your desk's address.
          </Notice>
        )}

        <section style={{ display: "grid", gap: 12, gridTemplateColumns: "minmax(0, 1fr)" }}>
          <h2 className="section-title">1. Add the button</h2>
          <Code>{button}</Code>
          <div className="sumrows">
            <div><span><code>desk</code></span><span>your desk's wallet address</span></div>
            <div><span><code>amount</code></span><span>in the desk's main currency, up to six decimals</span></div>
            <div><span><code>order</code></span><span>your own id, new for every order: letters, numbers, . _ - (60 at most)</span></div>
            <div><span><code>onPaid</code></span><span>called with the transaction id once the network shows the payment</span></div>
          </div>
          <p className="help">
            A Mensa window opens with the amount. It is a window and not a frame inside your page, because wallet extensions often do not work inside a frame.
          </p>
        </section>

        <section style={{ display: "grid", gap: 12, gridTemplateColumns: "minmax(0, 1fr)" }}>
          <h2 className="section-title">2. Check the payment on your server</h2>
          <Notice kind="warn" title="Do not send goods on onPaid alone">
            A buyer's browser can say anything, and they can change the amount in the window's address. Check the transaction against your order first.
          </Notice>
          <Code>{check}</Code>
          <p className="help">
            It reads the chain, not Mensa's records, and exits with 0 only when the transaction pays that order at least that much. Accept each transaction once.{" "}
            <a href={config.repoUrl} target="_blank" rel="noreferrer">Source</a>.
          </p>
        </section>

        <section style={{ display: "grid", gap: 8 }}>
          <h2 className="section-title">Be told when money arrives</h2>
          <p>
            Mensa can send your server a signed message (a webhook). Set the address on <Link to="/desk/accounts">Virtual accounts</Link>.
          </p>
          <h2 className="section-title">Buyers who will not connect a wallet</h2>
          <p>
            The checkout window and payment links also offer <b>Send from any wallet instead</b>, which shows an address for that order. Check the amount of a checkout payment before you ship.
          </p>
          <h2 className="section-title">Or give each order its own address</h2>
          <p>
            Your buyer just sends the money, with no wallet to connect. It can only move into your desk, and Mensa moves it there for you. <Link to="/desk/accounts">Virtual accounts</Link> shows how your server creates one with your desk's secret key.
          </p>
        </section>

        <section style={{ display: "grid", gap: 8 }}>
          <h2 className="section-title">What it costs</h2>
          <p>
            You receive the amount less Mensa's 0.5%. The buyer pays the price, plus a small network fee and about 1.2 ADA that the network requires. Desks made before this fee existed receive the whole amount.
          </p>
        </section>

        <section style={{ display: "grid", gap: 8 }}>
          <h2 className="section-title">Not included yet</h2>
          <p>Automatic refunds, and currencies other than the desk's main one.</p>
        </section>
      </div>
    </div>
  );
}
