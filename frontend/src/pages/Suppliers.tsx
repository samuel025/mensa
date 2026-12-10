import { useEffect, useMemo, useState } from "react";

import { Loading, Notice } from "../components/bits";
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
  "Build the change",
  "Sign and submit the swap",
  "Wait for the chain",
  "Publish the new rule's script",
  "Wait for the chain",
  "Record the new list",
];

function parseList(text: string): { addresses: string[]; problems: string[] } {
  const raw = text.split(/[\s,]+/).filter(Boolean);
  const problems: string[] = [];
  for (const a of raw) if (!/^addr_test1[0-9a-z]{50,}$/.test(a)) problems.push(`${short(a, 12, 6)} is not a preprod address`);
  return { addresses: [...new Set(raw)], problems };
}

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
  const [text, setText] = useState(current.join("\n"));
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [diffInfo, setDiffInfo] = useState<{ added: string[]; removed: string[]; kept: string[]; oldHash: string; newHash: string } | null>(null);

  const { addresses, problems } = useMemo(() => parseList(text), [text]);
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
  }, [text, problems.length, addresses.length, record]);
  const noop = newHash !== null && newHash === record.desk.hashes.recipients;
  // The swap already happened on chain but the new script was never published.
  const resumable = newHash !== null && live.datumHashes.includes(newHash) && newHash !== record.desk.hashes.recipients;
  const isAdmin = Boolean(wallet && wallet.keyHash === record.roles.admin.keyHash);
  const added = addresses.filter((a) => !current.includes(a));
  const removed = current.filter((a) => !addresses.includes(a));
  const changed = added.length > 0 || removed.length > 0;

  const why = !wallet
    ? "Connect the admin wallet to apply a change."
    : !isAdmin
      ? "The connected wallet is not the desk's admin. Only the admin key can change the supplier list."
      : !live.verified && !resumable
        ? "The supplier rule on chain does not match any list this app knows, so it cannot build a change safely."
        : problems.length > 0
          ? problems[0]
          : addresses.length === 0
            ? "A desk needs at least one supplier."
            : !changed
              ? "Nothing has changed."
              : noop
                ? "Those addresses are already payable, so this changes nothing on chain."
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
        if (utxos.length === 0) throw new Error("The admin wallet has no funds on preprod, or the chain provider could not be reached.");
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
        throw new Error(`The transaction ${short(hash, 10, 6)} has not appeared on chain yet. Reload this page in a minute and apply again: finished steps are not repeated.`);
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
      mark(0, "done", swapped ? "already swapped on chain, resuming" : undefined);

      at = 1;
      if (planned) {
        mark(1, "doing", "Approve in your wallet");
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
      mark(3, "doing", "Approve in your wallet");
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
      setErr(e instanceof Error ? e.message : "The change did not complete.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell>
      <Reveal>
        <div className="app-head">
          <div>
            <div className="eyebrow" style={{ marginBottom: 12 }}>
              <Link to="/desk">The desk</Link> / Suppliers
            </div>
            <h1>Who the desk can pay.</h1>
          </div>
        </div>
      </Reveal>

      <div style={{ display: "grid", gap: 24 }}>
        <Reveal>
          <div className="card" style={{ display: "grid", gap: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div className="feature-heading" style={{ fontSize: 24 }}>In force now</div>
              {live.verified ? (
                <span className="slate" style={{ fontSize: 12 }}>Matches the rule the wallet lists on chain</span>
              ) : (
                <span style={{ fontSize: 12, color: "var(--danger)" }}>Could not be verified against the chain</span>
              )}
            </div>
            {current.map((a) => (
              <div className="out-row" key={a}>
                <span className="mono" style={{ wordBreak: "break-all" }}>{a}</span>
              </div>
            ))}
            <div className="slate" style={{ fontSize: 12 }}>
              Rule script <span className="mono">{short(record.desk.hashes.recipients, 10, 6)}</span>
              {live.version ? ` · changed ${when(Date.parse(live.version.createdAt ?? "") || Date.now())}` : " · as deployed"}
            </div>
          </div>
        </Reveal>

        <Reveal delay={0.05}>
          <div className="card form">
            <div>
              <div className="feature-heading" style={{ fontSize: 24 }}>Change the list</div>
              <div className="slate" style={{ marginTop: 4, lineHeight: 1.5 }}>
                One address per line. The list is built into a rule script, so a change replaces that one script. The other five rules, and the spending total so far in the period, stay exactly as they are.
              </div>
            </div>
            <div className="field">
              <label htmlFor="list">Approved suppliers</label>
              <textarea id="list" className="textarea" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} style={{ minHeight: 140 }} />
            </div>

            {changed && problems.length === 0 && addresses.length > 0 && (
              <div className="card card-cloud" style={{ display: "grid", gap: 8 }}>
                <b>What this changes</b>
                {added.map((a) => (
                  <div key={a} style={{ color: "#1a7f37" }}>
                    + <span className="mono">{short(a, 18, 8)}</span> can be paid
                  </div>
                ))}
                {removed.map((a) => (
                  <div key={a} style={{ color: "var(--danger)" }}>
                    − <span className="mono">{short(a, 18, 8)}</span> can no longer be paid
                  </div>
                ))}
                <span className="slate" style={{ fontSize: 12 }}>
                  Payments already made are unaffected. Invoices waiting for approval to a removed supplier will fail to build.
                </span>
              </div>
            )}
            {problems.length > 0 && <Notice kind="bad">{problems.join(" · ")}</Notice>}
            {changed && noop && problems.length === 0 && (
              <Notice kind="info" title="No change on chain">
                The approvers' and the treasury's addresses are always payable, because the fee payer's change output has to pass the allow-list. Adding only those does not change the rule, so there is nothing to apply.
              </Notice>
            )}
            {resumable && (
              <Notice kind="info" title="A change is half done">
                The wallet already lists the rule for this exact list, but its script was never published. Apply will skip the swap and finish the rest.
              </Notice>
            )}

            <Notice kind="warn" title="Only the admin key can do this">
              Approvers do not sign a supplier change: the admin key alone authorises it, and it takes two transactions, each approved in the admin's wallet. Use a multi-signature admin in production.
            </Notice>

            {steps && (
              <ul className="timeline plain">
                {steps.map((s, i) => (
                  <li key={i} style={{ gridTemplateColumns: "20px 1fr" }}>
                    <span className={`avatar ${s.state === "done" ? "on" : ""}`} style={{ width: 18, height: 18, fontSize: 0 }} />
                    <span style={{ fontSize: 13, color: s.state === "failed" ? "var(--danger)" : undefined }}>
                      {s.label}
                      {s.detail && <span className="slate mono"> {s.detail}</span>}
                      {s.state === "doing" && <span className="slate"> …</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {err && <Notice kind="bad">{err}</Notice>}
            {diffInfo && steps?.every((s) => s.state === "done") && (
              <Notice kind="good" title="Supplier list updated">
                Rule script {short(diffInfo.oldHash, 8, 4)} → {short(diffInfo.newHash, 8, 4)}. New payments use the new list.
              </Notice>
            )}

            <div style={{ display: "grid", gap: 8 }}>
              <div>
                <button className="btn btn-aqua" disabled={busy || why !== null} onClick={() => void apply()}>
                  {busy ? "Working…" : "Apply the change"} <Arrow />
                </button>
              </div>
              {why && <span className="slate" style={{ fontSize: 12 }}>{why}</span>}
            </div>
          </div>
        </Reveal>

        {live.versions.length > 0 && (
          <Reveal delay={0.1}>
            <div className="card">
              <div className="feature-heading" style={{ fontSize: 24, marginBottom: 12 }}>History</div>
              <ul className="timeline">
                {live.versions.map((v) => (
                  <li key={v.recipientsHash + v.ref.txHash}>
                    <span>
                      <time>{when(Date.parse(v.createdAt))}</time>
                      {v.suppliers.length} supplier{v.suppliers.length === 1 ? "" : "s"}
                      <span className="slate mono"> {short(v.recipientsHash, 8, 4)}</span>
                      {live.version?.recipientsHash === v.recipientsHash && <b style={{ marginLeft: 8 }}>in force</b>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>
        )}
      </div>
    </Shell>
  );
}
