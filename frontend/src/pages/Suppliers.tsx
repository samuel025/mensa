import { useEffect, useState } from "react";

import { Loading, Notice } from "../components/bits";
import { Person } from "../components/people";
import { useDirectory } from "../lib/directory";
import { Arrow, Reveal } from "../components/ui";
import { api } from "../lib/api";
import { builderProvider } from "../lib/provider";
import { loadLiveDesk, type LiveDesk } from "../lib/liveDesk";
import { short, when } from "../lib/format";
import { Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";
import type { BuildTx } from "@mensa/deploy/suppliers";

// The supplier allow-list: the addresses the desk is allowed to pay. Changing it
// swaps one rule script, so it takes two admin transactions (swap the rule, then
// publish the new rule's script). Everything else, including the spending totals
// so far in the period, is carried over untouched.

type Step = { label: string; state: "todo" | "doing" | "done" | "failed"; detail?: string };

const STEPS = [
  "Prepare the change",
  "Approve in your wallet (1 of 2)",
  "Wait for the network",
  "Approve in your wallet (2 of 2)",
  "Wait for the network",
  "Save the new list",
];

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

function Editor({ live, wallet, reload }: { live: LiveDesk; wallet: Wallet | null; reload: () => Promise<void> }) {
  const record = live.record;
  const current = record.desk.config.suppliers;
  const { nameOf, rename } = useDirectory();
  const [draft, setDraft] = useState<string[]>(current);
  const [newName, setNewName] = useState("");
  const [newAddress, setNewAddress] = useState("");
  const [addErr, setAddErr] = useState<string | null>(null);
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [diffInfo, setDiffInfo] = useState<{ added: string[]; removed: string[]; kept: string[]; oldHash: string; newHash: string } | null>(null);

  const addresses = draft;
  const problems: string[] = [];
  // Hash of the rule the typed list would produce. Approvers' and the treasury's
  // addresses are always payable, so adding only those leaves the hash unchanged.
  const [newHash, setNewHash] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setNewHash(null);
    if (problems.length > 0 || addresses.length === 0) return;
    void import("@mensa/deploy/suppliers").then((lib) => {
      try {
        if (alive) setNewHash(lib.recipientsHashFor(record, addresses));
      } catch {
        if (alive) setNewHash(null);
      }
    });
    return () => {
      alive = false;
    };
  }, [draft, record]);
  const noop = newHash !== null && newHash === record.desk.hashes.recipients;
  // The swap already happened on chain but the new script was never published.
  const resumable = newHash !== null && live.datumHashes.includes(newHash) && newHash !== record.desk.hashes.recipients;
  const isAdmin = Boolean(wallet && wallet.keyHash === record.roles.admin.keyHash);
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
              : noop
                ? "These suppliers are already payable, so there is nothing to save."
                : newHash === null
                  ? "Checking the list…"
                  : null;

  function mark(i: number, state: Step["state"], detail?: string) {
    setSteps((s) => s && s.map((x, n) => (n === i ? { ...x, state, detail } : x)));
  }

  async function apply() {
    if (!wallet) return;
    setBusy(true);
    setErr(null);
    setSteps(STEPS.map((label) => ({ label, state: "todo" })));
    let at = 0;
    try {
      const [lib, provider, mesh] = await Promise.all([import("@mensa/deploy/suppliers"), builderProvider(), import("@meshsdk/core")]);
      const build: BuildTx = async (parts, payer) => {
        const { tx } = await new mesh.TxBuilder({ network: "preprod", provider }).build(parts, {
          payer: { changeAddress: payer.address, utxos: payer.utxos },
        });
        return tx;
      };
      const admin = async () => {
        const utxos = await provider.fetchAddressUTxOs(wallet.address);
        if (utxos.length === 0) throw new Error("The administrator's wallet has no test funds, or the network could not be reached.");
        return { address: wallet.address, utxos };
      };
      const waitFor = async (hash: string) => {
        const until = Date.now() + 240_000;
        while (Date.now() < until) {
          try {
            if ((await provider.fetchUTxOs(hash)).length > 0) return;
          } catch {
            // not indexed yet
          }
          await new Promise((r) => setTimeout(r, 3000));
        }
        throw new Error("The network is taking longer than usual. Reload this page in a minute and save again: steps already done are not repeated.");
      };
      const { buildSupplierChange, buildRecipientsReference, findReferenceOutput } = lib;
      const input = { record, build, admin: await admin(), suppliers: addresses };

      // Resume support: if the swap already happened (the wallet lists the new
      // rule) but the new script was never published, skip straight to publishing.
      const swapped = resumable;

      at = 0;
      mark(0, "doing");
      let planned: Awaited<ReturnType<typeof buildSupplierChange>> | null = null;
      if (!swapped) planned = await buildSupplierChange({ ...input, provider });
      setDiffInfo(planned ? { ...planned.diff, oldHash: planned.oldRecipientsHash, newHash: planned.newRecipientsHash } : null);
      mark(0, "done", swapped ? "already done, continuing" : undefined);

      at = 1;
      if (planned) {
        mark(1, "doing", "check your wallet");
        const witness = await wallet.api.signTx(planned.tx, true);
        const hash = await wallet.api.submitTx(await mesh.addWitnesses(planned.tx, witness));
        mark(1, "done", short(hash, 10, 6));
        at = 2;
        mark(2, "doing");
        await waitFor(hash);
      } else {
        mark(1, "done", "skipped");
        at = 2;
        mark(2, "done", "skipped");
      }
      mark(2, "done");

      at = 3;
      mark(3, "doing", "check your wallet");
      const ref = await buildRecipientsReference({ ...input, admin: await admin() });
      const refWitness = await wallet.api.signTx(ref.tx, true);
      const refHash = await wallet.api.submitTx(await mesh.addWitnesses(ref.tx, refWitness));
      mark(3, "done", short(refHash, 10, 6));
      at = 4;
      mark(4, "doing");
      await waitFor(refHash);
      mark(4, "done");

      at = 5;
      mark(5, "doing");
      const out = await findReferenceOutput(provider, refHash, record);
      await api.addSupplierVersion({ suppliers: addresses, recipientsHash: ref.recipientsHash, ref: out });
      mark(5, "done");
      await reload();
    } catch (e) {
      mark(at, "failed", e instanceof Error ? e.message.slice(0, 200) : "failed");
      setErr(/declin|cancel|reject|denied/i.test(String((e as { info?: string })?.info ?? (e as Error)?.message ?? "")) ? "You cancelled in your wallet. Nothing was changed; you can save again when ready." : e instanceof Error ? e.message : "The change did not complete.");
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
    try {
      await rename(address, name);
    } catch {
      // the name is only a label; the list change does not depend on it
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
              <button className="btn btn-cloud" type="submit" disabled={busy}>
                Add to the list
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
              <Notice kind="warn" title="Only the administrator can do this">
                Approvers do not approve a change to this list. The administrator's wallet will be asked to confirm twice. Real organisations should use an administrator that needs several people.
              </Notice>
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
              {done && (
                <Notice kind="good" title="Supplier list updated">
                  New payments now use the new list.
                </Notice>
              )}
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button className="btn btn-aqua btn-lg" disabled={busy || why !== null} onClick={() => void apply()}>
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
              {live.versions.length > 0 && (
                <ul className="timeline" style={{ marginTop: 10 }}>
                  {live.versions.map((v) => (
                    <li key={v.recipientsHash + v.ref.txHash}>
                      <span>
                        <time>{when(Date.parse(v.createdAt))}</time>
                        {v.suppliers.length} supplier{v.suppliers.length === 1 ? "" : "s"} · {short(v.recipientsHash, 8, 4)}
                        {live.version?.recipientsHash === v.recipientsHash && <b style={{ marginLeft: 8 }}>in force</b>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        </Reveal>
      </div>
    </Shell>
  );
}
