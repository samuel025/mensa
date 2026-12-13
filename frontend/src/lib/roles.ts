import type { DeploymentRecord } from "@mensa/deploy/record";

/** What a key is on a desk, from its record; null if the record does not name it. */
export function roleOn(record: DeploymentRecord, keyHash: string): string | null {
  const admin = record.roles.admin.shared?.keyHashes.includes(keyHash) ?? record.roles.admin.keyHash === keyHash;
  const approver = record.roles.approvers.some((a) => a.keyHash === keyHash);
  if (admin) return approver ? "Administrator and approver" : "Administrator";
  return approver ? "Approver" : null;
}
