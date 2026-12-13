// A desk whose administrator is shared, on a devnet: the creator sets it up alone,
// and after the deadline no one person can change it, the creator included.
import { walletUpdatePermissionsParts } from "@contracts-library/meshjs";
import { guard, type SlotConfig, spend, unixTimeToEnclosingSlot, withdrawal } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { buildWith, chainNowMs, devnetSlotConfig, fundedAccount, makeProvider, REACHABLE, waitForTx } from "../../test-support/devnet.js";
import { adminCredential, adminRewardAddress, sharedAdminScript } from "../adminPolicy.js";
import { deskDatum, INITIAL_DESK_STATE } from "../desk.js";
import { currentWalletUtxo } from "./chain.js";
import type { DeployState } from "./deploy.js";
import { loadDeployment, type DeploymentRecord } from "./record.js";
import { buildRecoverStorage, checkRecoveryProposal, storageOutputs } from "./recover.js";
import { deployDesk, type NewDeskForm, storageAddress } from "./selfServe.js";
import { rulesChangeParts } from "../supplierChange.js";
import { buildCloseDesk, checkCloseProposal, deskHoldings } from "./close.js";
import { applyDeskVersion, buildRulesChange, buildRulesReferences, checkRulesProposal, findReferenceOutputs, previewChange, versionAfter } from "./versions.js";

const UNIT = 1_000_000;
const SETUP_SLOTS = 150;

describe.skipIf(!REACHABLE)("a shared administrator on a devnet", () => {
  const provider = makeProvider();
  let slots: SlotConfig;
  beforeAll(async () => {
    slots = await devnetSlotConfig();
  });
  const currentSlot = async () => unixTimeToEnclosingSlot(await chainNowMs(), slots);

  it("is set up by its creator, then changes only with two of three", async () => {
    const owner = await fundedAccount(provider, [400]);
    const [second, third, approver, treasury, supplier, extra] = [
      await fundedAccount(provider, [50, 10]),
      await fundedAccount(provider, [50, 10]),
      await fundedAccount(provider, [5]),
      await fundedAccount(provider, [5]),
      await fundedAccount(provider, [5]),
      await fundedAccount(provider, [5]),
    ];
    const form: NewDeskForm = {
      approvers: [owner, approver].map((a) => ({ address: a.address, keyHash: a.keyHash })),
      threshold: 2,
      suppliers: [supplier.address],
      treasuryAddress: treasury.address,
      asset: { policy: "ab".repeat(28), name: "5553444378" },
      tokenCapUnits: 500 * UNIT,
      adaCapLovelace: 50_000_000,
      maxFeeLovelace: 3_000_000,
      feeBps: 50,
      depositUnits: 0,
      sharedAdmin: { others: [second, third].map((a) => ({ address: a.address, keyHash: a.keyHash })), threshold: 2, setupSlots: SETUP_SLOTS },
    };
    const state: DeployState = {};
    const record = await deployDesk({
      network: "devnet",
      networkId: 0,
      provider,
      build: (payer, parts, utxos) => buildWith(provider, payer, parts, utxos),
      txServices: { fetcher: provider, submitter: provider },
      currentSlot,
      state,
      save: () => {},
      log: () => {},
      owner,
      form,
    });
    const admin = record.roles.admin;
    expect(admin.shared).toMatchObject({ threshold: 2, creator: owner.keyHash, keyHashes: [owner.keyHash, second.keyHash, third.keyHash] });
    expect(adminCredential(admin).kind).toBe("script");
    expect(record.roles.refHolder.address).toBe(storageAddress(0, admin));
    const loaded = loadDeployment(JSON.parse(JSON.stringify(record)) as DeploymentRecord);
    expect(loaded.walletAddress).toBe(record.wallet.address);
    expect(loaded.desk.hashes).toEqual(record.desk.hashes);

    // Past the deadline the creator's own branch is gone.
    while ((await currentSlot()) <= Number(admin.shared!.setupEndsSlot) + 2) await new Promise((r) => setTimeout(r, 2_000));

    const change = { suppliers: [supplier.address, extra.address] };
    const payer = async () => ({ address: second.address, utxos: await second.wallet.getUtxos() });
    const build = (parts: Parameters<typeof buildWith>[2]) => buildWith(provider, second, parts);

    await expect(buildRulesChange({ record, provider, build, admin: await payer(), signing: { signers: [second.keyHash] }, ...change })).rejects.toThrow(/2 administrators/);

    // Bypass the app's own check: build the change by hand for one signer and
    // send it. The chain itself has to refuse it.
    const walletUtxo = await currentWalletUtxo(provider, record);
    for (const alone of [owner, third]) {
      const attempt = async () => {
        const tx = await buildWith(provider, alone, [
          walletUpdatePermissionsParts({
            script: loaded.wallet,
            walletUtxo,
            newDatum: deskDatum(loaded.desk, INITIAL_DESK_STATE),
            admin: adminCredential(admin),
            authorizer: { manual: true },
          }),
          withdrawal.native({ rewardAddress: adminRewardAddress(admin.shared!, 0), script: sharedAdminScript(admin.shared!), amount: 0n }),
          guard.pubKey({ keyHash: alone.keyHash }),
        ]);
        await alone.wallet.submitTx(await alone.wallet.signTx(tx, true));
      };
      // Refused because the administrator script is not satisfied, not for some other fault.
      await expect(attempt()).rejects.toThrow(/ScriptWitnessNotValidating/);
    }

    // Two of them together can.
    const planned = await buildRulesChange({ record, provider, build, admin: await payer(), signing: { signers: [second.keyHash, third.keyHash] }, ...change });
    // The co-signer's own check: the honest transaction passes, and it does not
    // pass as a description of some other change, or for someone it does not ask.
    const check = (described: typeof change, me: string, tx = planned.tx) => checkRulesProposal({ record, provider, change: described, tx, me });
    expect(await check(change, third.keyHash)).toEqual([]);
    expect(await check({ suppliers: [extra.address] }, third.keyHash)).toEqual(
      expect.arrayContaining(["The rules it leaves behind are not the ones described.", "It adds or removes different rules from the ones described."]),
    );
    expect(await check(change, approver.keyHash)).toContain("It does not ask for your signature.");
    // A proposer who also spends the stored deposit under the same authority is caught.
    const stored = (await storageOutputs(record, provider))[0];
    const smuggled = await buildWith(provider, second, [
      rulesChangeParts({
        wallet: loaded.wallet,
        oldDesk: loaded.desk,
        newDesk: previewChange(record, change).newDesk,
        walletUtxo,
        currentState: INITIAL_DESK_STATE,
        admin,
        signing: { signers: [second.keyHash, third.keyHash] },
      }),
      spend.native({ utxo: stored, script: sharedAdminScript(admin.shared!) }),
    ]);
    expect(await check(change, third.keyHash, smuggled)).toContain("It also spends from another contract.");
    const signed = await third.wallet.signTx(await second.wallet.signTx(planned.tx, true), true);
    await waitForTx(provider, await second.wallet.submitTx(signed));
    const after = await currentWalletUtxo(provider, record);
    expect(after.input.txHash).not.toBe(walletUtxo.input.txHash);

    // Publish the new supplier rule, so the desk as it now stands can be used.
    const published = await buildRulesReferences({ record, build, admin: await payer(), ...change });
    const refsTx = await second.wallet.submitTx(await second.wallet.signTx(published.tx));
    await waitForTx(provider, refsTx);
    const live = applyDeskVersion(record, versionAfter(record, change, published.changed, await findReferenceOutputs(provider, refsTx, record, published.changed.length)));

    // Taking the money out takes two as well.
    const holding = (await deskHoldings(record, provider)).lovelace;
    await expect(buildCloseDesk({ record: live, provider, build, admin: await payer(), signing: { signers: [second.keyHash] } })).rejects.toThrow(/2 administrators/);
    const closing = await buildCloseDesk({ record: live, provider, build, admin: await payer(), signing: { signers: [second.keyHash, third.keyHash] } });
    const seen = await checkCloseProposal({ record: live, provider, tx: closing.tx, me: third.keyHash });
    expect(seen.problems).toEqual([]);
    expect(seen.recipient).toBe(second.address);
    expect((await checkCloseProposal({ record: live, provider, tx: planned.tx, me: third.keyHash })).problems.length).toBeGreaterThan(0);
    // One signature is refused by the chain, not only by the app.
    await expect((async () => second.wallet.submitTx(await second.wallet.signTx(closing.tx, true)))()).rejects.toThrow();

    // The storage deposit, too, takes two.
    expect((await storageOutputs(record, provider)).length).toBe(7);
    await expect(buildRecoverStorage({ record, provider, admin: await payer(), signing: { signers: [second.keyHash] } })).rejects.toThrow(/2 administrators/);
    const rec = await buildRecoverStorage({ record, provider, admin: await payer(), signing: { signers: [second.keyHash, third.keyHash] } });
    const reviewed = await checkRecoveryProposal({ record, provider, tx: rec.tx, me: third.keyHash });
    expect(reviewed.problems).toEqual([]);
    expect(reviewed.recipient).toBe(second.address);
    expect((await checkRecoveryProposal({ record, provider, tx: planned.tx, me: third.keyHash })).problems.length).toBeGreaterThan(0);
    await waitForTx(provider, await second.wallet.submitTx(await third.wallet.signTx(await second.wallet.signTx(closing.tx, true), true)));
    await expect(currentWalletUtxo(provider, record)).rejects.toThrow(/not found/);
    const back = (await provider.fetchAddressUTxOs(second.address)).reduce((n, u) => n + BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity), 0n);
    expect(back).toBeGreaterThan(holding);
    // With the wallet gone, the deposit can still be taken back.
    const after2 = await buildRecoverStorage({ record: live, provider, admin: await payer(), signing: { signers: [second.keyHash, third.keyHash] } });
    await waitForTx(provider, await second.wallet.submitTx(await third.wallet.signTx(await second.wallet.signTx(after2.tx, true), true)));
    expect(after2.outputs).toBe(7);
  }, 900_000);
});
