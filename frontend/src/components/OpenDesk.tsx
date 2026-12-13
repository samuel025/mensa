import type { ReactNode } from "react";

import { deployment, isDemoDesk, ownDesk, switchToDesk } from "../lib/deployment";
import { go } from "../lib/router";

// The two ways from the public pages into the app. "Your desk" and "the demo
// desk" both live at /desk, so the desk has to be switched, not just linked to.

export function OwnDeskButton({ className, children }: { className: string; children: ReactNode }) {
  const own = ownDesk();
  if (!own) return null;
  return (
    <button type="button" className={className} onClick={() => (own.wallet.address === deployment?.wallet.address ? go("/desk") : switchToDesk(own))}>
      {children}
    </button>
  );
}

export function DemoDeskButton({ className, children }: { className: string; children: ReactNode }) {
  return (
    <button type="button" className={className} onClick={() => (isDemoDesk() ? go("/desk") : switchToDesk(null))}>
      {children}
    </button>
  );
}
