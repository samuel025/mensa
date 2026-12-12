import type { DeploymentRecord } from "@mensa/deploy/record";

import { adminKeys } from "../lib/admins";
import { useDirectory } from "../lib/directory";

// Choosing who else signs. The choice is fixed in the transaction, so it is
// made before building it.

export function CoSigners({ record, me, value, onChange }: { record: DeploymentRecord; me: string; value: string[]; onChange: (keys: string[]) => void }) {
  const { nameOf } = useDirectory();
  const shared = record.roles.admin.shared;
  if (!shared) return null;
  const need = shared.threshold - 1;
  return (
    <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend>
        Who else will sign? Pick {need} {need === 1 ? "person" : "people"} or more.
      </legend>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 6 }}>
        {adminKeys(record)
          .filter((k) => k !== me)
          .map((k) => (
            <label key={k} style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" checked={value.includes(k)} onChange={(e) => onChange(e.target.checked ? [...value, k] : value.filter((x) => x !== k))} />
              {nameOf(k)}
            </label>
          ))}
      </div>
      <span className="help">Everyone you pick has to sign before it can be sent.</span>
    </fieldset>
  );
}
