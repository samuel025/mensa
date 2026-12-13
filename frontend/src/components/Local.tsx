import { currencyOf } from "../lib/currency";
import { chooseCurrency, convert, formatLocal, LOCAL_CODES, SOURCE_PAGE, useLocalCurrency } from "../lib/fx";

// "≈ ₦138,690" beside an amount in the desk's token, when the reader has picked a currency.

/** Only a dollar stablecoin can be converted this way; a second token such as tEUR is left alone. */
const isDollar = (unit?: string | null) => /^USD/i.test(currencyOf(unit).symbol);

export function Local({ amount, unit, block, prefix = "≈ " }: { amount: bigint | string | number; unit?: string | null; block?: boolean; prefix?: string }) {
  const { code, rate } = useLocalCurrency();
  const value = isDollar(unit) ? convert(BigInt(amount), rate, currencyOf(unit).decimals) : null;
  if (value === null) return null;
  return (
    <span className="local" style={block ? { display: "block" } : { marginLeft: 6 }}>
      {prefix}
      {formatLocal(value, code)}
    </span>
  );
}

/** Where the rate came from and how old it is, wherever a converted figure is used to decide something. */
export function LocalNote() {
  const { code, rate, updated } = useLocalCurrency();
  if (!code) return null;
  if (rate === undefined) return <p className="help">No exchange rate for {code} right now, so amounts are shown in USDCx only.</p>;
  return (
    <p className="help">
      {code} figures are estimates at 1 USDCx = 1 US dollar and {formatLocal(rate, code)} per dollar (
      <a href={SOURCE_PAGE} target="_blank" rel="noreferrer">
        Rates by Exchange Rate API
      </a>
      , updated {new Date(updated ?? 0).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}). Market rates can differ. What is approved and paid is USDCx.
    </p>
  );
}

/** The rate service asks to be credited wherever its rates are used. */
export function RateCredit() {
  const { code } = useLocalCurrency();
  if (!code) return null;
  return (
    <a href={SOURCE_PAGE} target="_blank" rel="noreferrer">
      Rates by Exchange Rate API
    </a>
  );
}

const names = new Intl.DisplayNames(["en"], { type: "currency" });

export function CurrencyPicker() {
  const { code } = useLocalCurrency();
  return (
    <select className="curpick" aria-label="Also show amounts in" title="Also show amounts in your own currency" value={code} onChange={(e) => chooseCurrency(e.target.value)}>
      <option value="">USDCx</option>
      {LOCAL_CODES.map((c) => (
        <option key={c} value={c} title={names.of(c)}>
          {c}
        </option>
      ))}
    </select>
  );
}
