// The chain library (loaded only on the approval screen) expects Node's Buffer
// and `process`. Some of its dependencies read `process.browser` and
// `process.version` while loading, and call `process.nextTick`.
import { Buffer } from "buffer";

type Proc = { browser: boolean; env: Record<string, string>; version: string; versions: Record<string, string>; nextTick(fn: (...a: unknown[]) => void, ...args: unknown[]): void };
const g = globalThis as unknown as { Buffer?: typeof Buffer; global?: unknown; process?: Proc };
g.Buffer ??= Buffer;
g.global ??= globalThis;
g.process ??= {
  browser: true,
  env: {},
  version: "",
  versions: {},
  nextTick: (fn, ...args) => void Promise.resolve().then(() => fn(...args)),
};
