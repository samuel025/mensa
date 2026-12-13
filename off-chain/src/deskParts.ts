import {
  authorizationParts,
  walletBurnRedeemer,
  walletCloseRedeemer,
  smartWalletScriptAddress,
  walletDatumToData,
  walletDepositRedeemer,
  walletMintRedeemer,
  walletSpendRedeemer,
  type Credential,
  type WalletDatum,
} from "@contracts-library/meshjs";
import {
  type Asset,
  certificate,
  guard,
  mConStr0,
  mint,
  output,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  resolveScriptHash,
  spend,
  type UTxO,
  validity,
  withdrawal,
} from "@meshsdk/core";

// Transaction parts that carry every script by reference instead of attaching
// it. The wallet script (5.9 KB) plus a desk's five delegated scripts (11.7 KB)
// do not fit the 16 KB transaction limit when attached, so each script is
// deployed once to a reference output and the transactions point at it.
//
// The shapes follow `walletMintParts`, `walletDepositParts` and
// `walletSpendParts` from contracts-library (Apache-2.0); what changes is how
// the scripts are supplied, and that the wallet output's ADA is a parameter
// (the library fixes it at 1.5 ADA, too little for a desk's datum).

/** A script held in a reference output. */
export type RefScript = {
  reference: { txHash: string; outputIndex: number };
  scriptHash: string;
  version: "V3";
};

export function refScriptOf(utxo: UTxO, script: PlutusScript): RefScript {
  return {
    reference: {
      txHash: utxo.input.txHash,
      outputIndex: utxo.input.outputIndex,
    },
    scriptHash: resolveScriptHash(script.code, script.version),
    version: "V3",
  };
}

/** Deploy `scripts` as reference outputs at `address`, one output each. */
export function deployReferenceParts(
  scripts: PlutusScript[],
  address: string,
): PartEntry[] {
  return scripts.map((script) => output({ address, value: {}, scriptRef: script }));
}

/** The reference scripts a desk's transactions use. */
export type DeskRefs = {
  wallet: RefScript;
  /** In the same order as `Desk.all`. */
  desk: RefScript[];
};

const stake = (r: RefScript) => ({ type: "SCRIPT" as const, value: r.scriptHash });

export type DeskMintParams = {
  wallet: PlutusScript;
  walletTokenName: string;
  seedUtxo: UTxO;
  datum: WalletDatum;
  admin: Credential;
  /** `{ manual: true }` when the administrator is a script and the caller adds its parts. */
  authorizer?: { manual: true };
  refs: DeskRefs;
  /** ADA (lovelace) the new wallet output holds. */
  walletLovelace: bigint;
  networkId?: 0 | 1;
};

export function deskMintParts(p: DeskMintParams): PartEntry[] {
  const policyId = resolveScriptHash(p.wallet.code, p.wallet.version);
  const known = new Set(p.refs.desk.map((r) => r.scriptHash));
  for (const { scriptHash } of [...p.datum.spenders, ...p.datum.depositors]) {
    if (!known.has(scriptHash)) {
      throw new Error(`No reference script for ${scriptHash}`);
    }
  }
  return [
    authorizationParts(p.admin, p.authorizer),
    p.refs.desk.map((r) =>
      certificate.stakeRegistration({
        stake: stake(r),
        witness: { plutus: r, redeemer: { data: mConStr0([]) } },
      }),
    ),
    mint.plutus({
      script: p.refs.wallet,
      redeemer: { data: (tx) => walletMintRedeemer(tx.output("wallet")) },
      assets: { [p.walletTokenName]: 1n },
    }),
    spend.pubKey({ utxo: p.seedUtxo }),
    output({
      label: "wallet",
      address: smartWalletScriptAddress(p.wallet, p.networkId ?? 0),
      value: {
        lovelace: p.walletLovelace,
        [policyId + p.walletTokenName]: 1n,
      },
      datum: { type: "inline", data: walletDatumToData(p.datum) },
    }),
  ];
}

function addAssets(base: Asset[], extra: Asset[]): Asset[] {
  const out = base.map((a) => ({ ...a }));
  for (const a of extra) {
    const hit = out.find((x) => x.unit === a.unit);
    if (hit) hit.quantity = (BigInt(hit.quantity) + BigInt(a.quantity)).toString();
    else out.push({ ...a });
  }
  return out;
}

export type DeskDepositParams = {
  walletUtxo: UTxO;
  datum: WalletDatum;
  deposit: Asset[];
  refs: DeskRefs;
  /** Key hashes the deposit must be signed by. */
  signers?: string[];
};

/** The reference scripts for the rules listed in one of the datum's maps. */
function listedRefs(refs: DeskRefs, listed: WalletDatum["spenders"]): RefScript[] {
  const hashes = new Set(listed.map((s) => s.scriptHash));
  return refs.desk.filter((r) => hashes.has(r.scriptHash));
}

export function deskDepositParts(p: DeskDepositParams): PartEntry[] {
  return [
    (p.signers ?? []).map((keyHash) => guard.pubKey({ keyHash })),
    listedRefs(p.refs, p.datum.depositors).map((r) =>
      withdrawal.plutus({ script: r, redeemer: { data: mConStr0([]) }, amount: 0n }),
    ),
    spend.plutus({
      utxo: p.walletUtxo,
      script: p.refs.wallet,
      redeemer: {
        data: (tx) => walletDepositRedeemer(tx.output("wallet")),
      },
    }),
    output({
      label: "wallet",
      address: p.walletUtxo.output.address,
      value: addAssets(p.walletUtxo.output.amount, p.deposit),
      datum: { type: "inline", data: walletDatumToData(p.datum) },
    }),
  ];
}

export type DeskSpendParams = {
  walletUtxo: UTxO;
  settingsUtxo: UTxO;
  /** Continuation datum with the advanced period states. */
  datum: WalletDatum;
  payouts: { address: string; amount: Asset[] }[];
  changeAmount: Asset[];
  signers: string[];
  refs: DeskRefs;
  validFrom: number;
  validUntil: number;
};

export function deskSpendParts(p: DeskSpendParams): PartEntry[] {
  return [
    p.signers.map((keyHash) => guard.pubKey({ keyHash })),
    listedRefs(p.refs, p.datum.spenders).map((r) =>
      withdrawal.plutus({
        script: r,
        redeemer: { data: mConStr0([]) },
        amount: 0n,
      }),
    ),
    validity({ from: p.validFrom, until: p.validUntil }),
    spend.plutus({
      utxo: p.walletUtxo,
      script: p.refs.wallet,
      redeemer: { data: walletSpendRedeemer() },
    }),
    referenceInput({ utxo: p.settingsUtxo }),
    p.payouts.map((o) => output({ address: o.address, value: o.amount })),
    output({
      label: "wallet",
      address: p.walletUtxo.output.address,
      value: p.changeAmount,
      datum: { type: "inline", data: walletDatumToData(p.datum) },
    }),
  ];
}

export type DeskCloseParams = {
  walletUtxo: UTxO;
  walletTokenName: string;
  admin: Credential;
  authorizer?: { manual: true };
  wallet: RefScript;
  /** Every script the wallet's datum lists; each one is unregistered. */
  rules: RefScript[];
};

/**
 * The administrator ends the wallet: its NFT is burned, every rule script is
 * unregistered, and what it held is left for the transaction's change output.
 * The shape follows `walletCloseParts` from contracts-library (Apache-2.0).
 */
export function deskCloseParts(p: DeskCloseParams): PartEntry[] {
  return [
    authorizationParts(p.admin, p.authorizer),
    p.rules.map((r) =>
      certificate.stakeDeregistration({
        stake: stake(r),
        witness: { plutus: r, redeemer: { data: mConStr0([]) } },
      }),
    ),
    spend.plutus({ utxo: p.walletUtxo, script: p.wallet, redeemer: { data: walletCloseRedeemer() } }),
    mint.plutus({ script: p.wallet, redeemer: { data: walletBurnRedeemer() }, assets: { [p.walletTokenName]: -1n } }),
  ];
}
