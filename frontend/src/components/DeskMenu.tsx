import { useState } from "react";

import { api } from "../lib/api";
import { Caret } from "./Caret";
import { committedDeployment, deployment, isDemoDesk, readDeskMeta, saveDeskMeta, savedDesks, switchToDesk } from "../lib/deployment";
import { roleOn } from "../lib/roles";
import { go } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";

// Which desk you are looking at, and a way to move between desks: the ones this
// browser has made or joined, the ones the connected wallet is named in, and the demo.

export function DeskMenu({ wallet }: { wallet: Wallet | null }) {
  const [open, setOpen] = useState(false);
  const current = useAsync(() => api.desks().then((d) => d[0] ?? null).catch(() => null), []);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const mine = useAsync(() => (wallet ? api.desksFor(wallet.keyHash).catch(() => []) : Promise.resolve([])), [wallet?.keyHash]);
  if (!deployment) return null;

  const here = deployment.wallet.address;
  const names = new Map((mine.value ?? []).map((d) => [d.wallet, d.name]));
  const known = new Map<string, { wallet: string; record: NonNullable<typeof deployment>; name: string | null }>();
  // With a wallet connected, only the desks it is named on; this browser may have
  // opened others, under another wallet or from a link.
  for (const r of savedDesks().filter((r) => !wallet || roleOn(r, wallet.keyHash))) known.set(r.wallet.address, { wallet: r.wallet.address, record: r, name: names.get(r.wallet.address) ?? null });
  for (const d of mine.value ?? []) known.set(d.wallet, { wallet: d.wallet, record: d.record, name: d.name });
  const others = [...known.values()].filter((d) => d.wallet !== here && d.wallet !== committedDeployment?.wallet.address);
  // A name made from the address (an earlier default) reads as noise, so it counts as unnamed.
  const given = current.value?.name && !/^Desk addr/.test(current.value.name) ? current.value.name : null;
  const label = isDemoDesk() ? "Demo desk" : (given ?? "My desk");

  async function rename() {
    const desk = current.value;
    const name = renaming?.trim();
    if (!desk || !name || saving) return;
    setSaving(true);
    try {
      await api.renameDesk(desk.id, name);
    } catch {
      setSaving(false);
      return;
    }
    const meta = readDeskMeta(here);
    saveDeskMeta(here, { name, labels: meta?.labels ?? {} });
    window.location.reload();
  }

  return (
    <div className="deskswitch">
      <button className="hbtn quiet" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} title="Switch desk">
        <span className="hbtn-label deskname">{label}</span>
        <Caret />
      </button>
      {open && (
        <div className="card menu left" role="menu">
          <div className="menu-head">
            <small>Your desks</small>
          </div>
          {!isDemoDesk() && current.value &&
            (renaming === null ? (
              <button className="menu-item" role="menuitem" onClick={() => setRenaming(given ?? "")}>
                Rename “{label}”
              </button>
            ) : (
              <form className="menu-head" style={{ gap: 8 }} onSubmit={(e) => (e.preventDefault(), void rename())}>
                <input className="input" autoFocus maxLength={80} value={renaming} onChange={(e) => setRenaming(e.target.value)} placeholder="Desk name" aria-label="Desk name" />
                <button className="btn btn-graphite btn-sm" type="submit" disabled={saving || !renaming.trim()} aria-busy={saving}>
                  {saving ? "Saving…" : "Save name"}
                </button>
              </form>
            ))}
          {others.map((d) => (
            <button key={d.wallet} className="menu-item" role="menuitem" onClick={() => switchToDesk(d.record)}>
              <span style={{ display: "grid", textAlign: "left" }}>
                {d.name && !/^Desk addr/.test(d.name) ? d.name : "Your desk with no name"}
                <span className="help mono">ends {d.wallet.slice(-6)}</span>
              </span>
            </button>
          ))}
          {!isDemoDesk() && committedDeployment && (
            <button className="menu-item" role="menuitem" onClick={() => switchToDesk(null)}>
              Demo desk
            </button>
          )}
          <button
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              go("/start");
            }}
          >
            + Make a new desk
          </button>
        </div>
      )}
    </div>
  );
}
