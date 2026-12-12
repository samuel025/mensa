import type { BatchLine } from "@mensa/batch";

import { currencyOf } from "../lib/currency";
import { useDirectory } from "../lib/directory";
import { short, units } from "../lib/format";

/** Every payment of a batch, with the address each goes to. */
export function BatchTable({ lines, unit }: { lines: BatchLine[]; unit?: string }) {
  const { nameOf } = useDirectory();
  return (
    <div className="card" style={{ overflowX: "auto" }}>
      <h2 className="section-title" style={{ marginBottom: 12 }}>
        Who is paid
      </h2>
      <table className="table">
        <thead>
          <tr>
            <th>Supplier</th>
            <th>Reference</th>
            <th style={{ textAlign: "right" }}>{currencyOf(unit).symbol}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td>
                {nameOf(l.supplierAddress)}
                <span className="mono help" style={{ display: "block" }}>{short(l.supplierAddress, 14, 6)}</span>
              </td>
              <td>{l.reference || "—"}</td>
              <td style={{ textAlign: "right", fontWeight: 600 }}>{units(l.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
