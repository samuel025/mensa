import { api } from "../lib/api";
import { deployment, switchToDesk } from "../lib/deployment";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";
import { Arrow } from "./ui";

/**
 * The desks the connected wallet is named on, other than the one being shown, so
 * that nobody is offered a new desk without first seeing the ones they have.
 */
export function YourDesks({ wallet }: { wallet: Wallet | null }) {
  const mine = useAsync(() => (wallet ? api.desksFor(wallet.keyHash).catch(() => []) : Promise.resolve([])), [wallet?.keyHash]);
  const others = (mine.value ?? []).filter((d) => d.wallet !== deployment?.wallet.address);
  if (others.length === 0) return null;
  return (
    <div className="card" style={{ marginBottom: 24, display: "grid", gap: 4 }}>
      <h2 className="section-title">Your desks</h2>
      <p className="subtle">Your wallet is already on {others.length === 1 ? "this desk" : "these desks"}.</p>
      {others.map((d) => (
        <div key={d.wallet} className="rowitem">
          <span>
            <b>{d.name && !/^Desk addr/.test(d.name) ? d.name : "Desk with no name"}</b>
            <span className="help mono" style={{ display: "block" }}>
              ends {d.wallet.slice(-6)}
            </span>
          </span>
          <span className="actions">
            <button type="button" className="btn btn-graphite btn-sm" onClick={() => switchToDesk(d.record)}>
              Open <Arrow />
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}
