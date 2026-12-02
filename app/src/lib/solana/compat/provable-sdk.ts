// Stands in for the Aleo SDK in the flagged governance workspace (FEATURES.proposals = false).
//
// NEAR-origin: src/lib/near/compat/provable-sdk.ts, which stood in for the same package on NEAR. On Solana the Aleo
// SDK has no role: the few hashing helpers the governance code asks for are not provided, so it gets `undefined`
// back and takes its own fallback path (it returns null). Nothing is faked.
export const Field = {
  hashBhp256: undefined,
} as const;
