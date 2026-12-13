import { DEPOSIT_LABEL, RECEIPT_LABEL } from "./receipt.js";

// Audit: given an invoice file, find the on-chain payment that carries its
// SHA-256 as a receipt. Browser-safe (fetch and WebCrypto only).
//
// Anyone can attach metadata label 7770 to any transaction, so a hash match is
// not proof of anything. A receipt only counts when the transaction also spent
// from the desk's wallet address, which only the wallet's rules and approvers
// can do. Matches that fail that test are reported separately as lookalikes.
//
// The scan walks the wallet address's own transactions rather than every
// transaction carrying the label, so spam on the label cannot push a real
// receipt out of reach.

/** SHA-256 of a file, as 64 lowercase hex characters. */
export async function hashFile(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // Copy into a plain ArrayBuffer: a view may sit inside a larger buffer.
  const digest = await crypto.subtle.digest("SHA-256", data.slice().buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type Asset = { unit: string; quantity: string };
export type TxIo = { address: string; amount: Asset[] };

/** What the audit needs from a chain provider. */
export interface ReceiptSource {
  /** One page of transactions that touch `address`, newest first; empty when exhausted. */
  addressTxPage(address: string, page: number): Promise<{ txHash: string }[]>;
  /** The metadata a transaction carries under `label`, or null. */
  txMetadata(txHash: string, label: number): Promise<unknown | null>;
  txIo(txHash: string): Promise<{ inputs: TxIo[]; outputs: TxIo[] }>;
  txInfo(txHash: string): Promise<{ blockTime: number; feeLovelace: string }>;
}

/**
 * A Blockfrost-compatible HTTP API: Blockfrost itself, Demeter's Blockfrost
 * port, or Yaci Store (which lacks the list-by-label endpoint, hence the
 * address scan). Koios has a different shape: see {@link KoiosSource}.
 */
export class BlockfrostSource implements ReceiptSource {
  constructor(
    private readonly baseUrl: string,
    private readonly opts: { projectId?: string; fetch?: typeof fetch; pageSize?: number } = {},
  ) {}

  private async get<T>(path: string): Promise<T | null> {
    const base = this.baseUrl.replace(/\/+$/, "");
    const res = await (this.opts.fetch ?? fetch)(`${base}${path}`, {
      headers: this.opts.projectId ? { project_id: this.opts.projectId } : {},
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`chain provider answered ${res.status} for ${path}`);
    return (await res.json()) as T;
  }

  async addressTxPage(address: string, page: number) {
    const count = this.opts.pageSize ?? 100;
    const rows = await this.get<{ tx_hash: string }[]>(
      `/addresses/${address}/transactions?page=${page}&count=${count}&order=desc`,
    );
    return (rows ?? []).map((r) => ({ txHash: r.tx_hash }));
  }

  async txMetadata(txHash: string, label: number) {
    const rows = await this.get<{ label: string; json_metadata: unknown }[]>(`/txs/${txHash}/metadata`);
    return (rows ?? []).find((r) => String(r.label) === String(label))?.json_metadata ?? null;
  }

  async txIo(txHash: string) {
    const r = await this.get<{ inputs: TxIo[]; outputs: TxIo[] }>(`/txs/${txHash}/utxos`);
    if (!r) throw new Error(`transaction ${txHash} not found`);
    return {
      inputs: r.inputs.map((i) => ({ address: i.address, amount: i.amount })),
      outputs: r.outputs.map((o) => ({ address: o.address, amount: o.amount })),
    };
  }

  async txInfo(txHash: string) {
    const r = await this.get<{ block_time: number; fees: string }>(`/txs/${txHash}`);
    if (!r) throw new Error(`transaction ${txHash} not found`);
    return { blockTime: r.block_time, feeLovelace: r.fees };
  }
}

/**
 * A Koios API (or the Mensa backend's pass-through to one, which adds the key
 * server-side). Same questions as {@link BlockfrostSource}, answered from
 * `address_txs` and `tx_info`.
 */
export class KoiosSource implements ReceiptSource {
  constructor(
    private readonly baseUrl: string,
    private readonly opts: { token?: string; fetch?: typeof fetch; pageSize?: number } = {},
  ) {}

  private async post<T>(path: string, body: unknown): Promise<T> {
    const base = this.baseUrl.replace(/\/+$/, "");
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
    if (this.opts.token) headers.authorization = `Bearer ${this.opts.token}`;
    const res = await (this.opts.fetch ?? fetch)(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`chain provider answered ${res.status} for ${path.split("?")[0]}`);
    return (await res.json()) as T;
  }

  private async tx(txHash: string, extra: Record<string, boolean>) {
    const rows = await this.post<KoiosTx[]>("/tx_info", { _tx_hashes: [txHash], ...extra });
    if (!rows[0]) throw new Error(`transaction ${txHash} not found`);
    return rows[0];
  }

  async addressTxPage(address: string, page: number) {
    const size = this.opts.pageSize ?? 100;
    const rows = await this.post<{ tx_hash: string }[]>(
      `/address_txs?offset=${(page - 1) * size}&limit=${size}&order=block_height.desc`,
      { _addresses: [address] },
    );
    return rows.map((r) => ({ txHash: r.tx_hash }));
  }

  async txMetadata(txHash: string, label: number) {
    const rows = await this.post<KoiosTx[]>("/tx_info", { _tx_hashes: [txHash], _metadata: true });
    return rows[0]?.metadata?.[String(label)] ?? null;
  }

  async txIo(txHash: string) {
    const t = await this.tx(txHash, { _assets: true, _inputs: true });
    const side = (xs: KoiosIo[]) =>
      xs.map((x) => ({
        address: x.payment_addr.bech32,
        amount: [
          { unit: "lovelace", quantity: x.value },
          ...(x.asset_list ?? []).map((a) => ({ unit: a.policy_id + a.asset_name, quantity: a.quantity })),
        ],
      }));
    return { inputs: side(t.inputs), outputs: side(t.outputs) };
  }

  async txInfo(txHash: string) {
    const t = await this.tx(txHash, {});
    return { blockTime: t.tx_timestamp, feeLovelace: t.fee };
  }
}

type KoiosIo = { payment_addr: { bech32: string }; value: string; asset_list?: { policy_id: string; asset_name: string; quantity: string }[] };
type KoiosTx = { tx_timestamp: number; fee: string; inputs: KoiosIo[]; outputs: KoiosIo[]; metadata?: Record<string, unknown> | null };

export type Receipt = {
  txHash: string;
  invoiceId: string | null;
  /** POSIX seconds of the block that holds the transaction. */
  blockTime: number;
  feeLovelace: string;
  inputs: TxIo[];
  outputs: TxIo[];
};

export type AuditResult = {
  fileHash: string;
  /** The payment from the desk's wallet that carries this hash, if any. */
  receipt: Receipt | null;
  /** Transactions that carry the hash but did not spend from the wallet. */
  lookalikes: string[];
  /** True when the scan stopped at `maxPages` before reaching the end. */
  truncated: boolean;
};

/**
 * Find the payment from `walletAddress` whose metadata carries `fileHash`.
 * Scans the wallet's transactions newest first, up to `maxPages` pages.
 */
export async function lookupReceipt(opts: {
  source: ReceiptSource;
  fileHash: string;
  walletAddress: string;
  maxPages?: number;
}): Promise<AuditResult> {
  const fileHash = opts.fileHash.toLowerCase();
  const maxPages = opts.maxPages ?? 20;
  const lookalikes: string[] = [];
  let truncated = false;

  for (let page = 1; ; page++) {
    if (page > maxPages) {
      truncated = true;
      break;
    }
    const rows = await opts.source.addressTxPage(opts.walletAddress, page);
    if (rows.length === 0) break;

    // Metadata lookups run in small batches to respect provider rate limits.
    const carriers: { txHash: string; invoiceId: string | null }[] = [];
    for (let i = 0; i < rows.length; i += 10) {
      const batch = rows.slice(i, i + 10);
      const metas = await Promise.all(batch.map((r) => opts.source.txMetadata(r.txHash, RECEIPT_LABEL)));
      batch.forEach((r, j) => {
        const m = metas[j] as { hash?: unknown; id?: unknown } | null;
        if (m && typeof m.hash === "string" && m.hash.toLowerCase() === fileHash) {
          carriers.push({ txHash: r.txHash, invoiceId: typeof m.id === "string" ? m.id : null });
        }
      });
    }

    for (const c of carriers) {
      const io = await opts.source.txIo(c.txHash);
      if (!io.inputs.some((i) => i.address === opts.walletAddress)) {
        lookalikes.push(c.txHash);
        continue;
      }
      const info = await opts.source.txInfo(c.txHash);
      return {
        fileHash,
        receipt: {
          txHash: c.txHash,
          invoiceId: c.invoiceId,
          blockTime: info.blockTime,
          feeLovelace: info.feeLovelace,
          inputs: io.inputs,
          outputs: io.outputs,
        },
        lookalikes,
        truncated: false,
      };
    }
  }
  return { fileHash, receipt: null, lookalikes, truncated };
}

/** Read a receipt as a payment: who was paid, how much, and the Mensa fee. */
export function describePayment(
  receipt: Receipt,
  ctx: { walletAddress: string; treasuryAddress: string; assetUnit: string; moreUnits?: string[] },
): { suppliers: { address: string; amount: bigint }[]; fee: bigint; total: bigint; unit: string } {
  // A payment moves one of the desk's currencies: the one that reaches someone other than the wallet.
  const unit =
    [ctx.assetUnit, ...(ctx.moreUnits ?? [])].find((u) =>
      receipt.outputs.some((o) => o.address !== ctx.walletAddress && o.amount.some((a) => a.unit === u)),
    ) ?? ctx.assetUnit;
  const qty = (o: TxIo) =>
    o.amount.filter((a) => a.unit === unit).reduce((n, a) => n + BigInt(a.quantity), 0n);
  let fee = 0n;
  const suppliers: { address: string; amount: bigint }[] = [];
  for (const o of receipt.outputs) {
    const q = qty(o);
    if (q === 0n || o.address === ctx.walletAddress) continue;
    if (o.address === ctx.treasuryAddress) fee += q;
    else suppliers.push({ address: o.address, amount: q });
  }
  const paid = suppliers.reduce((n, s) => n + s.amount, 0n);
  return { suppliers, fee, total: paid + fee, unit };
}

export type PaymentRow = {
  txHash: string;
  invoiceId: string | null;
  blockTime: number;
  /** The first payee; a batch payment has several in `payees`, and `amount` is their total. */
  supplier: string;
  amount: bigint;
  payees: { address: string; amount: bigint }[];
  fee: bigint;
  /** The currency paid, as policy id + asset name. */
  unit: string;
};

/**
 * The desk's recent payments, newest first, read from the chain: every transaction
 * from the wallet that carries an invoice receipt. Scans at most `maxPages` pages
 * of the wallet's transactions and stops after `limit` payments.
 */
export async function listPayments(opts: {
  source: ReceiptSource;
  walletAddress: string;
  treasuryAddress: string;
  assetUnit: string;
  /** The desk's further currencies. */
  moreUnits?: string[];
  limit?: number;
  maxPages?: number;
}): Promise<{ payments: PaymentRow[]; truncated: boolean }> {
  const limit = opts.limit ?? 25;
  const maxPages = opts.maxPages ?? 5;
  const payments: PaymentRow[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const rows = await opts.source.addressTxPage(opts.walletAddress, page);
    if (rows.length === 0) return { payments, truncated: false };
    for (let i = 0; i < rows.length; i += 10) {
      const batch = rows.slice(i, i + 10);
      const metas = await Promise.all(batch.map((r) => opts.source.txMetadata(r.txHash, RECEIPT_LABEL)));
      for (let j = 0; j < batch.length; j++) {
        const m = metas[j] as { id?: unknown; hash?: unknown } | null;
        if (!m || typeof m.hash !== "string") continue;
        const io = await opts.source.txIo(batch[j].txHash);
        if (!io.inputs.some((x) => x.address === opts.walletAddress)) continue;
        const info = await opts.source.txInfo(batch[j].txHash);
        const d = describePayment(
          { txHash: batch[j].txHash, invoiceId: typeof m.id === "string" ? m.id : null, blockTime: info.blockTime, feeLovelace: info.feeLovelace, inputs: io.inputs, outputs: io.outputs },
          { walletAddress: opts.walletAddress, treasuryAddress: opts.treasuryAddress, assetUnit: opts.assetUnit, moreUnits: opts.moreUnits },
        );
        if (d.suppliers.length === 0) continue;
        payments.push({
          txHash: batch[j].txHash,
          invoiceId: typeof m.id === "string" ? m.id : null,
          blockTime: info.blockTime,
          supplier: d.suppliers[0].address,
          amount: d.suppliers.reduce((n, s) => n + s.amount, 0n),
          payees: d.suppliers,
          fee: d.fee,
          unit: d.unit,
        });
        if (payments.length >= limit) return { payments, truncated: true };
      }
    }
  }
  return { payments, truncated: true };
}


export type DepositRow = {
  txHash: string;
  requestId: string;
  reference: string | null;
  /** What the wallet gained of one of its currencies, smallest unit. */
  amount: bigint;
  unit: string;
  blockTime: number;
};

/**
 * Deposits into the desk's wallet that name a payment request, read from the chain
 * (newest first). The amount is what the wallet actually gained, not what the
 * metadata says. A transaction that took money out of the wallet is not a deposit.
 */
/** The order id's own account address, or null if it can have none. */
export type AccountOf = (order: string) => string | null | Promise<string | null>;

/**
 * Whether a deposit may count for the request its note names. The note is written
 * by whoever sends the transaction, and collecting an account takes no key, so
 * someone could collect one buyer's money and label it with another order. Money
 * that left a contract address therefore counts only for the order whose own
 * account that address is. Money from ordinary wallets is the sender's own.
 */
export async function noteIsHonest(inputs: { address: string }[], walletAddress: string, requestId: string, accountOf?: AccountOf): Promise<boolean> {
  // Payment addresses whose first credential is a script: types 1, 3, 5 and 7.
  const contracts = inputs.filter((i) => i.address !== walletAddress && /^addr(_test)?1[zx2w]/.test(i.address));
  if (contracts.length === 0) return true;
  const own = accountOf ? await accountOf(requestId) : null;
  return contracts.every((i) => i.address === own);
}

export async function listDeposits(opts: {
  source: ReceiptSource;
  walletAddress: string;
  assetUnit: string;
  moreUnits?: string[];
  /** Where the collection fee goes: what the payer sent is the wallet's gain plus this address's. */
  treasuryAddress?: string;
  /** Without it, money collected from any contract address settles no request. */
  accountOf?: AccountOf;
  maxPages?: number;
}): Promise<DepositRow[]> {
  const maxPages = opts.maxPages ?? 5;
  const out: DepositRow[] = [];
  const sum = (xs: TxIo[], unit: string, address = opts.walletAddress) => xs.filter((x) => x.address === address).reduce((n, x) => n + x.amount.filter((a) => a.unit === unit).reduce((m, a) => m + BigInt(a.quantity), 0n), 0n);
  const feeTaken = (io: { inputs: TxIo[]; outputs: TxIo[] }, unit: string) => {
    if (!opts.treasuryAddress) return 0n;
    const fee = sum(io.outputs, unit, opts.treasuryAddress) - sum(io.inputs, unit, opts.treasuryAddress);
    return fee > 0n ? fee : 0n;
  };
  for (let page = 1; page <= maxPages; page++) {
    const rows = await opts.source.addressTxPage(opts.walletAddress, page);
    if (rows.length === 0) break;
    for (let i = 0; i < rows.length; i += 10) {
      const batch = rows.slice(i, i + 10);
      const metas = await Promise.all(batch.map((r) => opts.source.txMetadata(r.txHash, DEPOSIT_LABEL)));
      for (let j = 0; j < batch.length; j++) {
        const m = metas[j] as { id?: unknown; ref?: unknown } | null;
        if (!m || typeof m.id !== "string") continue;
        const io = await opts.source.txIo(batch[j].txHash);
        const got = [opts.assetUnit, ...(opts.moreUnits ?? [])]
          .map((unit) => ({ unit, gained: sum(io.outputs, unit) - sum(io.inputs, unit) }))
          .find((x) => x.gained > 0n);
        if (!got) continue;
        const info = await opts.source.txInfo(batch[j].txHash);
        const honest = await noteIsHonest(io.inputs, opts.walletAddress, m.id, opts.accountOf);
        out.push({ txHash: batch[j].txHash, requestId: honest ? m.id : "", reference: honest && typeof m.ref === "string" ? m.ref : null, amount: got.gained + feeTaken(io, got.unit), unit: got.unit, blockTime: info.blockTime });
      }
    }
  }
  return out;
}
