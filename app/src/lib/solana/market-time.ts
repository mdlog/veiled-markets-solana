// When a market's moments are.
//
// NEAR-origin: src/lib/near/market-time.ts. On NEAR the contract's height was a tick (block_timestamp_ms / 4000). On
// Solana time is unix seconds; this app still receives ticks, because SECONDS_PER_TICK keeps the NEAR arithmetic and
// /latest/height answers floor(unix / 4) (NEAR-PORT §2.3).
import { SECONDS_PER_TICK } from './config';

/** Unix ms at which a deadline tick starts. */
export function deadlineMs(tick: bigint | number): number {
  return Number(tick) * SECONDS_PER_TICK * 1000;
}

/** "Nov 14, 2026, 08:33 PM GMT+7": in the viewer's time zone unless one is given. */
export function formatDeadline(tick: bigint | number, timeZone?: string): string {
  return new Date(deadlineMs(tick)).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone,
  });
}

/**
 * The moment a vote judges, for the venue's resolution flow (not served on this deployment yet). Kept with the NEAR
 * wording because it is the rule, not a chain detail.
 */
export const VOTE_MOMENT_RULE =
  "Vote by the market's own rules and resolution source, at the moment its question names, or else its original " +
  'trading deadline. Ending trading early does not move that moment: wait until it has passed and the result can no ' +
  'longer change.';
