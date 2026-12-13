import {
  applyParamsToScript,
  deserializeAddress,
  mConStr0,
  mConStr1,
  type PlutusScript,
  resolveScriptHash,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

// Off-chain bindings for the `treasury_fee` delegated script: every spend that
// moves the payment asset out of the wallet must pay the treasury at least
// `feeBps` basis points of what goes to everyone else. Stateless.

const VALIDATOR_TITLE = "treasury_fee.treasury_fee.withdraw";

export type TreasuryFeeParams = {
  walletHash: string;
  walletTokenName: string;
  /** Treasury address (bech32); its payment credential must receive the fee. */
  treasuryAddress: string;
  assetPolicy: string;
  assetName: string;
  /** Minimum fee in basis points of the amount paid to others (50 = 0.5%). */
  feeBps: number;
};

function compiledCode(): string {
  const entry = bundledBlueprint?.validators.find((v) => v.title === VALIDATOR_TITLE);
  if (!entry) {
    throw new Error(`Validator ${VALIDATOR_TITLE} not found in the bundled blueprint; run \`just build\` first.`);
  }
  return entry.compiledCode;
}

/** The payment credential of an address as an Aiken `Credential`. */
export function credentialOf(address: string) {
  const a = deserializeAddress(address);
  if (a.pubKeyHash) return mConStr0([a.pubKeyHash]);
  if (a.scriptHash) return mConStr1([a.scriptHash]);
  throw new Error("the treasury address has no payment credential");
}

export function treasuryFeeScript(params: TreasuryFeeParams): PlutusScript {
  if (!Number.isInteger(params.feeBps) || params.feeBps <= 0 || params.feeBps >= 10_000) {
    throw new Error("feeBps must be an integer between 1 and 9999");
  }
  const code = applyParamsToScript(
    compiledCode(),
    [
      mConStr1([params.walletHash]), // Credential: Script(hash)
      params.walletTokenName,
      credentialOf(params.treasuryAddress),
      params.assetPolicy,
      params.assetName,
      params.feeBps,
    ],
    "Mesh",
  ) as string;
  return { code, version: "V3" };
}

export function treasuryFeeHash(script: PlutusScript): string {
  return resolveScriptHash(script.code, script.version);
}
