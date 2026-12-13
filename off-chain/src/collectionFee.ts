import { applyParamsToScript, mConStr1, type PlutusScript } from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";
import { credentialOf } from "./treasuryFee.js";

// Off-chain bindings for the `collection_fee` delegated script: the fee on money
// coming into a desk. Listed under the wallet's `depositors`, so every deposit
// runs it. A deposit signed by one of the desk's owners is free.

const VALIDATOR_TITLE = "collection_fee.collection_fee.withdraw";

export { COLLECTION_FEE_BPS } from "./plan.js";

export type CollectionFee = {
  feeBps: number;
  /** Key hashes whose own top-ups are free: the desk's administrators. */
  owners: string[];
};

export type CollectionFeeParams = CollectionFee & {
  walletHash: string;
  walletTokenName: string;
  treasuryAddress: string;
  assetPolicy: string;
  assetName: string;
};

export function collectionFeeScript(params: CollectionFeeParams): PlutusScript {
  if (!Number.isInteger(params.feeBps) || params.feeBps <= 0 || params.feeBps >= 10_000) {
    throw new Error("feeBps must be an integer between 1 and 9999");
  }
  const entry = bundledBlueprint?.validators.find((v) => v.title === VALIDATOR_TITLE);
  if (!entry) throw new Error(`Validator ${VALIDATOR_TITLE} not found in the bundled blueprint; run \`just build\` first.`);
  const code = applyParamsToScript(
    entry.compiledCode,
    [
      mConStr1([params.walletHash]),
      params.walletTokenName,
      credentialOf(params.treasuryAddress),
      params.assetPolicy,
      params.assetName,
      params.feeBps,
      // Sorted, so the same owners always give the same script.
      [...new Set(params.owners)].sort(),
    ],
    "Mesh",
  ) as string;
  return { code, version: "V3" };
}

/** The fee a deposit of `amount` owes, rounded down as the validator does. */
export function collectionFeeOf(collection: CollectionFee, amount: bigint, signer: string | undefined): bigint {
  if (signer && collection.owners.includes(signer)) return 0n;
  return (amount * BigInt(collection.feeBps)) / 10_000n;
}
