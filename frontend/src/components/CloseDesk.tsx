import { useState } from "react";

import { defaultCoSigners } from "../lib/admins";
import { api } from "../lib/api";
import { announceProposals, chainTools, friendlyError } from "../lib/applyChange";
import type { DeploymentRecord } from "@mensa/deploy/record";
import { deployment } from "../lib/deployment";
import { currencyOf, money } from "../lib/currency";
import type { LiveDesk } from "../lib/liveDesk";
import { builderProvider } from "../lib/provider";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";
import { CoSigners } from "./CoSigners";
import { ada } from "./DeskAda";
import { Notice } from "./bits";

// Taking the money out and ending a desk. Closing sends everything the desk holds
// to the administrator; a second transaction returns the ADA that stores its
// rules. A desk already closed only has the second step left.

async function storedDeposit(record: DeploymentRecord) {
  const [{ storageOutputs }, provider] = await Promise.all([import("@mensa/deploy/recover"), builderProvider()]);
  try {
    const outs = await storageOutputs(record, provider as never);
    return { count: outs.length, lovelace: outs.reduce((n, u) => n + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n), why: null };
  } catch (e) {
    return { count: 0, lovelace: 0n, why: e instanceof Error ? e.message : "Not available." };
  }
}

export function CloseDesk({ record, live, wallet, isAdmin }: { record: DeploymentRecord; live: LiveDesk | null; wallet: Wallet | null; isAdmin: boolean }) {
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [proposed, setProposed] = useState(false);
  const [picked, setPicked] = useState<string[] | null>(null);
  const shared = record.roles.admin.shared;
  const coSigners = picked ?? defaultCoSigners(record, wallet?.keyHash ?? "");
  const stored = useAsync(() => storedDeposit(record), [record.wallet.address]);
  const deposit = stored.value;
  const open = live !== null;

  const inDesk = live ? [...live.status.currencies.filter((c) => c.balance > 0n).map((c) => money(c.balance, c.unit)), ada(live.status.ada.held)].join(" and ") : null;

  /** Sign one administrator transaction and send it, or leave it for the others. */
  async function signed(kind: "close" | "recover", tx: string): Promise<string | null> {
    setBusy("Check your wallet…");
    const witness = await wallet!.api.signTx(tx, true);
    if (shared) {
      const p = await api.propose({ kind, change: null, unsignedTx: tx, signers: [wallet!.keyHash, ...coSigners], createdBy: wallet!.keyHash });
      await api.signProposal(p.id, witness);
      announceProposals();
      setProposed(true);
      return null;
    }
    const { mesh } = await chainTools(wallet!);
    return wallet!.api.submitTx(await mesh.addWitnesses(tx, witness));
  }

  async function run() {
    if (!wallet) return;
    setErr(null);
    setBusy("Preparing…");
    let closed = false;
    try {
      const { provider, build, admin, waitFor } = await chainTools(wallet);
      const signing = shared ? { signing: { signers: [wallet.keyHash, ...coSigners] } } : {};
      if (open) {
        const { buildCloseDesk } = await import("@mensa/deploy/close");
        const { tx } = await buildCloseDesk({ record, provider: provider as never, build, admin: await admin(), ...signing });
        const hash = await signed("close", tx);
        if (!hash) return;
        setBusy("Sent. Waiting for the network before taking back the deposit…");
        await waitFor(hash);
        closed = true;
        // Read now, not from what the screen had loaded when the button was pressed.
        if (!(await storedDeposit(record)).count) return setDone("Your desk's money is in your wallet and the desk is closed.");
      }
      setBusy("Preparing the deposit…");
      const { buildRecoverStorage } = await import("@mensa/deploy/recover");
      const { tx } = await buildRecoverStorage({ record, provider: provider as never, admin: await admin(), ...signing });
      const hash = await signed("recover", tx);
      if (hash) setDone(open ? "Your desk's money and deposit are on their way to your wallet." : "The deposit is on its way to your wallet.");
    } catch (e) {
      const why = friendlyError(e, "That did not work.");
      setErr(closed ? `The money is out and the desk is closed, but the deposit is still there. Reload this page to take it back. ${why}` : why);
    } finally {
      setBusy(null);
    }
  }

  const blocked = !wallet ? "Connect the administrator's wallet to do this." : !isAdmin ? "Only the administrator can do this." : null;
  const nothing = !open && deposit !== null && deposit !== undefined && deposit.count === 0;
  return (
    <div className="card" style={{ display: "grid", gap: 14 }}>
      <div>
        <h2 className="section-title">{open ? "Withdraw everything and close" : "Take back the deposit"}</h2>
        <p className="subtle">
          {open
            ? "Sends everything the desk holds to your wallet, then returns the ADA that stores its rules. No approver signs, and neither the daily limit nor the fee applies. The desk cannot be used again."
            : "This desk is closed. The ADA that stored its rules can go back to the administrator."}
        </p>
      </div>
      <div className="help" style={{ display: "grid", gap: 4 }}>
        {inDesk && !done && <span>In the desk: <b>{inDesk}</b></span>}
        {deposit && deposit.count > 0 && !done && <span>Storage deposit: <b>about {ada(deposit.lovelace)}</b></span>}
        {deposit?.why && <span>{deposit.why}</span>}
        {nothing && <span>The deposit has already been taken back.</span>}
      </div>
      {done && <Notice kind="good" title="Sent">{done}</Notice>}
      {proposed && <Notice kind="good" title="Waiting for the others">Nothing moves until they sign and it is sent. You will find it at the top of this page.</Notice>}
      {err && <Notice kind="bad">{err}</Notice>}
      {blocked && <span className="help">{blocked}</span>}
      {busy && <span className="help">{busy}</span>}
      {shared && !blocked && !proposed && !nothing && <CoSigners record={record} me={wallet!.keyHash} value={coSigners} onChange={setPicked} />}
      {!proposed && !done && !nothing && (
        <>
          {open && (
            <label className="help" style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I understand this ends the desk and cannot be undone.
            </label>
          )}
          <div>
            <button
              className="btn btn-lg"
              disabled={Boolean(busy) || !deposit || blocked !== null || (open && !sure) || (!open && !deposit?.count) || Boolean(shared && coSigners.length < shared.threshold - 1)}
              onClick={() => void run()}
              aria-busy={Boolean(busy)}
            >
              {busy ? "Working…" : open ? "Withdraw everything and close" : "Take back the deposit"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The record of a desk that has been closed, or null if it has not. Its newest
 * saved rules say where its stored scripts are.
 */
export async function closedRecord(): Promise<DeploymentRecord | null> {
  if (!deployment) return null;
  const [{ deskClosed }, { applyDeskVersion }, provider, versions] = await Promise.all([
    import("@mensa/deploy/recover"),
    import("@mensa/deploy/versions"),
    builderProvider(),
    api.deskVersions().catch(() => []),
  ]);
  if (!(await deskClosed(deployment, provider as never))) return null;
  for (const v of versions) {
    try {
      return applyDeskVersion(deployment, v);
    } catch {
      // a version that does not hold together is skipped
    }
  }
  return deployment;
}
