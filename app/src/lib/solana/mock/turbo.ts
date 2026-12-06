// The demo turbo rounds (?source=mock): the keeper's SOL, BTC, ETH and LINK rounds on Chainlink feeds, simulated in
// this browser so the turbo pages run offline. It answers what /v1/venue/rounds and /v1/venue/turbo/feeds answer on devnet, in the same shapes, and
// applies the program's rules (solana/programs/veiled_venue/REPORT.md, turbo): a 0.5 % fee on each bet, bets refused
// from `betting_deadline` (close − duration/5), UP only on a strictly higher close (a tie is DOWN), a winning side with
// no stake cancels the round, and a claim pays `stake × pool / winning stake` (the stake back on a cancel).
//
// Demo differences, so a demo (and the e2e) can walk a round from bet to claim: rounds last 90 s instead of 300 s,
// the "keeper" settles 3 s after the close, and every round has a seeded pool from other bettors. The price is a
// deterministic curve of time, so every tab sees the same rounds; like a devnet Chainlink feed it publishes a new
// answer every 3 s (8 decimals, no confidence interval), the open price is the latest answer at the open and the close
// the first one at or after the close. The round ids, PDAs and note asset ids are the real
// ones (the SDK's roundId / turboRoundPda / assetIdFromHash), so planTransact's round check runs unchanged.
import type { TurboFeed, TurboPrice, TurboRoundStatus } from '@veiled/sdk/api/types';
import { decodeBase58 } from '../base58';
import { DataError } from '../errors';
import { toHex } from '../hex';
import { CHAINLINK_DEVNET_FEEDS, type TurboRoundView } from '../turbo-oracle';
import { venueIds, venueTurbo } from '../venue-sdk';
import { mockChain } from './chain';
import { mulberry32 } from './fixtures';

export const MOCK_TURBO_DURATION = 90;
/** The Chainlink feeds' close window (seconds after the close a price may be published). */
const CLOSE_WINDOW = 30;
const SETTLE_DELAY = 3;
const EXPO = -8;
/** A devnet Chainlink feed publishes about every 3 s; the demo's answers land on seconds ≡ 1 (mod 3). */
const TICK = 3;
const tickAtOrBefore = (t: number) => t - (((t - 1) % TICK) + TICK) % TICK;
const tickAtOrAfter = (t: number) => tickAtOrBefore(t + TICK - 1);
const now = () => Math.floor(Date.now() / 1000);

interface SymbolSpec {
  symbol: string;
  base: number;
  /** The Chainlink feed account devnet's turbo feed reads (owned by the Chainlink store program). */
  priceAccount: string;
  /** A Chainlink feed's id is its price account's own 32 bytes, in hex. */
  feedId: string;
  seed: number;
}

const chainlinkSpec = (symbol: string, base: number, seed: number): SymbolSpec => {
  const priceAccount = CHAINLINK_DEVNET_FEEDS[symbol];
  return { symbol, base, priceAccount, feedId: toHex(decodeBase58(priceAccount)), seed };
};

export const MOCK_TURBO_SYMBOLS: readonly SymbolSpec[] = [
  chainlinkSpec('SOL', 186.4, 11),
  chainlinkSpec('BTC', 91_850, 23),
  chainlinkSpec('ETH', 3_140, 31),
  chainlinkSpec('LINK', 14.2, 41),
];

const specOf = (symbol: string): SymbolSpec => {
  const s = MOCK_TURBO_SYMBOLS.find((x) => x.symbol === symbol.toUpperCase());
  if (!s) throw new DataError('not-found', `No turbo feed for ${symbol} on the demo venue.`);
  return s;
};

/** The demo price at a second: a few slow waves around the base, the same in every tab. */
export function mockTurboPrice(symbol: string, t: number): number {
  const s = specOf(symbol);
  const x = t + s.seed * 1000;
  const wave = 0.0032 * Math.sin(x / 47) + 0.0021 * Math.sin(x / 13.7 + s.seed) + 0.0009 * Math.sin(x / 3.1);
  return s.base * (1 + wave);
}

/** A Chainlink answer in the API's price shape: 8 decimals, conf 0, published at `publishTime`. */
function chainlinkPrice(value: number, publishTime: number): TurboPrice {
  const raw = BigInt(Math.round(value * 1e8));
  const whole = raw / 100_000_000n;
  const frac = (raw % 100_000_000n).toString().padStart(8, '0');
  return { price: raw.toString(), conf: '0', expo: EXPO, value: `${whole}.${frac}`, publish_time: publishTime };
}

/** The feed's answer at a second: the latest one published at or before it. */
const answerAt = (symbol: string, t: number): TurboPrice => {
  const at = tickAtOrBefore(t);
  return chainlinkPrice(mockTurboPrice(symbol, at), at);
};

// ------------------------------------------------------------------ state (inside the demo chain)

interface Side { up: string; down: string }
export interface MockTurboState {
  /** Bets placed in this browser, per round PDA: net stakes and counts per side, and the fees. */
  bets: Record<string, { stake: Side; count: { up: number; down: number }; fees: string }>;
  /** Stake claimed per side and USDC paid out, per round PDA. */
  claims: Record<string, { claimed: Side; paid: string }>;
  /** Demo controls: rounds the venue admin cancelled before their settle. */
  cancelled: Record<string, true>;
}

export function mockTurbo(): MockTurboState {
  const raw = (mockChain.get() as { turbo?: MockTurboState }).turbo;
  return { bets: raw?.bets ?? {}, claims: raw?.claims ?? {}, cancelled: raw?.cancelled ?? {} };
}

function updateTurbo<T>(fn: (t: MockTurboState) => T): T {
  const t = mockTurbo();
  const out = fn(t);
  mockChain.update((s) => {
    (s as { turbo?: MockTurboState }).turbo = t;
  });
  return out;
}

// ------------------------------------------------------------------ rounds

interface RoundKey { symbol: string; openTs: number; pda: string; roundId: string; assetId: string }
const keys = new Map<string, RoundKey>();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

function keyOf(symbol: string, openTs: number): RoundKey {
  const id = `${symbol}:${openTs}`;
  const hit = keys.get(id);
  if (hit) return hit;
  const rid = venueIds.roundId(symbol, BigInt(openTs));
  const k = { symbol, openTs, pda: venueIds.turboRoundPda(rid).toBase58(), roundId: hex(rid), assetId: venueIds.assetIdFromHash(rid).toString() };
  keys.set(id, k);
  keys.set(k.pda, k);
  keys.set(k.roundId, k);
  return k;
}

/** Other bettors' stakes, seeded per round (micro-USDC per side). */
function seeded(k: RoundKey): { up: bigint; down: bigint; betsUp: number; betsDown: number } {
  const r = mulberry32(k.openTs + specOf(k.symbol).seed * 7);
  const side = () => BigInt(Math.floor(15 + r() * 120)) * 1_000_000n;
  return { up: side(), down: side(), betsUp: 2 + Math.floor(r() * 6), betsDown: 2 + Math.floor(r() * 6) };
}

const big = (s: string | undefined) => BigInt(s ?? '0');

function roundOf(k: RoundKey, at = now()): TurboRoundView {
  const t = mockTurbo();
  const closeTs = k.openTs + MOCK_TURBO_DURATION;
  const deadline = Number(venueTurbo.bettingDeadline(BigInt(k.openTs), BigInt(closeTs)));
  const seed = seeded(k);
  const mine = t.bets[k.pda];
  const up = seed.up + big(mine?.stake.up);
  const down = seed.down + big(mine?.stake.down);
  const fees = ((seed.up + seed.down) * venueTurbo.TURBO_FEE_BPS) / (venueTurbo.FEE_DENOMINATOR - venueTurbo.TURBO_FEE_BPS) + big(mine?.fees);
  const open = answerAt(k.symbol, k.openTs);
  let status: TurboRoundStatus = 'active';
  let winner: 'up' | 'down' | null = null;
  let close: TurboPrice | null = null;
  let payoutRatio: number | null = null;
  if (t.cancelled[k.pda]) status = 'cancelled';
  else if (at >= closeTs + SETTLE_DELAY) {
    // The first answer published at or after the close (well inside the close window).
    const closeAt = tickAtOrAfter(closeTs);
    close = chainlinkPrice(mockTurboPrice(k.symbol, closeAt), closeAt);
    const settled = venueTurbo.closeTurboRound(BigInt(open.price), BigInt(close.price), up, down);
    winner = settled.winner === venueTurbo.TURBO_UP ? 'up' : 'down';
    status = settled.status === venueTurbo.TURBO_RESOLVED ? 'resolved' : 'cancelled';
    if (status === 'resolved') payoutRatio = Number(settled.payoutPool) / Number(settled.winningStake);
  }
  const claims = t.claims[k.pda];
  return {
    round: k.pda,
    round_id: k.roundId,
    asset_id: k.assetId,
    symbol: k.symbol,
    price_account: specOf(k.symbol).priceAccount,
    feed_id: specOf(k.symbol).feedId,
    oracle: 'chainlink',
    status,
    winner,
    open_ts: k.openTs,
    close_ts: closeTs,
    betting_deadline: deadline,
    close_window: CLOSE_WINDOW,
    betting_open: status === 'active' && at < deadline,
    open_price: open,
    close_price: close,
    pools: { up: up.toString(), down: down.toString() },
    bets: { up: seed.betsUp + (mine?.count.up ?? 0), down: seed.betsDown + (mine?.count.down ?? 0) },
    fee_pot: fees.toString(),
    payout_ratio: payoutRatio,
    claimed: { up: claims?.claimed.up ?? '0', down: claims?.claimed.down ?? '0' },
    paid_out: claims?.paid ?? '0',
    closed: false,
    live: true,
  };
}

/** The demo rounds, newest first (the API's order). */
export function mockTurboRounds(f: { symbol?: string; status?: TurboRoundStatus; offset?: number; limit?: number } = {}): TurboRoundView[] {
  const at = now();
  const latest = Math.floor(at / MOCK_TURBO_DURATION) * MOCK_TURBO_DURATION;
  const symbols = f.symbol ? [specOf(f.symbol).symbol] : MOCK_TURBO_SYMBOLS.map((s) => s.symbol);
  const offset = f.offset ?? 0;
  const limit = f.limit ?? 50;
  const out: TurboRoundView[] = [];
  // Enough rounds back to fill the page after the status filter (a demo day at most).
  for (let i = 0; out.length < offset + limit && i < 960; i++) {
    for (const symbol of symbols) {
      const r = roundOf(keyOf(symbol, latest - i * MOCK_TURBO_DURATION), at);
      if (!f.status || r.status === f.status) out.push(r);
    }
  }
  return out.slice(offset, offset + limit);
}

/** One demo round by PDA or 64-hex round id, or null. */
export function mockTurboRound(id: string): TurboRoundView | null {
  let k = keys.get(id);
  if (!k) {
    const latest = Math.floor(now() / MOCK_TURBO_DURATION) * MOCK_TURBO_DURATION;
    for (let i = 0; !k && i < 240; i++) {
      for (const s of MOCK_TURBO_SYMBOLS) {
        const c = keyOf(s.symbol, latest - i * MOCK_TURBO_DURATION);
        if (c.pda === id || c.roundId === id) k = c;
      }
    }
  }
  return k ? roundOf(k) : null;
}

/** The demo feeds, with the latest answer now (Chainlink: no confidence interval, no verification level, no Hermes). */
export function mockTurboFeeds(): (Omit<TurboFeed, 'price'> & { oracle: 'chainlink'; price: (TurboPrice & { age_sec: number; verification: null }) | null })[] {
  const at = now();
  return MOCK_TURBO_SYMBOLS.map((s) => ({
    feed: venueIds.turboFeedPda(s.symbol).toBase58(),
    symbol: s.symbol,
    price_account: s.priceAccount,
    feed_id: s.feedId,
    duration: MOCK_TURBO_DURATION,
    close_window: CLOSE_WINDOW,
    enabled: true,
    oracle: 'chainlink' as const,
    price: { ...answerAt(s.symbol, at), age_sec: at - tickAtOrBefore(at), verification: null },
    price_error: null,
    live: null,
  }));
}

// ------------------------------------------------------------------ the program's turbo rules (execute 12 and 13)

const refuse = (name: string, words: string): never => {
  throw new DataError('relayer-refused', words, `The program would refuse it (${name}). Nothing was spent.`);
};

/** TURBO_BET: `amount` USDC (already less the relayer fee) on a side; returns the net stake the note holds. */
export function mockTurboBet(p: { round: string; side: number; amount: bigint; dryRun?: boolean }): bigint {
  const r = mockTurboRound(p.round);
  if (!r) return refuse('TurboBadRound', 'This turbo round is not on the demo venue.');
  if (p.side !== 1 && p.side !== 2) return refuse('BadSide', 'Pick UP or DOWN.');
  if (!r.betting_open) return refuse('TurboBettingClosed', 'Betting on this round has closed. Bet on the next round.');
  if (p.amount < venueTurbo.TURBO_MIN_TRADE) return refuse('TurboMinTrade', 'The bet is below the minimum of 0.001 USDC after the relayer fee.');
  const stake = venueTurbo.turboStake(p.amount);
  if (p.dryRun) return stake;
  updateTurbo((t) => {
    const b = t.bets[r.round] ?? { stake: { up: '0', down: '0' }, count: { up: 0, down: 0 }, fees: '0' };
    const key = p.side === 1 ? 'up' : 'down';
    b.stake[key] = (big(b.stake[key]) + stake).toString();
    b.count[key] += 1;
    b.fees = (big(b.fees) + (p.amount - stake)).toString();
    t.bets[r.round] = b;
  });
  return stake;
}

/** TURBO_CLAIM: what `stake` on `side` pays now (USDC before the relayer fee); refuses as the program does. */
export function mockTurboClaim(p: { round: string; side: number; stake: bigint; dryRun?: boolean }): bigint {
  const r = mockTurboRound(p.round);
  if (!r) return refuse('TurboBadRound', 'This turbo round is not on the demo venue.');
  if (r.status === 'active') return refuse('TurboNotSettled', 'This round is not settled yet. Claim once it is.');
  const status = r.status === 'resolved' ? venueTurbo.TURBO_RESOLVED : venueTurbo.TURBO_CANCELLED;
  let paid: bigint;
  try {
    paid = venueTurbo.turboClaimAmount({
      status,
      side: p.side,
      winningOutcome: r.winner === 'up' ? 1 : 2,
      stake: p.stake,
      totalUp: BigInt(r.pools.up),
      totalDown: BigInt(r.pools.down),
      payoutPool: BigInt(r.pools.up) + BigInt(r.pools.down),
    });
  } catch {
    return refuse('TurboNotWinner', 'This side lost the round: it pays nothing.');
  }
  if (p.dryRun) return paid;
  updateTurbo((t) => {
    const c = t.claims[r.round] ?? { claimed: { up: '0', down: '0' }, paid: '0' };
    const key = p.side === 1 ? 'up' : 'down';
    c.claimed[key] = (big(c.claimed[key]) + p.stake).toString();
    c.paid = (big(c.paid) + paid).toString();
    t.claims[r.round] = c;
  });
  return paid;
}

/** Demo control: the venue admin cancels a round before its settle (`cancel_round`); every stake refunds. */
export function mockCancelTurboRound(round: string): void {
  const r = mockTurboRound(round);
  if (!r || r.status !== 'active') return refuse('TurboBadStatus', 'Only an unsettled round can be cancelled.');
  updateTurbo((t) => {
    t.cancelled[r.round] = true;
  });
}
