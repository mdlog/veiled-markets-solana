// Launch pledges among a wallet's notes. A pledge (LAUNCH-DESIGN §7, the minimal cut) goes through the turbo alias:
// TURBO_BET with a Launch as the venue account mints `(kind 4, asset = the launch's market id, sub = the side)`, the
// note kind a turbo stake uses. The leaf names the venue account, so a kind-4 note is a pledge when that account is
// the Launch PDA of its asset (or the Market PDA, the market it graduated into) and a turbo stake otherwise: a turbo
// round's PDA is never either. A note whose leaf names no account stays a turbo stake, as before.
import { KIND } from './config';
import { venueIds } from './venue-sdk';

const addresses = new Map<bigint, { launch: string; market: string }>();

/** The Launch PDA and the Market PDA of a launch's market id (derived once per id). */
export function launchAddresses(asset: bigint): { launch: string; market: string } {
  let a = addresses.get(asset);
  if (!a) {
    a = { launch: venueIds.launchPda(asset).toBase58(), market: venueIds.marketPda(asset).toBase58() };
    addresses.set(asset, a);
  }
  return a;
}

/** Whether a note is a launch pledge rather than a turbo stake. */
export function isLaunchNote(n: { kind: number; asset: bigint; market: string | null }): boolean {
  if (n.kind !== KIND.TURBO || !n.market) return false;
  const a = launchAddresses(n.asset);
  return n.market === a.launch || n.market === a.market;
}

/** What a transaction on a pledge did, by the venue account its leaf names: TURBO_BET pledges; TURBO_CLAIM withdraws
 * from the Launch, or exits through the Market once the launch graduated. */
export function launchActionOf(bet: boolean, asset: bigint, txMarket: string | null): 'pledge' | 'withdraw' | 'exit' {
  if (bet) return 'pledge';
  return txMarket === launchAddresses(asset).market ? 'exit' : 'withdraw';
}
