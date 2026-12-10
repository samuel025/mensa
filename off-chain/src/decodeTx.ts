import { deserializeTx } from "@meshsdk/core-cst";

import { RECEIPT_LABEL } from "./receipt.js";
import type { DecodedOutput, DecodedTx } from "./rules.js";

export * from "./rules.js";

// Reads an unsigned payment transaction back out of its CBOR. Approvers must
// see what they are about to sign decoded from the transaction itself, never
// from fields a backend or a requester tells them: the checks below compare
// the decoded transaction with the invoice, and any difference is a problem
// the UI shows before the sign button.

export function decodeTx(txHex: string): DecodedTx {
  const tx = deserializeTx(txHex);
  const body = tx.body();

  const outputs: DecodedOutput[] = body.outputs().map((o) => {
    const value = o.amount();
    const assets: { unit: string; quantity: bigint }[] = [];
    for (const [unit, quantity] of value.multiasset() ?? []) {
      assets.push({ unit: String(unit), quantity });
    }
    return { address: o.address().toBech32(), lovelace: value.coin(), assets };
  });

  const requiredSigners = [...(body.requiredSigners()?.values() ?? [])].map((h) =>
    typeof h === "string" ? h : String(h.value()),
  );

  let receipt: DecodedTx["receipt"] = null;
  const metadata = tx.auxiliaryData()?.metadata()?.metadata();
  const wrapped = metadata?.get(BigInt(RECEIPT_LABEL)) as { toCore(): unknown } | undefined;
  const entry = wrapped?.toCore();
  // Duck-typed: a Map built in another JS realm fails `instanceof Map`.
  if (entry && typeof (entry as Map<unknown, unknown>).get === "function") {
    const m = entry as Map<unknown, unknown>;
    const hash = m.get("hash");
    const id = m.get("id");
    if (typeof hash === "string" && typeof id === "string") receipt = { hash, id };
  }

  const ttl = body.ttl();
  return {
    outputs,
    feeLovelace: BigInt(body.fee()),
    requiredSigners,
    receipt,
    validUntilSlot: ttl === undefined ? null : Number(ttl),
  };
}

