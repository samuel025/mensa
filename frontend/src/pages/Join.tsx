import { isAdminKey } from "../lib/admins";
import { useState } from "react";

import { ErrorNotice, Loading, Notice } from "../components/bits";
import { Arrow, Reveal } from "../components/ui";
import { fetchPublishedDesk, switchToDesk } from "../lib/deployment";
import { short } from "../lib/format";
import { Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";

// Where an invitation lands. The link names a desk by its wallet address; the
// record behind it comes from the Mensa server, so it is checked here against
// its own parameters before anything is opened.

export function JoinPage({ wallet: address, me }: { wallet: string; me: Wallet | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  const found = useAsync(async () => {
    const d = await fetchPublishedDesk(address);
    if (!d) throw new Error("We could not find a desk for this link. Ask whoever sent it to check it.");
    const { loadDeployment } = await import("@mensa/deploy/record");
    try {
      loadDeployment(d.record);
    } catch {
      throw new Error("This desk's details do not add up, so it will not be opened.");
    }
    return d;
  }, [address]);

  const d = found.value;
  const role = !me || !d ? null : isAdminKey(d.record, me.keyHash) ? "administrator" : d.record.roles.approvers.some((a) => a.keyHash === me.keyHash) ? "approver" : "not listed";

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 680 }}>
        <Reveal>
          <div className="eyebrow" style={{ marginBottom: 12 }}>Invitation</div>
          <h1 className="display" style={{ marginBottom: 28 }}>Join a payment desk.</h1>
        </Reveal>
        {found.loading && <Loading />}
        {found.error ? <ErrorNotice error={found.error} /> : null}
        {failed && <Notice kind="bad">{failed}</Notice>}
        {d && (
          <div className="card" style={{ display: "grid", gap: 16 }}>
            <div className="sumrows">
              <div><span>Desk</span><span>{d.name ?? short(address, 12, 6)}</span></div>
              <div><span>Approvals needed</span><span>{d.record.settings.threshold} of {d.record.roles.approvers.length}</span></div>
              <div><span>Wallet</span><span className="mono">{short(address, 12, 8)}</span></div>
            </div>
            {me && role === "not listed" && (
              <Notice kind="warn" title="Your wallet is not on this desk">
                You can look around, but you cannot approve payments. Ask the administrator to add this address: <span className="mono" style={{ wordBreak: "break-all" }}>{me.address}</span>
              </Notice>
            )}
            {me && role && role !== "not listed" && <Notice kind="good">Your connected wallet is an {role} of this desk.</Notice>}
            {!me && <span className="help">Connect your wallet at the top right to see your role first, or open the desk and connect there.</span>}
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button className="btn btn-aqua btn-lg" onClick={() => switchToDesk(d.record)}>Open this desk <Arrow /></button>
              <Link to="/" className="btn btn-cloud btn-lg" onClick={() => setFailed(null)}>Not now</Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
