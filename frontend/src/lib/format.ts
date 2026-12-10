import { config } from "../config";

/** 50_250_000n -> "50.25" */
export function units(value: bigint | string | number, decimals = config.decimals): string {
  const v = BigInt(value);
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  const frac = (v % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${w}.${frac.padEnd(2, "0")}` : `${w}.00`;
}

/** "50.25" -> 50_250_000n; null if it is not a positive amount. */
export function parseUnits(text: string, decimals = config.decimals): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!m) return null;
  const v = BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt((m[2] ?? "").padEnd(decimals, "0") || "0");
  return v > 0n ? v : null;
}

export function short(text: string, head = 8, tail = 6): string {
  return text.length <= head + tail + 1 ? text : `${text.slice(0, head)}…${text.slice(-tail)}`;
}

/** "in about 5 hours", "in 40 minutes": how long until a time, for people. */
export function timeUntil(ms: number): string {
  const mins = Math.max(0, Math.round((ms - Date.now()) / 60_000));
  if (mins < 60) return mins <= 1 ? "in a minute" : `in ${mins} minutes`;
  const h = Math.round(mins / 60);
  return `in about ${h} hour${h === 1 ? "" : "s"}`;
}

export function when(iso: string | number): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
