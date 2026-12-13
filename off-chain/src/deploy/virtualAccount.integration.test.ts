// Virtual accounts on a local devnet: a buyer makes a plain send to an order's
// address, anyone moves it into the desk, and nobody can move it anywhere else.
import { beforeAll, describe, expect, it } from "vitest";
import { mConStr0, output, type SlotConfig, spend } from "@meshsdk/core";

import { BlockfrostSource, listDeposits } from "../audit.js";
import { COLLECTION_FEE_BPS } from "../collectionFee.js";
import { buildSweepParts } from "../deposit.js";
import { accountFeeOf, virtualAccountAddress, virtualAccountScript } from "../virtualAccount.js";
import { buildWith, devnetSlotConfig, fundedAccount, makeProvider, REACHABLE, STORE_URL, waitForTx } from "../../test-support/devnet.js";
import { readDeskState } from "./build.js";
import { currentWalletUtxo } from "./chain.js";
import { type DeployState, runDeploy } from "./deploy.js";
import { loadDeployment } from "./record.js";

const UNIT = 1_000_000;

describe.skipIf(!REACHABLE)("virtual accounts on a devnet", () => {
  const provider = makeProvider();
  let slots: SlotConfig;
  beforeAll(async () => {
    slots = await devnetSlotConfig();
  });

  it("collects a plain send into the desk less the fee, and refuses to send it anywhere else", async () => {
    const [admin, a1, a2, requester, treasury, supplier, refHolder, buyer, stranger] = [
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider, [5]),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
      await fundedAccount(provider),
    ];
    const state: DeployState = {};
    const record = await runDeploy({
      network: "devnet",
      networkId: 0,
      provider,
      build: (payer, parts, utxos) => buildWith(provider, payer as typeof admin, parts, utxos),
      txServices: { fetcher: provider, submitter: provider },
      accounts: { admin, approvers: [a1, a2], requester, treasury, suppliers: [supplier], refHolder },
      threshold: 2,
      params: {
        tokenCapUnits: 500 * UNIT,
        tokenCapIntervalMs: Math.round(1_000_000 * slots.slotLength),
        adaCapLovelace: 50_000_000,
        maxFeeLovelace: 3_000_000,
        feeBps: 50,
        collectionBps: COLLECTION_FEE_BPS,
        applyDelayMs: 4_000,
        depositUnits: 500 * UNIT,
        depositLovelace: 100_000_000n,
      },
      state,
      save: () => {},
      log: () => {},
    });
    const { desk, refs } = loadDeployment(record);
    const unit = record.asset.unit;
    const wallet = () => currentWalletUtxo(provider, record);
    const unitsAt = async (address: string) =>
      (await provider.fetchAddressUTxOs(address)).flatMap((u) => u.output.amount).filter((a) => a.unit === unit).reduce((n, a) => n + BigInt(a.quantity), 0n);
    const held = async () => (await wallet()).output.amount.filter((a) => a.unit === unit).reduce((n, a) => n + BigInt(a.quantity), 0n);
    const submit = async (who: typeof admin, tx: string) => {
      const hash = await who.wallet.submitTx(await who.wallet.signTx(tx, true));
      await waitForTx(provider, hash);
      return hash;
    };
    const send = (to: string, amount: number) => output({ address: to, value: [{ unit: "lovelace", quantity: "1200000" }, { unit, quantity: String(amount) }] });

    const order = "ORDER-1";
    const script = virtualAccountScript(desk.config, order);
    const account = virtualAccountAddress(desk.config, order);
    expect(virtualAccountAddress(desk.config, "ORDER-2")).not.toBe(account);

    // The buyer only sends money: no contract, no datum, nothing of Mensa's.
    await submit(admin, await buildWith(provider, admin, [send(buyer.address, 300 * UNIT)]));
    await submit(buyer, await buildWith(provider, buyer, [send(account, 100 * UNIT)]));
    const accountUtxos = await provider.fetchAddressUTxOs(account);

    // Taking it for oneself is refused by the account.
    await expect(
      buildWith(provider, stranger, [spend.plutus({ utxo: accountUtxos[0], script, redeemer: { data: mConStr0([]) } }), send(stranger.address, 100 * UNIT)]),
    ).rejects.toThrow();

    const before = await held();
    const sweep = buildSweepParts({ desk, refs, walletUtxo: await wallet(), currentState: readDeskState(desk, await wallet()), script, accountUtxos, order });
    const hash = await submit(stranger, await buildWith(provider, stranger, sweep));
    const fee = accountFeeOf(BigInt(100 * UNIT));
    expect((await held()) - before).toBe(BigInt(100 * UNIT) - fee);
    expect(await unitsAt(treasury.address)).toBe(fee);
    expect(await unitsAt(account)).toBe(0n);

    // It reads as a payment of the whole amount for that order.
    const deposits = await listDeposits({ source: new BlockfrostSource(STORE_URL), walletAddress: record.wallet.address, assetUnit: unit, treasuryAddress: treasury.address, accountOf: (id) => virtualAccountAddress(desk.config, id) });
    expect(deposits.find((d) => d.txHash === hash)).toMatchObject({ requestId: order, amount: BigInt(100 * UNIT) });
  }, 600_000);
});
