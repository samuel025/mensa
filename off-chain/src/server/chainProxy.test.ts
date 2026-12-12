import { describe, expect, it } from "vitest";

import { chainTarget, ProxyRefused } from "./chainProxy.js";

describe("chain pass-through", () => {
  it("forwards the read endpoints the builder uses, with their query string", () => {
    expect(chainTarget("/api/chain/address_info", "POST", "")).toBe("https://preprod.koios.rest/api/v1/address_info");
    expect(chainTarget("/api/chain/tip", "GET", "?limit=1")).toBe("https://preprod.koios.rest/api/v1/tip?limit=1");
    expect(chainTarget("/api/chain/tx_info", "POST", "", "http://localhost:1/api/v1/")).toBe("http://localhost:1/api/v1/tx_info");
  });

  it("refuses anything that writes or is not listed", () => {
    for (const p of ["submittx", "submit", "pool_list", "address_info/../submittx", "address_info/x", "", "..%2fsubmittx"]) {
      expect(() => chainTarget(`/api/chain/${p}`, "POST", "")).toThrow(ProxyRefused);
    }
  });

  it("refuses other methods and other paths", () => {
    expect(() => chainTarget("/api/chain/tip", "DELETE", "")).toThrow(/method/);
    expect(() => chainTarget("/api/chain/tip", "PUT", "")).toThrow(/method/);
    expect(() => chainTarget("/api/desks", "GET", "")).toThrow(/not a chain path/);
  });
});

describe("chain pass-through over HTTP", () => {
  it("forwards a read with the server-side token, and refuses a write without calling upstream", async () => {
    const { createServer } = await import("node:http");
    const { createApp } = await import("./app.js");
    const { Store } = await import("./db.js");
    const seen: { url: string; auth?: string; body: string }[] = [];
    const upstream = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push({ url: req.url ?? "", auth: req.headers.authorization, body });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify([{ ok: true }]));
      });
    });
    await new Promise<void>((r) => upstream.listen(0, r));
    const up = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/api/v1`;
    const app = createApp({ store: Store.memory(), signatures: { merge: async () => ({ tx: "", signers: [] }) }, chainUpstream: up, chainToken: "tok" });
    const server = createServer((req, res) => void app(req, res));
    await new Promise<void>((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const ok = await fetch(`${base}/api/chain/address_info`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"_addresses":["a"]}' });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual([{ ok: true }]);
      expect(seen[0]).toMatchObject({ url: "/api/v1/address_info", auth: "Bearer tok", body: '{"_addresses":["a"]}' });

      const refused = await fetch(`${base}/api/chain/submittx`, { method: "POST", body: "deadbeef" });
      expect(refused.status).toBe(403);
      expect(seen).toHaveLength(1); // the write never reached the provider
    } finally {
      server.close();
      upstream.close();
    }
  });
});
