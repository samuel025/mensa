import {
  launchParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  walletConfigToData,
} from "@contracts-library/meshjs";
import { coinsAfter, declined } from "./chained.js";
import {
  type Asset,
  certificate,
  ForgeScript,
  type IFetcher,
  type ISubmitter,
  MeshTxBuilder,
  type MeshWallet,
  type PartEntry,
  resolveScriptHash,
  type UTxO,
} from "@meshsdk/core";

import { type Admin, adminAuthorizer, adminCredential, adminKeyHashes, adminParts, adminRewardAddress, SETUP_SLOTS } from "../adminPolicy.js";
import { buildDesk, deskDatum, type DeskConfig, INITIAL_DESK_STATE } from "../desk.js";
import { deployReferenceParts, deskDepositParts, deskMintParts, type DeskRefs, refScriptOf } from "../deskParts.js";
import type { DeploymentRecord } from "./record.js";

// Deploys one payment desk end to end: the payment token (a mock unless one is
// given), the Settings output with the approver set, every script as a
// reference output, the Smart Wallet itself, and the first deposit. It does not
// know which network it is on: the caller passes the provider and the builder,
// so the same code runs on a local devnet as a rehearsal and on preprod.

/**
 * What a deploy needs from a key holder: its UTxOs, and a way to sign and send.
 * A `MeshWallet` fits, and so does a thin wrapper around a browser wallet.
 */
export type Signer = Pick<MeshWallet, "getUtxos" | "signTx" | "submitTx">;

export type Account = { wallet: Signer; address: string; keyHash: string };
/** A person the deploy only needs to name, never to sign for. */
export type Party = { address: string; keyHash: string };

export type DeployContext = {
  network: DeploymentRecord["network"];
  networkId: 0 | 1;
  provider: {
    fetchUTxOs(txHash: string): Promise<UTxO[]>;
    fetchAddressUTxOs(address: string): Promise<UTxO[]>;
  };
  /** Builds an unsigned transaction for `parts`, `payer` paying and taking change. */
  build(payer: Account, parts: PartEntry[], utxos?: UTxO[]): Promise<string>;
  /** Fetcher and submitter for the one plain mint transaction. */
  txServices: { fetcher: IFetcher; submitter: ISubmitter };
  accounts: {
    admin: Account;
    approvers: Party[];
    requester: Account;
    treasury: { address: string };
    suppliers: { address: string }[];
    refHolder: { address: string };
  };
  threshold: number;
  /**
   * Make the administrator shared: any `threshold` of these keys, one of them the
   * deploying admin's. Omit for a single administrator key.
   */
  sharedAdmin?: { keyHashes: string[]; threshold: number; setupSlots?: number };
  /** The chain's current slot; needed with `sharedAdmin`, to set the setup deadline. */
  currentSlot?: () => Promise<number>;
  /** An existing payment token; omit to mint a mock one of the same shape. */
  asset?: { policy: string; name: string };
  /** Further currencies for the same desk, each with its own cap; omit `asset` to mint a mock one under `mockName`. */
  moreCurrencies?: { asset?: { policy: string; name: string }; mockName?: string; capUnits: number; depositUnits: number }[];
  params: {
    tokenCapUnits: number;
    tokenCapIntervalMs: number;
    adaCapLovelace: number;
    maxFeeLovelace: number;
    feeBps: number;
    /** The Business plan's monthly charge; omit for a Starter desk. */
    monthly?: { fee: number; periodMs: number };
    /** The fee on money coming in, in basis points; omit for none. */
    collectionBps?: number;
    applyDelayMs: number;
    depositUnits: number;
    depositLovelace: bigint;
  };
  /**
   * For indexers that lag: after a transaction confirms, wait until the signer's coins
   * show its change, at most this long, so spent outputs are not offered again.
   */
  settleMs?: number;
  /** Persisted between runs so a failed deploy resumes instead of repeating steps. */
  state: DeployState;
  save(state: DeployState): void | Promise<void>;
  log(message: string): void;
};

export type DeployState = Partial<{
  token: { policy: string; name: string; tx?: string };
  moreTokens: { policy: string; name: string; tx?: string }[];
  /** A self-serve deploy first splits the funder's coins into two seeds; this is that transaction. */
  prepTx: string;
  settingsSeed: { txHash: string; outputIndex: number };
  settingsTx: string;
  walletSeed: { txHash: string; outputIndex: number };
  referenceTxs: string[];
  /** For a shared administrator: the setup deadline, and the registration of its script. */
  adminSetupEndsSlot: string;
  adminRegisterTx: string;
  mintTx: string;
  depositTx: string;
}>;

const WALLET_TOKEN_NAME = "57414c4c4554"; // hex "WALLET"
const TOKEN_NAME = "5553444378"; // hex "USDCx"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Who the desk's administrator will be. For a shared one this fixes the setup
 * deadline, once: it is saved, so a resumed deploy builds the same script.
 */
export async function adminIdentity(ctx: Pick<DeployContext, "accounts" | "sharedAdmin" | "currentSlot" | "state" | "save">): Promise<Admin> {
  const keyHash = ctx.accounts.admin.keyHash;
  const wanted = ctx.sharedAdmin;
  if (!wanted) return { keyHash };
  if (!ctx.state.adminSetupEndsSlot) {
    if (!ctx.currentSlot) throw new Error("a shared administrator needs the current slot");
    ctx.state.adminSetupEndsSlot = String((await ctx.currentSlot()) + (wanted.setupSlots ?? SETUP_SLOTS));
    await ctx.save(ctx.state);
  }
  return {
    keyHash,
    shared: { threshold: wanted.threshold, keyHashes: wanted.keyHashes, creator: keyHash, setupEndsSlot: ctx.state.adminSetupEndsSlot },
  };
}

export async function waitForTx(provider: DeployContext["provider"], txHash: string, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      // not indexed yet
    }
    await sleep(3_000);
  }
  throw new Error(`transaction ${txHash} is not on chain after ${timeoutMs / 1000}s`);
}

export async function submit(ctx: DeployContext, who: Account, tx: string): Promise<string> {
  const hash = await who.wallet.submitTx(await who.wallet.signTx(tx, true));
  await waitForTx(ctx.provider, hash);
  if (ctx.settleMs) await waitUntilSpendable(ctx.provider, who.address, hash, ctx.settleMs);
  return hash;
}

/** Returns as soon as `address` holds an output of `txHash` (then one short beat), or after `maxMs`. */
export async function waitUntilSpendable(provider: Pick<DeployContext["provider"], "fetchAddressUTxOs">, address: string, txHash: string, maxMs: number, pollMs = 1_500) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    try {
      if ((await provider.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash)) return sleep(Math.min(1_000, maxMs));
    } catch {
      // a failed read counts as not visible yet
    }
    await sleep(pollMs);
  }
}

/** Mint a mock stablecoin: a native-script policy only the admin can use. */
async function mintMockToken(ctx: DeployContext, units: number, name = TOKEN_NAME) {
  const { admin } = ctx.accounts;
  const forge = ForgeScript.withOneSignature(admin.address);
  const policy = resolveScriptHash(forge);
  const tx = await new MeshTxBuilder({
    fetcher: ctx.txServices.fetcher,
    submitter: ctx.txServices.submitter,
  })
    .mint(String(units), policy, name)
    .mintingScript(forge)
    .changeAddress(admin.address)
    .selectUtxosFrom(await admin.wallet.getUtxos())
    .complete();
  const hash = await submit(ctx, admin, tx);
  return { policy, name, tx: hash };
}

const ref = (u: UTxO) => ({ txHash: u.input.txHash, outputIndex: u.input.outputIndex });

type OutRef = { txHash: string; outputIndex: number };
/** `utxos` without the given outputs: the ones a transaction must not spend by accident. */
function except(utxos: UTxO[], ...keep: (OutRef | undefined)[]): UTxO[] {
  return utxos.filter((u) => !keep.some((k) => k && k.txHash === u.input.txHash && k.outputIndex === u.input.outputIndex));
}

export async function runDeploy(ctx: DeployContext): Promise<DeploymentRecord> {
  const { admin, approvers, requester, treasury, suppliers, refHolder } = ctx.accounts;
  const { params: p, state, log } = ctx;
  const save = async () => ctx.save(state);

  // 1. The payment token.
  if (!state.token) {
    if (ctx.asset) {
      state.token = { ...ctx.asset };
    } else {
      log("minting the mock USDCx token");
      state.token = await mintMockToken(ctx, p.depositUnits * 2);
    }
    await save();
  }
  const token = state.token;
  const unit = token.policy + token.name;

  const extras = ctx.moreCurrencies ?? [];
  state.moreTokens ??= [];
  while (state.moreTokens.length < extras.length) {
    const extra = extras[state.moreTokens.length];
    if (extra.asset) {
      state.moreTokens.push({ ...extra.asset });
    } else {
      if (!extra.mockName) throw new Error("a further currency needs an existing token or a name for a mock one");
      log(`minting the mock ${extra.mockName} token`);
      const hex = [...extra.mockName].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
      state.moreTokens.push(await mintMockToken(ctx, extra.depositUnits * 2, hex));
    }
    await save();
  }
  const moreTokens = state.moreTokens.slice(0, extras.length);

  // The administrator: one key, or a script several people satisfy.
  const identity = await adminIdentity(ctx);
  const authority = adminCredential(identity);
  const authorizer = adminAuthorizer(identity);
  const asSetup = adminParts(identity, { setup: true }, ctx.networkId);
  if (identity.shared && !state.adminRegisterTx) {
    log("registering the shared administrator");
    const tx = await ctx.build(
      admin,
      [certificate.legacyStakeRegistration({ stake: adminRewardAddress(identity.shared, ctx.networkId) })],
      except(await admin.wallet.getUtxos(), state.settingsSeed, state.walletSeed),
    );
    state.adminRegisterTx = await submit(ctx, admin, tx);
    await save();
  }

  // 2. Settings: the approver set and threshold.
  if (!state.settingsSeed) {
    state.settingsSeed = ref((await admin.wallet.getUtxos())[0]);
    await save();
  }
  const settings = settingsScript({
    seedUtxo: state.settingsSeed,
    proposeAuth: authority,
    applyAuth: authority,
    applyDelay: p.applyDelayMs,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const settingsAddress = settingsScriptAddress(settings, ctx.networkId);
  if (!state.settingsTx) {
    log("creating the Settings output");
    const seedUtxo = (await admin.wallet.getUtxos()).find(
      (u) => u.input.txHash === state.settingsSeed?.txHash && u.input.outputIndex === state.settingsSeed?.outputIndex,
    );
    if (!seedUtxo) throw new Error("the Settings seed UTxO is gone; delete the deploy state and start again");
    const datum: SettingsDatum = {
      current: walletConfigToData({ members: approvers.map((a) => a.keyHash), threshold: ctx.threshold }),
      next: null,
      nextApply: null,
    };
    const tx = await ctx.build(
      admin,
      [
        launchParts({
          script: settings,
          seedUtxo,
          datum,
          applyAuth: authority,
          authorizer,
          minUtxoLovelace: 3_000_000n,
        }),
        asSetup,
      ],
      except(await admin.wallet.getUtxos(), state.walletSeed),
    );
    state.settingsTx = await submit(ctx, admin, tx);
    await save();
  }
  const settingsUtxo = (await ctx.provider.fetchUTxOs(state.settingsTx)).find((u) => u.output.address === settingsAddress);
  if (!settingsUtxo) throw new Error("the Settings output was not found");

  // 3. The wallet and the desk's scripts.
  if (!state.walletSeed) {
    state.walletSeed = ref((await admin.wallet.getUtxos())[0]);
    await save();
  }
  const wallet = smartWalletScript({
    seedUtxo: state.walletSeed,
    settingsPolicy: resolveScriptHash(settings.code, settings.version),
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: WALLET_TOKEN_NAME,
    admin: authority,
  });
  const walletAddress = smartWalletScriptAddress(wallet, ctx.networkId);
  const walletHash = resolveScriptHash(wallet.code, wallet.version);

  const config: DeskConfig = {
    walletHash,
    walletTokenName: WALLET_TOKEN_NAME,
    suppliers: suppliers.map((s) => s.address),
    treasuryAddress: treasury.address,
    payerAddresses: approvers.map((a) => a.address),
    asset: { policy: token.policy, name: token.name },
    tokenCap: { interval: p.tokenCapIntervalMs, maxSpend: p.tokenCapUnits },
    ...(extras.length > 0
      ? { moreCurrencies: moreTokens.map((t, i) => ({ asset: { policy: t.policy, name: t.name }, tokenCap: { interval: p.tokenCapIntervalMs, maxSpend: extras[i].capUnits } })) }
      : {}),
    adaCap: { interval: p.tokenCapIntervalMs, maxSpend: p.adaCapLovelace },
    maxFee: p.maxFeeLovelace,
    feeBps: p.feeBps,
    ...(p.monthly ? { monthly: p.monthly } : {}),
    ...(p.collectionBps ? { collection: { feeBps: p.collectionBps, owners: adminKeyHashes(identity) } } : {}),
  };
  const desk = buildDesk(config);

  const toDeploy = [wallet, ...desk.all];
  const batches: typeof toDeploy[] = [];
  for (let i = 0; i < toDeploy.length; i += 3) batches.push(toDeploy.slice(i, i + 3));
  state.referenceTxs ??= [];
  // Publishing needs no script to run, so each batch is built from the change of the
  // one before and sent without waiting. All of them are waited for afterwards.
  // Anything sent before an interruption has to be there before building on it.
  const landed = async (i: number) => {
    try {
      await waitForTx(ctx.provider, (state.referenceTxs as string[])[i]);
    } catch (e) {
      (state.referenceTxs as string[]).length = i;
      await save();
      throw new Error(`A step did not reach the network; try again. ${e instanceof Error ? e.message : ""}`);
    }
  };
  for (let i = 0; i < state.referenceTxs.length; i++) await landed(i);
  let coins: UTxO[] | null = null;
  while (state.referenceTxs.length < batches.length) {
    const n = state.referenceTxs.length;
    log(`deploying reference scripts, batch ${n + 1} of ${batches.length}`);
    // The requester pays, so the admin's seed UTxOs are never spent by a deploy.
    // Neither seed may be spent here, even when the requester and the admin are one wallet.
    const publish = async (from: UTxO[]) => {
      const tx = await ctx.build(requester, deployReferenceParts(batches[n], refHolder.address), except(from, state.settingsSeed, state.walletSeed));
      const hash = await requester.wallet.submitTx(await requester.wallet.signTx(tx, true));
      return { hash, after: coinsAfter(from, tx, requester.address) };
    };
    let sent;
    try {
      sent = await publish(coins ?? (await requester.wallet.getUtxos()));
    } catch (e) {
      // Some wallets will not sign against money that is not on the network yet:
      // wait for it, then ask again.
      if (!coins || declined(e)) throw e;
      await landed(n - 1);
      if (ctx.settleMs) await waitUntilSpendable(ctx.provider, requester.address, state.referenceTxs[n - 1], ctx.settleMs);
      sent = await publish(await requester.wallet.getUtxos());
    }
    coins = sent.after;
    state.referenceTxs.push(sent.hash);
    await save();
  }
  for (let i = 0; i < state.referenceTxs.length; i++) await landed(i);
  if (coins && ctx.settleMs) await waitUntilSpendable(ctx.provider, requester.address, state.referenceTxs[state.referenceTxs.length - 1], ctx.settleMs);
  const refUtxos: UTxO[] = [];
  for (const h of state.referenceTxs) {
    const outs = (await ctx.provider.fetchUTxOs(h)).filter((u) => u.output.address === refHolder.address);
    outs.sort((a, b) => a.input.outputIndex - b.input.outputIndex);
    refUtxos.push(...outs);
  }
  if (refUtxos.length !== toDeploy.length) throw new Error(`expected ${toDeploy.length} reference outputs, found ${refUtxos.length}`);
  const refs: DeskRefs = {
    wallet: refScriptOf(refUtxos[0], wallet),
    desk: desk.all.map((s, i) => refScriptOf(refUtxos[i + 1], s)),
  };

  // 4. Mint the wallet and 5. fund it.
  const initialDatum = deskDatum(desk, INITIAL_DESK_STATE);
  if (!state.mintTx) {
    log("minting the wallet");
    const seedUtxo = (await admin.wallet.getUtxos()).find(
      (u) => u.input.txHash === state.walletSeed?.txHash && u.input.outputIndex === state.walletSeed?.outputIndex,
    );
    if (!seedUtxo) throw new Error("the wallet seed UTxO is gone; delete the deploy state and start again");
    const tx = await ctx.build(
      admin,
      [
        deskMintParts({
          wallet,
          walletTokenName: WALLET_TOKEN_NAME,
          seedUtxo,
          datum: initialDatum,
          admin: authority,
          authorizer,
          refs,
          walletLovelace: 3_000_000n,
          networkId: ctx.networkId,
        }),
        asSetup,
      ],
    );
    state.mintTx = await submit(ctx, admin, tx);
    await save();
  }
  const minted = (await ctx.provider.fetchUTxOs(state.mintTx)).find((u) => u.output.address === walletAddress);
  if (!minted) throw new Error("the minted wallet output was not found");

  if (!state.depositTx) {
    log("depositing into the wallet");
    const deposit: Asset[] = [
      ...(p.depositUnits > 0 ? [{ unit, quantity: String(p.depositUnits) }] : []),
      ...moreTokens.flatMap((t, i) => (extras[i].depositUnits > 0 ? [{ unit: t.policy + t.name, quantity: String(extras[i].depositUnits) }] : [])),
      { unit: "lovelace", quantity: p.depositLovelace.toString() },
    ];
    const tx = await ctx.build(admin, deskDepositParts({ refs, walletUtxo: minted, datum: initialDatum, deposit, signers: desk.depositors.length > 0 ? [admin.keyHash] : [] }));
    state.depositTx = await submit(ctx, admin, tx);
    await save();
  }

  return {
    network: ctx.network,
    networkId: ctx.networkId,
    createdAt: new Date().toISOString(),
    asset: { policy: token.policy, name: token.name, unit, mock: !ctx.asset, decimals: 6 },
    ...(extras.length > 0
      ? { moreAssets: moreTokens.map((t, i) => ({ policy: t.policy, name: t.name, unit: t.policy + t.name, mock: !extras[i].asset, decimals: 6 })) }
      : {}),
    roles: {
      admin: { address: admin.address, ...identity },
      approvers: approvers.map((a) => ({ address: a.address, keyHash: a.keyHash })),
      treasury: { address: treasury.address },
      suppliers: suppliers.map((s) => ({ address: s.address })),
      requester: { address: requester.address },
      refHolder: { address: refHolder.address },
    },
    settings: {
      seed: state.settingsSeed,
      policy: resolveScriptHash(settings.code, settings.version),
      tokenName: SETTINGS_TOKEN_NAME,
      address: settingsAddress,
      utxo: ref(settingsUtxo),
      threshold: ctx.threshold,
      applyDelayMs: p.applyDelayMs,
    },
    wallet: {
      seed: state.walletSeed,
      hash: walletHash,
      address: walletAddress,
      tokenName: WALLET_TOKEN_NAME,
      initialUtxo: ref(minted),
    },
    desk: { config, hashes: desk.hashes },
    references: refs,
    transactions: {
      token: state.token.tx,
      settings: state.settingsTx,
      references: state.referenceTxs,
      mint: state.mintTx,
      deposit: state.depositTx,
    },
  };
}
