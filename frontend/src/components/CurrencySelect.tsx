import { currencies, currencyOf, multiCurrency } from "../lib/currency";

/** Which currency an amount is in: a picker when the desk holds more than one, else its name. */
export function CurrencySelect({ unit, onChange }: { unit: string; onChange: (unit: string) => void }) {
  if (!multiCurrency) return <span className="subtle">{currencyOf().symbol}</span>;
  return (
    <select className="input" style={{ width: "auto" }} aria-label="Currency" value={unit} onChange={(e) => onChange(e.target.value)}>
      {currencies.map((c, i) => (
        // Blank stands for the desk's main currency.
        <option key={c.unit} value={i === 0 ? "" : c.unit}>
          {c.symbol}
        </option>
      ))}
    </select>
  );
}
