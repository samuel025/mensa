// Devnet end-to-end test of the Smart Wallet with the new
// `asset_spending_period_limit` script. Setup (Settings launch, wallet mint,
// deposit) follows the library's own e2e suite; the cap and its rejections are
// this project's. Runs only when a Yaci devnet is reachable.
import {
  launchParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  type WalletConfig,
  type WalletDatum,
  type WalletParams,
  walletConfigToData,
  walletDepositParts,
  walletMintParts,
  walletSpendParts,
} from "@contracts-library/meshjs";
import {
  type Asset,
  resolveScriptHash,
  type SlotConfig,
  unixTimeToEnclosingSlot,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import {
  assetPeriodStateToData,
  assetSpendingPeriodLimitHash,
  assetSpendingPeriodLimitScript,
  INITIAL_ASSET_PERIOD_STATE,
  nextAssetPeriodState,
} from "./assetPeriodLimit.js";
import {
  buildWith,
  chainNowMs,
  devnetSlotConfig,
  fundedAccount,
  makeProvider,
  NETWORK_ID,
  REACHABLE,
  scriptOutputOf,
  signAndSubmit,
  waitForTx,
} from "../test-support/devnet.js";
import { ALWAYS_TRUE, mintTestToken } from "../test-support/fixtures.js";

const WALLET_TOKEN_NAME = "57414c4c4554"; // hex "WALLET"
const ADA = 1_000_000n;

// A mock stablecoin of the same shape as USDCx: a native asset under a policy.
const TOKEN_NAME = "5553444378"; // hex "USDCx"
const TOKEN_POLICY = resolveScriptHash(ALWAYS_TRUE.cbor, "V3");
const TOKEN_UNIT = TOKEN_POLICY + TOKEN_NAME;
const UNIT = 1_000_000; // 6 decimals: 1 USDCx = 1_000_000 units

function minus(amount: Asset[], sub: Asset[]): Asset[] {
  return amount
    .map((a) => {
      const s = sub.find((x) => x.unit === a.unit);
      return {
        unit: a.unit,
        quantity: (BigInt(a.quantity) - BigInt(s?.quantity ?? "0")).toString(),
      };
    })
    .filter((a) => BigInt(a.quantity) > 0n);
}

describe.skipIf(!REACHABLE)("asset_spending_period_limit on a devnet", () => {
  const provider = makeProvider();
  let slotConfig: SlotConfig;

  beforeAll(async () => {
    slotConfig = await devnetSlotConfig();
  });

  it("allows spends up to the cap and rejects spends over it", async () => {
    const admin = await fundedAccount(provider);
    const member = await fundedAccount(provider);

    // Settings instance whose `current` is the wallet's M-of-N config.
    const settingsSeed = (await admin.wallet.getUtxos())[0];
    const settingsParams: SettingsParams = {
      seedUtxo: settingsSeed.input,
      proposeAuth: { kind: "key", hash: admin.keyHash },
      applyAuth: { kind: "key", hash: admin.keyHash },
      applyDelay: 4_000,
      settingsTokenName: SETTINGS_TOKEN_NAME,
    };
    const settings = settingsScript(settingsParams);
    const settingsAddr = settingsScriptAddress(settings, NETWORK_ID);
    const walletConfig: WalletConfig = {
      members: [member.keyHash],
      threshold: 1,
    };
    const settingsDatum: SettingsDatum = {
      current: walletConfigToData(walletConfig),
      next: null,
      nextApply: null,
    };
    const settingsHash = await signAndSubmit(
      admin,
      await buildWith(
        provider,
        admin,
        launchParts({
          script: settings,
          seedUtxo: settingsSeed,
          datum: settingsDatum,
          applyAuth: { kind: "key", hash: admin.keyHash },
        }),
      ),
    );
    await waitForTx(provider, settingsHash);
    const settingsUtxo = await scriptOutputOf(
      provider,
      settingsHash,
      settingsAddr,
    );

    // The wallet.
    const walletSeed = (await admin.wallet.getUtxos())[0];
    const walletParams: WalletParams = {
      seedUtxo: walletSeed.input,
      settingsPolicy: resolveScriptHash(settings.code, settings.version),
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: WALLET_TOKEN_NAME,
      admin: { kind: "key", hash: admin.keyHash },
    };
    const wallet = smartWalletScript(walletParams);
    const walletAddr = smartWalletScriptAddress(wallet, NETWORK_ID);
    const walletHash = resolveScriptHash(wallet.code, wallet.version);

    // The cap: 100 USDCx per period. The interval is a long fixed grid so the
    // test never straddles a period boundary.
    const interval = Math.round(1_000_000 * slotConfig.slotLength);
    const maxSpend = 100 * UNIT;
    const cap = assetSpendingPeriodLimitScript({
      walletHash,
      walletTokenName: WALLET_TOKEN_NAME,
      assetPolicy: TOKEN_POLICY,
      assetName: TOKEN_NAME,
      interval,
      maxSpend,
    });
    const capHash = assetSpendingPeriodLimitHash(cap);
    const datumWith = (s: { period: number; accSpend: number }): WalletDatum => ({
      spenders: [{ scriptHash: capHash, data: assetPeriodStateToData(s) }],
      depositors: [],
    });

    // Mint the wallet with the cap registered and the initial state.
    const initial = datumWith(INITIAL_ASSET_PERIOD_STATE);
    const mintHash = await signAndSubmit(
      admin,
      await buildWith(
        provider,
        admin,
        walletMintParts({
          script: wallet,
          walletTokenName: WALLET_TOKEN_NAME,
          seedUtxo: walletSeed,
          datum: initial,
          admin: { kind: "key", hash: admin.keyHash },
          registerScripts: [cap],
        }),
      ),
    );
    await waitForTx(provider, mintHash);
    const minted = await scriptOutputOf(provider, mintHash, walletAddr);

    // Fund the wallet with 500 mock USDCx and some ADA.
    await mintTestToken(provider, admin, BigInt(500 * UNIT), TOKEN_POLICY, TOKEN_NAME);
    const depositHash = await signAndSubmit(
      admin,
      await buildWith(
        provider,
        admin,
        walletDepositParts({
          script: wallet,
          walletUtxo: minted,
          datum: initial,
          deposit: [
            { unit: TOKEN_UNIT, quantity: String(500 * UNIT) },
            { unit: "lovelace", quantity: (10n * ADA).toString() },
          ],
        }),
      ),
    );
    await waitForTx(provider, depositHash);
    const funded = await scriptOutputOf(provider, depositHash, walletAddr);

    const startMs = (slot: number) =>
      slotConfig.zeroTime + (slot - slotConfig.zeroSlot) * slotConfig.slotLength;

    /** Build a spend of `amount` USDCx units at the current chain time. */
    async function spend(
      utxo: typeof funded,
      current: { period: number; accSpend: number },
      amount: number,
      recordedNext?: { period: number; accSpend: number },
    ) {
      const nowMs = await chainNowMs();
      const slot = unixTimeToEnclosingSlot(nowMs, slotConfig);
      const from = startMs(slot);
      const next = recordedNext ?? nextAssetPeriodState(current, from, interval, amount);
      const payout: Asset[] = [
        { unit: TOKEN_UNIT, quantity: String(amount) },
        { unit: "lovelace", quantity: (2n * ADA).toString() },
      ];
      return buildWith(
        provider,
        member,
        walletSpendParts({
          script: wallet,
          walletUtxo: utxo,
          settingsUtxo,
          datum: datumWith(next),
          payoutAddress: member.address,
          payoutAmount: payout,
          changeAmount: minus(utxo.output.amount, payout),
          signers: [member.keyHash],
          spenderScripts: [cap],
          validFrom: from,
          validUntil: startMs(slot + 100),
        }),
      ).then((tx) => ({ tx, next }));
    }

    // 1. 60 USDCx is within the 100 cap: accepted on chain.
    const first = await spend(funded, INITIAL_ASSET_PERIOD_STATE, 60 * UNIT);
    const firstHash = await signAndSubmit(member, first.tx);
    await waitForTx(provider, firstHash);
    const afterFirst = await scriptOutputOf(provider, firstHash, walletAddr);
    expect(
      afterFirst.output.amount.find((a) => a.unit === TOKEN_UNIT)?.quantity,
    ).toBe(String(440 * UNIT));

    // 2. A further 41 would make 101 > 100 in the same period: rejected.
    await expect(spend(afterFirst, first.next, 41 * UNIT)).rejects.toThrow();

    // 3. Under-reporting the spend in the new state is rejected.
    await expect(
      spend(afterFirst, first.next, 41 * UNIT, {
        period: first.next.period,
        accSpend: first.next.accSpend + 10 * UNIT,
      }),
    ).rejects.toThrow();

    // 4. Spending exactly up to the cap (40 more) is accepted.
    const third = await spend(afterFirst, first.next, 40 * UNIT);
    const thirdHash = await signAndSubmit(member, third.tx);
    await waitForTx(provider, thirdHash);
    expect(third.next.accSpend).toBe(maxSpend);
  }, 240_000);
});
