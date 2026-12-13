import { useState } from "react";

import { api } from "../lib/api";
import { useAsync } from "../lib/useAsync";
import { Notice } from "./bits";

// Where the Mensa server should send "money arrived" messages for this desk.

const CHECK = `// Node: check a message really came from Mensa before acting on it
import { createHmac, timingSafeEqual } from "node:crypto";

function fromMensa(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const good = createHmac("sha256", secret).update(t + "." + rawBody).digest("hex");
  return Math.abs(Date.now() / 1000 - Number(t)) < 300 &&
    v1.length === good.length && timingSafeEqual(Buffer.from(v1), Buffer.from(good));
}`;

export function WebhookCard() {
  const hook = useAsync(() => api.webhook(), [], () => 15000);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function run(what: () => Promise<unknown>) {
    setErr(null);
    setBusy(true);
    try {
      await what();
      await hook.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  const host = hook.value?.host ?? null;
  return (
    <div className="card" style={{ display: "grid", gap: 12, gridTemplateColumns: "minmax(0, 1fr)" }}>
      <h2 className="section-title">Webhooks: tell your server</h2>
      <p className="help">
        Mensa sends your server a signed message when money arrives at an order's address and when a payment reaches the desk. A shop can also set this with the secret key: <code>PUT /api/webhooks</code>.
      </p>
      {err && <Notice kind="bad">{err}</Notice>}
      {secret && (
        <Notice kind="warn" title="Signing secret: copy it now, it is not shown again">
          <span className="mono" style={{ wordBreak: "break-all" }}>{secret}</span>
        </Notice>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input className="input" style={{ flex: "1 1 260px" }} value={url} onChange={(e) => setUrl(e.target.value)} placeholder={host ? `Now sending to ${host}` : "https://your-shop.com/mensa"} aria-label="Webhook address" />
        <button className="btn btn-graphite" disabled={busy || !url.trim()} onClick={() => void run(async () => (setSecret((await api.setWebhook(url.trim())).secret), setUrl("")))}>
          Save
        </button>
        {host && (
          <>
            <button className="btn btn-cloud" disabled={busy} onClick={() => void run(() => api.testWebhook())}>Send a test</button>
            <button className="btn btn-cloud" disabled={busy} onClick={() => void run(async () => (await api.removeWebhook(), setSecret(null)))}>Remove</button>
          </>
        )}
      </div>
      {(hook.value?.events.length ?? 0) > 0 && (
        <div>
          {hook.value!.events.map((e, i) => (
            <div key={i} className="help" style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "6px 0", borderBottom: "1px solid var(--line, #eee)" }}>
              <span>{e.type}{e.order ? ` · ${e.order}` : ""}</span>
              <span>{e.delivered ? "delivered" : e.attempts === 0 ? "waiting" : `not yet (${e.status})`}</span>
            </div>
          ))}
        </div>
      )}
      <details>
        <summary className="help">How your server checks a message</summary>
        <pre style={{ margin: "8px 0 0", padding: 16, borderRadius: 12, background: "var(--ink)", color: "#fff", overflowX: "auto", fontSize: 13 }}>{CHECK}</pre>
      </details>
    </div>
  );
}
