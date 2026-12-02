// The one place the service imports the shared SDK (packages/sdk, @veiled/sdk). Source imports by relative path:
// build.mjs keeps every npm package external, so their bare imports resolve from services/api/node_modules at
// runtime (one copy of @solana/web3.js); vitest.config.ts aliases web3.js to the same copy.
export * from '../../../packages/sdk/src/pmamm/index.js';
export type * from '../../../packages/sdk/src/api/types.js';
export { encodeExt, extDataHash, type ExtFields } from '../../../packages/sdk/src/ext.js';
export { origin } from '../../../packages/sdk/src/notes.js';
export { verifySpendProof, proofFrom256, terminateProver, type VerificationKey } from '../../../packages/sdk/src/prover.js';
export { PUBLIC_SIGNALS } from '../../../packages/sdk/src/constants.js';
// Workstream B's event decoder: the one used by the indexer, wallets and tests.
export { IDL as VEILED_IDL, eventsFromTransaction, type VeiledEvent } from '../../../packages/sdk/src/program/index.js';
