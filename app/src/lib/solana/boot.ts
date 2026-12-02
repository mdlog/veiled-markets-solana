// Imported first by main.tsx: the browser globals the Solana libraries expect, before any page module runs.
//
// NEAR-origin: src/lib/near/boot.ts (which installed the Aleo REST shim over NEAR) and web/src/lib/buffer-global.ts.
import { Buffer } from 'buffer';

// The SDK's program client (instruction builders, account decoders) uses Node's global Buffer, as web3.js does.
const g = globalThis as unknown as {
  global?: unknown;
  Buffer?: typeof Buffer;
  process?: { env: Record<string, string | undefined>; nextTick?: unknown };
};
if (!g.global) g.global = globalThis;
if (!g.Buffer) g.Buffer = Buffer;
if (!g.process) g.process = { env: {}, nextTick: (fn: (...a: unknown[]) => void, ...a: unknown[]) => queueMicrotask(() => fn(...a)) };
