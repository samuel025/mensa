import { walletUpdatePermissionsParts, type Credential } from "@contracts-library/meshjs";
import type { PartEntry, PlutusScript, UTxO } from "@meshsdk/core";

import { type Admin, adminAuthorizer, adminCredential, adminParts, type AdminSigning } from "./adminPolicy.js";
import { buildDesk, collectionRuleKey, currencyRuleKeys, type Desk, deskDatum, type DeskState, INITIAL_DESK_STATE, tokenState } from "./desk.js";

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
  admin: Admin;
  /** Who will sign, when the administrator is shared. */
  signing?: AdminSigning;
  networkId?: 0 | 1;
};

/** A shared administrator's withdrawal and required signers; nothing for a single key. */
function signingParts(req: Pick<SupplierChangeRequest, "admin" | "signing" | "networkId">): PartEntry[] {
  return adminParts(req.admin, req.signing ?? { signers: [] }, req.networkId ?? 0);
}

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
  for (const k of ruleKeysOf(oldDesk).filter((x) => x !== "recipients")) {
    if (oldDesk.hashes[k] !== newDesk.hashes[k]) throw new Error(`only the supplier list may change, but ${k} differs`);
  }
  return [
    walletUpdatePermissionsParts({
      script: req.wallet,
      walletUtxo: req.walletUtxo,
      newDatum: deskDatum(newDesk, req.currentState),
      admin: adminCredential(req.admin),
      authorizer: adminAuthorizer(req.admin),
      registerScripts: [newDesk.scripts.recipients],
      deregisterScripts: [oldDesk.scripts.recipients],
    }),
    signingParts(req),
  ];
}


// ---------------------------------------------------------------------------
// Changing the limits too. The spending cap and the fee ceiling are parameters
// of their scripts exactly as the supplier list is, so any of them is changed
// the same way: build the new script, swap it in with one `UpdatePermissions`.
// The Mensa fee and the asset allow-list are deliberately not changeable here:
// the fee is the protocol's revenue and is fixed when the desk is created.

export const RULE_KEYS = ["recipients", "assets", "tokenCap", "adaCap", "feeCap", "treasuryFee"] as const;
export type RuleKey = (typeof RULE_KEYS)[number] | "tokenCap2" | "treasuryFee2";

/** The rules this desk has: the six, then the cap and fee of each further currency, in `Desk.all`'s order. */
export function ruleKeysOf(desk: Desk): RuleKey[] {
  return [
    ...RULE_KEYS,
    ...desk.more.flatMap((_, i) => Object.values(currencyRuleKeys(i + 1)) as RuleKey[]),
    ...desk.depositors.map((_, i) => collectionRuleKey(i) as RuleKey),
  ];
}

/** The script behind a rule key. */
export function scriptOf(desk: Desk, key: RuleKey): PlutusScript {
  const script = desk.all[ruleKeysOf(desk).indexOf(key)];
  if (!script) throw new Error(`this desk has no ${key} rule`);
  return script;
}

/** The limits an admin may change. Token units, lovelace, lovelace. */
export type Limits = { tokenMax: number; adaMax: number; maxFee: number; tokenMax2?: number };

export const limitsOfConfig = (c: Desk["config"]): Limits => ({
  tokenMax: c.tokenCap.maxSpend,
  adaMax: c.adaCap.maxSpend,
  maxFee: c.maxFee,
  ...(c.moreCurrencies?.[0] ? { tokenMax2: c.moreCurrencies[0].tokenCap.maxSpend } : {}),
});

export type RulesChange = {
  suppliers?: string[];
  limits?: Partial<Limits>;
  /**
   * The approvers' addresses, which the desk lets a payment return change to.
   * It changes with the team; anyone listed can be sent money by the desk.
   */
  payers?: string[];
  /**
   * The cap script the new one replaces. Normally worked out: replacing the cap
   * names the live cap script, so its spending count carries over. Given
   * explicitly only when rebuilding a desk from a recorded version.
   */
  tokenPrevious?: string | null;
  /** The same for the second currency's cap. */
  tokenPrevious2?: string | null;
};

/** The same desk with the supplier list and/or limits changed; nothing else moves. */
export function withChanges(desk: Desk, change: RulesChange): Desk {
  const listed = change.suppliers ? withSuppliers(desk, change.suppliers) : desk;
  const base = change.payers ? buildDesk({ ...listed.config, payerAddresses: [...new Set(change.payers)] }) : listed;
  const l = { ...limitsOfConfig(base.config), ...change.limits };
  if (base.config.monthly && l.tokenMax <= base.config.monthly.fee) {
    throw new Error("The daily limit must be more than the monthly charge, or the first payment of a month could not be made.");
  }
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
  const second = base.config.moreCurrencies?.[0];
  if (!second && change.limits?.tokenMax2 !== undefined) throw new Error("this desk has no second currency");
  const previous2 =
    change.tokenPrevious2 !== undefined
      ? (change.tokenPrevious2 ?? undefined)
      : second && l.tokenMax2 !== second.tokenCap.maxSpend
        ? desk.hashes.tokenCap2
        : second?.tokenCap.previous;
  return buildDesk({
    ...base.config,
    ...(second ? { moreCurrencies: [{ ...second, tokenCap: { ...second.tokenCap, maxSpend: l.tokenMax2!, previous: previous2 } }] } : {}),
    tokenCap: { ...base.config.tokenCap, maxSpend: l.tokenMax, previous },
    adaCap: { ...base.config.adaCap, maxSpend: l.adaMax },
    maxFee: l.maxFee,
  });
}

/** Which rule scripts differ between two desks of the same currencies. */
export function changedRules(a: Desk, b: Desk): RuleKey[] {
  return ruleKeysOf(a).filter((k) => a.hashes[k] !== b.hashes[k]);
}

/** The period state the wallet datum carries once the changed rules are swapped in. */
export function stateAfterChange(oldDesk: Desk, newDesk: Desk, currentState: DeskState): DeskState {
  const changed = changedRules(oldDesk, newDesk);
  // The new token cap names the one it replaces, so it is added with that script's
  // exact count and nothing is given back. The ADA cap is a library script that can
  // only be added with a fresh counter, so replacing it starts its count from zero.
  const state: DeskState = {
    token:
      changed.includes("tokenCap") && !newDesk.config.tokenCap.previous ? INITIAL_DESK_STATE.token : currentState.token,
    ada: changed.includes("adaCap") ? INITIAL_DESK_STATE.ada : currentState.ada,
    // The second cap, like the first, carries its count into its replacement.
    ...(newDesk.more.length > 0 ? { more: [tokenState(currentState, 1)] } : {}),
    // The fee rule is never replaced, so what has been paid for stays paid for.
    ...(currentState.plan ? { plan: currentState.plan } : {}),
  };
  return state;
}

export type RulesChangeRequest = Omit<SupplierChangeRequest, "newDesk"> & { newDesk: Desk };

/**
 * Parts for the admin's `UpdatePermissions` swapping every changed rule script
 * at once. Rules that are not replaced keep their state exactly as it is.
 */
export function rulesChangeParts(req: RulesChangeRequest): PartEntry[] {
  const changed = changedRules(req.oldDesk, req.newDesk);
  if (changed.length === 0) throw new Error("nothing changes");
  for (const k of ["assets", "treasuryFee", "treasuryFee2"] as const) {
    if (changed.includes(k)) throw new Error(`the ${k} rule may not be changed here`);
  }
  const state = stateAfterChange(req.oldDesk, req.newDesk, req.currentState);
  return [
    walletUpdatePermissionsParts({
      script: req.wallet,
      walletUtxo: req.walletUtxo,
      newDatum: deskDatum(req.newDesk, state),
      admin: adminCredential(req.admin),
      authorizer: adminAuthorizer(req.admin),
      registerScripts: changed.map((k) => scriptOf(req.newDesk, k)),
      deregisterScripts: changed.map((k) => scriptOf(req.oldDesk, k)),
    }),
    signingParts(req),
  ];
}
