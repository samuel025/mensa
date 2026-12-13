import { api } from "./api";
import { adoptTeam, announcedTeam, deployment, saveTeam } from "./deployment";
import { builderProvider } from "./provider";

// The desk as it stands on chain: the deployment record with the newest supplier
// list the wallet actually lists applied on top. The backend's versions are
// only candidates; each is checked against the wallet datum before use.

export async function loadLiveDesk() {
  if (!deployment) return null;
  const [team, chain, suppliers, provider, versions] = await Promise.all([
    import("@mensa/deploy/team"),
    import("@mensa/deploy/chain"),
    import("@mensa/deploy/versions"),
    builderProvider(),
    api.deskVersions().catch(() => []),
  ]);
  const [walletUtxo, settings] = await Promise.all([chain.currentWalletUtxo(provider, deployment), team.readTeam(provider, deployment)]);
  const { datumScriptHashes, readDeskState } = await import("@mensa/deploy/build");
  const { loadDeployment } = await import("@mensa/deploy/record");
  const listed = suppliers.resolveLiveDesk(deployment, versions, walletUtxo);
  // Who approves comes from the Settings output; their addresses from the rules.
  const resolved = { ...listed, record: team.withTeam(listed.record, settings.current, listed.record.desk.config.payerAddresses) };
  if (adoptTeam(resolved.record)) await api.syncTeam().then(() => saveTeam(resolved.record), () => undefined);
  return {
    ...resolved,
    /** The Settings output payments must read now; it moves when the team changes. */
    settingsRef: `${settings.utxo.input.txHash}#${settings.utxo.input.outputIndex}`,
    /** A change of team announced and not yet applied. */
    nextTeam: nextTeamOf(settings, [...listed.record.desk.config.payerAddresses, ...(announcedTeam(deployment.wallet.address)?.addresses ?? [])], team.keyHashOf),
    /** The desk as first deployed, for describing what each later change did. */
    baseline: { suppliers: deployment.desk.config.suppliers, limits: suppliers.limitsOf(deployment) },
    versions,
    datumHashes: datumScriptHashes(walletUtxo),
    provider,
    walletUtxo,
    status: deskStatus(resolved.record, walletUtxo, loadDeployment, readDeskState),
  };
}

function nextTeamOf(settings: { next: { members: string[]; threshold: number } | null; nextApply: number | null }, known: string[], keyHashOf: (address: string) => string) {
  if (!settings.next || settings.nextApply === null) return null;
  return { ...settings.next, from: settings.nextApply, addresses: settings.next.members.map((k) => known.find((a) => keyHashOf(a) === k) ?? "") };
}

/** Whether the desk's saved version already lets exactly these addresses take change. */
export function recordsPayers(live: { verified: boolean; record: { desk: { config: { payerAddresses: string[] } } } }, addresses: string[]): boolean {
  const saved = live.record.desk.config.payerAddresses;
  return live.verified && saved.length === addresses.length && addresses.every((a) => saved.includes(a));
}

/** What a person wants on the dashboard: the balance and how much of today's limit is used. */
function deskStatus(
  record: NonNullable<Awaited<typeof import("./deployment")>["deployment"]>,
  walletUtxo: Parameters<typeof import("@mensa/deploy/build").readDeskState>[1],
  loadDeployment: typeof import("@mensa/deploy/record").loadDeployment,
  readDeskState: typeof import("@mensa/deploy/build").readDeskState,
) {
  let state: ReturnType<typeof readDeskState> | null = null;
  try {
    state = readDeskState(loadDeployment(record).desk, walletUtxo);
  } catch {
    // an unreadable datum leaves the spent figures at zero rather than hiding the dashboard
  }
  const assets = [record.asset, ...(record.moreAssets ?? [])];
  const caps = [record.desk.config.tokenCap, ...(record.desk.config.moreCurrencies ?? []).map((c) => c.tokenCap)];
  const each = assets.map((asset, i) => {
    const cap = caps[i];
    const held = BigInt(walletUtxo.output.amount.find((a) => a.unit === asset.unit)?.quantity ?? "0");
    let used = 0n;
    let resetsAt = (Math.floor(Date.now() / cap.interval) + 1) * cap.interval;
    const t = i === 0 ? state?.token : state?.more?.[i - 1];
    // The stored period is the one the last payment fell in; once it has ended the slate is clean.
    if (t && Date.now() < t.period) {
      used = BigInt(t.accSpend);
      resetsAt = t.period;
    }
    return { unit: asset.unit, balance: held, limit: BigInt(cap.maxSpend), used, resetsAt };
  });
  // Each output of a payment carries ADA out of the wallet, so it is held and limited too.
  const adaHeld = BigInt(walletUtxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
  const adaLimit = BigInt(record.desk.config.adaCap.maxSpend);
  const adaUsed = state?.ada && Date.now() < state.ada.period ? BigInt(state.ada.accSpend) : 0n;
  // The main currency's figures at the top level; every currency in `currencies`.
  const monthly = record.desk.config.monthly;
  const paidUntil = state?.plan?.paidUntil ?? 0;
  // A Business desk's next payment carries the monthly charge once the paid month is over.
  const monthlyDue = monthly && paidUntil <= Date.now() ? BigInt(monthly.fee) : 0n;
  return { ...each[0], currencies: each, ada: { held: adaHeld, limit: adaLimit, used: adaUsed }, monthlyDue, paidUntil };
}

// The public Koios tier occasionally answers a lookup with nothing; a second try almost always works.
async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
}

// One shared read for a few seconds, so moving between pages does not re-query the chain each time.
let cached: { at: number; value: Promise<Awaited<ReturnType<typeof loadLiveDesk>>> } | null = null;
export function loadLiveDeskCached(force = false) {
  if (!force && cached && Date.now() - cached.at < 15_000) return cached.value;
  const value = withRetry(loadLiveDesk);
  cached = { at: Date.now(), value };
  value.catch(() => {
    if (cached?.value === value) cached = null;
  });
  return value;
}

export type LiveDesk = NonNullable<Awaited<ReturnType<typeof loadLiveDesk>>>;
