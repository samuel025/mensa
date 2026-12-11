import { walletUpdatePermissionsParts, type Credential } from "@contracts-library/meshjs";
import type { PartEntry, PlutusScript, UTxO } from "@meshsdk/core";

import { buildDesk, type Desk, deskDatum, type DeskState, INITIAL_DESK_STATE } from "./desk.js";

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
  // An empty list is allowed: it pauses the desk, because nobody is then payable.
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


// ---------------------------------------------------------------------------
// Changing the limits too. The spending cap and the fee ceiling are parameters
// of their scripts exactly as the supplier list is, so any of them is changed
// the same way: build the new script, swap it in with one `UpdatePermissions`.
// The Mensa fee and the asset allow-list are deliberately not changeable here:
// the fee is the protocol's revenue and is fixed when the desk is created.

export const RULE_KEYS = ["recipients", "assets", "tokenCap", "adaCap", "feeCap", "treasuryFee"] as const;
export type RuleKey = (typeof RULE_KEYS)[number];

/** The limits an admin may change. Token units, lovelace, lovelace. */
export type Limits = { tokenMax: number; adaMax: number; maxFee: number };

export const limitsOfConfig = (c: Desk["config"]): Limits => ({
  tokenMax: c.tokenCap.maxSpend,
  adaMax: c.adaCap.maxSpend,
  maxFee: c.maxFee,
});

export type RulesChange = {
  suppliers?: string[];
  limits?: Partial<Limits>;
  /**
   * The cap script the new one replaces. Normally worked out: replacing the cap
   * names the live cap script, so its spending count carries over. Given
   * explicitly only when rebuilding a desk from a recorded version.
   */
  tokenPrevious?: string | null;
};

/** The same desk with the supplier list and/or limits changed; nothing else moves. */
export function withChanges(desk: Desk, change: RulesChange): Desk {
  const base = change.suppliers ? withSuppliers(desk, change.suppliers) : desk;
  const l = { ...limitsOfConfig(base.config), ...change.limits };
  for (const [name, v] of Object.entries(l)) {
    if (!Number.isSafeInteger(v) || v <= 0) throw new Error(`${name} must be a positive whole number`);
  }
  const tokenChanged = l.tokenMax !== base.config.tokenCap.maxSpend;
  const previous =
    change.tokenPrevious !== undefined
      ? (change.tokenPrevious ?? undefined)
      : tokenChanged
        ? desk.hashes.tokenCap // replacing the cap: it must start from the live cap's count
        : base.config.tokenCap.previous;
  return buildDesk({
    ...base.config,
    tokenCap: { ...base.config.tokenCap, maxSpend: l.tokenMax, previous },
    adaCap: { ...base.config.adaCap, maxSpend: l.adaMax },
    maxFee: l.maxFee,
  });
}

/** Which of the six rule scripts differ between two desks. */
export function changedRules(a: Desk, b: Desk): RuleKey[] {
  return RULE_KEYS.filter((k) => a.hashes[k] !== b.hashes[k]);
}

export type RulesChangeRequest = Omit<SupplierChangeRequest, "newDesk"> & { newDesk: Desk };

/**
 * Parts for the admin's `UpdatePermissions` swapping every changed rule script
 * at once. Rules that are not replaced keep their state exactly as it is.
 */
export function rulesChangeParts(req: RulesChangeRequest): PartEntry[] {
  const changed = changedRules(req.oldDesk, req.newDesk);
  if (changed.length === 0) throw new Error("nothing changes");
  for (const k of ["assets", "treasuryFee"] as const) {
    if (changed.includes(k)) throw new Error(`the ${k} rule may not be changed here`);
  }
  // The new token cap names the one it replaces, so it is added with that script's
  // exact count and nothing is given back. The ADA cap is a library script that can
  // only be added with a fresh counter, so replacing it starts its count from zero.
  const state: DeskState = {
    token:
      changed.includes("tokenCap") && !req.newDesk.config.tokenCap.previous ? INITIAL_DESK_STATE.token : req.currentState.token,
    ada: changed.includes("adaCap") ? INITIAL_DESK_STATE.ada : req.currentState.ada,
  };
  return [
    walletUpdatePermissionsParts({
      script: req.wallet,
      walletUtxo: req.walletUtxo,
      newDatum: deskDatum(req.newDesk, state),
      admin: req.admin,
      registerScripts: changed.map((k) => req.newDesk.scripts[k]),
      deregisterScripts: changed.map((k) => req.oldDesk.scripts[k]),
    }),
  ];
}
