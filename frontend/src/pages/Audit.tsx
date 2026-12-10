import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { BlockfrostSource, describePayment, hashFile, lookupReceipt } from "@mensa/audit";

import { Notice, Loading } from "../components/bits";
import { Arrow, Check, Reveal, ScrambleHex } from "../components/ui";
import { config, deskConfigured } from "../config";
import { short, units, when } from "../lib/format";
import { go } from "../lib/router";

type Found = {
  hash: string;
  result: Awaited<ReturnType<typeof lookupReceipt>>;
  payment: ReturnType<typeof describePayment> | null;
};

export function AuditPage({ query }: { query: URLSearchParams }) {
  const input = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [hash, setHash] = useState(query.get("hash")?.toLowerCase() ?? "");
  const [wallet, setWallet] = useState(config.walletAddress);
  const [treasury] = useState(config.treasuryAddress);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [over, setOver] = useState(false);

  async function take(file: File | undefined) {
    if (!file) return;
    setFileName(file.name);
    setHash(await hashFile(await file.arrayBuffer()));
    setFound(null);
  }

  async function look() {
    setBusy(true);
    setError(null);
    setFound(null);
    try {
      const source = new BlockfrostSource(config.chainUrl, { projectId: config.chainKey });
      const result = await lookupReceipt({ source, fileHash: hash, walletAddress: wallet.trim() });
      const payment = result.receipt && config.assetUnit
        ? describePayment(result.receipt, { walletAddress: wallet.trim(), treasuryAddress: treasury, assetUnit: config.assetUnit })
        : null;
      setFound({ hash, result, payment });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The lookup failed.");
    } finally {
      setBusy(false);
    }
  }

  const ready = /^[0-9a-f]{64}$/.test(hash) && wallet.trim().startsWith("addr") && Boolean(config.chainUrl);
  // A hash arriving in the link starts the lookup once everything is known.
  const auto = useRef(false);
  useEffect(() => {
    if (!auto.current && query.get("hash") && ready) {
      auto.current = true;
      void look();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  return (
    <div className="app">
      <div className="wrap" style={{ maxWidth: 880 }}>
        <Reveal>
          <div className="app-head">
            <div>
              <div className="eyebrow" style={{ marginBottom: 12 }}>
                Audit
              </div>
              <h1>Find the payment for an invoice.</h1>
            </div>
          </div>
        </Reveal>

        {!config.chainUrl && (
          <div style={{ marginBottom: 24 }}>
            <Notice kind="warn" title="No chain provider is configured">
              Set <span className="mono">VITE_CHAIN_URL</span> (and <span className="mono">VITE_CHAIN_KEY</span> for Blockfrost) in{" "}
              <span className="mono">frontend/.env.local</span>, or start the local devnet, which writes <span className="mono">INDEXER_URL</span> to the root{" "}
              <span className="mono">.env</span>.
            </Notice>
          </div>
        )}

        <div className="card" style={{ display: "grid", gap: 20 }}>
          <div
            className={`drop ${over ? "over" : ""}`}
            role="button"
            tabIndex={0}
            onClick={() => input.current?.click()}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
            onDragOver={(e) => (e.preventDefault(), setOver(true))}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              void take(e.dataTransfer.files[0]);
            }}
          >
            <input ref={input} type="file" hidden onChange={(e) => void take(e.target.files?.[0])} />
            <strong style={{ fontWeight: 600 }}>{fileName ?? "Drop the invoice file"}</strong>
            <span className="slate">Hashed in your browser. The file is never uploaded.</span>
          </div>

          <div className="field">
            <label htmlFor="hash">Invoice SHA-256</label>
            <input id="hash" className="input mono" value={hash} onChange={(e) => (setHash(e.target.value.trim().toLowerCase()), setFound(null))} placeholder="64 hex characters, or drop the file above" spellCheck={false} />
          </div>
          <div className="field">
            <label htmlFor="wallet">Desk wallet address</label>
            <input id="wallet" className="input mono" value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder={deskConfigured ? "" : "addr_test1…"} spellCheck={false} />
          </div>
          <div>
            <button className="btn btn-aqua" onClick={() => void look()} disabled={!ready || busy}>
              {busy ? "Searching the wallet's history…" : "Look up the payment"} <Arrow />
            </button>
          </div>
        </div>

        <div style={{ marginTop: 24 }} aria-live="polite">
          {busy && <Loading label="Reading the wallet's transactions" />}
          {error && <Notice kind="bad">{error}</Notice>}
          {found && <Result f={found} />}
        </div>

        <p className="slate" style={{ marginTop: 32, fontSize: 13, lineHeight: 1.6 }}>
          A match means the desk wallet paid in a transaction that carries this file's hash. It does not mean the goods were delivered or that the invoice was honest.
          Anyone can attach the same metadata to some other transaction, so only a transaction that also spent from the wallet counts.
        </p>
      </div>
    </div>
  );
}

function Result({ f }: { f: Found }) {
  const r = f.result.receipt;
  if (!r) {
    return (
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} style={{ display: "grid", gap: 12 }}>
        <Notice kind="warn" title="No payment found for this file">
          {f.result.truncated
            ? "The search stopped before reaching the oldest transactions, so an older payment may exist. Narrow it by using a wallet with fewer transactions or a provider you can page further."
            : "The desk wallet has no payment carrying this file's hash. The invoice may be unpaid, or this may be a different file or wallet."}
        </Notice>
        {f.result.lookalikes.length > 0 && (
          <Notice kind="bad" title="Look-alike transactions found">
            {f.result.lookalikes.length} other transaction(s) carry this hash but did not spend from the wallet, so they are not payments: {f.result.lookalikes.map((h) => short(h, 8, 6)).join(", ")}.
          </Notice>
        )}
      </motion.div>
    );
  }
  const supplier = f.payment?.suppliers[0];
  return (
    <motion.div className="card card-cloud" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }} style={{ display: "grid", gap: 20 }}>
      <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
        <motion.span className="stamp" initial={{ scale: 0, rotate: -20 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 260, damping: 16, delay: 0.15 }}>
          <Check size={28} />
        </motion.span>
        <div>
          <div className="feature-heading" style={{ fontSize: 28 }}>
            Paid by the desk wallet
          </div>
          <div className="slate">{when(r.blockTime * 1000)}</div>
        </div>
      </div>
      <div className="hashbox">
        <span className="dim">transaction</span>
        <br />
        <ScrambleHex value={r.txHash} run />
      </div>
      {f.payment && supplier ? (
        <div>
          <div className="out-row">
            <div>
              <small>Supplier</small>
              <span className="mono">{short(supplier.address, 16, 8)}</span>
            </div>
            <b>{units(supplier.amount)} USDCx</b>
          </div>
          <div className="out-row">
            <div>
              <small>Mensa fee</small>
              <span className="mono">{short(config.treasuryAddress, 16, 8)}</span>
            </div>
            <b>{units(f.payment.fee)} USDCx</b>
          </div>
          <div className="out-row">
            <div>
              <small>Total from the wallet</small>
            </div>
            <b>{units(f.payment.total)} USDCx</b>
          </div>
        </div>
      ) : (
        <Notice>Set <span className="mono">VITE_ASSET_UNIT</span> and <span className="mono">VITE_TREASURY_ADDRESS</span> to see the amounts.</Notice>
      )}
      {r.invoiceId && <div className="slate">Invoice number on the receipt: <span className="mono">{r.invoiceId}</span></div>}
      {f.result.lookalikes.length > 0 && (
        <Notice kind="bad" title="Look-alike transactions also found">
          {f.result.lookalikes.length} other transaction(s) carry this hash without spending from the wallet. They are not payments.
        </Notice>
      )}
      <div>
        <button className="btn btn-cloud" onClick={() => go("/desk")}>
          Back to the desk
        </button>
      </div>
    </motion.div>
  );
}
