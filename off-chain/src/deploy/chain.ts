import type { UTxO } from "@meshsdk/core";

import type { DeploymentRecord } from "./record.js";

type Reader = {
  fetchUTxOs(txHash: string): Promise<UTxO[]>;
  fetchAddressUTxOs(address: string): Promise<UTxO[]>;
};

/** One output of a transaction, read the way the transaction builder expects it. */
export async function utxoByRef(provider: Reader, txHash: string, outputIndex: number): Promise<UTxO> {
  const found = (await provider.fetchUTxOs(txHash)).find((u) => u.input.outputIndex === outputIndex);
  if (!found) throw new Error(`output ${txHash}#${outputIndex} not found`);
  return found;
}

/**
 * The desk wallet's current UTxO: the one at the wallet address that holds its
 * NFT. It is found by listing the address, then re-read by transaction hash,
 * because the by-address listing can carry an inline datum in a form the
 * builder rejects.
 */
export async function currentWalletUtxo(provider: Reader, record: DeploymentRecord): Promise<UTxO> {
  const nft = record.wallet.hash + record.wallet.tokenName;
  const listed = (await provider.fetchAddressUTxOs(record.wallet.address)).find((u) =>
    u.output.amount.some((a) => a.unit === nft),
  );
  if (!listed) throw new Error("the wallet UTxO (the one holding its NFT) was not found; has the wallet been closed?");
  return utxoByRef(provider, listed.input.txHash, listed.input.outputIndex);
}

/**
 * The Settings output the wallet reads as a reference input. It moves when the
 * team is changed, so it is found by its NFT like the wallet.
 */
export async function currentSettingsUtxo(provider: Reader, record: DeploymentRecord): Promise<UTxO> {
  const nft = record.settings.policy + record.settings.tokenName;
  const listed = (await provider.fetchAddressUTxOs(record.settings.address)).find((u) => u.output.amount.some((a) => a.unit === nft));
  if (!listed) throw new Error("the Settings output (the one holding its NFT) was not found; has the desk been closed?");
  return utxoByRef(provider, listed.input.txHash, listed.input.outputIndex);
}
