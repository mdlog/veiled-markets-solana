// Program-derived addresses of the veiled program (§5.1) and the pm-AMM accounts a market uses.
import { sha256 } from '@noble/hashes/sha256';
import { PublicKey } from '@solana/web3.js';
import { type PublicKeyLike, pubkeyBytes, u64ToLeBytes } from '../bytes.js';
import { VENUE_PROGRAM_ID } from '../constants.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, METADATA_PROGRAM_ID, PMAMM_PROGRAM_ID, PROGRAM_ID, SEEDS, TOKEN_PROGRAM_ID,
} from './constants.js';

const enc = (s: string) => new TextEncoder().encode(s);

/** A PublicKey from any key form the SDK accepts (base58, 32 bytes, or an object with toBytes()). */
export const pk = (k: PublicKeyLike): PublicKey => (k instanceof PublicKey ? k : new PublicKey(pubkeyBytes(k)));

export const programId = (id: PublicKeyLike = PROGRAM_ID) => pk(id);

function find(seeds: Uint8Array[], program: PublicKeyLike): PublicKey {
  return PublicKey.findProgramAddressSync(seeds, pk(program))[0];
}

export const configPda = (program: PublicKeyLike = PROGRAM_ID) => find([enc(SEEDS.config)], program);
/** Tree `id`: PDA ["tree", id u32 LE] (§12 F-02). Config.active_tree receives new leaves; older trees stay readable. */
export const treePda = (id: number, program: PublicKeyLike = PROGRAM_ID) => {
  if (!Number.isInteger(id) || id < 0 || id > 0xffff_ffff) throw new RangeError('tree id must be a u32');
  const le = new Uint8Array(4);
  new DataView(le.buffer).setUint32(0, id, true);
  return find([enc(SEEDS.tree), le], program);
};
/** System-owned, data-less PDA that owns the pool token accounts and signs every pm-AMM CPI. */
export const authorityPda = (program: PublicKeyLike = PROGRAM_ID) => find([enc(SEEDS.authority)], program);
export const poolUsdcPda = (program: PublicKeyLike = PROGRAM_ID) => find([enc(SEEDS.poolUsdc)], program);
export const treasuryPda = (program: PublicKeyLike = PROGRAM_ID) => find([enc(SEEDS.treasury)], program);
export const marketRecordPda = (market: PublicKeyLike, program: PublicKeyLike = PROGRAM_ID) =>
  find([enc(SEEDS.marketRecord), pubkeyBytes(market)], program);
/** Pool outcome token account of `market` for `side` (1 YES, 2 NO). */
export const positionPda = (market: PublicKeyLike, side: number, program: PublicKeyLike = PROGRAM_ID) => {
  if (side !== 1 && side !== 2) throw new RangeError('side must be 1 (YES) or 2 (NO)');
  return find([enc(SEEDS.position), pubkeyBytes(market), Uint8Array.of(side)], program);
};
/** Spent marker of a nullifier (32-byte big-endian); existence = spent. Canonical bump only. */
export const nullifierPda = (nullifier: Uint8Array, program: PublicKeyLike = PROGRAM_ID) => {
  if (nullifier.length !== 32) throw new RangeError('nullifier must be 32 bytes');
  return find([enc(SEEDS.nullifier), nullifier], program);
};
/** Signer of the program's event self-CPIs (`emit_cpi!`); passed as `event_authority` to deposit/transact/settle. */
export const eventAuthorityPda = (program: PublicKeyLike = PROGRAM_ID) => find([enc(SEEDS.eventAuthority)], program);

/** Per-wallet deposit window (A2). */
export const depositorPda = (wallet: PublicKeyLike, program: PublicKeyLike = PROGRAM_ID) =>
  find([enc(SEEDS.depositor), pubkeyBytes(wallet)], program);

/** The canonical associated token account of `owner` for `mint` (classic SPL Token). */
export const associatedTokenAddress = (owner: PublicKeyLike, mint: PublicKeyLike) =>
  find([pubkeyBytes(owner), pubkeyBytes(TOKEN_PROGRAM_ID), pubkeyBytes(mint)], ASSOCIATED_TOKEN_PROGRAM_ID);

// ---------------------------------------------------------------- pm-AMM

export const pmammMarketPda = (marketId: bigint, pmamm: PublicKeyLike = PMAMM_PROGRAM_ID) =>
  find([enc('market'), u64ToLeBytes(marketId)], pmamm);

/** Accounts of one pm-AMM market plus the pool's accounts around it. */
export interface MarketAccounts {
  market: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  vault: PublicKey;
  record: PublicKey;
  poolYes: PublicKey;
  poolNo: PublicKey;
}

export function marketAccounts(market: PublicKeyLike, opts: { program?: PublicKeyLike; pmamm?: PublicKeyLike } = {}): MarketAccounts {
  const m = pk(market);
  const pm = opts.pmamm ?? PMAMM_PROGRAM_ID;
  const prog = opts.program ?? PROGRAM_ID;
  return {
    market: m,
    yesMint: find([enc('yes_mint'), m.toBytes()], pm),
    noMint: find([enc('no_mint'), m.toBytes()], pm),
    vault: find([enc('vault'), m.toBytes()], pm),
    record: marketRecordPda(m, prog),
    poolYes: positionPda(m, 1, prog),
    poolNo: positionPda(m, 2, prog),
  };
}

export const metadataPda = (mint: PublicKeyLike) =>
  find([enc('metadata'), pubkeyBytes(METADATA_PROGRAM_ID), pubkeyBytes(mint)], METADATA_PROGRAM_ID);

export const lpPositionPda = (market: PublicKeyLike, owner: PublicKeyLike, pmamm: PublicKeyLike = PMAMM_PROGRAM_ID) =>
  find([enc('lp'), pubkeyBytes(market), pubkeyBytes(owner)], pmamm);

// ---------------------------------------------------------------- venue parlays (actions 14–15)
// Byte for byte veiled_venue `src/parlay/constants.rs` (`globals_address`, `ticket_id`, `ticket_address`, `asset_id`)
// and `veiled`'s `venue::parlay_binding`, which re-derives the ticket before the CPI.

/** One leg of a slip: the venue market id and the outcome backed (1-based). */
export interface ParlayLegRef {
  marketId: bigint;
  outcome: number;
}

/** Legs per ticket (`MIN_LEGS` / `MAX_LEGS`). */
export const PARLAY_MIN_LEGS = 2;
export const PARLAY_MAX_LEGS = 4;

/** `["parlay"]` of the venue program: the ParlayGlobals account (pool, exposure, limits). */
export const parlayGlobalsPda = (venue: PublicKeyLike = VENUE_PROGRAM_ID) => find([enc('parlay')], venue);

/**
 * The ticket id: `sha256(id_1 u64 LE ‖ outcome_1 u8 ‖ … ‖ id_n u64 LE ‖ outcome_n u8 ‖ nf1)`, the legs in slip order
 * and `nf1` the 32-byte big-endian first nullifier of the PARLAY_BUY spend. 2–4 legs with outcomes 1–4, as `veiled`
 * requires (`BadOutcomeCount`, `BadRecipient`); the venue refuses a market twice later (`ParlayDuplicateLeg`).
 */
export function parlayTicketId(legs: readonly ParlayLegRef[], nf1: Uint8Array): Uint8Array {
  if (legs.length < PARLAY_MIN_LEGS || legs.length > PARLAY_MAX_LEGS) throw new RangeError('a parlay ticket has 2 to 4 legs');
  if (nf1.length !== 32) throw new RangeError('nf1 must be 32 bytes');
  const pre = new Uint8Array(legs.length * 9 + 32);
  legs.forEach((l, i) => {
    if (!Number.isInteger(l.outcome) || l.outcome < 1 || l.outcome > 4) throw new RangeError('a leg outcome must be 1..4');
    pre.set(u64ToLeBytes(l.marketId), i * 9);
    pre[i * 9 + 8] = l.outcome;
  });
  pre.set(nf1, legs.length * 9);
  return sha256(pre);
}

/** `["ticket", ticket_id]` of the venue program: where PARLAY_BUY creates the Ticket (`ext.market` of the proof). */
export const parlayTicketPda = (ticketId: Uint8Array, venue: PublicKeyLike = VENUE_PROGRAM_ID) => {
  if (ticketId.length !== 32) throw new RangeError('ticket id must be 32 bytes');
  return find([enc('ticket'), ticketId], venue);
};

/** The kind-5 note's `asset` of a ticket: the low 63 bits of the big-endian bytes 24..32 of its id (`asset_id`). */
export function parlayAssetId(ticketId: Uint8Array): bigint {
  if (ticketId.length !== 32) throw new RangeError('ticket id must be 32 bytes');
  return new DataView(ticketId.buffer, ticketId.byteOffset + 24, 8).getBigUint64(0, false) & ((1n << 63n) - 1n);
}
