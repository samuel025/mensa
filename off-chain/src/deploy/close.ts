import { type PartEntry, type UTxO } from "@meshsdk/core";

import { closeProblems } from "../adminCheck.js";
import { adminAuthorizer, adminCredential, adminParts, type AdminSigning } from "../adminPolicy.js";
import { deskCloseParts } from "../deskParts.js";
import { currentWalletUtxo } from "./chain.js";
import { datumScriptHashes } from "./build.js";
import { type DeploymentRecord, symbolOf } from "./record.js";
import type { BuildTx } from "./versions.js";

// Taking everything out of a desk. The wallet contract lets its administrator
// close it: none of the payment rules run, so no approver signs and neither the
// spending limit nor the fee applies. What it held goes to the administrator who
// prepared the transaction. The desk cannot be used again.

type Reader = Parameters<typeof currentWalletUtxo>[0];

/** What closing would take out: the wallet's ADA and each currency it holds. */
export async function deskHoldings(record: DeploymentRecord, provider: Reader) {
  const utxo = await currentWalletUtxo(provider, record);
  const held = (unit: string) => BigInt(utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
  return {
    utxo,
    lovelace: held("lovelace"),
    currencies: [record.asset, ...(record.moreAssets ?? [])].map((c) => ({ symbol: symbolOf(c.name), decimals: c.decimals, units: held(c.unit) })),
  };
}

function listedRules(record: DeploymentRecord, walletUtxo: UTxO) {
  return datumScriptHashes(walletUtxo).map((hash) => {
    const ref = record.references.desk.find((r) => r.scriptHash === hash);
    if (!ref) throw new Error("The desk's rules on the network do not match this app's record. Reload the page and try again.");
    return ref;
  });
}

/** An unsigned transaction that closes the wallet and sends what it held to the administrator. */
export async function buildCloseDesk(opts: {
  /** The desk as it stands now (after `resolveLiveDesk`). */
  record: DeploymentRecord;
  provider: Reader;
  build: BuildTx;
  admin: { address: string; utxos: UTxO[] };
  /** For a shared administrator: who will sign. */
  signing?: AdminSigning;
}): Promise<{ tx: string }> {
  const { record, provider } = opts;
  const walletUtxo = await currentWalletUtxo(provider, record);
  const admin = record.roles.admin;
  const parts: PartEntry[] = [
    deskCloseParts({
      walletUtxo,
      walletTokenName: record.wallet.tokenName,
      admin: adminCredential(admin),
      authorizer: adminAuthorizer(admin),
      wallet: record.references.wallet,
      rules: listedRules(record, walletUtxo),
    }),
    adminParts(admin, opts.signing ?? { signers: [] }, record.networkId),
  ];
  return { tx: await opts.build(parts, opts.admin) };
}

/** What co-signing a proposed close would do, and any reason not to. */
export async function checkCloseProposal(input: {
  record: DeploymentRecord;
  provider: Reader & { fetchUTxOs(txHash: string): Promise<UTxO[]> };
  tx: string;
  /** The key about to sign. */
  me: string;
}) {
  const admin = input.record.roles.admin.shared;
  if (!admin) throw new Error("This desk has a single administrator; there is nothing to co-sign.");
  const walletUtxo = await currentWalletUtxo(input.provider, input.record);
  return closeProblems({
    tx: input.tx,
    admin,
    networkId: input.record.networkId,
    walletUtxo,
    nft: input.record.wallet.hash + input.record.wallet.tokenName,
    rules: datumScriptHashes(walletUtxo),
    me: input.me,
    resolveInput: async (ref) => (await input.provider.fetchUTxOs(ref.txHash)).find((u) => u.input.outputIndex === ref.outputIndex),
  });
}
