import { deployment } from "./deployment";
import { units } from "./format";

// The currencies of the desk in use. Read from the record directly rather than
// through `@mensa/deploy/record`, which would pull the chain library into every page.

export type Currency = { unit: string; symbol: string; decimals: number; mock: boolean; policy: string; name: string };

/** The asset name as text when it is short printable ASCII, else a generic word. */
function symbolOf(assetName: string): string {
  const text = (assetName.match(/../g) ?? []).map((h) => String.fromCharCode(parseInt(h, 16))).join("");
  return /^[A-Za-z0-9._-]{1,12}$/.test(text) ? text : "tokens";
}

/** Every currency of the desk, the main one first. */
export const currencies: Currency[] = deployment
  ? [deployment.asset, ...(deployment.moreAssets ?? [])].map((a) => ({ ...a, symbol: symbolOf(a.name) }))
  : [];

export const multiCurrency = currencies.length > 1;

/** The currency an invoice or request names; blank means the desk's main one. */
export function currencyOf(unit?: string | null): Currency {
  const main: Currency = currencies[0] ?? { unit: "", symbol: "USDCx", decimals: 6, mock: false, policy: "", name: "" };
  if (!unit) return main;
  // A unit the desk does not hold is never shown under one of its names.
  return currencies.find((c) => c.unit === unit) ?? { ...main, unit, symbol: "unknown token" };
}

/** "50.25 USDCx" */
export const money = (amount: bigint | string | number, unit?: string | null): string => `${units(amount)} ${currencyOf(unit).symbol}`;
