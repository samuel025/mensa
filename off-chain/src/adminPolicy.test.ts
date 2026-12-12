import { resolveNativeScriptHash } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { adminCredential, adminParts, adminScript, type SharedAdmin, sharedAdminProblems, sharedAdminScript } from "./adminPolicy.js";

const [a, b, c, stranger] = ["11", "22", "33", "44"].map((x) => x.repeat(28));
const shared: SharedAdmin = { threshold: 2, keyHashes: [a, b, c], creator: a, setupEndsSlot: "1000" };

describe("a single administrator", () => {
  it("is just a key, and needs no extra parts", () => {
    expect(adminCredential({ keyHash: a })).toEqual({ kind: "key", hash: a });
    expect(adminScript({ keyHash: a })).toEqual({ type: "sig", keyHash: a });
    expect(adminParts({ keyHash: a }, { signers: [] }, 0)).toEqual([]);
  });
});

describe("a shared administrator", () => {
  it("is the hash of a script: the creator until the deadline, or enough of the listed people", () => {
    expect(sharedAdminScript(shared)).toEqual({
      type: "any",
      scripts: [
        { type: "all", scripts: [{ type: "sig", keyHash: a }, { type: "before", slot: "1000" }] },
        { type: "atLeast", required: 2, scripts: [a, b, c].map((keyHash) => ({ type: "sig", keyHash })) },
      ],
    });
    expect(adminCredential({ keyHash: a, shared })).toEqual({ kind: "script", hash: resolveNativeScriptHash(sharedAdminScript(shared)) });
  });

  it("changes address when anything about it changes", () => {
    const hash = (s: SharedAdmin) => adminCredential({ keyHash: a, shared: s }).hash;
    expect(new Set([hash(shared), hash({ ...shared, threshold: 3 }), hash({ ...shared, setupEndsSlot: "1001" }), hash({ ...shared, keyHashes: [a, b] })]).size).toBe(4);
  });

  it("refuses arrangements that are not shared at all", () => {
    expect(sharedAdminProblems(shared)).toEqual([]);
    expect(sharedAdminProblems({ ...shared, threshold: 1 })).not.toEqual([]);
    expect(sharedAdminProblems({ ...shared, threshold: 4 })).not.toEqual([]);
    expect(sharedAdminProblems({ ...shared, keyHashes: [a, a] })).not.toEqual([]);
    expect(sharedAdminProblems({ ...shared, creator: stranger })).not.toEqual([]);
  });

  it("will not build a change with too few or unknown signers", () => {
    expect(() => adminParts({ keyHash: a, shared }, { signers: [b] }, 0)).toThrow(/2 administrators/);
    expect(() => adminParts({ keyHash: a, shared }, { signers: [b, b] }, 0)).toThrow(/2 administrators/);
    expect(() => adminParts({ keyHash: a, shared }, { signers: [b, stranger] }, 0)).toThrow(/not an administrator/);
    expect(adminParts({ keyHash: a, shared }, { signers: [b, c] }, 0)).toHaveLength(3);
  });

  it("limits a creator-only transaction to before the deadline", () => {
    expect(adminParts({ keyHash: a, shared }, { setup: true }, 0)).toHaveLength(3);
  });
});
