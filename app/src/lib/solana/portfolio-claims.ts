// What Portfolio's rows found owed (a claim or a refund), kept in this tab's memory for the header's notifications.
//
// The bell reads whole public lists only (lib/solana/notifications-source.ts), so it sees the newest turbo rounds
// alone, and nothing of a market or launch its lists leave out. Portfolio reads each held round, launch and evidence
// item by id (components/solana/PrivateAccount.tsx). Once Portfolio has been opened in this tab, every row of it that
// is claimable or refundable is published here, and the bell lists it too (lib/solana/notifications.ts), under the id
// it gives the same claim itself, so a claim found both ways shows once and keeps its read mark.
//
// No request is made for this: the rows publish what they already worked out. Nothing is stored: the claims live in
// memory, for the wallet that published them, and are cleared when the private balance locks or the wallet
// disconnects or changes (lib/solana/vault.tsx). Until Portfolio is opened the store is empty and the bell works from
// its lists alone.
import { create } from 'zustand';
import { isClaimable, type Owed, type RowState } from './position-state';

/** The position a claim belongs to: the bell lists it only while the unlocked wallet holds exactly this. */
interface Held {
  /** Its position key (lib/solana/position-state positionKey). */
  key: string;
  /** Its size when the row worked the claim out. */
  shares: bigint;
}

/** A claimable or refundable Portfolio row, with what the bell needs to say it the way it says its own. */
export type PortfolioClaim = Held &
  (
    | { type: 'venue'; marketId: string; outcome: number; state: Owed; question: string; time: number | null }
    | { type: 'pmamm'; marketId: string; side: 'yes' | 'no'; name: string }
    | { type: 'turbo'; round: string; side: 1 | 2; state: Owed; symbol: string; amount: bigint; time: number | null }
    /** A launch pledge: its exit (a claim), or its full withdrawal once the launch closed without opening or was cancelled. */
    | { type: 'launch'; marketId: string; due: 'exit' | 'expired' | 'cancelled'; amount: bigint; question: string; time: number | null }
    | { type: 'evidence'; itemId: string; state: Owed; amount: bigint | null; question: string; time: number | null }
  );

/** One of Portfolio's positions as its row says it now. */
export interface RowClaim {
  key: string;
  /** The row's state; 'unknown' until it has read its market (or reported at all). */
  state: RowState;
  /** The claim, when the state is claimable. */
  claim: PortfolioClaim | null;
}

interface PortfolioClaimsState {
  /** The wallet the claims were published for (null: nothing published since the last clear). */
  wallet: string | null;
  claims: readonly PortfolioClaim[];
  /** Replaces the claims with what Portfolio's rows say now: one entry per position the wallet holds. */
  publish(wallet: string, rows: readonly RowClaim[]): void;
  clear(): void;
}

/** A claim's fields as one string (equal claims, equal strings). */
export const claimSig = (c: PortfolioClaim | null | undefined): string =>
  c ? JSON.stringify(c, (_, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v)) : '';

/**
 * The claims after `rows`, given the ones published before for the same wallet: a claimable row's claim; a row not
 * read yet keeps what it had (a Portfolio opened again reads its rows afresh, and the bell should not lose them in
 * between); any other state (open, lost, claimed) has none, and a position the wallet no longer holds is dropped.
 */
export function nextClaims(prev: readonly PortfolioClaim[], rows: readonly RowClaim[]): PortfolioClaim[] {
  const before = new Map(prev.map((c) => [c.key, c]));
  const out: PortfolioClaim[] = [];
  for (const r of rows) {
    const kept = before.get(r.key);
    if (isClaimable(r.state) && r.claim) out.push(r.claim);
    else if ((r.state === 'unknown' || isClaimable(r.state)) && kept) out.push(kept);
  }
  return out;
}

const NONE: readonly PortfolioClaim[] = [];

export const usePortfolioClaims = create<PortfolioClaimsState>()((set) => ({
  wallet: null,
  claims: NONE,
  publish: (wallet, rows) =>
    set((s) => {
      const prev = s.wallet === wallet ? s.claims : NONE;
      const next = nextClaims(prev, rows);
      const same = s.wallet === wallet && next.length === prev.length && next.every((c, i) => claimSig(c) === claimSig(prev[i]));
      return same ? s : { wallet, claims: next.length ? next : NONE };
    }),
  clear: () => set((s) => (s.wallet === null && s.claims === NONE ? s : { wallet: null, claims: NONE })),
}));

/** The claims published for `wallet` (none for any other wallet, or without one). */
export const claimsFor = (s: Pick<PortfolioClaimsState, 'wallet' | 'claims'>, wallet: string | null | undefined): readonly PortfolioClaim[] =>
  wallet && s.wallet === wallet ? s.claims : NONE;

/** Forgets every published claim (the private balance locked, or the wallet disconnected or changed). */
export const clearPortfolioClaims = (): void => usePortfolioClaims.getState().clear();
