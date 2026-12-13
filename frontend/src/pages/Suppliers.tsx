import { CoSigners } from "../components/CoSigners";
import { PendingChanges } from "../components/PendingChanges";
import { defaultCoSigners, isAdminKey } from "../lib/admins";
import { useEffect, useState } from "react";

import { Loading, Notice } from "../components/bits";
import { Person } from "../components/people";
import { useDirectory } from "../lib/directory";
import { Arrow, Reveal } from "../components/ui";
import { api } from "../lib/api";
import { applyRulesChange, friendlyError, previewRulesChange, stepsFor, type Step } from "../lib/applyChange";
import { loadLiveDesk, type LiveDesk } from "../lib/liveDesk";
import { short, when } from "../lib/format";
import { Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import { useFollow } from "../lib/useFollow";
import type { Wallet } from "../lib/wallet";

// The supplier allow-list: the addresses the desk is allowed to pay. Changing it
// swaps one rule script, so it takes two admin transactions (swap the rule, then
// publish the new rule's script). Everything else, including the spending totals
// so far in the period, is carried over untouched.

const ADDRESS = /^addr_test1[0-9a-z]{50,}$/;

export function SuppliersPage({ wallet }: { wallet: Wallet | null }) {
  const live = useAsync(() => loadLiveDesk(), []);
  if (live.loading) return <Shell><Loading label="Reading the desk from the chain" /></Shell>;
  if (live.error) return <Shell><Notice kind="bad" title="Could not read the chain">{String((live.error as Error).message ?? live.error)}</Notice></Shell>;
  if (!live.value) return <Shell><Notice kind="warn" title="No deployment">This build has no deployment record, so there is no desk to manage.</Notice></Shell>;
  return <Editor live={live.value} wallet={wallet} reload={live.reload} />;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 880 }}>{children}</div>
    </div>
  );
}

/**
 * The desk's rule lets the approvers' addresses take change. An address it lets
 * through that belongs to no current approver is shown, so nothing is payable unseen.
 */
function AlsoPayable({ live }: { live: LiveDesk }) {
  const { record, nextTeam, verified } = live;
  const extra = record.desk.config.payerAddresses.filter((a) => !record.roles.approvers.some((x) => x.address === a) && !nextTeam?.addresses.includes(a));
  if (!verified || extra.length === 0) return null;
  return (
    <Notice kind="warn" title="The desk can also pay these addresses">
      They were approvers' addresses and are still in the desk's rule. Saving the team again removes them.
      {extra.map((a) => (
        <div key={a} className="mono" style={{ wordBreak: "break-all" }}>{a}</div>
      ))}
    </Notice>
  );
}

function Editor({ live, wallet, reload }: { live: LiveDesk; wallet: Wallet | null; reload: () => Promise<void> }) {
  const record = live.record;
  const current = record.desk.config.suppliers;
  const { nameOf, rename } = useDirectory();
  const [draft, setDraft] = useState<string[]>(current);
  useFollow(current, setDraft);
  const [newName, setNewName] = useState("");
  const [newAddress, setNewAddress] = useState("");
  const [addErr, setAddErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const addresses = draft;
  const problems: string[] = [];
  // What the typed list would do on chain. Approvers' and the treasury's addresses
  // are always payable, so adding only those changes no script.
  const [preview, setPreview] = useState<{ changed: string[]; resumable: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    setPreview(null);
    if (draft.length === 0) return;
    previewRulesChange(live, { suppliers: draft })
      .then((p) => alive && setPreview({ changed: p.changed, resumable: p.resumable }))
      .catch(() => alive && setPreview(null));
    return () => {
      alive = false;
    };
  }, [draft, live]);
  const noop = preview !== null && preview.changed.length === 0;
  const resumable = Boolean(preview?.resumable);
  const isAdmin = isAdminKey(record, wallet?.keyHash);
  const shared = record.roles.admin.shared;
  const [picked, setPicked] = useState<string[] | null>(null);
  const coSigners = picked ?? defaultCoSigners(record, wallet?.keyHash ?? "");
  const [proposed, setProposed] = useState(false);
  const added = addresses.filter((a) => !current.includes(a));
  const removed = current.filter((a) => !addresses.includes(a));
  const changed = added.length > 0 || removed.length > 0;

  const why = !wallet
    ? "Connect the administrator's wallet to save changes."
    : !isAdmin
      ? "Only the desk's administrator can change this list. Connect the administrator's wallet."
      : !live.verified && !resumable
        ? "The list on the network does not match what this app has on record, so it will not change it. Reload the page."
        : problems.length > 0
          ? problems[0]
          : addresses.length === 0
            ? "The desk needs at least one supplier."
            : !changed
              ? "No changes to save."
              : shared && !resumable && coSigners.length < shared.threshold - 1
                ? "Pick who else will sign."
              : noop
                ? "These suppliers are already payable, so there is nothing to save."
                : preview === null
                  ? "Checking the list…"
                  : null;

  async function apply() {
    if (!wallet) return;
    setBusy(true);
    setErr(null);
    setProposed(false);
    setSteps(stepsFor(live, resumable).map((label) => ({ label, state: "todo" })));
    try {
      const outcome = await applyRulesChange({
        wallet,
        live,
        change: { suppliers: draft },
        coSigners,
        mark: (i, state, detail) => setSteps((s) => s && s.map((x, n) => (n === i ? { ...x, state, detail } : x))),
      });
      // A proposal is not on the network yet, so the list here stays as typed.
      if (outcome === "proposed") setProposed(true);
      else await reload();
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  async function addSupplier(e: React.FormEvent) {
    e.preventDefault();
    const address = newAddress.trim();
    const name = newName.trim();
    if (!name) return setAddErr("Give the supplier a name so you can recognise it later.");
    if (!ADDRESS.test(address)) return setAddErr("That does not look like a Cardano test-network address. It starts with addr_test1.");
    if (draft.includes(address)) return setAddErr("That supplier is already on the list.");
    setAddErr(null);
    setAdding(true);
    try {
      await rename(address, name);
    } catch {
      // the name is only a label; the list change does not depend on it
    } finally {
      setAdding(false);
    }
    setDraft((d) => [...d, address]);
    setNewName("");
    setNewAddress("");
  }

  const done = steps?.every((s) => s.state === "done");

  return (
    <Shell>
      <Reveal>
        <div className="app-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: 12 }}>
              Suppliers
            </div>
            <h1>Who you can pay.</h1>
            <p className="subtle" style={{ marginTop: 12, maxWidth: 560 }}>
              The desk will only send money to the suppliers on this list. Anyone not listed is refused by the desk itself, whoever asks.
            </p>
          </div>
        </div>
      </Reveal>

      <div style={{ display: "grid", gap: 24 }}>
        <PendingChanges live={live} wallet={wallet} onDone={reload} />
        <AlsoPayable live={live} />
        <Reveal>
          <div className="card" style={{ display: "grid", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <h2 className="section-title">Approved suppliers</h2>
              {live.verified ? (
                <span className="pill" style={{ background: "#e3f6e3", color: "#1a6b2a" }}>✓ Confirmed on the network</span>
              ) : (
                <span className="pill" style={{ background: "#fde4e4", color: "#b3262b" }}>Could not be confirmed</span>
              )}
            </div>
            <div className="rowlist">
              {draft.map((a) => {
                const isNew = !current.includes(a);
                return (
                  <div className="rowitem" key={a}>
                    <Person id={a} sub={short(a, 14, 6)} size={40} />
                    <div className="actions">
                      {isNew && <span className="pill" style={{ background: "#d8f5f1", color: "#0b6b63" }}>New</span>}
                      <button className="btn btn-cloud btn-sm" onClick={() => setDraft((d) => d.filter((x) => x !== a))} disabled={busy}>
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}
              {removed.map((a) => (
                <div className="rowitem" key={a} style={{ opacity: 0.6 }}>
                  <Person id={a} sub={short(a, 14, 6)} size={40} />
                  <div className="actions">
                    <span className="pill" style={{ background: "#fde4e4", color: "#b3262b" }}>Will be removed</span>
                    <button className="btn btn-cloud btn-sm" onClick={() => setDraft((d) => [...d, a])} disabled={busy}>
                      Undo
                    </button>
                  </div>
                </div>
              ))}
              {draft.length === 0 && removed.length === 0 && <p className="subtle">No suppliers yet.</p>}
            </div>
          </div>
        </Reveal>

        <Reveal delay={0.04}>
          <form className="card" onSubmit={addSupplier} style={{ display: "grid", gap: 16 }}>
            <div>
              <h2 className="section-title">Add a supplier</h2>
              <p className="subtle">Ask the supplier for the Cardano address they want to be paid at.</p>
            </div>
            <div className="row2">
              <div className="field">
                <label htmlFor="sname">Name</label>
                <input id="sname" className="input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Acme Ltd" maxLength={60} />
              </div>
              <div className="field">
                <label htmlFor="saddr">Cardano address</label>
                <input id="saddr" className="input" value={newAddress} onChange={(e) => setNewAddress(e.target.value)} placeholder="addr_test1…" spellCheck={false} />
              </div>
            </div>
            {addErr && <Notice kind="bad">{addErr}</Notice>}
            <div>
              <button className="btn btn-cloud" type="submit" disabled={adding || busy} aria-busy={adding}>
                {adding ? "Adding…" : "Add to the list"}
              </button>
            </div>
          </form>
        </Reveal>

        {changed && (
          <Reveal>
            <div className="card card-cloud" style={{ display: "grid", gap: 16 }}>
              <div>
                <h2 className="section-title">Save your changes</h2>
                <p className="subtle">
                  {added.length > 0 && `${added.length} to add`}
                  {added.length > 0 && removed.length > 0 && ", "}
                  {removed.length > 0 && `${removed.length} to remove`}. Payments already made are not affected. Waiting payments to a removed supplier will no longer go through.
                </p>
              </div>
              {noop && (
                <Notice kind="info" title="Nothing to save">
                  The approvers and the Mensa treasury can always be paid, so adding only them changes nothing.
                </Notice>
              )}
              {resumable && (
                <Notice kind="info" title="A change was left half done">
                  The first part already went through. Saving will pick up where it stopped.
                </Notice>
              )}
              {shared ? (
                isAdmin && !resumable && <CoSigners record={record} me={wallet!.keyHash} value={coSigners} onChange={setPicked} />
              ) : (
                <Notice kind="warn" title="Only the administrator can do this">
                  Approvers do not approve a change to this list. The administrator's wallet will be asked to confirm twice.
                </Notice>
              )}
              {steps && (
                <ol className="checks" style={{ margin: 0 }}>
                  {steps.map((st, i) => (
                    <li key={i} className={st.state === "failed" ? "bad" : st.state === "done" ? "" : "wait"}>
                      <span className="mark">{st.state === "done" ? "✓" : st.state === "failed" ? "!" : st.state === "doing" ? "…" : i + 1}</span>
                      <span>
                        {st.label}
                        {st.detail && <span className="help"> · {st.detail}</span>}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              {err && <Notice kind="bad">{err}</Notice>}
              {done && proposed && (
                <Notice kind="good" title="Waiting for the others">
                  Nothing changes until everyone you picked has signed. Tell them to open this page; you can send it once they have.
                </Notice>
              )}
              {done && !proposed && (
                <Notice kind="good" title="Supplier list updated">
                  New payments now use the new list.
                </Notice>
              )}
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button className="btn btn-aqua btn-lg" disabled={busy || why !== null} onClick={() => void apply()} aria-busy={Boolean(busy)}>
                  {busy ? "Working…" : "Save changes"} <Arrow />
                </button>
                <button className="btn btn-cloud" onClick={() => setDraft(current)} disabled={busy}>
                  Discard
                </button>
              </div>
              {why && <span className="help">{why}</span>}
            </div>
          </Reveal>
        )}

        <Reveal delay={0.08}>
          <details className="more">
            <summary>Technical details</summary>
            <div style={{ display: "grid", gap: 6 }}>
              <span className="help">
                Rule script <span className="mono">{short(record.desk.hashes.recipients, 12, 8)}</span>
                {live.version ? ` · changed ${when(Date.parse(live.version.createdAt ?? "") || Date.now())}` : " · as first set up"}
              </span>
            </div>
          </details>
        </Reveal>
      </div>
    </Shell>
  );
}
