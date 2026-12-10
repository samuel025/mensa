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
    import("@mensa/deploy/suppliers"),
    builderProvider(),
    api.supplierVersions().catch(() => []),
  ]);
  const walletUtxo = await chain.currentWalletUtxo(provider, deployment);
  const { datumScriptHashes } = await import("@mensa/deploy/build");
  return {
    ...suppliers.resolveLiveDesk(deployment, versions, walletUtxo),
    versions,
    datumHashes: datumScriptHashes(walletUtxo),
    provider,
  };
}

export type LiveDesk = NonNullable<Awaited<ReturnType<typeof loadLiveDesk>>>;
