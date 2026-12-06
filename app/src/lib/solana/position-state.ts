// Where a private position stands, as Portfolio's rows say it: open, owed (a claim or a refund), lost, or claimed.
// Pure: Portfolio's position rows (components/solana/PrivateAccount.tsx) and the header's notifications
// (lib/solana/notifications.ts) read the same market data through these, so the two never disagree on what is owed.
import type { VenueStatus } from '@veiled/sdk/api/types';
import type { PositionView } from './engine';
import { pledgeAction, type PledgeDue } from './launch';
import type { TurboDue } from './turbo';
import type { Market } from './types';

/** Where a position stands: open, owed (a claim or a refund), lost, or already claimed in this tab. */
export type RowState = 'open' | 'claim' | 'refund' | 'lost' | 'claimed' | 'unknown';
/** The states that owe the wallet something: a claim or a refund. */
export type Owed = Extract<RowState, 'claim' | 'refund'>;
export const isClaimable = (s: RowState): s is Owed => s === 'claim' || s === 'refund';

/**
 * A position's key: Portfolio's row key, the key its row reports under, and what the header's notifications match
 * Portfolio's claims to the wallet's positions by (lib/solana/portfolio-claims).
 */
export const positionKey = (p: Pick<PositionView, 'kind' | 'marketId' | 'outcome' | 'side'>) => `${p.kind ?? 2}:${p.marketId}:${p.outcome ?? p.side}`;

/** The turbo feeds' assets by symbol, as the turbo pages name them. */
export const TURBO_ASSET: Record<string, string> = { BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana' };

/**
 * Venue outcome shares (kind 6) on `outcome` (1-based): unknown while the market is not read, a refund once it is
 * cancelled, a claim (1 USDC a share) or lost once resolved, else open.
 */
export function venueShareState(v: { status: VenueStatus | null; winner: number | null } | undefined, outcome: number): RowState {
  if (!v) return 'unknown';
  if (v.status === 'cancelled') return 'refund';
  if (v.status === 'resolved' && v.winner !== null) return v.winner === outcome ? 'claim' : 'lost';
  return 'open';
}

/** pm-AMM shares (kind 2) on `side`: a claim once the market settled for it, lost once it settled against it. */
export function pmAmmShareState(m: Pick<Market, 'resolved' | 'winningSide'> | undefined, side: 'yes' | 'no'): RowState {
  if (!m) return 'unknown';
  const won = m.resolved && ((m.winningSide === 1 && side === 'yes') || (m.winningSide === 2 && side === 'no'));
  return won ? 'claim' : m.resolved ? 'lost' : 'open';
}

/** A turbo stake (kind 4) by what its round owes it now (lib/solana/turbo turboDue). */
export function turboStakeState(due: TurboDue): RowState {
  switch (due.state) {
    case 'won': return 'claim';
    case 'refund': return 'refund';
    case 'lost': return 'lost';
    case 'open': return 'open';
    default: return 'unknown';
  }
}

/**
 * A launch pledge by what it is owed (lib/solana/launch pledgeDue): its exit is a claim, a withdrawal after the
 * deadline or a cancel is a refund, a withdrawal while it funds is still open. `read`: whether the launch has been
 * read (false: unknown).
 */
export function launchPledgeState(due: PledgeDue, read: boolean): RowState {
  const act = pledgeAction(due);
  if (act) return act.action === 'exit' ? 'claim' : act.refund ? 'refund' : 'open';
  if (due.state === 'nothing') return 'lost';
  return read ? 'open' : 'unknown';
}
