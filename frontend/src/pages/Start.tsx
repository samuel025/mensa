import { useEffect, useMemo, useState } from "react";

import { YourDesks } from "../components/YourDesks";
import { ErrorNotice, Loading, Notice } from "../components/bits";
import { Arrow, Reveal } from "../components/ui";
import { parseAddress } from "../lib/address";
import { clearInProgress, deploySteps, type InProgress, loadInProgress, makeDesk, publishDesk, saveInProgress } from "../lib/browserDeploy";
import { committedDeployment, rememberDesk, switchToDesk } from "../lib/deployment";
import { friendlyError } from "../lib/applyChange";
import { parseUnits, short, units } from "../lib/format";
import { builderProvider } from "../lib/provider";
import { Link } from "../lib/router";
import { useAsync } from "../lib/useAsync";
import type { Wallet } from "../lib/wallet";
import { TestMoney } from "../components/TestMoney";
import { BUSINESS_PLAN, COLLECTION_FEE_BPS } from "@mensa/plan";
import type { DeploymentRecord } from "@mensa/deploy/record";
import type { NewDeskForm } from "@mensa/deploy/selfServe";

// Make a payment desk of your own, from your own wallet. Five short questions,
// then the wallet is asked to confirm a handful of transactions that put the
// desk on the network. The person who does this is the desk's administrator.

const FAUCET = "https://docs.cardano.org/cardano-testnets/tools/faucet";
/** What the wallet must hold, in test ADA, mirrors `REQUIRED_LOVELACE` (and the second currency's extra) in the deploy code. */
const NEED_ADA = 160;
const SECOND_ADA = 30;

/** "policyid.assetname" or the two run together, as wallets and explorers show a token; null if it is neither. */
function tokenOf(text: string): { policy: string; name: string } | null {
  const m = /^([0-9a-f]{56})\.?((?:[0-9a-f]{2}){0,32})$/.exec(text.trim().toLowerCase());
  return m ? { policy: m[1], name: m[2] } : null;
}

const nameOfToken = (hex: string) => (hex.match(/../g) ?? []).map((h) => String.fromCharCode(parseInt(h, 16))).join("").replace(/[^ -~]/g, "?");

type Person = { name: string; address: string; keyHash: string };

const PLAN_CHOICES = [
  {
    business: false,
    name: "Starter",
    price: `${(committedDeployment?.desk.config.feeBps ?? 50) / 100}%`,
    text: "Of each supplier payment. No monthly charge: you pay only when you pay someone.",
  },
  {
    business: true,
    name: "Business",
    price: `${BUSINESS_PLAN.feeBps / 100}% + ${BUSINESS_PLAN.monthly.fee / 1e6}`,
    text: `Of each supplier payment, plus ${BUSINESS_PLAN.monthly.fee / 1e6} USDCx with the first payment in every 30 days. Cheaper above about 37,250 USDCx a month. One currency only.`,
  },
];

export function StartPage({ wallet, business: askedBusiness = false }: { wallet: Wallet | null; business?: boolean }) {
  const demo = committedDeployment;
  const funds = useAsync(async () => {
    if (!wallet || !demo) return null;
    const provider = await builderProvider();
    const utxos = await provider.fetchAddressUTxOs(wallet.address);
    const held = new Map<string, bigint>();
    for (const a of utxos.flatMap((u) => u.output.amount)) if (a.unit !== "lovelace") held.set(a.unit, (held.get(a.unit) ?? 0n) + BigInt(a.quantity));
    return {
      ada: (await import("@mensa/deploy/selfServe")).spendableLovelace(utxos),
      token: held.get(demo.asset.unit) ?? 0n,
      tokens: held,
    };
    // Keep reading: money can arrive while the form is open, in ADA or in tokens.
  }, [wallet?.address], () => 10_000);

  const [checking, setChecking] = useState(false);
  const recheck = async () => (setChecking(true), await funds.reload(), setChecking(false));

  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [adding, setAdding] = useState({ name: "", address: "" });
  const [threshold, setThreshold] = useState(2);
  // Who may change the rules: everyone on the approver list together, or only the creator.
  const [shared, setShared] = useState(true);
  const [adminNeeded, setAdminNeeded] = useState(2);
  const canShare = people.length >= 2;
  const sharing = shared && canShare;
  const adminThreshold = Math.min(Math.max(2, adminNeeded), Math.max(2, people.length));
  const [suppliers, setSuppliers] = useState<Person[]>([]);
  const [supplier, setSupplier] = useState({ name: "", address: "" });
  const [dailyLimit, setDailyLimit] = useState("500");
  const [business, setBusiness] = useState(askedBusiness);
  const [maxFee, setMaxFee] = useState("3");
  const [adaLimit, setAdaLimit] = useState("50");
  const [startAmount, setStartAmount] = useState("");
  // An optional second currency, with its own daily limit.
  const [secondText, setSecondText] = useState("");
  const [secondLimit, setSecondLimit] = useState("500");
  const [secondStart, setSecondStart] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);

  const [phase, setPhase] = useState<"form" | "working" | "failed" | "done">("form");
  const [current, setCurrent] = useState(-1);
  const [made, setMade] = useState<DeploymentRecord | null>(null);
  const [workErr, setWorkErr] = useState<string | null>(null);
  const [resume, setResume] = useState<InProgress | null>(null);

  // You are the administrator and the first approver.
  useEffect(() => {
    if (!wallet) return;
    setPeople((p) => (p.some((x) => x.keyHash === wallet.keyHash) ? p : [{ name: "You", address: wallet.address, keyHash: wallet.keyHash }, ...p]));
    setResume(loadInProgress(wallet.address));
  }, [wallet?.address]); // eslint-disable-line react-hooks/exhaustive-deps
  // Until the person chooses, two approvals once there are two people; always within the number of approvers.
  const [chose, setChose] = useState(false);
  useEffect(() => setThreshold((t) => Math.min(Math.max(1, chose ? t : people.length >= 2 ? 2 : 1), Math.max(1, people.length))), [people.length, chose]);

  const adaHeld = funds.value ? Number(funds.value.ada) / 1e6 : null;
  const tokenHeld = funds.value?.token ?? 0n;
  const wantsSecond = secondText.trim() !== "";
  const second = tokenOf(secondText);
  const secondUnit = second ? second.policy + second.name : "";
  const secondHeld = funds.value?.tokens.get(secondUnit) ?? 0n;
  const secondSymbol = second ? nameOfToken(second.name) || "tokens" : "tokens";
  const needAda = NEED_ADA + (wantsSecond ? SECOND_ADA : 0);
  const otherTokens = [...(funds.value?.tokens.keys() ?? [])].filter((u) => u !== demo?.asset.unit);

  const form: NewDeskForm | null = useMemo(() => {
    if (!demo) return null;
    const cap = parseUnits(dailyLimit);
    const start = startAmount.trim() === "" ? 0n : parseUnits(startAmount);
    return {
      approvers: people.map((p) => ({ address: p.address, keyHash: p.keyHash })),
      threshold,
      suppliers: suppliers.map((s) => s.address),
      treasuryAddress: demo.roles.treasury.address,
      asset: { policy: demo.asset.policy, name: demo.asset.name },
      tokenCapUnits: cap ? Number(cap) : 0,
      adaCapLovelace: Math.round(Number(adaLimit) * 1e6),
      maxFeeLovelace: Math.round(Number(maxFee) * 1e6),
      feeBps: business ? BUSINESS_PLAN.feeBps : demo.desk.config.feeBps,
      ...(business ? { monthly: { ...BUSINESS_PLAN.monthly } } : {}),
      depositUnits: start ? Number(start) : 0,
      ...(sharing
        ? { sharedAdmin: { others: people.filter((p) => p.keyHash !== wallet?.keyHash).map((p) => ({ address: p.address, keyHash: p.keyHash })), threshold: adminThreshold } }
        : {}),
      ...(second
        ? { second: { asset: second, tokenCapUnits: Number(parseUnits(secondLimit) ?? 0n), depositUnits: Number(secondStart.trim() === "" ? 0n : (parseUnits(secondStart) ?? 0n)) } }
        : {}),
    };
  }, [demo, business, people, threshold, suppliers, dailyLimit, adaLimit, maxFee, startAmount, secondText, secondLimit, secondStart, sharing, adminThreshold]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!demo) return <Shell><Notice kind="warn" title="Not available here">This copy of the app has no network configured, so it cannot make desks.</Notice></Shell>;

  async function addPerson(kind: "approver" | "supplier") {
    setErr(null);
    const src = kind === "approver" ? adding : supplier;
    try {
      const p = await parseAddress(src.address);
      const list = kind === "approver" ? people : suppliers;
      if (list.some((x) => x.keyHash === p.keyHash)) return setErr(kind === "approver" ? "That person is already on the list." : "That supplier is already on the list.");
      if (!p.address.startsWith("addr_test1")) return setErr("That address is for the real Cardano network. This test version works with test-network addresses only.");
      const row = { name: src.name.trim() || short(p.address, 10, 4), ...p };
      if (kind === "approver") (setPeople((x) => [...x, row]), setAdding({ name: "", address: "" }));
      else (setSuppliers((x) => [...x, row]), setSupplier({ name: "", address: "" }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That does not look like a Cardano wallet address.");
    }
  }

  async function next() {
    setErr(null);
    if (step === 0 && !name.trim()) return setErr("Give the desk a name.");
    if (step === 1 && people.length === 0) return setErr("Add at least one approver.");
    if (step === 2 && suppliers.length === 0) return setErr("Add at least one supplier. You can change the list later.");
    if (step === 3 && form) {
      if (wantsSecond && !second) return setErr("The second currency is not a token id. Paste the policy id and asset name, or clear the box.");
      if (second && BigInt(form.second!.depositUnits) > secondHeld) return setErr(`You asked to put in more ${secondSymbol} than your wallet holds.`);
      const { formProblems } = await import("@mensa/deploy/selfServe");
      const found = formProblems(form).filter((p) => !/supplier|treasury/i.test(p) || suppliers.length > 0);
      setProblems(found);
      if (found.length > 0) return setErr(found[0]);
      if (BigInt(form.depositUnits) > tokenHeld) return setErr(`You asked to put in ${units(BigInt(form.depositUnits))} USDCx but your wallet holds ${units(tokenHeld)}. Lower the amount, or leave it empty and add money later.`);
    }
    setStep((s) => s + 1);
  }

  const namesByAddress = () => Object.fromEntries([...people, ...suppliers].map((p) => [p.address, p.name]));

  async function run(p: InProgress) {
    if (!wallet) return;
    setPhase("working");
    setWorkErr(null);
    setCurrent(0);
    saveInProgress(p);
    try {
      const record = await makeDesk({ wallet, progress: p, onStep: setCurrent });
      rememberDesk(record);
      setCurrent(deploySteps(p.form).length);
      await publishDesk(record, p).catch(() => {
        throw new Error("Your desk is on the network, but we could not save it on the Mensa server. Press Try again to finish.");
      });
      setMade(record);
      setPhase("done");
    } catch (e) {
      setWorkErr(friendlyError(e));
      setPhase("failed");
    }
  }

  function create() {
    if (!wallet || !form) return;
    void run({ funder: wallet.address, name: name.trim(), form, state: {}, names: namesByAddress() });
  }

  if (phase !== "form") {
    const p = (wallet && loadInProgress(wallet.address)) || null;
    return (
      <Shell>
        <Reveal>
          <div className="eyebrow" style={{ marginBottom: 12 }}>{phase === "done" ? "Done" : "Creating your desk"}</div>
          <h1 className="display" style={{ marginBottom: 12 }}>{phase === "done" ? "Your desk is ready." : "Putting your desk on the network."}</h1>
          {phase === "working" && <p className="lede">This usually takes 3 to 5 minutes, because each step has to be on the network before the next can start. Your wallet will ask you to confirm each one. Keep this page open; if you close it, you can pick up where you stopped.</p>}
        </Reveal>
        <div className="card" style={{ display: "grid", gap: 16, marginTop: 24 }}>
          <div className="checklist">
            {deploySteps(p?.form ?? form ?? undefined).map((label, i) => {
              const done = phase === "done" || i < current;
              const active = phase === "working" && i === current;
              return (
                <div key={label} className={`item ${done ? "done" : ""}`}>
                  <span className="num">{done ? "✓" : i + 1}</span>
                  <span>
                    <b>{label}</b>
                    {active && <small>Confirm in your wallet, then we wait for the network, usually under a minute. <Elapsed key={i} /></small>}
                  </span>
                </div>
              );
            })}
          </div>
          {phase === "failed" && (
            <>
              <Notice kind="bad" title="Stopped">{workErr}</Notice>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button className="btn btn-aqua" onClick={() => p && void run(p)} disabled={!p}>Try again from where it stopped</button>
                <button className="btn btn-cloud" onClick={() => (clearInProgress(), setPhase("form"), setStep(4))}>Back to the form</button>
              </div>
              <span className="help">Nothing is lost if it stops: the steps already confirmed stay on the network, and trying again carries on from there.</span>
            </>
          )}
          {phase === "done" && made && (
            <>
              <Notice kind="good" title={name || "Your desk"}>
                It lives at <span className="mono">{short(made.wallet.address, 16, 8)}</span> on the test network.{" "}
                {made.roles.admin.shared
                  ? `Changing its rules takes ${made.roles.admin.shared.threshold} of ${made.roles.admin.shared.keyHashes.length} administrators. For the next two hours you can still change them alone; after that nobody can.`
                  : "You are its administrator."}
              </Notice>
              <div className="field">
                <label>Invite your approvers</label>
                <span className="help">Send them this link. They connect their wallet and see the desk. They need to be on your approver list already (you added them in step 2).</span>
                <span className="mono" style={{ wordBreak: "break-all", background: "var(--cloud)", padding: 12, borderRadius: 10 }}>{inviteLink(made.wallet.address)}</span>
                <div><button className="btn btn-cloud btn-sm" onClick={() => void navigator.clipboard.writeText(inviteLink(made.wallet.address))}>Copy link</button></div>
              </div>
              <div><button className="btn btn-aqua btn-lg" onClick={() => switchToDesk(made)}>Open my desk <Arrow /></button></div>
            </>
          )}
        </div>
      </Shell>
    );
  }

  const enough = adaHeld !== null && adaHeld >= needAda;

  return (
    <Shell>
      <Reveal>
        <div className="eyebrow" style={{ marginBottom: 12 }}>New desk</div>
        <h1 className="display" style={{ marginBottom: 12 }}>Make a payment desk of your own.</h1>
        <p className="lede" style={{ marginBottom: 24 }}>Five short questions. You decide who approves, who can be paid and how much can leave each day. Your wallet then puts the desk on the network, and the rules are enforced by it from then on.</p>
      </Reveal>

      {!wallet && (
        <Notice kind="info" title="Connect your wallet first">
          Use “Connect wallet” at the top right (Lace or Eternl, set to the Cardano test network). You will be the desk's administrator.
        </Notice>
      )}
      <YourDesks wallet={wallet} />
      {wallet && resume && (
        <div style={{ marginBottom: 16 }}>
          <Notice kind="info" title={`A desk named “${resume.name}” was started and not finished`}>
            <span style={{ display: "flex", gap: 10, marginTop: 8, flexWrap: "wrap" }}>
              <button className="btn btn-aqua btn-sm" onClick={() => void run(resume)}>Carry on with it</button>
              <button className="btn btn-cloud btn-sm" onClick={() => (clearInProgress(), setResume(null))}>Start a new one instead</button>
            </span>
          </Notice>
        </div>
      )}

      {wallet && (
        <div className="card form" style={{ gap: 22 }}>
          <div className="wizsteps" aria-label="Progress">
            {["Plan and name", "Team", "Suppliers", "Limits", "Create"].map((l, i) => (
              <span key={l} className={i === step ? "on" : i < step ? "past" : ""}>{i + 1}. {l}</span>
            ))}
          </div>

          {step === 0 && (
            <>
              <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend style={{ fontWeight: 600, marginBottom: 8, padding: 0 }}>Choose a plan</legend>
                <div style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
                  {PLAN_CHOICES.map((c) => {
                    const on = business === c.business;
                    return (
                      <label key={c.name} style={{ display: "grid", gap: 6, alignContent: "start", padding: 16, borderRadius: 14, cursor: "pointer", border: on ? "2px solid var(--ink)" : "1px solid rgba(0,0,0,0.14)", background: on ? "var(--cloud)" : "transparent" }}>
                        <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
                          <input type="radio" name="plan" checked={on} onChange={() => setBusiness(c.business)} />
                          <b>{c.name}</b>
                        </span>
                        <b style={{ fontSize: 24 }}>{c.price}</b>
                        <span className="help">{c.text}</span>
                      </label>
                    );
                  })}
                </div>
                <span className="help" style={{ marginTop: 8 }}>
                  On both plans, {COLLECTION_FEE_BPS / 100}% of money others pay into the desk goes to Mensa; your own top-ups are free. The plan cannot be changed later.
                </span>
              </fieldset>
              <div className="field">
                <label htmlFor="nm">What is your desk called?</label>
                <input id="nm" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Accounts payable" autoFocus />
                <span className="help">Use the name of the team or business it pays for. Only you and your approvers see it.</span>
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <div className="field">
                <label>Who approves payments?</label>
                <span className="help">You are the first. Add the other people by pasting their wallet address (they find it under “Receive” in their wallet, on the test network).</span>
                <div className="rowlist">
                  {people.map((r, i) => (
                    <div className="rowitem" key={r.keyHash}>
                      <input className="namefield" aria-label="Name" value={r.name} onChange={(e) => setPeople((x) => x.map((y, n) => (n === i ? { ...y, name: e.target.value } : y)))} />
                      <span className="actions">
                        <span className="help mono">{short(r.address, 10, 6)}</span>
                        {r.keyHash !== wallet.keyHash && <button type="button" className="btn btn-cloud btn-sm" onClick={() => setPeople((x) => x.filter((_, n) => n !== i))}>Remove</button>}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="row2" style={{ marginTop: 8 }}>
                  <input className="input" placeholder="Name, for example Priya" value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} aria-label="New approver name" />
                  <input className="input" placeholder="Their wallet address" value={adding.address} onChange={(e) => setAdding({ ...adding, address: e.target.value })} aria-label="New approver address" spellCheck={false} />
                </div>
                <div><button type="button" className="btn btn-cloud btn-sm" disabled={!adding.address.trim()} onClick={() => void addPerson("approver")}>Add approver</button></div>
              </div>
              <div className="field">
                <label htmlFor="th">How many must approve each payment?</label>
                <select id="th" className="input" style={{ maxWidth: 220 }} value={threshold} onChange={(e) => (setChose(true), setThreshold(Number(e.target.value)))}>
                  {Array.from({ length: people.length }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} of {people.length}</option>)}
                </select>
                <span className="help">More approvals is safer but slower. Two is a common choice once there are two or more people.</span>
              </div>
              <div className="field">
                <label htmlFor="ad">Who can change the rules or close the desk?</label>
                <select
                  id="ad"
                  className="input"
                  style={{ maxWidth: 420 }}
                  disabled={!canShare}
                  value={sharing ? String(adminThreshold) : "1"}
                  onChange={(e) => (Number(e.target.value) === 1 ? setShared(false) : (setShared(true), setAdminNeeded(Number(e.target.value))))}
                >
                  {Array.from({ length: Math.max(0, people.length - 1) }, (_, i) => i + 2).map((n) => (
                    <option key={n} value={n}>
                      {n} of the {people.length} people above, together
                    </option>
                  ))}
                  <option value="1">Only me</option>
                </select>
                <span className="help">
                  {!canShare
                    ? "Add a second person to share this. With only you, one stolen key could change the rules and empty the desk."
                    : sharing
                      ? "Safer: no single person can change the suppliers or limits, or close the desk."
                      : "Not advised: you alone could change the suppliers or limits, or close the desk and take the money."}
                </span>
              </div>
            </>
          )}

          {step === 2 && (
            <div className="field">
              <label>Who can the desk pay?</label>
              <span className="help">The desk will refuse to pay anyone not on this list. You can add or remove suppliers later. Start with at least one.</span>
              <div className="rowlist">
                {suppliers.map((r, i) => (
                  <div className="rowitem" key={r.keyHash}>
                    <input className="namefield" aria-label="Name" value={r.name} onChange={(e) => setSuppliers((x) => x.map((y, n) => (n === i ? { ...y, name: e.target.value } : y)))} />
                    <span className="actions">
                      <span className="help mono">{short(r.address, 10, 6)}</span>
                      <button type="button" className="btn btn-cloud btn-sm" onClick={() => setSuppliers((x) => x.filter((_, n) => n !== i))}>Remove</button>
                    </span>
                  </div>
                ))}
              </div>
              <div className="row2" style={{ marginTop: 8 }}>
                <input className="input" placeholder="Name, for example Acme Ltd" value={supplier.name} onChange={(e) => setSupplier({ ...supplier, name: e.target.value })} aria-label="Supplier name" />
                <input className="input" placeholder="Their wallet address" value={supplier.address} onChange={(e) => setSupplier({ ...supplier, address: e.target.value })} aria-label="Supplier address" spellCheck={false} />
              </div>
              <div><button type="button" className="btn btn-cloud btn-sm" disabled={!supplier.address.trim()} onClick={() => void addPerson("supplier")}>Add supplier</button></div>
            </div>
          )}

          {step === 3 && (
            <>
              <div className="field">
                <label htmlFor="dl">The most the desk can pay out in a day</label>
                <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                  <input id="dl" className="input" inputMode="decimal" style={{ maxWidth: 180 }} value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} />
                  <span className="subtle">USDCx</span>
                </div>
                <span className="help">A day runs from midnight to midnight UTC. Even if every approver agreed, a larger payment would be refused.</span>
              </div>
              <div className="field">
                <label htmlFor="sa">Put some USDCx in now (optional)</label>
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                  <input id="sa" className="input" inputMode="decimal" style={{ maxWidth: 180 }} placeholder="0" value={startAmount} onChange={(e) => setStartAmount(e.target.value)} />
                  <span className="subtle">USDCx, you hold {units(tokenHeld)}</span>
                  {startAmount.trim() !== "" && (parseUnits(startAmount) ?? 0n) > tokenHeld && <span style={{ color: "#b3262b", fontSize: 13 }}>More than you hold.</span>}
                </div>
                <span className="help">On this test network USDCx is a mock token we mint, not Circle’s. You can also add money later from the home screen.</span>
                {wallet && (
                  <div style={{ marginTop: 8 }}>
                    <TestMoney address={wallet.address} className="btn btn-sm btn-cloud" />
                    <span className="help"> Reload the page once it arrives.</span>
                  </div>
                )}
              </div>
              <details open={wantsSecond}>
                <summary className="subtle" style={{ cursor: "pointer" }}>Add a second currency (optional)</summary>
                <div className="field" style={{ marginTop: 12 }}>
                  <label htmlFor="st">Which token?</label>
                  <input id="st" className="input" list="held-tokens" spellCheck={false} placeholder="Policy id and asset name, for example 1a2b…c3.74455552" value={secondText} onChange={(e) => setSecondText(e.target.value)} />
                  <datalist id="held-tokens">
                    {otherTokens.map((u) => (
                      <option key={u} value={u}>
                        {nameOfToken(u.slice(56))}
                      </option>
                    ))}
                  </datalist>
                  {wantsSecond && !second && <span style={{ color: "#b3262b", fontSize: 13 }}>That is not a token id.</span>}
                  <span className="help">Pick a token your wallet holds, or paste its id. It must use six decimal places, as stablecoins do. Each currency has its own daily limit; there is no exchange rate and no combined total. It adds about {SECOND_ADA} test ADA to the cost.</span>
                </div>
                {second && (
                  <>
                    <div className="field" style={{ marginTop: 12 }}>
                      <label htmlFor="sl">The most of it the desk can pay out in a day</label>
                      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                        <input id="sl" className="input" inputMode="decimal" style={{ maxWidth: 180 }} value={secondLimit} onChange={(e) => setSecondLimit(e.target.value)} />
                        <span className="subtle">{secondSymbol}</span>
                      </div>
                    </div>
                    <div className="field" style={{ marginTop: 12 }}>
                      <label htmlFor="ss">Put some in now (optional)</label>
                      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                        <input id="ss" className="input" inputMode="decimal" style={{ maxWidth: 180 }} placeholder="0" value={secondStart} onChange={(e) => setSecondStart(e.target.value)} />
                        <span className="subtle">{secondSymbol}, you hold {units(secondHeld)}</span>
                      </div>
                    </div>
                  </>
                )}
              </details>
              <details>
                <summary className="subtle" style={{ cursor: "pointer" }}>More settings</summary>
                <div className="field" style={{ marginTop: 12 }}>
                  <label htmlFor="mf">Network-fee ceiling per payment</label>
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <input id="mf" className="input" inputMode="decimal" style={{ maxWidth: 140 }} value={maxFee} onChange={(e) => setMaxFee(e.target.value)} />
                    <span className="subtle">ADA</span>
                  </div>
                  <span className="help">Payments whose network fee is above this are refused. 3 is a sensible ceiling.</span>
                </div>
                <div className="field" style={{ marginTop: 12 }}>
                  <label htmlFor="al">Daily ADA limit</label>
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <input id="al" className="input" inputMode="decimal" style={{ maxWidth: 140 }} value={adaLimit} onChange={(e) => setAdaLimit(e.target.value)} />
                    <span className="subtle">ADA</span>
                  </div>
                  <span className="help">Caps the ADA that can leave the desk's wallet in a day, for network fees.</span>
                </div>
              </details>
            </>
          )}

          {step === 4 && form && (
            <>
              <h2 className="section-title">Check and create</h2>
              <div className="sumrows">
                <div><span>Desk</span><span>{name}</span></div>
                <div><span>Plan</span><span>{form.monthly ? "Business" : "Starter"}</span></div>
                <div><span>Approvers</span><span>{threshold} of {people.length}: {people.map((p) => p.name).join(", ")}</span></div>
                <div><span>Rule changes</span><span>{sharing ? `need ${adminThreshold} of ${people.length} people` : "you alone"}</span></div>
                <div><span>Can pay</span><span>{suppliers.map((s) => s.name).join(", ")}</span></div>
                <div><span>Daily limit</span><span>{dailyLimit} USDCx</span></div>
                {second && <div><span>Second currency</span><span>{secondSymbol}, {secondLimit} a day</span></div>}
                <div>
                  <span>Mensa fee</span>
                  <span>
                    {(form.feeBps / 100).toFixed(2)}% of each payment{form.monthly ? `, plus ${form.monthly.fee / 1e6} USDCx with the first payment in every 30 days` : ""}, and {COLLECTION_FEE_BPS / 100}% of money others pay into the desk (your own top-ups are free), checked by the desk's rules
                  </span>
                </div>
              </div>
              <Notice kind="info" title={`What it costs: about ${needAda} test ADA`}>
                About {wantsSecond ? 150 : 115} ADA of it is a deposit that stores your desk's rules on the network, and you get it back if you close the desk from Settings. The rest, about {wantsSecond ? 55 : 45} ADA, is network fees, small minimums and the desk's fee float. Check before you start: on the real network this is real money. Your wallet holds {funds.loading ? "…" : `${adaHeld?.toFixed(2) ?? "0"} test ADA it can spend`}.
                {!enough && !funds.loading && <> Get test ADA free from <a href={FAUCET} target="_blank" rel="noreferrer">the Cardano test faucet</a>, sent to your wallet's address, then come back.</>}
              </Notice>
              <span className="help">Your wallet will ask you to confirm about seven times. We never hold your keys; the desk is yours.</span>
              {wallet && (
                <p className="help">
                  This updates on its own, within a minute of money arriving at <span className="mono" style={{ wordBreak: "break-all" }}>{wallet.address}</span>. Money sent to another address of the same wallet is not counted.{" "}
                  <button type="button" className="btn btn-cloud btn-sm" disabled={checking} aria-busy={checking} onClick={() => void recheck()}>
                    {checking ? "Checking…" : "Check now"}
                  </button>
                </p>
              )}
              {funds.error && <ErrorNotice error={funds.error} />}
            </>
          )}

          {err && <Notice kind="bad">{err}</Notice>}
          {problems.length > 1 && <ul className="help">{problems.slice(1).map((p) => <li key={p}>{p}</li>)}</ul>}
          <div style={{ display: "flex", gap: 10, justifyContent: "space-between", flexWrap: "wrap" }}>
            <span>{step > 0 ? <button type="button" className="btn btn-cloud" onClick={() => (setErr(null), setStep(step - 1))}>Back</button> : <Link to="/" className="btn btn-cloud">Cancel</Link>}</span>
            {step < 4 ? (
              <button type="button" className="btn btn-aqua" onClick={() => void next()}>Next <Arrow /></button>
            ) : (
              <button type="button" className="btn btn-aqua btn-lg" disabled={!enough || funds.loading} onClick={create}>Create my desk <Arrow /></button>
            )}
          </div>
        </div>
      )}
      {funds.loading && !funds.value && wallet && <Loading />}
      <p className="help" style={{ marginTop: 16 }}>
        Just exploring? <button className="linklike" onClick={() => switchToDesk(null)}>Open the demo desk</button> instead.
      </p>
    </Shell>
  );
}

export const inviteLink = (wallet: string) => `${window.location.origin}${window.location.pathname}#/join/${wallet}`;

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 760 }}>{children}</div>
    </div>
  );
}

/** A running count, so a long wait does not look like a frozen page. */
function Elapsed() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="mono">{seconds}s</span>;
}
