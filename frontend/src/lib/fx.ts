import { useEffect, useSyncExternalStore } from "react";

// Amounts shown a second time in the reader's own currency. For reading only:
// nothing here is signed, stored on the desk or checked by a rule. The desk pays
// in its token, and the token is taken to be worth one US dollar.

/** Offered in the picker; names come from the browser. */
export const LOCAL_CODES = ["NGN", "GHS", "KES", "ZAR", "EGP", "XOF", "XAF", "UGX", "TZS", "RWF", "GBP", "EUR", "CHF", "CAD", "AUD", "AED", "INR", "CNY", "JPY", "BRL"];

/** Free, no key, and allows a browser to read it. Nothing about the person or the desk is sent. */
const SOURCE = "https://open.er-api.com/v6/latest/USD";
export const SOURCE_PAGE = "https://www.exchangerate-api.com";
const FRESH_MS = 60 * 60_000;
/** Older than this, a saved rate is not shown at all. */
const STALE_MS = 48 * 60 * 60_000;

const CHOICE = "mensa.currency";
const SAVED = "mensa.rates";

export type Rates = { rates: Record<string, number>; updated: number; fetched: number };

/** `units` of a six-decimal dollar token in another currency, or null if that rate is unusable. */
export function convert(units: bigint, rate: number | undefined, decimals = 6): number | null {
  if (rate === undefined || !Number.isFinite(rate) || rate <= 0) return null;
  return (Number(units) / 10 ** decimals) * rate;
}

export function formatLocal(value: number, code: string): string {
  const digits = Math.abs(value) >= 1000 ? 0 : 2;
  return new Intl.NumberFormat("en", { style: "currency", currency: code, currencyDisplay: "narrowSymbol", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
}

/** What the rate service answered, checked before any of it is shown. */
export function readRates(json: unknown, now: number): Rates | null {
  const j = json as { result?: string; rates?: Record<string, unknown>; time_last_update_unix?: number };
  if (j?.result !== "success" || !j.rates) return null;
  const rates = Object.fromEntries(Object.entries(j.rates).filter((e): e is [string, number] => typeof e[1] === "number" && e[1] > 0));
  return { rates, updated: (j.time_last_update_unix ?? now / 1000) * 1000, fetched: now };
}

function saved(): Rates | null {
  try {
    const r = JSON.parse(localStorage.getItem(SAVED) ?? "null") as Rates | null;
    return r && Date.now() - r.fetched < STALE_MS ? r : null;
  } catch {
    return null;
  }
}

let state: { code: string; rates: Rates | null } = {
  code: typeof localStorage === "undefined" ? "" : (localStorage.getItem(CHOICE) ?? ""),
  rates: typeof localStorage === "undefined" ? null : saved(),
};
const listeners = new Set<() => void>();
const set = (next: Partial<typeof state>) => {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
};

let loading: Promise<void> | null = null;
function refresh() {
  if (state.rates && Date.now() - state.rates.fetched < FRESH_MS) return;
  loading ??= fetch(SOURCE)
    .then((r) => r.json())
    .then((json) => {
      const rates = readRates(json, Date.now());
      if (!rates) return;
      localStorage.setItem(SAVED, JSON.stringify(rates));
      set({ rates });
    })
    // Without a rate the page simply shows the token amount alone.
    .catch(() => undefined)
    .finally(() => {
      loading = null;
    });
}

export function chooseCurrency(code: string) {
  if (code) localStorage.setItem(CHOICE, code);
  else localStorage.removeItem(CHOICE);
  set({ code });
}

/** The chosen currency and its rate. Nothing is fetched until someone picks one. */
export function useLocalCurrency() {
  const s = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );
  useEffect(() => {
    if (s.code) refresh();
  }, [s.code]);
  return { code: s.code, rate: s.code ? s.rates?.rates[s.code] : undefined, updated: s.rates?.updated };
}
