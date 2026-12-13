import { applyParamsToScript, mConStr1, type PlutusScript, serializePlutusScript, stringToHex } from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";
import { COLLECTION_FEE_BPS } from "./plan.js";
import { credentialOf } from "./treasuryFee.js";

// Off-chain bindings for `virtual_account`: one address per order. The address
// follows from the desk and the order id alone, so anyone can recompute it, and
// money sent there can only move into that desk, less the collection fee.

const VALIDATOR_TITLE = "virtual_account.virtual_account.spend";

/** The ADA of an account the fee output is paid from; the contract allows up to 2. */
export const ACCOUNT_FEE_ADA = 1_200_000n;

/** The parts of a desk's configuration an account is made from. */
export type AccountDesk = {
  walletHash: string;
  walletTokenName: string;
  treasuryAddress: string;
  asset: { policy: string; name: string };
};

export const validOrderId = (order: string) => /^[A-Za-z0-9._-]{1,60}$/.test(order);

export const accountFeeOf = (amount: bigint) => (amount * BigInt(COLLECTION_FEE_BPS)) / 10_000n;

export function virtualAccountScript(desk: AccountDesk, order: string): PlutusScript {
  if (!validOrderId(order)) throw new Error("an order id is 1 to 60 letters, numbers, dots, dashes or underscores");
  const entry = bundledBlueprint?.validators.find((v) => v.title === VALIDATOR_TITLE);
  if (!entry) throw new Error(`Validator ${VALIDATOR_TITLE} not found in the bundled blueprint; run \`just build\` first.`);
  const code = applyParamsToScript(
    entry.compiledCode,
    [
      mConStr1([desk.walletHash]),
      desk.walletTokenName,
      credentialOf(desk.treasuryAddress),
      desk.asset.policy,
      desk.asset.name,
      COLLECTION_FEE_BPS,
      stringToHex(order),
    ],
    "Mesh",
  ) as string;
  return { code, version: "V3" };
}

export function virtualAccountAddress(desk: AccountDesk, order: string, networkId: 0 | 1 = 0): string {
  return serializePlutusScript(virtualAccountScript(desk, order), undefined, networkId).address;
}
