// Protocol constants of note scheme v2 (ARCHITECTURE §2, §3, §5, §6). Changing any of these changes every key,
// commitment or hash: they are part of the on-chain contract.

/** Depth of the commitment tree. */
export const TREE_DEPTH = 20;
/** The program keeps this many recent roots per tree; a proof must use one of them (§12, F-03). */
export const ROOT_HISTORY = 2048;

/** Upper bound of `Config.max_fee` (micro-USDC, 1 USDC); the program rejects any fee above `Config.max_fee` (§12, F-01). */
export const MAX_FEE_CEILING = 1_000_000n;
/** `valid_until` may be at most this many seconds after the cluster clock (§12, I-07). */
export const MAX_VALID_FOR = 3_600n;
/** What planTransact uses when no `validUntil` is given: leaves room for proving, relaying and clock skew. */
export const DEFAULT_VALID_FOR = 600n;

/**
 * The exact message the wallet signs (Solana `signMessage`) to derive the note keys. Changing one character gives
 * every user a different key and hides their existing notes.
 */
export const KEY_MESSAGE = 'Veiled Markets: unlock my private balance on Solana.\nNo transaction. Version 2.';

/** Note kinds. EVIDENCE (7): an evidence item's stake `(7, item_id, 0)` (docs/solana/EVIDENCE-DESIGN.md §3.4). */
export const KIND = { USDC: 1, SHARES: 2, LP: 3, TURBO: 4, PARLAY: 5, VENUE_SHARES: 6, EVIDENCE: 7 } as const;
export type Kind = (typeof KIND)[keyof typeof KIND];

/** Program id of the `veiled_venue` program (NEAR-PORT §2.1/§2.2, invariant V5). */
export const VENUE_PROGRAM_ID = '8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos';

/** `asset` of a USDC balance note. Shares notes use the pm-AMM market_id. */
export const USDC_ASSET = 1n;

export const SIDE = { YES: 1, NO: 2 } as const;
export type Side = (typeof SIDE)[keyof typeof SIDE];

/**
 * The LP note's sub is its class: LP_ADD mints REGULAR units, MKT_CREATE the creator's FOUNDER units, which alone earn
 * the venue's creator fee (`Market.founder_lp`). LP_WITHDRAW's side names the class it spends.
 */
export const LP_CLASS = { REGULAR: 0, FOUNDER: 1 } as const;
export type LpClass = (typeof LP_CLASS)[keyof typeof LP_CLASS];

export const ACTION = {
  BUY: 1, SELL: 2, REDEEM: 3, WITHDRAW: 4,
  MKT_BUY: 5, MKT_SELL: 6, MKT_REDEEM: 7, MKT_REFUND: 8, LP_ADD: 9, LP_WITHDRAW: 10, MKT_CREATE: 11,
  TURBO_BET: 12, TURBO_CLAIM: 13, PARLAY_BUY: 14, PARLAY_CLAIM: 15, EVIDENCE_COMMIT: 16, EVIDENCE_CLAIM: 17,
} as const;
export type Action = (typeof ACTION)[keyof typeof ACTION];

export const CLUSTER = { devnet: 1, mainnet: 2, localnet: 3 } as const;
export type ClusterCode = (typeof CLUSTER)[keyof typeof CLUSTER];

export const EXT_DOMAIN = 'veiled-v2';
export const EXT_VERSION = 2;

export const MEMO_VERSION = 2;
/** version 1 + kind 1 + asset 8 + sub 1 + amount 8 + blinding 32 */
export const MEMO_PLAINTEXT_BYTES = 51;
/** iv 12 + ciphertext 51 + tag 16 */
export const MEMO_BYTES = 79;
/** Upper bound the program accepts per memo. */
export const MEMO_MAX_BYTES = 96;

/** Public signal order of spend_v2 (ARCHITECTURE §4). */
export const PUBLIC_SIGNALS = [
  'root',
  'nullifier1',
  'nullifier2',
  'changeCommitment',
  'kind',
  'asset',
  'sub',
  'outAmount',
  'extDataHash',
  'mintOwnerBlind',
  'revealOrigin',
  'originOut',
] as const;
export type PublicSignalName = (typeof PUBLIC_SIGNALS)[number];
