import { walletUpdatePermissionsParts, type Credential } from "@contracts-library/meshjs";
import type { PartEntry, PlutusScript, UTxO } from "@meshsdk/core";

import { buildDesk, type Desk, deskDatum, type DeskState } from "./desk.js";

// Changing the supplier list. The list is baked into the recipient allow-list
// script's hash, so a change is a new script: the admin swaps the old one for
// the new one in one `UpdatePermissions`, and every other rule, with the cap
// state it has accumulated, stays exactly as it was.

export type SupplierDiff = {
  added: string[];
  removed: string[];
  kept: string[];
};

/** What a change does to the list, for showing before anyone signs. */
export function supplierDiff(before: string[], after: string[]): SupplierDiff {
  const b = new Set(before);
  const a = new Set(after);
  return {
    added: [...a].filter((x) => !b.has(x)),
    removed: [...b].filter((x) => !a.has(x)),
    kept: [...a].filter((x) => b.has(x)),
  };
}

/** The same desk with a different supplier list; nothing else changes. */
export function withSuppliers(desk: Desk, suppliers: string[]): Desk {
  const unique = [...new Set(suppliers)];
  if (unique.length === 0) throw new Error("a desk needs at least one supplier");
  if (unique.some((s) => !s.startsWith("addr"))) throw new Error("suppliers must be bech32 addresses");
  return buildDesk({ ...desk.config, suppliers: unique });
}

export type SupplierChangeRequest = {
  /** The Smart Wallet validator. */
  wallet: PlutusScript;
  oldDesk: Desk;
  newDesk: Desk;
  walletUtxo: UTxO;
  /** The period state held in the wallet datum now; it carries over unchanged. */
  currentState: DeskState;
  admin: Credential;
};

/**
 * Parts for the admin's `UpdatePermissions`: unregister the old recipient
 * script, register the new one, and write a datum that differs from the
 * current one in that single hash.
 */
export function supplierChangeParts(req: SupplierChangeRequest): PartEntry[] {
  const { oldDesk, newDesk } = req;
  if (oldDesk.hashes.recipients === newDesk.hashes.recipients) {
    throw new Error("the supplier list is unchanged");
  }
  for (const k of ["assets", "tokenCap", "adaCap", "feeCap", "treasuryFee"] as const) {
    if (oldDesk.hashes[k] !== newDesk.hashes[k]) throw new Error(`only the supplier list may change, but ${k} differs`);
  }
  return [
    walletUpdatePermissionsParts({
      script: req.wallet,
      walletUtxo: req.walletUtxo,
      newDatum: deskDatum(newDesk, req.currentState),
      admin: req.admin,
      registerScripts: [newDesk.scripts.recipients],
      deregisterScripts: [oldDesk.scripts.recipients],
    }),
  ];
}

