// @veiled/sdk: the shared TypeScript SDK of Veiled Markets on Solana (ARCHITECTURE.md §9).
// Each module is also its own entry point (`@veiled/sdk/notes`, `/memo`, `/ext`, `/tree`, `/spend`, `/prover`,
// `/prover-worker`, `/wallet`, `/program`, `/pmamm`, `/api`). The root re-exports them as namespaces, so names never
// collide across modules: `import { notes, prover } from '@veiled/sdk'`.
export * as bytes from './bytes.js';
export * as constants from './constants.js';
export * as notes from './notes.js';
export * as memo from './memo.js';
export * as ext from './ext.js';
export * as tree from './tree.js';
export * as spend from './spend.js';
export * as prover from './prover.js';
export * as wallet from './wallet.js';
export * as program from './program/index.js';
export * as pmamm from './pmamm/index.js';
export * as api from './api/index.js';
export * as venue from './venue/index.js';

// The most used names, flat (all unique across the modules above).
export { ACTION, CLUSTER, KEY_MESSAGE, KIND, LP_CLASS, SIDE, TREE_DEPTH, VENUE_PROGRAM_ID } from './constants.js';
export { commitment, deriveKeys, inner, keyMessageBytes, nullifier, origin, ownerBlind, verifyKeySignature } from './notes.js';
export { decryptMemo, encryptMemo } from './memo.js';
export { encodeExt, extDataHash } from './ext.js';
export { IncrementalTree, TreeSet } from './tree.js';
export { buildSpendInputs, createWorkerProver, proofFrom128, proofTo128, proofTo256 } from './spend.js';
export { proveSpend, verifySpendProof } from './prover.js';
export {
  isUnknownRootError, planTransact, prepareDeposit, proveAndSubmit, rebasePlan, scanNotes, selectInputs, selectNotes, withProof,
} from './wallet.js';
