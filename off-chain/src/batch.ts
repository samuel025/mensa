// A CSV file of payments, read into the lines of one transaction. No chain
// library here: the browser loads it on the page that reads the file.

/** One supplier's share of a batch payment. */
export type BatchLine = { supplierAddress: string; amount: string; reference: string };

/**
 * Most lines in one batch. Every line is an output of the one transaction and
 * carries ADA out of the desk's wallet; `batch.integration.test.ts` sends a
 * batch of this size to show it fits.
 */
export const MAX_BATCH_LINES = 20;

/** ADA (lovelace) each supplier output of a batch carries. */
export const BATCH_LINE_LOVELACE = 1_500_000n;

export type ParsedBatch = { lines: BatchLine[]; problems: string[] };

/** Split CSV text into rows of cells: quoted cells, doubled quotes, comma or semicolon. */
export function csvRows(text: string): string[][] {
  const clean = text.replace(/^﻿/, "");
  const first = clean.split(/\r?\n/, 1)[0] ?? "";
  const sep = first.includes(";") && !first.includes(",") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell.trim());
    if (row.some((c) => c !== "")) rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c === '"' && clean[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell.trim() === "") quoted = true;
    else if (c === sep) row.push(cell.trim()), (cell = "");
    else if (c === "\n") endRow();
    else cell += c;
  }
  endRow();
  return rows;
}

/** "1,200.50" -> 1200500000n at six decimals; null if it is not a positive amount. */
export function amountUnits(text: string, decimals = 6): bigint | null {
  const t = text.trim();
  // Commas only as thousands separators: "12,50" is refused rather than read as 1250.
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(t)) return null;
  const [whole, frac = ""] = t.replaceAll(",", "").split(".");
  if (frac.length > decimals) return null;
  const units = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  return units > 0n ? units : null;
}

/**
 * Read `supplier, amount, reference` rows. A supplier is named by address or by
 * the name the desk gives it, and must be on the approved list either way. A
 * header row is skipped. Any problem means no payment: nothing is dropped quietly.
 */
export function parseBatch(text: string, suppliers: { address: string; name: string }[]): ParsedBatch {
  let rows = csvRows(text);
  const header = rows[0] && /^(supplier|name|payee|address)$/i.test(rows[0][0] ?? "");
  if (header) rows = rows.slice(1);
  const problems: string[] = [];
  const lines: BatchLine[] = [];
  if (rows.length === 0) return { lines, problems: ["The file has no payments in it."] };
  if (rows.length > MAX_BATCH_LINES) return { lines, problems: [`The file has ${rows.length} payments; one batch holds at most ${MAX_BATCH_LINES}. Split the file.`] };
  rows.forEach((cells, i) => {
    const at = `Row ${i + 1 + (header ? 1 : 0)}`;
    const [who = "", amount = "", reference = ""] = cells;
    const byAddress = suppliers.find((s) => s.address === who);
    const byName = suppliers.filter((s) => s.name.toLowerCase() === who.toLowerCase());
    const supplier = byAddress ?? (byName.length === 1 ? byName[0] : undefined);
    const units = amountUnits(amount);
    if (!supplier) {
      problems.push(byName.length > 1 ? `${at}: more than one supplier is called "${who}"; use the address.` : `${at}: "${who || "(blank)"}" is not an approved supplier.`);
    }
    if (units === null) problems.push(`${at}: "${amount || "(blank)"}" is not an amount such as 50 or 50.25.`);
    else if (units > BigInt(Number.MAX_SAFE_INTEGER)) problems.push(`${at}: the amount is too large.`);
    if (reference.length > 60) problems.push(`${at}: the reference is longer than 60 characters.`);
    if (supplier && units !== null) lines.push({ supplierAddress: supplier.address, amount: units.toString(), reference });
  });
  return { lines, problems };
}

export const totalOf = (lines: { amount: string | number | bigint }[]): bigint => lines.reduce((n, l) => n + BigInt(l.amount), 0n);
