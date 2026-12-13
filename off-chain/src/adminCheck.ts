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
  /** What it creates (positive) or destroys (negative). */
  minted: Record<string, bigint>;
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
    minted: Object.fromEntries([...(body.mint()?.entries() ?? [])].map(([unit, q]) => [String(unit), q])),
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

type ContractCheck = Signing & {
  tx: string;
  admin: SharedAdmin;
  networkId: 0 | 1;
  /** The contract outputs the transaction replaces, as the chain holds them now. */
  contracts: Replaced[];
  /** Certificates the change needs, as "register:hash" and "unregister:hash". */
  certificates: string[];
};

type Replaced = { utxo: UTxO; expectedDatum: Data; words: { moved: string; once: string; value: string; datum: string } };

/** What every administrator change to one contract must satisfy, whichever contract it is. */
async function contractProblems(c: ContractCheck): Promise<string[]> {
  const out: string[] = [];
  let tx: CheckedTx;
  try {
    tx = readAdminTx(c.tx);
  } catch {
    return ["This is not a transaction that can be read."];
  }
  // The administrator's withdrawal authorises every contract in the transaction
  // that answers to it, so only the ones being changed may be spent: another
  // could change something else or take the stored scripts' deposit.
  await inputProblems(out, tx, c, c.contracts.map((x) => x.utxo.input));
  for (const { utxo, expectedDatum, words } of c.contracts) {
    if (!tx.inputs.some((i) => i.txHash === utxo.input.txHash && i.outputIndex === utxo.input.outputIndex)) out.push(words.moved);
    const back = tx.outputs.filter((o) => o.address === utxo.output.address);
    if (back.length !== 1) out.push(words.once);
    else {
      const held = new Map(utxo.output.amount.map((a) => [a.unit, BigInt(a.quantity)]));
      const kept = new Map<string, bigint>([["lovelace", back[0].lovelace], ...Object.entries(back[0].assets)]);
      if (held.size !== kept.size || [...held].some(([u, q]) => kept.get(u) !== q)) out.push(words.value);
      if (!back[0].datum || !sameData(back[0].datum, expectedDatum)) out.push(words.datum);
    }
  }
  if (tx.mints) out.push("It creates or destroys tokens, which a change like this never does.");
  if (tx.governance) out.push("It contains a vote or a donation.");
  const reward = adminRewardAddress(c.admin, c.networkId);
  if (tx.withdrawals.length !== 1 || tx.withdrawals[0].rewardAddress !== reward || tx.withdrawals[0].amount !== 0n) {
    out.push("It withdraws from somewhere other than the desk's administrator script.");
  }
  const got = tx.certificates.map((x) => `${x.kind}:${x.hash}`).sort();
  if (JSON.stringify([...c.certificates].sort()) !== JSON.stringify(got)) out.push("It adds or removes different rules from the ones described.");
  if (tx.requiredSigners.some((k) => !c.admin.keyHashes.includes(k))) out.push("It asks for a signature from someone who is not an administrator.");
  if (!tx.requiredSigners.includes(c.me)) out.push("It does not ask for your signature.");
  return out;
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

const walletWords = {
  moved: "The desk has moved since this change was prepared (a payment or deposit was made). Prepare it again.",
  once: "It does not put the desk back exactly once.",
  value: "It changes the money the desk holds.",
  datum: "The rules it leaves behind are not the ones described.",
};
const certificatesFor = (removed: string[], added: string[]) => [...removed.map((h) => `unregister:${h}`), ...added.map((h) => `register:${h}`)];

/** Problems with signing a rules change, in plain words; empty when it does only what it says. */
export function rulesChangeProblems(c: RulesCheck): Promise<string[]> {
  return contractProblems({
    ...c,
    contracts: [{ utxo: c.walletUtxo, expectedDatum: c.expectedDatum, words: walletWords }],
    certificates: certificatesFor(c.removed, c.added),
  });
}

export type TeamCheck = Signing & {
  tx: string;
  admin: SharedAdmin;
  networkId: 0 | 1;
  settingsUtxo: UTxO;
  expectedDatum: Data;
  /** When the same transaction also changes who may take change from the desk. */
  wallet?: Pick<RulesCheck, "walletUtxo" | "expectedDatum" | "removed" | "added">;
};

/** Problems with signing a change of who approves payments. */
export function teamProblemsIn(c: TeamCheck): Promise<string[]> {
  const settings: Replaced = {
    utxo: c.settingsUtxo,
    expectedDatum: c.expectedDatum,
    words: {
      moved: "The team has been changed since this was prepared. Prepare it again.",
      once: "It does not put the desk's settings back exactly once.",
      value: "It moves money held with the desk's settings.",
      datum: "The team it leaves behind is not the one described.",
    },
  };
  return contractProblems({
    ...c,
    contracts: c.wallet ? [settings, { utxo: c.wallet.walletUtxo, expectedDatum: c.wallet.expectedDatum, words: walletWords }] : [settings],
    certificates: c.wallet ? certificatesFor(c.wallet.removed, c.wallet.added) : [],
  });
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

export type CloseCheck = Signing & {
  tx: string;
  admin: SharedAdmin;
  networkId: 0 | 1;
  /** The wallet output as the chain holds it now. */
  walletUtxo: UTxO;
  /** The wallet's NFT, which closing destroys. */
  nft: string;
  /** Script hashes the wallet lists, all of which closing unregisters. */
  rules: string[];
};

/**
 * Checks closing a desk and taking its money out. Also says where the money would
 * go, for the co-signer to recognise: the transaction cannot prove that is the
 * right person.
 */
export async function closeProblems(c: CloseCheck): Promise<{ problems: string[]; recipient: string | null; lovelace: bigint; assets: Record<string, bigint> }> {
  let tx: CheckedTx;
  try {
    tx = readAdminTx(c.tx);
  } catch {
    return { problems: ["This is not a transaction that can be read."], recipient: null, lovelace: 0n, assets: {} };
  }
  const out: string[] = [];
  const wallet = c.walletUtxo.input;
  await inputProblems(out, tx, c, [wallet]);
  if (!tx.inputs.some((i) => i.txHash === wallet.txHash && i.outputIndex === wallet.outputIndex)) {
    out.push("The desk has moved since this was prepared (a payment or deposit was made). Prepare it again.");
  }
  if (Object.keys(tx.minted).length !== 1 || tx.minted[c.nft] !== -1n) out.push("It creates or destroys tokens other than the desk's own marker.");
  if (tx.governance) out.push("It contains a vote or a donation.");
  const reward = adminRewardAddress(c.admin, c.networkId);
  if (tx.withdrawals.length !== 1 || tx.withdrawals[0].rewardAddress !== reward || tx.withdrawals[0].amount !== 0n) {
    out.push("It withdraws from somewhere other than the desk's administrator script.");
  }
  const want = c.rules.map((h) => `unregister:${h}`).sort();
  if (JSON.stringify(want) !== JSON.stringify(tx.certificates.map((x) => `${x.kind}:${x.hash}`).sort())) {
    out.push("It adds or removes different rules from the desk's own.");
  }
  const recipients = [...new Set(tx.outputs.map((o) => o.address))];
  if (recipients.length !== 1) out.push("It pays more than one address.");
  else if (isScript(recipients[0])) out.push("It sends the money to a contract.");
  if (tx.requiredSigners.some((k) => !c.admin.keyHashes.includes(k))) out.push("It asks for a signature from someone who is not an administrator.");
  if (!tx.requiredSigners.includes(c.me)) out.push("It does not ask for your signature.");
  const assets: Record<string, bigint> = {};
  for (const o of tx.outputs) for (const [u, q] of Object.entries(o.assets)) assets[u] = (assets[u] ?? 0n) + q;
  return { problems: out, recipient: recipients.length === 1 ? recipients[0] : null, lovelace: tx.outputs.reduce((n, o) => n + o.lovelace, 0n), assets };
}
