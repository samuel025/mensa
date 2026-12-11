import { listDeposits } from "@mensa/audit";

import { config } from "../config";
import { deployment } from "./deployment";
import { providerReady, receiptSource } from "./provider";

/** Deposits that name a payment request, read from the chain, retried once because the public index sometimes answers empty. */
export async function loadDeposits() {
  if (!deployment || !providerReady) return [];
  const read = () => listDeposits({ source: receiptSource(), walletAddress: deployment!.wallet.address, assetUnit: config.assetUnit });
  try {
    return await read();
  } catch {
    return read();
  }
}

/** What has been received against one request, and whether that covers it. */
export function settled(requestId: string, amount: bigint, deposits: Awaited<ReturnType<typeof loadDeposits>>) {
  const mine = deposits.filter((d) => d.requestId === requestId);
  const received = mine.reduce((n, d) => n + d.amount, 0n);
  return { mine, received, paid: received >= amount };
}
