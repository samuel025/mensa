import { isAdminKey } from "./admins";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { api } from "./api";
import { deployment } from "./deployment";
import { short } from "./format";

// Names for the addresses and keys the app shows. The backend keeps names a
// person has chosen; the deployment record supplies sensible defaults
// ("Approver 2", "Mensa treasury"). Names only make screens readable: nothing
// that moves money reads them.

type Defaults = Record<string, string>;

function defaults(): Defaults {
  const d: Defaults = {};
  if (!deployment) return d;
  const r = deployment.roles;
  d[r.admin.address] = "Admin";
  d[r.admin.keyHash] = "Admin";
  r.approvers.forEach((a, i) => {
    d[a.address] = `Approver ${i + 1}`;
    d[a.keyHash] = `Approver ${i + 1}`;
  });
  d[r.treasury.address] = "Mensa treasury";
  r.suppliers.forEach((s, i) => (d[s.address] = r.suppliers.length > 1 ? `Supplier ${i + 1}` : "Supplier"));
  return d;
}

/** `approver` on an administrator says they are also on the approver list. */
export type Role = { kind: "admin"; approver: boolean } | { kind: "approver"; index: number } | null;

type Directory = {
  /** A readable name for an address or key hash. */
  nameOf: (key: string | null | undefined) => string;
  /** The name a person chose, if any (not the default). */
  chosen: (key: string) => string | null;
  rename: (key: string, name: string) => Promise<void>;
  roleOf: (keyHash: string | undefined) => Role;
};

const Ctx = createContext<Directory | null>(null);
const BASE = defaults();

export function DirectoryProvider({ children }: { children: ReactNode }) {
  const [labels, setLabels] = useState<Record<string, string>>({});
  useEffect(() => {
    api.labels().then(setLabels).catch(() => undefined);
  }, []);

  const rename = useCallback(async (key: string, name: string) => {
    const clean = name.trim();
    await api.setLabel(key, clean);
    setLabels((l) => {
      const next = { ...l };
      if (clean) next[key] = clean;
      else delete next[key];
      return next;
    });
  }, []);

  const value = useMemo<Directory>(
    () => ({
      nameOf: (key) => (key ? (labels[key] ?? BASE[key] ?? short(key, 10, 4)) : "Unknown"),
      chosen: (key) => labels[key] ?? null,
      rename,
      roleOf: (keyHash) => {
        if (!keyHash || !deployment) return null;
        const i = deployment.roles.approvers.findIndex((a) => a.keyHash === keyHash);
        if (isAdminKey(deployment, keyHash)) return { kind: "admin", approver: i >= 0 };
        return i >= 0 ? { kind: "approver", index: i } : null;
      },
    }),
    [labels, rename],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDirectory(): Directory {
  const v = useContext(Ctx);
  if (!v) throw new Error("DirectoryProvider is missing");
  return v;
}
