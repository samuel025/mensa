import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { MeshWallet } from "@meshsdk/core";

// Deploy-side keys for the preprod desk. They are generated here, stored in a
// git-ignored file, and never printed: only addresses are shown. Throwaway
// test keys, not for anything of value.

export const ROLES = ["admin", "requester", "approver1", "approver2", "approver3", "treasury", "supplier", "refHolder"] as const;
export type Role = (typeof ROLES)[number];
export type KeyFile = Record<Role, string[]>;

export function loadOrCreateKeys(path: string): { keys: KeyFile; created: boolean } {
  if (existsSync(path)) return { keys: JSON.parse(readFileSync(path, "utf8")) as KeyFile, created: false };
  const keys = Object.fromEntries(ROLES.map((r) => [r, MeshWallet.brew() as string[]])) as KeyFile;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(keys, null, 2), { mode: 0o600 });
  return { keys, created: true };
}

/** What each role must hold before `deploy`, in ADA. Zero means nothing needed. */
export const FUNDING_ADA: Record<Role, number> = {
  admin: 200, // 100 deposited into the wallet, plus the Settings and wallet outputs and fees
  requester: 150, // pays for the six reference-script outputs and the first payments
  approver1: 20,
  approver2: 20,
  approver3: 20,
  treasury: 0,
  supplier: 0,
  refHolder: 0,
};
