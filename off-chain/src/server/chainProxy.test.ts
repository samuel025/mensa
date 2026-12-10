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
