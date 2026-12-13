import { listDeposits } from "@mensa/audit";

import { config } from "../config";
import { deployment } from "./deployment";
import { providerReady, receiptSource } from "./provider";

// Loaded only when a deposit's money left a contract address, which is rare.
async function accountOf(order: string) {
  const { validOrderId, virtualAccountAddress } = await import("@mensa/virtualAccount");
  return validOrderId(order) ? virtualAccountAddress(deployment!.desk.config, order, deployment!.networkId) : null;
}

/** Deposits that name a payment request, read from the chain, retried once because the public index sometimes answers empty. */
export async function loadDeposits() {
  if (!deployment || !providerReady) return [];
  const read = () => listDeposits({ source: receiptSource(), walletAddress: deployment!.wallet.address, assetUnit: config.assetUnit, treasuryAddress: deployment!.roles.treasury.address, moreUnits: (deployment!.moreAssets ?? []).map((a) => a.unit), accountOf });
  try {
    return await read();
  } catch {
    return read();
  }
}

/** What has been received against one request in its own currency, and whether that covers it. */
export function settled(requestId: string, amount: bigint, deposits: Awaited<ReturnType<typeof loadDeposits>>, unit?: string) {
  // Money in another currency never counts, whatever request it names.
  const wanted = unit || config.assetUnit;
  const mine = deposits.filter((d) => d.requestId === requestId && d.unit === wanted);
  const received = mine.reduce((n, d) => n + d.amount, 0n);
  return { mine, received, paid: received >= amount };
}
