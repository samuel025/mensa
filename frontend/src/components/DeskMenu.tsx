import { useState } from "react";

import { api } from "../lib/api";
import { committedDeployment, deployment, isDemoDesk, savedDesks, switchToDesk } from "../lib/deployment";
import { short } from "../lib/format";
import { go } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";

// Which desk you are looking at, and a way to move between desks: the ones this
// browser has made or joined, the ones the connected wallet is named in, and the demo.

export function DeskMenu({ wallet }: { wallet: Wallet | null }) {
  const [open, setOpen] = useState(false);
  const current = useAsync(() => api.desks().then((d) => d[0]?.name ?? null).catch(() => null), []);
  const mine = useAsync(() => (wallet ? api.desksFor(wallet.keyHash).catch(() => []) : Promise.resolve([])), [wallet?.keyHash]);
  if (!deployment) return null;

  const here = deployment.wallet.address;
  const names = new Map((mine.value ?? []).map((d) => [d.wallet, d.name]));
  const known = new Map<string, { wallet: string; record: NonNullable<typeof deployment>; name: string | null }>();
  for (const r of savedDesks()) known.set(r.wallet.address, { wallet: r.wallet.address, record: r, name: names.get(r.wallet.address) ?? null });
  for (const d of mine.value ?? []) known.set(d.wallet, { wallet: d.wallet, record: d.record, name: d.name });
  const others = [...known.values()].filter((d) => d.wallet !== here && d.wallet !== committedDeployment?.wallet.address);
  const label = isDemoDesk() ? "Demo desk" : (current.value ?? short(here, 8, 4));

  return (
    <div style={{ position: "relative" }}>
      <button className="chip plain" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} title="Switch desk">
        <span className="chip-text">
          <small>Desk</small>
          <b>{label} ▾</b>
        </span>
      </button>
      {open && (
        <div className="card menu left" role="menu">
          <div className="menu-head">
            <small>Your desks</small>
          </div>
          {others.length === 0 && !isDemoDesk() ? null : null}
          {others.map((d) => (
            <button key={d.wallet} className="menu-item" role="menuitem" onClick={() => switchToDesk(d.record)}>
              {d.name ?? short(d.wallet, 10, 4)}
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
