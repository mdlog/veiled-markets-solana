// Decoders for the `veiled_venue` program's log events (NEAR-PORT §2.2, Stage 1). The venue uses `emit!`, so its
// events are `Program data:` log lines; they appear in the venue's own transactions (admin, close, resolve, cancel)
// and inside `veiled` transactions that CPI into it (private actions 5–11). Discriminators come from the venue IDL.
//
// A `Program data:` line counts only while the venue program is the innermost running program (the same rule as
// `parseEvents` for `veiled`), so no other program in the transaction can forge a venue event. A line whose
// discriminator this SDK does not know (an event of a later stage: Voted, Disputed, TurboBet, ...) is returned as
// `{ name: 'Unknown' }` with its raw bytes instead of being dropped or throwing.
import { PublicKey } from '@solana/web3.js';
import { type PublicKeyLike, equalBytes } from '../bytes.js';
import { VENUE_PROGRAM_ID } from '../constants.js';
import { Reader } from './borsh.js';
import { pk } from './pda.js';
import { VENUE_IDL } from './venue-idl.js';

export type VenueReserves = [bigint, bigint, bigint, bigint];

/** MKT_CREATE (action 11): a market was created with `liquidity` micro-USDC; `lp` units went to the creator. */
export interface MarketCreatedEvent {
  name: 'MarketCreated';
  market: PublicKey;
  marketId: bigint;
  /** Number of outcomes (2..4). */
  n: number;
  metadataHash: Uint8Array;
  closeTs: bigint;
  resolutionDeadline: bigint;
  liquidity: bigint;
  lp: bigint;
}
/** MKT_BUY (direction 1) or MKT_SELL (direction 2). `usdc` is the amount in (buy) or released (sell, before fees). */
export interface MarketTradedEvent {
  name: 'MarketTraded';
  market: PublicKey;
  outcome: number;
  direction: number;
  usdc: bigint;
  shares: bigint;
  /** Reserves after the trade. */
  reserves: VenueReserves;
  feeProtocol: bigint;
  feeCreator: bigint;
  feeLp: bigint;
}
/** LP_ADD (`added`) or LP_WITHDRAW. */
export interface LiquidityChangedEvent {
  name: 'LiquidityChanged';
  market: PublicKey;
  added: boolean;
  usdc: bigint;
  lp: bigint;
  totalLp: bigint;
  reserves: VenueReserves;
}
/** The winner was set; `by` is 1 admin, 2 vote, 3 committee. */
export interface ResolvedEvent {
  name: 'Resolved';
  market: PublicKey;
  winner: number;
  by: number;
}
export interface CancelledEvent {
  name: 'Cancelled';
  market: PublicKey;
}
/** A VenueConfig change (`field` names it: "initialized", "paused", "config_applied", ...). */
export interface VenueConfigChangedEvent {
  name: 'ConfigChanged';
  field: string;
}
/**
 * A venue log event this decoder cannot read: a later stage's event (its discriminator is not in this IDL), or a known
 * discriminator whose payload does not decode (`idlName` then names it). `data` is the whole payload.
 */
export interface UnknownVenueEvent {
  name: 'Unknown';
  discriminator: Uint8Array;
  data: Uint8Array;
  idlName: string | null;
}
export type KnownVenueEvent =
  | MarketCreatedEvent | MarketTradedEvent | LiquidityChangedEvent | ResolvedEvent | CancelledEvent | VenueConfigChangedEvent;
export type VenueEvent = KnownVenueEvent | UnknownVenueEvent;

/** Names of the venue events this SDK decodes (Stage 1). */
export const VENUE_EVENT_NAMES = ['MarketCreated', 'MarketTraded', 'LiquidityChanged', 'Resolved', 'Cancelled', 'ConfigChanged'] as const;

interface Named {
  name: string;
  discriminator: readonly number[];
}
const EVENTS = (VENUE_IDL.events as unknown as readonly Named[]).map((e) => ({ name: e.name, disc: Uint8Array.from(e.discriminator) }));

const key = (r: Reader) => new PublicKey(r.fixed(32));
const reserves = (r: Reader): VenueReserves => [r.u64(), r.u64(), r.u64(), r.u64()];

function decodeKnown(name: string, r: Reader): KnownVenueEvent | null {
  switch (name) {
    case 'MarketCreated':
      return {
        name, market: key(r), marketId: r.u64(), n: r.u8(), metadataHash: r.fixed(32), closeTs: r.i64(), resolutionDeadline: r.i64(),
        liquidity: r.u64(), lp: r.u64(),
      };
    case 'MarketTraded':
      return {
        name, market: key(r), outcome: r.u8(), direction: r.u8(), usdc: r.u64(), shares: r.u64(), reserves: reserves(r),
        feeProtocol: r.u64(), feeCreator: r.u64(), feeLp: r.u64(),
      };
    case 'LiquidityChanged':
      return { name, market: key(r), added: r.bool(), usdc: r.u64(), lp: r.u64(), totalLp: r.u64(), reserves: reserves(r) };
    case 'Resolved':
      return { name, market: key(r), winner: r.u8(), by: r.u8() };
    case 'Cancelled':
      return { name, market: key(r) };
    case 'ConfigChanged':
      return { name, field: r.string() };
    default:
      return null;
  }
}

/** Decodes one venue event payload (discriminator + Borsh). Null only when it is shorter than a discriminator. */
export function decodeVenueEvent(data: Uint8Array): VenueEvent | null {
  if (data.length < 8) return null;
  const disc = data.slice(0, 8);
  const hit = EVENTS.find((e) => equalBytes(disc, e.disc));
  if (hit) {
    try {
      const ev = decodeKnown(hit.name, new Reader(data, 8));
      if (ev) return ev;
    } catch {
      // A layout this SDK does not know: kept raw below.
    }
  }
  return { name: 'Unknown', discriminator: disc, data: data.slice(), idlName: hit?.name ?? null };
}

const b64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * Venue events in `logs` (a transaction's `meta.logMessages`), in order: `Program data:` lines printed while the venue
 * program is the innermost running program. Works on the venue's own transactions and on `veiled` transactions that
 * CPI into it.
 */
export function parseVenueEvents(logs: readonly string[], programId: PublicKeyLike = VENUE_PROGRAM_ID): VenueEvent[] {
  const me = pk(programId).toBase58();
  const stack: string[] = [];
  const out: VenueEvent[] = [];
  for (const line of logs) {
    const inv = /^Program (\w+) invoke \[\d+\]$/.exec(line);
    if (inv) {
      stack.push(inv[1] as string);
      continue;
    }
    if (/^Program \w+ (success|failed)/.test(line)) {
      stack.pop();
      continue;
    }
    if (line.startsWith('Program data: ') && stack[stack.length - 1] === me) {
      let bytes: Uint8Array;
      try {
        bytes = b64(line.slice('Program data: '.length));
      } catch {
        continue;
      }
      const ev = decodeVenueEvent(bytes);
      if (ev) out.push(ev);
    }
  }
  return out;
}
