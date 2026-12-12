import { walletDatumToData } from "@contracts-library/meshjs";
import { type Data, deserializeAddress, deserializeDatum, serializeData, type UTxO } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";

import { adminRewardAddress, type SharedAdmin } from "./adminPolicy.js";

// What a co-signer reads before adding their signature to an administrator
// transaction. Everything is taken from the transaction's own bytes and the
// chain: neither the person who proposed it nor the server that carried it is
// believed. A non-empty result means "do not sign".

export type CheckedTx = {
  inputs: { txHash: string; outputIndex: number }[];
  outputs: { address: string; lovelace: bigint; assets: Record<string, bigint>; datum: string | null }[];
  mints: boolean;
  withdrawals: { rewardAddress: string; amount: bigint }[];
  certificates: { kind: "register" | "unregister" | "other"; hash: string }[];
  requiredSigners: string[];
  /** Votes, proposals or a treasury donation: none belongs in a desk transaction. */
  governance: boolean;
  fee: bigint;
};

// Each with and without the deposit stated. Delegating variants count as neither.
const REGISTERS = new Set(["StakeRegistrationCertificate", "RegistrationCertificate"]);
const UNREGISTERS = new Set(["StakeDeregistrationCertificate", "UnRegistrationCertificate"]);

export function readAdminTx(txHex: string): CheckedTx {
  const body = deserializeTx(txHex).body();
  const core = body.toCore() as unknown as {
    certificates?: { __typename: string; stakeCredential?: { hash: string } }[];
    votingProcedures?: unknown[];
    proposalProcedures?: unknown[];
    donation?: bigint;
  };
  return {
    inputs: body.inputs().values().map((i) => ({ txHash: String(i.transactionId()), outputIndex: Number(i.index()) })),
    outputs: body.outputs().map((o) => {
      const assets: Record<string, bigint> = {};
      for (const [unit, quantity] of o.amount().multiasset() ?? []) assets[String(unit)] = quantity;
      const data = o.datum()?.asInlineData();
      return { address: String(o.address().toBech32()), lovelace: o.amount().coin(), assets, datum: data ? String(data.toCbor()) : null };
    }),
    mints: (body.mint()?.size ?? 0) > 0,
    withdrawals: [...(body.withdrawals()?.entries() ?? [])].map(([k, v]) => ({ rewardAddress: String(k), amount: v })),
    certificates: (core.certificates ?? []).map((c) => ({
      kind: REGISTERS.has(c.__typename) ? "register" : UNREGISTERS.has(c.__typename) ? "unregister" : "other",
      hash: String(c.stakeCredential?.hash ?? ""),
    })),
    requiredSigners: [...(body.requiredSigners()?.values() ?? [])].map((h) => String(typeof h === "string" ? h : h.value())),
    governance: Boolean(core.votingProcedures?.length || core.proposalProcedures?.length || core.donation),
    fee: BigInt(body.fee()),
  };
}

const sameData = (cbor: string, expected: Data) => {
  const read = (hex: string) => JSON.stringify(deserializeDatum(hex), (_, v) => (typeof v === "bigint" ? v.toString() : v));
  return read(cbor) === read(serializeData(expected, "Mesh"));
};

const isScript = (address: string) => {
  try {
    return Boolean(deserializeAddress(address).scriptHash);
  } catch {
    return true;
  }
};

const keyOf = (address: string) => {
  try {
    return deserializeAddress(address).pubKeyHash;
  } catch {
    return "";
  }
};

type Signing = Pick<RulesCheck, "me" | "resolveInput">;

async function inputProblems(out: string[], tx: CheckedTx, c: Signing, allowedScripts: { txHash: string; outputIndex: number }[]): Promise<void> {
  for (const ref of tx.inputs) {
    if (allowedScripts.some((a) => a.txHash === ref.txHash && a.outputIndex === ref.outputIndex)) continue;
    const u = await c.resolveInput(ref);
    if (!u) out.push("One of the coins it spends cannot be found on the network.");
    else if (isScript(u.output.address)) out.push("It also spends from another contract.");
    else if (keyOf(u.output.address) === c.me) out.push("It spends your own money.");
  }
}

export type RulesCheck = {
  tx: string;
  admin: SharedAdmin;
  networkId: 0 | 1;
  /** The wallet output as the chain holds it now. */
  walletUtxo: UTxO;
  /** The datum the described change should leave behind. */
  expectedDatum: ReturnType<typeof walletDatumToData>;
  /** Script hashes the change takes out and puts in. */
  removed: string[];
  added: string[];
  /** The person about to sign, and a way to look up any input the transaction spends. */
  me: string;
  resolveInput(ref: { txHash: string; outputIndex: number }): Promise<UTxO | undefined>;
};

/** Problems with signing a rules change, in plain words; empty when it does only what it says. */
export async function rulesChangeProblems(c: RulesCheck): Promise<string[]> {
  const out: string[] = [];
  let tx: CheckedTx;
  try {
    tx = readAdminTx(c.tx);
  } catch {
    return ["This is not a transaction that can be read."];
  }
  const wallet = c.walletUtxo;
  if (!tx.inputs.some((i) => i.txHash === wallet.input.txHash && i.outputIndex === wallet.input.outputIndex)) {
    out.push("The desk has moved since this change was prepared (a payment or deposit was made). Prepare it again.");
  }
  // The administrator's withdrawal authorises every contract in the transaction
  // that answers to it, so the desk's wallet must be the only one spent: a second
  // could change the approvers or take the stored scripts' deposit.
  await inputProblems(out, tx, c, [wallet.input]);
  const toDesk = tx.outputs.filter((o) => o.address === wallet.output.address);
  if (toDesk.length !== 1) out.push("It does not put the desk back exactly once.");
  else {
    const held = new Map(wallet.output.amount.map((a) => [a.unit, BigInt(a.quantity)]));
    const kept = new Map<string, bigint>([["lovelace", toDesk[0].lovelace], ...Object.entries(toDesk[0].assets)]);
    if (held.size !== kept.size || [...held].some(([u, q]) => kept.get(u) !== q)) out.push("It changes the money the desk holds.");
    if (!toDesk[0].datum || !sameData(toDesk[0].datum, c.expectedDatum)) out.push("The rules it leaves behind are not the ones described.");
  }
  if (tx.mints) out.push("It creates or destroys tokens, which a rule change never does.");
  if (tx.governance) out.push("It contains a vote or a donation.");
  const reward = adminRewardAddress(c.admin, c.networkId);
  if (tx.withdrawals.length !== 1 || tx.withdrawals[0].rewardAddress !== reward || tx.withdrawals[0].amount !== 0n) {
    out.push("It withdraws from somewhere other than the desk's administrator script.");
  }
  const want = [...c.removed.map((h) => `unregister:${h}`), ...c.added.map((h) => `register:${h}`)].sort();
  const got = tx.certificates.map((x) => `${x.kind}:${x.hash}`).sort();
  if (JSON.stringify(want) !== JSON.stringify(got)) out.push("It adds or removes different rules from the ones described.");
  if (tx.requiredSigners.some((k) => !c.admin.keyHashes.includes(k))) out.push("It asks for a signature from someone who is not an administrator.");
  if (!tx.requiredSigners.includes(c.me)) out.push("It does not ask for your signature.");
  return out;
}

export type RecoveryCheck = Signing & {
  tx: string;
  admin: SharedAdmin;
  /** The outputs that hold the desk's scripts. */
  storage: UTxO[];
};

/**
 * Checks taking back a desk's deposit. Also says where the money would go, for
 * the co-signer to recognise: the transaction cannot prove that is the right person.
 */
export async function recoveryProblems(c: RecoveryCheck): Promise<{ problems: string[]; recipient: string | null; lovelace: bigint }> {
  let tx: CheckedTx;
  try {
    tx = readAdminTx(c.tx);
  } catch {
    return { problems: ["This is not a transaction that can be read."], recipient: null, lovelace: 0n };
  }
  const out: string[] = [];
  const storage = c.storage.map((u) => u.input);
  await inputProblems(out, tx, c, storage);
  if (!tx.inputs.some((i) => storage.some((s) => s.txHash === i.txHash && s.outputIndex === i.outputIndex))) out.push("It does not take back any of this desk's deposit.");
  if (tx.mints || tx.governance || tx.certificates.length > 0 || tx.withdrawals.length > 0) out.push("It does something besides returning the deposit.");
  const recipients = [...new Set(tx.outputs.map((o) => o.address))];
  if (recipients.length !== 1) out.push("It pays more than one address.");
  if (tx.requiredSigners.some((k) => !c.admin.keyHashes.includes(k))) out.push("It asks for a signature from someone who is not an administrator.");
  if (!tx.requiredSigners.includes(c.me)) out.push("It does not ask for your signature.");
  return { problems: out, recipient: recipients.length === 1 ? recipients[0] : null, lovelace: tx.outputs.reduce((n, o) => n + o.lovelace, 0n) };
}
