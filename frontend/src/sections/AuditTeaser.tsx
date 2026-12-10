import { useRef, useState } from "react";

import { hashFile } from "@mensa/audit";

import { Arrow, Reveal, ScrambleHex } from "../components/ui";
import { Link } from "../lib/router";

export function AuditTeaser() {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [state, setState] = useState<{ name: string; hash: string; size: number } | null>(null);

  async function take(file: File | undefined) {
    if (!file) return;
    const hash = await hashFile(await file.arrayBuffer());
    setState({ name: file.name, hash, size: file.size });
  }

  return (
    <section className="section band-cloud">
      <div className="wrap">
        <Reveal>
          <div className="sec-head">
            <h2 className="display">
              Every payment carries
              <br />
              its invoice's fingerprint.
            </h2>
            <div>
              <p>The transaction records the SHA-256 of the invoice file. Later, anyone holding the file can find the payment, with no account and no export from a finance system.</p>
              <p>Drop any file to see its fingerprint. It is computed in your browser and never uploaded.</p>
            </div>
          </div>
        </Reveal>

        <Reveal delay={0.1}>
          <div className="split" style={{ gridTemplateColumns: "1fr 1fr", alignItems: "stretch" }}>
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
              <svg width="36" height="36" viewBox="0 0 36 36" fill="none" aria-hidden>
                <rect x="7" y="4" width="22" height="28" rx="4" stroke="#18181b" strokeWidth="1.8" />
                <path d="M12 12h12M12 17h12M12 22h7" stroke="#71717a" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
              <strong style={{ fontWeight: 600 }}>{state ? state.name : "Drop an invoice here"}</strong>
              <span className="slate">{state ? `${(state.size / 1024).toFixed(1)} KB` : "or click to choose a file"}</span>
            </div>

            <div style={{ display: "grid", gap: 16, alignContent: "space-between" }}>
              <div className="hashbox" aria-live="polite">
                <span className="dim">sha256</span>
                <br />
                {state ? <ScrambleHex key={state.hash} value={state.hash} run /> : <span className="dim">{"0".repeat(64)}</span>}
              </div>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <Link to={state ? `/audit?hash=${state.hash}` : "/audit"} className="btn btn-aqua">
                  {state ? "Look this payment up" : "Open the audit page"} <Arrow />
                </Link>
                <span className="slate" style={{ fontSize: 13 }}>
                  A match proves a payment was made against this exact file, not that the goods arrived.
                </span>
              </div>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
