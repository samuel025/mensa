import type { DeploymentRecord } from "@mensa/deploy/record";

/** Everyone who holds some of the desk's administrator authority. */
export const adminKeys = (r: DeploymentRecord): string[] => r.roles.admin.shared?.keyHashes ?? [r.roles.admin.keyHash];

export const isAdminKey = (r: DeploymentRecord, keyHash: string | undefined | null): boolean => Boolean(keyHash) && adminKeys(r).includes(keyHash as string);

/** The other administrators to ask by default: just enough of them. */
export function defaultCoSigners(r: DeploymentRecord, me: string): string[] {
  const s = r.roles.admin.shared;
  return s ? s.keyHashes.filter((k) => k !== me).slice(0, s.threshold - 1) : [];
}

/**
 * When the creator stops being able to act alone, as a POSIX time, if that is
 * still ahead; null once it has passed or for a single administrator. Uses the
 * preprod slot clock.
 */
export function creatorAloneUntil(r: DeploymentRecord, now = Date.now()): number | null {
  const s = r.roles.admin.shared;
  if (!s || r.network !== "preprod") return null;
  const at = 1_655_769_600_000 + (Number(s.setupEndsSlot) - 86_400) * 1000;
  return at > now ? at : null;
}
