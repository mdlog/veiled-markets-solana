// Program-side constants (ARCHITECTURE §2, §5): program IDs, PDA seeds, limits, error codes. Values mirror
// solana/programs/veiled/src/constants.rs; the IDL (./idl.ts) is the source for discriminators and error codes.
import { IDL } from './idl.js';

export const PROGRAM_ID = IDL.address;
export const PMAMM_PROGRAM_ID = 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y';
/** pm-AMM protocol DAO: owner of the `dao_usdc` fee account pm-AMM checks in `swap`. */
export const PMAMM_DAO = '4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph';
export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const ASSOCIATED_TOKEN_PROGRAM_ID = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const METADATA_PROGRAM_ID = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
export const SYSTEM_PROGRAM_ID = '11111111111111111111111111111111';
export const ED25519_PROGRAM_ID = 'Ed25519SigVerify111111111111111111111111111';
export const COMPUTE_BUDGET_PROGRAM_ID = 'ComputeBudget111111111111111111111111111111';
export const INSTRUCTIONS_SYSVAR_ID = 'Sysvar1nstructions1111111111111111111111111';
export const RENT_SYSVAR_ID = 'SysvarRent111111111111111111111111111111111';

/** PDA seeds of the veiled program (§5.1). */
export const SEEDS = {
  config: 'config',
  tree: 'tree',
  authority: 'authority',
  poolUsdc: 'usdc',
  treasury: 'treasury',
  marketRecord: 'mkt',
  position: 'pos',
  nullifier: 'nf',
  depositor: 'dep',
  /** Anchor event-cpi: signer of the program's event self-CPIs. */
  eventAuthority: '__event_authority',
} as const;

/**
 * Anchor event-cpi tag: `Deposited`, `Leaves`, `Withdrawn` and `Settled` are emitted as a self-CPI whose data is
 * EVENT_IX_TAG (8 bytes, = u64 0x1d9acb512ea545e4 LE) || event discriminator || Borsh fields, signed by the event
 * authority PDA (§12). `MarketRegistered` and `ConfigChanged` remain "Program data:" log events.
 */
export const EVENT_IX_TAG = Uint8Array.from([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);

/** Largest memo the program accepts. */
export const MAX_MEMO = 96;
/**
 * Screening attestation (§7 A1, §12 I-01):
 * "veiled-screen-v1" || program_id(32) || subject(32) || expires_at i64 LE || cluster u8 (89 bytes).
 */
export const SCREEN_DOMAIN = 'veiled-screen-v1';
export const SCREEN_MESSAGE_BYTES = 89;
/** Bounds of `Config.attestation_max_ttl` (seconds). */
export const MIN_ATTESTATION_TTL = 300;
export const MAX_ATTESTATION_TTL = 86_400;

/** Compressed Groth16 proof: A (negated, G1 32) || B (G2 64) || C (G1 32), big-endian (§5). */
export const PROOF_BYTES = 128;
/** Merkle tree depth and leaves per tree. */
export const TREE_DEPTH = 20;
export const TREE_CAPACITY = 2 ** 20;
/** Recent roots kept per tree (§12 F-03). */
export const ROOT_HISTORY = 2048;
/** Size of a Tree account and the per-instruction growth step of `advance_tree` (§12 F-02). */
export const TREE_ACCOUNT_BYTES = 66_880;
export const TREE_GROWTH_BYTES = 10_240;
/** `advance_tree(active + 1)` is allowed once the active tree has at most this many free leaves. */
export const ROLLOVER_MARGIN = 131_072;
/** Fee bounds (§12 F-01): every fee goes to Treasury USDC and `min_fee ≤ fee ≤ max_fee ≤ MAX_FEE_CEILING`. */
export const MAX_FEE_CEILING = 1_000_000;
/** `valid_until ≤ now + MAX_VALID_FOR` (§12 I-07). */
export const MAX_VALID_FOR = 3_600;
/** Delay between `propose_config` and `apply_config`, by cluster tag (§12 F-04). */
export const CONFIG_TIMELOCK: Readonly<Record<number, number>> = Object.freeze({ 1: 600, 2: 259_200, 3: 0 });
/** Compute-unit limit a relayer should request for `transact` (worst-case BUY measured < 0.9M). */
export const TRANSACT_COMPUTE_UNITS = 1_200_000;

/** Custom error codes of the program (`6000 + n`), by name. */
export const ERRORS: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(IDL.errors.map((e) => [e.name, e.code])),
);

/** Name and message of a custom error code, if it is one of the program's. */
export function errorName(code: number): { name: string; msg: string } | null {
  const e = IDL.errors.find((x) => x.code === code);
  return e ? { name: e.name, msg: e.msg } : null;
}
