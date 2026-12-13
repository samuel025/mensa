import { useState } from "react";

import { ownDesk, committedDeployment } from "../lib/deployment";
import { OwnDeskButton } from "./OpenDesk";
import { currencies, multiCurrency } from "../lib/currency";
import { config } from "../config";
import { go, Link } from "../lib/router";
import { installedWallets, type Wallet } from "../lib/wallet";
import { short } from "../lib/format";
import { useDirectory } from "../lib/directory";
import { Avatar } from "./people";
import { DeskMenu } from "./DeskMenu";
import { Caret } from "./Caret";
import { Arrow, LogoMark } from "./ui";
import { CurrencyPicker, RateCredit } from "./Local";
import { TestMoney } from "./TestMoney";

export function scrollToSection(id: string) {
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** Jump to a landing-page section from anywhere. */
export function goSection(id: string, onLanding: boolean) {
  if (onLanding) return scrollToSection(id);
  go("/");
  setTimeout(() => scrollToSection(id), 120);
}

export function Announcement() {
  return (
    <div className="announce">
      You are on the Cardano test network: every payment here uses test money, nothing is real.{" "}
      <a href={`${config.repoUrl}/tree/main/spec`} target="_blank" rel="noreferrer">
        How it works
      </a>
    </div>
  );
}

type WalletState = {
  wallet: Wallet | null;
  busy: boolean;
  error: string | null;
  connectTo: (id: string) => Promise<void>;
  disconnect: () => void;
};

function WalletButton({ w }: { w: WalletState }) {
  const [open, setOpen] = useState(false);
  const { nameOf, roleOf } = useDirectory();
  if (w.wallet) {
    const known = nameOf(w.wallet.keyHash);
    // An unnamed key comes back as shortened hex, which means nothing to a person.
    const name = known.includes("…") ? "Your wallet" : known;
    const role = roleOf(w.wallet.keyHash);
    return (
      <div style={{ position: "relative" }}>
        <button className="hbtn" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
          <Avatar name={name} size={22} />
          <span className="hbtn-label">{name}</span>
          <Caret />
        </button>
        {open && (
          <div className="card menu" role="menu">
            <div className="menu-head">
              <small>Connected wallet</small>
              <span className="mono">{short(w.wallet.address, 12, 8)}</span>
              <span className="help">{role?.kind === "admin" ? (role.approver ? "Administrator and approver of this desk" : "Administrator of this desk") : role?.kind === "approver" ? "Approver on this desk" : "Not a member of this desk"}</span>
            </div>
            <TestMoney address={w.wallet.address} className="menu-item" />
            <button
              className="menu-item"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                w.disconnect();
              }}
            >
              Disconnect
            </button>
          </div>
        )}
      </div>
    );
  }
  const list = installedWallets();
  return (
    <div style={{ position: "relative" }}>
      <button className="btn btn-graphite" onClick={() => setOpen((o) => !o)} disabled={w.busy}>
        {w.busy ? "Connecting…" : "Connect wallet"}
      </button>
      {open && (
        <div className="card menu" style={{ width: 280 }} role="menu">
          {list.length === 0 ? (
            <div className="menu-head" style={{ gap: 8 }}>
              <b style={{ fontSize: 14 }}>You need a Cardano wallet</b>
              <span className="slate" style={{ fontSize: 13, lineHeight: 1.45 }}>
                A wallet is a browser extension that holds your key and asks you to confirm each approval. Install one, then come back and reload this page.
              </span>
              <span style={{ display: "flex", gap: 8, marginTop: 4 }}>
                <a className="btn btn-cloud btn-sm" href="https://www.lace.io" target="_blank" rel="noreferrer">
                  Get Lace
                </a>
                <a className="btn btn-cloud btn-sm" href="https://eternl.io" target="_blank" rel="noreferrer">
                  Get Eternl
                </a>
              </span>
            </div>
          ) : (
            <>
              <div className="menu-head">
                <small>Choose your wallet</small>
              </div>
              {list.map((x) => (
                <button
                  key={x.id}
                  className="menu-item"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    void w.connectTo(x.id);
                  }}
                >
                  {x.icon && <img src={x.icon} alt="" width={20} height={20} />}
                  {x.name}
                </button>
              ))}
            </>
          )}
          {w.error && <div style={{ padding: "8px 12px 12px", color: "#b3262b", fontSize: 13 }}>{w.error}</div>}
        </div>
      )}
    </div>
  );
}

export function Nav({ path, wallet }: { path: string; wallet: WalletState }) {
  if (path === "/demo")
    return (
      <header className="nav">
        <div className="wrap nav-inner">
          <Link to="/" className="logo" aria-label="Mensa home">
            <LogoMark />
            Mensa
          </Link>
          <div className="nav-spacer" />
          <div className="nav-right">
            <span className="netflag">Simulated</span>
            <Link to="/start" className="btn btn-graphite">
              Make a real desk
            </Link>
          </div>
        </div>
      </header>
    );
  const onLanding = path === "/";
  const isPay = path.startsWith("/pay/") || path === "/checkout";
  const bare = isPay || path === "/start" || path.startsWith("/join/");
  const inApp = path.startsWith("/desk") || path === "/audit" || path === "/verify" || path === "/treasury" || bare;
  return (
    <header className="nav">
      <div className="wrap nav-inner">
        <Link to="/" className="logo" aria-label="Mensa home">
          <LogoMark />
          Mensa
        </Link>
        {inApp && !bare && <DeskMenu wallet={wallet.wallet} />}
        {bare ? null : inApp ? (
          <nav className="apptabs" aria-label="Desk">
            <Link to="/desk" aria-current={path === "/desk" ? "page" : undefined}>
              Home
            </Link>
            <Link to="/desk/payments" aria-current={path === "/desk/payments" || path.startsWith("/desk/invoice") || path === "/desk/new" ? "page" : undefined}>
              Payments
            </Link>
            <Link to="/desk/receive" aria-current={path === "/desk/receive" ? "page" : undefined}>
              Get paid
            </Link>
            <Link to="/desk/suppliers" aria-current={path === "/desk/suppliers" ? "page" : undefined}>
              Suppliers
            </Link>
            <Link to="/desk/team" aria-current={path === "/desk/team" ? "page" : undefined}>
              Team
            </Link>
            <Link to="/desk/settings" aria-current={path === "/desk/settings" ? "page" : undefined}>
              Settings
            </Link>
          </nav>
        ) : (
        <nav className="nav-links" aria-label="Primary">
          <a href="#/" onClick={(e) => (e.preventDefault(), goSection("rules", onLanding))}>
            Rules
          </a>
          <a href="#/" onClick={(e) => (e.preventDefault(), goSection("try", onLanding))}>
            Try to break it
          </a>
          <a href="#/" onClick={(e) => (e.preventDefault(), goSection("how", onLanding))}>
            How it works
          </a>
          <a href="#/" onClick={(e) => (e.preventDefault(), goSection("pricing", onLanding))}>
            Pricing
          </a>
          <Link to="/docs" aria-current={path === "/docs" ? "page" : undefined}>
            Docs
          </Link>
          <Link to="/audit" aria-current={path === "/audit" ? "page" : undefined}>
            Audit
          </Link>
        </nav>
        )}
        <div className="nav-spacer" />
        <div className="nav-right">
          {!inApp && (
            <a className="textlink" href={config.repoUrl} target="_blank" rel="noreferrer">
              GitHub
            </a>
          )}
          {inApp && <CurrencyPicker />}
          {inApp && <span className="netflag" title="Payments here use test money on the Cardano test network">Testnet</span>}
          {inApp ? (
            <WalletButton w={wallet} />
          ) : ownDesk() ? (
            <>
              <Link to="/start" className="textlink">
                Make a desk
              </Link>
              <OwnDeskButton className="btn btn-graphite">Your desk</OwnDeskButton>
            </>
          ) : (
            <>
              <Link to="/desk" className="textlink">
                Open the app
              </Link>
              <Link to="/start" className="btn btn-graphite">
                Make a desk
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

const MARQUEE = [
  "M-of-N approvals",
  "Supplier allow-list",
  "One asset only",
  "Spending cap per period",
  "0.5% fee to treasury",
  "Network fee ceiling",
  "Receipt hash on every payment",
  "Rules enforced by the wallet",
];

export function Marquee() {
  const row = [...MARQUEE, ...MARQUEE];
  return (
    <div className="marquee" aria-hidden>
      <div className="marquee-track">
        {row.map((t, i) => (
          <span key={i}>{t}</span>
        ))}
        {row.map((t, i) => (
          <span key={`b${i}`}>{t}</span>
        ))}
      </div>
    </div>
  );
}

export function AppFooter() {
  return (
    <footer className="app-footer">
      <div className="wrap" style={{ display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
        <span>
          Mensa · stablecoin payments with rules, on Cardano
          {multiCurrency && currencies.every((c) => c.mock) ? " · the currencies here are mock test tokens" : committedDeployment?.asset.mock && " · the USDCx here is a mock test token, not Circle’s"}
        </span>
        <span style={{ display: "flex", gap: 20 }}>
          <a href={`${config.repoUrl}/tree/main/spec`} target="_blank" rel="noreferrer">How it works</a>
          <a href={config.repoUrl} target="_blank" rel="noreferrer">Source</a>
          <Link to="/treasury">Public page</Link>
          <Link to="/verify">Check a payment</Link>
          <Link to="/">Home</Link>
          <RateCredit />
        </span>
      </div>
    </footer>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <div className="wrap footer-grid">
        <div style={{ maxWidth: 420 }}>
          <Link to="/" className="logo" style={{ marginBottom: 12 }}>
            <LogoMark size={24} />
            Mensa
          </Link>
          <p style={{ margin: 0, lineHeight: 1.6 }}>
            A stablecoin payment desk for organisations on Cardano. Built on the ContractsLibrary Smart Wallet (Apache-2.0); the
            spending cap, allow-lists, fee output, backend and this app are new work, listed in the README.
          </p>
          {committedDeployment?.asset.mock && (
            <p style={{ margin: "12px 0 0", lineHeight: 1.6 }}>
              <b>Test network.</b> The USDCx shown here is a mock token that we mint on Cardano preprod. It is not Circle’s USDCx and has no value.
            </p>
          )}
        </div>
        <ul>
          <li>
            <a href={config.repoUrl} target="_blank" rel="noreferrer">
              Source on GitHub <Arrow />
            </a>
          </li>
          <li>
            <a href={`${config.repoUrl}/tree/main/spec`} target="_blank" rel="noreferrer">
              Specification
            </a>
          </li>
          <li>
            <a href={`${config.repoUrl}/blob/main/docs/DECISIONS.md`} target="_blank" rel="noreferrer">
              Design decisions
            </a>
          </li>
        </ul>
        <ul>
          <li>
            <Link to="/desk">The desk</Link>
          </li>
          <li>
            <Link to="/audit">Audit a payment</Link>
          </li>
        </ul>
      </div>
    </footer>
  );
}
