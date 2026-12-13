import { currencyOf, multiCurrency } from "../lib/currency";
import { timeUntil, units } from "../lib/format";
import type { LiveDesk } from "../lib/liveDesk";
import { Local } from "./Local";

// The balance and today's limit of each currency the desk holds. Each has its own
// limit on chain and nothing is added across them: there is no exchange rate here.

export function CurrencyFigures({ status, failed, held = "in the desk's wallet" }: { status: LiveDesk["status"] | undefined; failed: boolean; held?: string }) {
  const rows = status?.currencies ?? [null];
  const blank = failed ? "—" : "…";
  return (
    <>
      {rows.map((c, i) => {
        const symbol = currencyOf(c?.unit).symbol;
        const pct = c && c.limit > 0n ? Number((c.used * 100n) / c.limit) : 0;
        return [
          <div className="figure" key={`balance-${i}`}>
            <small>Available to pay out</small>
            <b>{c ? units(c.balance) : blank}</b>
            <span>
              {symbol} {held}
            </span>
            {c && <Local amount={c.balance} unit={c.unit} block />}
          </div>,
          <div className="figure" key={`limit-${i}`}>
            <small>{multiCurrency ? `Today's ${symbol} limit` : "Today's spending limit"}</small>
            <b>{c ? `${units(c.used)} of ${units(c.limit)}` : blank}</b>
            <div className={`meter ${pct >= 100 ? "full" : pct >= 80 ? "warn" : ""}`}>
              <i style={{ width: `${Math.min(100, pct)}%` }} />
            </div>
            <span>{c ? `Resets ${timeUntil(c.resetsAt)}` : "Reading the desk…"}</span>
          </div>,
        ];
      })}
    </>
  );
}
