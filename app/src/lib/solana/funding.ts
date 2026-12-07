// Is there enough private USDC for a trade, and if not, what to do about it.
//
// A private trade (venue buy, turbo bet, parlay buy) spends private notes only: it never touches the wallet's public
// mUSDC, and it never deposits on its own. When the private balance is short but the wallet holds the difference, the
// ticket offers a separate, public deposit first ("Deposit X USDC privately first"), in the Deposit dialog prefilled
// with X; the trade waits for the user to come back to it. When both are short, the ticket says how much of each the
// user holds.
import { useEffect, useState } from 'react';
import { KIND, USDC_ASSET } from '@veiled/sdk/constants';
import { standardDepositFor } from './deposit-privacy';
import { formatUsdc } from './format';
import { partOf, type NoteLike } from './selection';
import { readPublicBalances } from './wallet';

/** One USDC in micro units: without a standard amount, a suggested deposit rounds the shortfall up to whole USDC. */
const ONE_USDC = 1_000_000n;

export type FundingStatus = 'ok' | 'deposit-first' | 'short';

export interface Funding {
  status: FundingStatus;
  /** What the trade spends from the private balance (stake plus the relayer fee), micro-USDC. */
  need: bigint;
  /** The private USDC balance and the wallet's public mUSDC (null when it could not be read). */
  privateBalance: bigint;
  publicBalance: bigint | null;
  /** need − private, when positive. */
  shortfall: bigint;
  /**
   * The deposit to offer (status 'deposit-first'): the smallest standard amount that covers the shortfall when the
   * wallet holds it (deposit-privacy.ts), else the shortfall rounded up to whole USDC, at least the minimum.
   */
  deposit: bigint | null;
  /**
   * Set by `oneActionFunding` when the balance is spread over notes one action cannot combine: the whole private
   * balance (`privateBalance` is then the largest note the action can pair with a new deposit).
   */
  spread?: bigint;
}

/**
 * The funding of a trade that spends `need` from a private balance of `privateBalance`, with `publicBalance` in the
 * wallet and deposits of at least `minDeposit`. A pure function: the tickets and the tests share it.
 */
export function fundingFor(need: bigint, privateBalance: bigint, publicBalance: bigint | null, minDeposit = 0n): Funding {
  const shortfall = need > privateBalance ? need - privateBalance : 0n;
  const base = { need, privateBalance, publicBalance, shortfall };
  if (shortfall === 0n) return { ...base, status: 'ok', deposit: null };
  const min = minDeposit > shortfall ? minDeposit : shortfall;
  const rounded = ((shortfall + ONE_USDC - 1n) / ONE_USDC) * ONE_USDC;
  const suggested = rounded > min ? rounded : min;
  if (publicBalance === null || publicBalance < min) return { ...base, status: 'short', deposit: null };
  // A standard amount when the wallet holds one that covers it: a deposit of exactly the shortfall, followed by the
  // trade, would point at the wallet. Else round up when the wallet holds that, else deposit just what is missing.
  const standard = standardDepositFor(min);
  if (standard !== null && publicBalance >= standard) return { ...base, status: 'deposit-first', deposit: standard };
  return { ...base, status: 'deposit-first', deposit: publicBalance >= suggested ? suggested : min };
}

/** The ticket's words for a short private balance (status 'deposit-first' or 'short'); `what` names the action. */
export function fundingText(f: Funding, unit = 'mUSDC', what = 'this trade'): string {
  if (f.status === 'ok') return '';
  const pub = f.publicBalance === null ? 'an unknown amount of' : `${formatUsdc(f.publicBalance, { unit: false })}`;
  if (f.spread !== undefined) {
    const where = `in one private action, which combines at most two notes`;
    if (f.status === 'deposit-first') {
      const subject = what.charAt(0).toUpperCase() + what.slice(1);
      return `${subject} spends ${formatUsdc(f.need)} ${where}. Your private balance holds ${formatUsdc(f.spread)}, spread over smaller notes (the largest is ${formatUsdc(f.privateBalance)}). Your wallet holds ${pub} ${unit} (public): deposit ${formatUsdc(f.deposit ?? 0n)} first, then come back to ${what}.`;
    }
    return `Not enough USDC in one place for ${what}: it needs ${formatUsdc(f.need)} ${where}. Your private balance holds ${formatUsdc(f.spread)} in smaller notes (the largest is ${formatUsdc(f.privateBalance)}), and your wallet ${pub} ${unit} (public).`;
  }
  if (f.status === 'deposit-first') {
    const subject = what.charAt(0).toUpperCase() + what.slice(1);
    return `${subject} spends ${formatUsdc(f.need)} from your private balance, which holds ${formatUsdc(f.privateBalance)}. Your wallet holds ${pub} ${unit} (public): deposit ${formatUsdc(f.deposit ?? 0n)} first, then come back to ${what}.`;
  }
  return `Not enough USDC for ${what}: it needs ${formatUsdc(f.need)}. You hold ${formatUsdc(f.privateBalance)} private and ${pub} ${unit} in your wallet (public).`;
}

/**
 * The funding of an amount that must go as ONE private action (a market create): a proof spends at most two USDC notes
 * of one tree, so a balance spread over small notes can cover the total and still not the action. Then the deposit is
 * sized against the largest note in the active tree, where a deposit lands as one note: the action spends the two.
 */
export function oneActionFunding(need: bigint, notes: readonly NoteLike[], activeTree: number, publicBalance: bigint | null, minDeposit = 0n): Funding {
  const usdc = notes.filter((n) => n.kind === KIND.USDC && n.asset === USDC_ASSET && n.sub === 0 && n.status !== 'spent' && !n.spent && n.amount > 0n);
  const total = usdc.reduce((s, n) => s + n.amount, 0n);
  if (need <= 0n || partOf(usdc, { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 }, need).kind === 'ready') {
    return fundingFor(need, total, publicBalance, minDeposit);
  }
  const largest = usdc.filter((n) => n.tree === activeTree).reduce((m, n) => (n.amount > m ? n.amount : m), 0n);
  const f = fundingFor(need, largest, publicBalance, minDeposit);
  return total > largest ? { ...f, spread: total } : f;
}

/** Thrown by a ticket that is short, so nothing is proved or sent; the ticket shows `funding`. */
export class FundingShortError extends Error {
  constructor(readonly funding: Funding, unit = 'mUSDC') {
    super(fundingText(funding, unit));
    this.name = 'FundingShortError';
  }
}

/** Reads the wallet's public mUSDC (the Solana RPC, or the demo wallet) and returns the funding of a trade. */
export async function checkFunding(need: bigint, privateBalance: bigint, wallet: string | null, minDeposit = 0n): Promise<Funding> {
  const pub = wallet ? await readPublicBalances(wallet).then((b) => b.usdc).catch(() => null) : null;
  return fundingFor(need, privateBalance, pub, minDeposit);
}

/**
 * The funding of `need` against the unlocked private balance, re-read when either changes. Null while the balance is
 * locked or nothing is asked (the unlock flow covers a locked balance).
 */
export function useFunding(need: bigint, privateBalance: bigint | null, wallet: string | null, minDeposit = 0n): Funding | null {
  const [f, setF] = useState<Funding | null>(null);
  useEffect(() => {
    if (privateBalance === null || need <= 0n) {
      setF(null);
      return;
    }
    if (need <= privateBalance) {
      setF(fundingFor(need, privateBalance, null, minDeposit));
      return;
    }
    let live = true;
    void checkFunding(need, privateBalance, wallet, minDeposit).then((x) => live && setF(x));
    return () => {
      live = false;
    };
  }, [need, privateBalance, wallet, minDeposit]);
  return f;
}

/**
 * `useFunding` for an amount that must go as one private action (a market create), read from the unlocked notes: the
 * pool's newest tree is where a deposit lands. Null while the balance is locked or nothing is asked.
 */
export function useOneActionFunding(
  need: bigint,
  snapshot: { notes: readonly NoteLike[]; treeCount: number } | null,
  wallet: string | null,
  minDeposit = 0n,
): Funding | null {
  const [f, setF] = useState<Funding | null>(null);
  useEffect(() => {
    if (!snapshot || need <= 0n) {
      setF(null);
      return;
    }
    const activeTree = Math.max(0, snapshot.treeCount - 1);
    const local = oneActionFunding(need, snapshot.notes, activeTree, null, minDeposit);
    if (local.status === 'ok') {
      setF(local);
      return;
    }
    let live = true;
    const pub = wallet ? readPublicBalances(wallet).then((b) => b.usdc).catch(() => null) : Promise.resolve(null);
    void pub.then((p) => live && setF(oneActionFunding(need, snapshot.notes, activeTree, p, minDeposit)));
    return () => {
      live = false;
    };
  }, [need, snapshot, wallet, minDeposit]);
  return f;
}
