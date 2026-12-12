import { useState } from "react";

import { parseAddress } from "../lib/address";
import { defaultCoSigners, isAdminKey } from "../lib/admins";
import { friendlyError } from "../lib/applyChange";
import { useDirectory } from "../lib/directory";
import { short } from "../lib/format";
import { announcedTeam } from "../lib/deployment";
import { loadLiveDeskCached, recordsPayers, type LiveDesk } from "../lib/liveDesk";
import { announceTeam, applyWaitingTeam, finishTeam } from "../lib/teamChange";
import type { Wallet } from "../lib/wallet";
import { Notice } from "./bits";
import { CoSigners } from "./CoSigners";
import { TeamDiff } from "./TeamDiff";

// The administrator's part of the Team screen: add or remove approvers, set how
// many must agree, and put an announced team in force once its delay has passed.

type Member = { keyHash: string; address: string };

const when = (ms: number) => new Date(ms).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
/** A little after the earliest time, so a fast clock here does not get refused there. */
const APPLY_MARGIN_MS = 60_000;

export function TeamEditor({ live, wallet, reload }: { live: LiveDesk; wallet: Wallet | null; reload: () => Promise<void> }) {
  const { nameOf, rename } = useDirectory();
  const record = live.record;
  const current = record.roles.approvers;
  const [draft, setDraft] = useState<Member[] | null>(null);
  const [threshold, setThreshold] = useState(record.settings.threshold);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [coSigners, setCoSigners] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  if (!wallet || !isAdminKey(record, wallet.keyHash)) return null;
  const shared = record.roles.admin.shared;
  const next = live.nextTeam;
  const members = draft ?? current;
  const need = Math.min(threshold, members.length);
  const unchanged = need === record.settings.threshold && members.map((m) => m.keyHash).join() === current.map((m) => m.keyHash).join();
  const ready = next !== null && Date.now() >= next.from + APPLY_MARGIN_MS;
  const picked = coSigners ?? defaultCoSigners(record, wallet.keyHash);
  const enough = !shared || picked.length + 1 >= shared.threshold;
  // Announced, but the desk has not saved the new wallets yet (that step was interrupted).
  const unpublished = next !== null && next.addresses.every(Boolean) && !recordsPayers(live, next.addresses);

  async function run(f: () => Promise<string>) {
    setError(null);
    setNote(null);
    try {
      setNote(await f());
      setDraft(null);
      await loadLiveDeskCached(true);
      await reload();
    } catch (e) {
      setError(friendlyError(e, "The change did not complete."));
    } finally {
      setBusy(null);
    }
  }

  async function add() {
    setError(null);
    try {
      const p = await parseAddress(address);
      if (!p.address.startsWith("addr_test1")) throw new Error("That address is for the real Cardano network. This test version works with test-network addresses only.");
      if (members.some((m) => m.keyHash === p.keyHash)) throw new Error("That person is already on the list.");
      if (name.trim()) await rename(p.keyHash, name.trim()).catch(() => undefined);
      setDraft([...members, p]);
      setName("");
      setAddress("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That does not look like a Cardano wallet address.");
    }
  }

  const save = () =>
    run(async () => {
      const team = { members: members.map((m) => m.keyHash), threshold: need, addresses: members.map((m) => m.address) };
      const done = await announceTeam({ wallet, live, team, coSigners: picked, say: setBusy });
      return done === "proposed" ? "Saved. It is announced once the others have signed." : "Announced. Put it in force once the waiting time has passed.";
    });

  return (
    <div className="card" style={{ display: "grid", gap: 14, marginBottom: 24 }}>
      <h2 className="section-title">Change the team</h2>

      {next && (
        <div style={{ display: "grid", gap: 10 }}>
          <b>A new team is announced</b>
          <TeamDiff record={record} next={next} addresses={next.addresses} />
          <span className="help">
            {ready ? "The waiting time has passed." : `It can be put in force from ${when(next.from + APPLY_MARGIN_MS)}.`} Until then the current team still approves payments. If you decide against it, leave it: nothing happens unless it is put in force.
          </span>
          {unpublished && (
            <div>
              <button className="btn btn-aqua" disabled={busy !== null} onClick={() => void run(async () => (await finishTeam(wallet, next.addresses, announcedTeam(record.wallet.address)?.suppliers ?? record.desk.config.suppliers, setBusy), "Published."))}>
                Finish publishing
              </button>
            </div>
          )}
          {ready && !unpublished && (
            <>
              {shared && <CoSigners record={record} me={wallet.keyHash} value={picked} onChange={setCoSigners} />}
              <div>
                <button
                  className="btn btn-aqua"
                  disabled={busy !== null || !enough}
                  onClick={() => void run(async () => ((await applyWaitingTeam({ wallet, live, coSigners: picked, say: setBusy })) === "proposed" ? "Saved. It applies once the others have signed." : "The new team is in force."))}
                >
                  Put the new team in force
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {!draft && (
        <div>
          <button className="btn btn-cloud" disabled={busy !== null} onClick={() => (setDraft([...current]), setThreshold(record.settings.threshold), setNote(null))}>
            {next ? "Announce a different team" : "Add or remove approvers"}
          </button>
        </div>
      )}

      {draft && (
        <>
          <div className="rowlist">
            {members.map((m) => (
              <div className="rowitem" key={m.keyHash}>
                <span className="person-text">
                  <b>{nameOf(m.keyHash)}</b>
                  <small className="mono">{m.address ? short(m.address, 14, 6) : short(m.keyHash, 10, 6)}</small>
                </span>
                <button className="btn btn-cloud btn-sm" disabled={members.length === 1} onClick={() => setDraft(members.filter((x) => x.keyHash !== m.keyHash))}>
                  Remove
                </button>
              </div>
            ))}
          </div>
          <div className="row2">
            <input className="input" placeholder="Name, for example Priya" aria-label="New approver name" value={name} onChange={(e) => setName(e.target.value)} />
            <input className="input" placeholder="Their wallet address" aria-label="New approver address" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value)} />
          </div>
          <div>
            <button className="btn btn-cloud btn-sm" disabled={!address.trim()} onClick={() => void add()}>
              Add approver
            </button>
          </div>
          <div className="field">
            <label htmlFor="need">How many must approve each payment?</label>
            <select id="need" className="input" value={need} onChange={(e) => setThreshold(Number(e.target.value))} style={{ maxWidth: 220 }}>
              {members.map((_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1} of {members.length}
                </option>
              ))}
            </select>
          </div>
          {!unchanged && (
            <Notice kind="warn" title="Before you save">
              The new team can be put in force after a waiting time of {shared ? "up to two hours" : "a little over an hour"}. Payments still waiting for approval will have to be prepared again.
              {shared && current.some((a) => shared.keyHashes.includes(a.keyHash) && !members.some((m) => m.keyHash === a.keyHash)) && " Someone you are removing is also an administrator: that stays, because a desk's administrators are fixed when it is made."}
            </Notice>
          )}
          {shared && <CoSigners record={record} me={wallet.keyHash} value={picked} onChange={setCoSigners} />}
          <div style={{ display: "flex", gap: 10 }}>
            <button className="btn btn-aqua" disabled={busy !== null || unchanged || members.some((m) => !m.address) || !enough} onClick={() => void save()}>
              Announce the new team
            </button>
            <button className="btn btn-cloud" disabled={busy !== null} onClick={() => (setDraft(null), setError(null))}>
              Cancel
            </button>
          </div>
        </>
      )}
      {busy && <span className="help">{busy}</span>}
      {note && <Notice kind="good">{note}</Notice>}
      {error && <Notice kind="bad">{error}</Notice>}
    </div>
  );
}
