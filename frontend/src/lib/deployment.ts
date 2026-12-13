import type { DeploymentRecord } from "@mensa/deploy/record";

import { API_URL } from "./apiBase";

// Which desk the app is showing.
//
// The committed record (`deployments/preprod.json`) is the demo desk: it holds
// no secrets, so the app opens on it with no setup. A person can also make a
// desk of their own, or be invited to one; its record is then published to the
// backend, kept in this browser, and chosen here at start-up.
//
// Switching desks reloads the page. That keeps every screen simple: each one
// reads `deployment` once and never has to handle it changing underneath.

const found = import.meta.glob("../../../deployments/preprod.json", { eager: true, import: "default" }) as Record<string, DeploymentRecord>;

/** The demo desk that ships with the app, or null if none is committed. */
export const committedDeployment: DeploymentRecord | null = Object.values(found)[0] ?? null;

/** The desk in use. Set once by `chooseDesk` before the app starts. */
export let deployment: DeploymentRecord | null = committedDeployment;

const ACTIVE = "mensa.activeDesk";
const RECORDS = "mensa.deskRecords";

export type SavedDesk = { wallet: string; record: DeploymentRecord; name: string | null };

function readRecords(): Record<string, DeploymentRecord> {
  try {
    return JSON.parse(localStorage.getItem(RECORDS) ?? "{}") as Record<string, DeploymentRecord>;
  } catch {
    return {};
  }
}

// Who approves can change after a desk is made. The chain is the authority; what
// it last said is kept here so every screen starts from it.
export type ShownTeam = { threshold: number; approvers: DeploymentRecord["roles"]["approvers"] };
const TEAMS = "mensa.teams";
const teamOf = (r: DeploymentRecord): ShownTeam => ({ threshold: r.settings.threshold, approvers: r.roles.approvers });
const savedTeams = (): Record<string, ShownTeam> => {
  try {
    return JSON.parse(localStorage.getItem(TEAMS) ?? "{}") as Record<string, ShownTeam>;
  } catch {
    return {};
  }
};
const withShownTeam = (r: DeploymentRecord, t: ShownTeam): DeploymentRecord => ({
  ...r,
  roles: { ...r.roles, approvers: t.approvers },
  settings: { ...r.settings, threshold: t.threshold },
});

const written = (t: ShownTeam) => JSON.stringify([t.threshold, t.approvers.map((a) => [a.keyHash, a.address])]);

/**
 * Take the team read from the chain as the desk's team. Returns true when it is
 * not the one saved, in which case `saveTeam` should be called once the server
 * has been told too.
 */
export function adoptTeam(live: DeploymentRecord): boolean {
  if (!deployment || live.wallet.address !== deployment.wallet.address) return false;
  const next = teamOf(live);
  deployment = withShownTeam(deployment, next);
  const made = committedDeployment?.wallet.address === live.wallet.address ? committedDeployment : readRecords()[live.wallet.address];
  const known = savedTeams()[live.wallet.address] ?? (made ? teamOf(made) : null);
  return !known || written(known) !== written(next);
}

export function saveTeam(live: DeploymentRecord): void {
  localStorage.setItem(TEAMS, JSON.stringify({ ...savedTeams(), [live.wallet.address]: teamOf(live) }));
}

// What a team change announced, kept by the browser that announced it until the
// desk's saved version says the same, so an interrupted change can be finished.
export type Announced = { addresses: string[]; suppliers: string[] };
const ANNOUNCED = "mensa.announced";
const readAnnounced = () => {
  try {
    return JSON.parse(localStorage.getItem(ANNOUNCED) ?? "{}") as Record<string, Announced>;
  } catch {
    return {};
  }
};
export const announcedTeam = (wallet: string): Announced | null => readAnnounced()[wallet] ?? null;
export function rememberAnnounced(wallet: string, what: Announced): void {
  try {
    localStorage.setItem(ANNOUNCED, JSON.stringify({ ...readAnnounced(), [wallet]: what }));
  } catch {
    // only a convenience
  }
}

/** Desks this browser has made or joined. */
export function savedDesks(): DeploymentRecord[] {
  return Object.values(readRecords());
}

export function isDemoDesk(): boolean {
  return Boolean(deployment && committedDeployment && deployment.wallet.address === committedDeployment.wallet.address);
}

/** The desk of their own this browser last used or saved, or null. */
export function ownDesk(): DeploymentRecord | null {
  if (deployment && !isDemoDesk()) return deployment;
  return savedDesks().find((r) => r.wallet.address !== committedDeployment?.wallet.address) ?? null;
}

/** Fetch a published desk record; null when the backend has none or cannot be reached. */
export async function fetchPublishedDesk(wallet: string): Promise<{ record: DeploymentRecord; name: string | null } | null> {
  try {
    const res = await fetch(`${API_URL}/api/deployments/${encodeURIComponent(wallet)}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { record?: DeploymentRecord; name?: string | null };
    return body.record?.wallet?.address === wallet ? { record: body.record, name: body.name ?? null } : null;
  } catch {
    return null;
  }
}

/** Display details kept in this browser so a desk can be put back on the server if the server forgets it. */
export type DeskMeta = { name: string; labels: Record<string, string> };
const META = "mensa.deskMeta";
export function saveDeskMeta(wallet: string, meta: DeskMeta): void {
  try {
    const all = JSON.parse(localStorage.getItem(META) ?? "{}") as Record<string, DeskMeta>;
    all[wallet] = meta;
    localStorage.setItem(META, JSON.stringify(all));
  } catch {
    // Only a convenience; losing it just means the desk gets a plain name when restored.
  }
}
export function readDeskMeta(wallet: string): DeskMeta | null {
  try {
    return (JSON.parse(localStorage.getItem(META) ?? "{}") as Record<string, DeskMeta>)[wallet] ?? null;
  } catch {
    return null;
  }
}

/** Remember a record in this browser, so the desk opens without the backend. */
export function rememberDesk(record: DeploymentRecord): void {
  const all = readRecords();
  all[record.wallet.address] = record;
  localStorage.setItem(RECORDS, JSON.stringify(all));
}

/** Make `record` the desk this browser opens, and reload onto it. */
export function switchToDesk(record: DeploymentRecord | null, then = "/desk"): void {
  if (record) {
    rememberDesk(record);
    localStorage.setItem(ACTIVE, record.wallet.address);
  } else {
    localStorage.removeItem(ACTIVE);
  }
  window.location.hash = then;
  window.location.reload();
}

/**
 * Decide which desk to open. A link can name one (`?d=<wallet>`): that is how a
 * customer's pay link finds the right desk, and it is used for that visit only.
 * Otherwise the desk this browser last chose, otherwise the demo desk.
 */
export async function chooseDesk(): Promise<void> {
  const raw = window.location.hash.replace(/^#/, "");
  const query = new URLSearchParams(raw.split("?")[1] ?? "");
  const named = query.get("d");
  const want = named || localStorage.getItem(ACTIVE) || "";
  await chooseRecord(want, named);
  const team = deployment && savedTeams()[deployment.wallet.address];
  if (team) deployment = withShownTeam(deployment!, team);
}

async function chooseRecord(want: string, named: string | null): Promise<void> {
  if (!want || want === committedDeployment?.wallet.address) return;
  const known = readRecords()[want];
  if (known) {
    deployment = known;
    return;
  }
  const fetched = await fetchPublishedDesk(want);
  if (fetched) {
    deployment = fetched.record;
    if (!named) rememberDesk(fetched.record);
  }
}
