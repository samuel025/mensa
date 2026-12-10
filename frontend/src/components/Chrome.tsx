import { useState } from "react";

import { config } from "../config";
import { go, Link } from "../lib/router";
import { installedWallets, type Wallet } from "../lib/wallet";
import { short } from "../lib/format";
import { Arrow, LogoMark } from "./ui";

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
      Preview build: payments run against a local devnet today, Cardano preprod is next.{" "}
      <a href={`${config.repoUrl}/tree/main/spec`} target="_blank" rel="noreferrer">
        Read the spec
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
  if (w.wallet) {
    return (
      <button className="btn btn-cloud btn-sm" onClick={w.disconnect} title="Disconnect" style={{ padding: "8px 14px" }}>
        {w.wallet.icon && <img src={w.wallet.icon} alt="" width={16} height={16} />}
        <span className="mono">{short(w.wallet.address, 9, 5)}</span>
      </button>
    );
  }
  const list = installedWallets();
  return (
    <div style={{ position: "relative" }}>
      <button className="btn btn-graphite" onClick={() => setOpen((o) => !o)} disabled={w.busy}>
        {w.busy ? "Connecting…" : "Connect wallet"}
      </button>
      {open && (
        <div
          className="card"
          style={{ position: "absolute", right: 0, top: 48, width: 240, padding: 8, zIndex: 60 }}
          role="menu"
        >
          {list.length === 0 && (
            <div style={{ padding: 12, color: "var(--slate)" }}>No CIP-30 wallet found in this browser. Install one such as Eternl, Lace or Nami.</div>
          )}
          {list.map((x) => (
            <button
              key={x.id}
              className="btn"
              role="menuitem"
              style={{ width: "100%", padding: 12, background: "transparent", borderRadius: 10 }}
              onClick={() => {
                setOpen(false);
                void w.connectTo(x.id);
              }}
            >
              {x.icon && <img src={x.icon} alt="" width={20} height={20} />}
              {x.name}
            </button>
          ))}
          {w.error && <div style={{ padding: 12, color: "#b3262b" }}>{w.error}</div>}
        </div>
      )}
    </div>
  );
}

export function Nav({ path, wallet }: { path: string; wallet: WalletState }) {
  const onLanding = path === "/";
  const inApp = path.startsWith("/desk");
  return (
    <header className="nav">
      <div className="wrap nav-inner">
        <Link to="/" className="logo" aria-label="Mensa home">
          <LogoMark />
          Mensa
        </Link>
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
          <Link to="/audit" aria-current={path === "/audit" ? "page" : undefined}>
            Audit
          </Link>
        </nav>
        <div className="nav-spacer" />
        <div className="nav-right">
          {!inApp && (
            <a className="textlink" href={config.repoUrl} target="_blank" rel="noreferrer">
              GitHub
            </a>
          )}
          {inApp ? (
            <WalletButton w={wallet} />
          ) : (
            <Link to="/desk" className="btn btn-graphite">
              Open the desk
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}

const MARQUEE = [
  "M-of-N approvals",
  "Supplier allow-list",
  "USDCx only",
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
