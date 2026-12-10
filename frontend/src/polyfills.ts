// The chain library (loaded only on the approval screen) expects Node's Buffer.
import { Buffer } from "buffer";

const g = globalThis as unknown as { Buffer?: typeof Buffer; global?: unknown };
g.Buffer ??= Buffer;
g.global ??= globalThis;
