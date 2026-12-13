import { deserializeTx, resolveTxHash } from "@meshsdk/core-cst";
import type { UTxO } from "@meshsdk/common";

// Building the next transaction from the one just sent, without waiting for the
// network in between: what a wallet will hold once `tx` confirms is known now.

/** `utxos` as they will be after `tx`: its inputs gone, its plain payments to `address` added. */
export function coinsAfter(utxos: UTxO[], tx: string, address: string): UTxO[] {
  const body = deserializeTx(tx).body();
  const spent = new Set([...body.inputs().values()].map((i) => `${String(i.transactionId())}#${Number(i.index())}`));
  const txHash = resolveTxHash(tx);
  const made: UTxO[] = body.outputs().flatMap((o, outputIndex) => {
    if (o.address().toBech32() !== address || o.scriptRef() || o.datum()) return [];
    const value = o.amount();
    const amount = [{ unit: "lovelace", quantity: String(value.coin()) }, ...[...(value.multiasset() ?? [])].map(([unit, q]) => ({ unit: String(unit), quantity: String(q) }))];
    return [{ input: { txHash, outputIndex }, output: { address, amount } }];
  });
  return [...utxos.filter((u) => !spent.has(`${u.input.txHash}#${u.input.outputIndex}`)), ...made];
}

/** The person said no in their wallet (CIP-30 code 2), as opposed to the wallet being unable to sign. */
export function declined(e: unknown): boolean {
  const x = e as { code?: number; info?: string; message?: string };
  return x?.code === 2 || /declin|user (cancel|reject)|denied by user/i.test(`${x?.info ?? ""} ${x?.message ?? ""}`);
}
