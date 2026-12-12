import type { DeploymentRecord } from "@mensa/deploy/record";

import { useDirectory } from "../lib/directory";

// What a change of team does, against the team now in force. Full addresses or
// keys are shown, because anyone can edit a name.

export function TeamDiff({ record, next, addresses }: { record: DeploymentRecord; next: { members: string[]; threshold: number }; addresses: string[] }) {
  const { nameOf } = useDirectory();
  const now = record.roles.approvers;
  const added = next.members.filter((k) => !now.some((a) => a.keyHash === k));
  const removed = now.filter((a) => !next.members.includes(a.keyHash));
  const who = (keyHash: string, address: string | undefined) => (
    <>
      {nameOf(keyHash)} <span className="mono help" style={{ wordBreak: "break-all" }}>{address || keyHash}</span>
    </>
  );
  return (
    <ul style={{ margin: 0, paddingLeft: 18 }}>
      {added.map((k) => (
        <li key={k}>Add approver {who(k, addresses[next.members.indexOf(k)])}</li>
      ))}
      {removed.map((a) => (
        <li key={a.keyHash}>Remove approver {who(a.keyHash, a.address)}</li>
      ))}
      <li>
        Approvals needed: {record.settings.threshold} of {now.length} → <b>{next.threshold} of {next.members.length}</b>
      </li>
    </ul>
  );
}
