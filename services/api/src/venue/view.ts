// Venue market wire views (packages/sdk/src/api/types.ts, I-4): live Market accounts joined with the posted metadata
// (by hash; none = "unlisted") and the indexed trades.
import { PublicKey } from '@solana/web3.js';
import type { VenueMetadataRow, VenueTradeRow } from '../db/repository.js';
import type { VenueMarketDetailResponse, VenueMarketSummary, VenueMetadata, VenueQuoteResponse, VenueStatus, VenueTrade } from '../sdk.js';
import { badRequest } from '../util/errors.js';
import { isPubkey } from '../util/bytes.js';
import { VENUE_PAUSE, VENUE_STATUS, VENUE_STATUS_NAMES, type VenueConfigInfo, type VenueMarket, type VenueProgram } from './program.js';
import { pricesOf, withSlippage, type VenueQuote } from './quote.js';

const s = (v: bigint) => v.toString();
const first = (r: readonly bigint[], n: number) => r.slice(0, n).map(s);

export const statusName = (code: number): VenueStatus => VENUE_STATUS_NAMES[code] ?? 'closed';
export const VENUE_STATUS_FILTERS = new Set<string>(Object.values(VENUE_STATUS_NAMES));

/** The stored canonical JSON back as a document (null when no metadata was posted for the market's hash). */
export function metadataDoc(row: VenueMetadataRow | null | undefined): VenueMetadata | null {
  return row ? (JSON.parse(row.body) as VenueMetadata) : null;
}

export function venueSummary(m: VenueMarket, meta: VenueMetadataRow | null | undefined, volume: string | undefined): VenueMarketSummary {
  return {
    market: m.address,
    market_id: s(m.id),
    n: m.n,
    status: statusName(m.status),
    winner: m.status === VENUE_STATUS.RESOLVED && m.winner >= 1 ? m.winner : null,
    listed: !!meta,
    metadata_hash: m.metadataHash,
    metadata: metadataDoc(meta),
    prices: pricesOf(m),
    reserves: first(m.reserves, m.n),
    total_lp: s(m.totalLp),
    collateral: s(m.marketCredits),
    close_ts: m.closeTs,
    resolution_deadline: m.resolutionDeadline,
    created_at: m.createdAt,
    resolved_at: m.resolvedAt > 0 ? m.resolvedAt : null,
    trades: s(m.trades),
    volume: volume ?? '0',
  };
}

export function venueTrade(t: VenueTradeRow): VenueTrade {
  return {
    signature: t.signature,
    outcome: t.outcome,
    direction: t.direction === 2 ? 'sell' : 'buy',
    usdc: t.usdc,
    shares: t.shares,
    fees: { protocol: t.feeProtocol, creator: t.feeCreator, lp: t.feeLp },
    reserves_after: t.reserves,
    slot: t.slot,
    block_time: t.blockTime,
  };
}

/** Status ACTIVE and before close_ts less the relayer's margin: what the relayer accepts for buy, sell and LP add. */
export const tradingOpen = (m: VenueMarket, now: number, marginSec: number): boolean => m.status === VENUE_STATUS.ACTIVE && now < m.closeTs - marginSec;

export function venueDetail(
  m: VenueMarket,
  cfg: VenueConfigInfo | null,
  meta: VenueMetadataRow | null,
  trades: VenueTradeRow[],
  volume: string | undefined,
  o: { now: number; marginSec: number },
): VenueMarketDetailResponse {
  const open = tradingOpen(m, o.now, o.marginSec);
  const liquidity = m.reserves.reduce((a, b) => a + b, 0n);
  return {
    ...venueSummary(m, meta, volume),
    outcome_collateral: first(m.outcomeCollateral, m.n),
    outcome_shares: first(m.outcomeShares, m.n),
    trader_collateral: s(m.traderCollateral),
    fees: { protocol: s(m.protocolFees), creator: s(m.creatorFees), lp: s(m.lpFees) },
    refunds_owed: s(m.refundsOwed),
    voting_deadline: m.votingDeadline > 0 ? m.votingDeadline : null,
    dispute_deadline: m.disputeDeadline > 0 ? m.disputeDeadline : null,
    trading_open: open,
    max_buy: open && cfg ? s((BigInt(cfg.maxBuyBps) * liquidity) / 10_000n) : null,
    venue: cfg
      ? {
          protocol_fee_bps: cfg.protocolFeeBps,
          creator_fee_bps: cfg.creatorFeeBps,
          lp_fee_bps: cfg.lpFeeBps,
          min_trade: s(cfg.minTrade),
          min_liquidity: s(cfg.minLiquidity),
          max_buy_bps: cfg.maxBuyBps,
          paused: {
            trading: (cfg.paused & VENUE_PAUSE.TRADING) !== 0,
            create: (cfg.paused & VENUE_PAUSE.CREATE) !== 0,
            lp_add: (cfg.paused & VENUE_PAUSE.LP_ADD) !== 0,
          },
          winner_claim_priority: cfg.winnerClaimPriority,
        }
      : null,
    recent_trades: trades.map(venueTrade),
  };
}

export function venueQuoteView(market: string, q: VenueQuote, slippageBps: number): VenueQuoteResponse {
  const minOutput =
    q.action === 'redeem' || q.action === 'refund' ? 0n : q.action === 'sell' ? withSlippage(q.gross ?? 0n, slippageBps) : withSlippage(q.out, slippageBps);
  return {
    market,
    action: q.action,
    outcome: q.outcome,
    amount_in: s(q.amountIn),
    out: s(q.out),
    gross: q.gross === null ? null : s(q.gross),
    min_output: s(minOutput),
    slippage_bps: slippageBps,
    fees: { protocol: s(q.fees.protocol), creator: s(q.fees.creator), lp: s(q.fees.lp) },
    prices_before: q.pricesBefore.map((b) => b / 10_000),
    prices_after: q.pricesAfter.map((b) => b / 10_000),
    avg_price: q.avgPrice,
  };
}

const U63_MAX = (1n << 63n) - 1n;

/** A market reference in a path or query: its PDA (base58) or its decimal market id (≤ 2^63 − 1). */
export function marketRef(v: unknown, program: VenueProgram, field = 'market'): PublicKey {
  if (typeof v === 'string' && /^\d{1,19}$/.test(v)) {
    const id = BigInt(v);
    if (id > U63_MAX) throw badRequest('bad_input', `${field}: a market id is at most 2^63 − 1`);
    return program.marketPda(id);
  }
  if (!isPubkey(v)) throw badRequest('bad_input', `${field} must be a venue Market address (base58) or a decimal market id`);
  return new PublicKey(v);
}
