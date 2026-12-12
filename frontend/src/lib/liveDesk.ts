import { api } from "./api";
import { builderProvider } from "./provider";

// The desk as it stands on chain: the deployment record with the newest supplier
// list the wallet actually lists applied on top. The backend's versions are
// only candidates; each is checked against the wallet datum before use.

export async function loadLiveDesk() {
  const { deployment } = await import("./deployment");
  if (!deployment) return null;
  const [chain, suppliers, provider, versions] = await Promise.all([
    import("@mensa/deploy/chain"),
    import("@mensa/deploy/versions"),
    builderProvider(),
    api.deskVersions().catch(() => []),
  ]);
  const walletUtxo = await chain.currentWalletUtxo(provider, deployment);
  const { datumScriptHashes, readDeskState } = await import("@mensa/deploy/build");
  const { loadDeployment } = await import("@mensa/deploy/record");
  const resolved = suppliers.resolveLiveDesk(deployment, versions, walletUtxo);
  return {
    ...resolved,
    /** The desk as first deployed, for describing what each later change did. */
    baseline: { suppliers: deployment.desk.config.suppliers, limits: suppliers.limitsOf(deployment) },
    versions,
    datumHashes: datumScriptHashes(walletUtxo),
    provider,
    walletUtxo,
    status: deskStatus(resolved.record, walletUtxo, loadDeployment, readDeskState),
  };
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
  // The main currency's figures at the top level; every currency in `currencies`.
  return { ...each[0], currencies: each };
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
