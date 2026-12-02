/**
 * The SDK's program client (instruction builders, account decoders) uses Node's global `Buffer`, as web3.js code
 * usually does. Browsers have none: install the `buffer` package's before that module loads.
 */
import { Buffer } from 'buffer'

/** Gives `target` a Buffer if it has none. */
export function ensureBuffer(target: { Buffer?: unknown }) {
  target.Buffer ??= Buffer
}

ensureBuffer(globalThis as { Buffer?: unknown })

/** The program client, with the global it needs. */
export const loadProgram = () => import('@veiled/sdk/program/index')
