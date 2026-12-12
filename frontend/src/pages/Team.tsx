import { adminKeys } from "../lib/admins";
import { useState } from "react";

import { ErrorNotice, Loading, Notice } from "../components/bits";
import { Avatar } from "../components/people";
import { Reveal } from "../components/ui";
import { PendingChanges } from "../components/PendingChanges";
import { TeamEditor } from "../components/TeamEditor";
import { api } from "../lib/api";
import { deployment } from "../lib/deployment";
import { useDirectory } from "../lib/directory";
import { short } from "../lib/format";
import { loadLiveDeskCached } from "../lib/liveDesk";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";

function NameEditor({ id, you }: { id: string; you: boolean }) {
  const { nameOf, chosen, rename } = useDirectory();
  const [value, setValue] = useState(chosen(id) ?? nameOf(id));
  const [state, setState] = useState<"" | "saved" | "failed">("");

  async function save() {
    const v = value.trim();
    if (v === (chosen(id) ?? nameOf(id))) return;
    try {
      await rename(id, v);
      setState("saved");
      setTimeout(() => setState(""), 1800);
    } catch {
      setState("failed");
    }
  }

  return (
    <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
      <input
        className="namefield"
        aria-label="Name"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        maxLength={60}
        style={{ width: `${Math.max(value.length, 4) + 2}ch` }}
      />
      {you && <em className="you-pill">You</em>}
      {state === "saved" && <span className="help">Saved</span>}
      {state === "failed" && <span className="help" style={{ color: "#b3262b" }}>Could not save</span>}
    </span>
  );
}

export function TeamPage({ wallet }: { wallet: Wallet | null }) {
  const desks = useAsync(() => api.desks(), []);
  // Who approves, as the chain says it now; the server's list is only a fallback.
  const live = useAsync(() => loadLiveDeskCached(), [], () => 30_000);
  const desk = desks.value?.[0];
  const { nameOf } = useDirectory();

  if (desks.loading) return <Shell><Loading /></Shell>;
  if (desks.error) return <Shell><ErrorNotice error={desks.error} /></Shell>;

  const team = live.value?.record;
  const approvers = team ? team.roles.approvers.map((a) => a.keyHash) : (desk?.approvers ?? []);
  const threshold = team?.settings.threshold ?? desk?.threshold;
  const rows = approvers.map((k) => {
    const a = (team ?? deployment)?.roles.approvers.find((x) => x.keyHash === k);
    return { id: k, address: a?.address ?? "", role: "Approver" };
  });
  const refresh = async () => (await live.reload(), await desks.reload());

  return (
    <Shell>
      <Reveal>
        <div className="app-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: 12 }}>
              Team
            </div>
            <h1>Who approves payments.</h1>
            <p className="subtle" style={{ marginTop: 12, maxWidth: 560 }}>
              {desk
                ? `Every payment needs ${threshold} of these ${approvers.length} people to approve it in their own wallet. Click a name to change it. Names are only for your team's eyes.`
                : "Set up your desk first, then your team shows up here."}
            </p>
          </div>
        </div>
      </Reveal>

      {desk && (
        <Reveal delay={0.04}>
          <div className="card" style={{ marginBottom: 24 }}>
            <div className="rowlist">
              {rows.map((r) => (
                <div className="rowitem" key={r.id}>
                  <span className="person">
                    <Avatar name={nameOf(r.id)} size={40} />
                    <span className="person-text">
                      <NameEditor id={r.id} you={wallet?.keyHash === r.id} />
                      <small>{r.address ? short(r.address, 14, 6) : short(r.id, 10, 6)}</small>
                    </span>
                  </span>
                  <span className="pill">{r.role}</span>
                </div>
              ))}
            </div>
          </div>
        </Reveal>
      )}

      {live.value && (
        <>
          <PendingChanges live={live.value} wallet={wallet} onDone={refresh} />
          <TeamEditor live={live.value} wallet={wallet} reload={refresh} />
        </>
      )}

      {deployment && (
        <Reveal delay={0.08}>
          <div className="card" style={{ display: "grid", gap: 4 }}>
            <h2 className="section-title">Other roles</h2>
            <div className="rowlist">
              {adminKeys(deployment).map((k) => (
                <div className="rowitem" key={k}>
                  <span className="person">
                    <Avatar name={nameOf(k)} size={40} />
                    <span className="person-text">
                      <NameEditor id={k} you={wallet?.keyHash === k} />
                      {!deployment!.roles.admin.shared && <small>{short(deployment!.roles.admin.address, 14, 6)}</small>}
                    </span>
                  </span>
                  <span className="pill">Administrator</span>
                </div>
              ))}
              <div className="rowitem">
                <span className="person">
                  <Avatar name="Mensa treasury" size={40} />
                  <span className="person-text">
                    <b>{nameOf(deployment.roles.treasury.address)}</b>
                    <small>{short(deployment.roles.treasury.address, 14, 6)}</small>
                  </span>
                </span>
                <span className="pill">Receives the fee</span>
              </div>
            </div>
            <p className="help" style={{ marginTop: 8 }}>
              {deployment.roles.admin.shared ? `Changing the suppliers or limits takes ${deployment.roles.admin.shared.threshold} of the administrators.` : "The administrator can change the list of suppliers. Approvers cannot."} The treasury receives Mensa's fee on every payment.
            </p>
          </div>
        </Reveal>
      )}
      {!wallet && (
        <div style={{ marginTop: 20 }}>
          <Notice>Connect your wallet to see which of these people you are.</Notice>
        </div>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 880 }}>{children}</div>
    </div>
  );
}
