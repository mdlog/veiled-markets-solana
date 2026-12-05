// Positions held on chain. A share note is the position itself (market, outcome, shares) and the account's key finds
// it from the chain alone. The browser that placed a bet also keeps a record of it, with its cost; any other browser,
// or this one after its storage is cleared, has only the notes. The open share notes of a (market, outcome) that no
// bet record here accounts for become one recovered position. They are rebuilt from the notes on every load, never
// stored.
// NEAR-origin: src/lib/near/positions.ts. Positions held on chain: a share note is the position itself (market,
// outcome, shares), and the account's key finds it from the chain alone. On Solana the notes are the SDK's notes
// (kind 2 shares, asset = pm-AMM market id), read from the indexer.
import { KIND, TOKEN } from './config';
import { aleoId } from './ids';
import { isLaunchNote } from './launch-notes';
import type { Note } from './private';
import type { Bet } from '../store';

export type PositionToken = NonNullable<Bet['tokenType']>;

const TOKEN_KEYS: Record<number, PositionToken> = { [TOKEN.USDCX]: 'USDCX' };
/** The bet records' token key for a market's on-chain token slot. */
export const tokenKey = (tokenType: number): PositionToken | undefined => TOKEN_KEYS[tokenType];

/** Same keys as outcomeToString in ../store: 1 → 'yes', 2 → 'no', n → 'outcome_n'. */
const outcomeKey = (sub: number) => (sub === 1 ? 'yes' : sub === 2 ? 'no' : `outcome_${sub}`);

/**
 * The notes of one (market, outcome) that none of this browser's bet records there accounts for. Each buy record
 * (pending ones too; not sells, not claimed) takes one note: the one carrying its cost, or, for a record from before
 * costs were stored, the smallest cost-less note with at least the shares it recorded (the record keeps the minimum
 * the buy accepted, the note what it got). Where this browser has sold, cost-less notes may be a sell's change, which
 * the records already show, so they are not listed again.
 */
function unaccounted(group: Note[], records: Bet[], sold: boolean): Note[] {
  const left = [...group];
  const take = (i: number) => (i >= 0 ? left.splice(i, 1) : []);
  for (const r of records) {
    const fits = left
      .map((n, i) => ({ n, i }))
      .filter(({ n }) => r.sharesReceived !== undefined && n.amount >= r.sharesReceived)
      .sort((a, b) => (a.n.amount < b.n.amount ? -1 : a.n.amount > b.n.amount ? 1 : 0));
    if (fits.length) take(fits[0].i);
  }
  return sold ? [] : left;
}

/**
 * Recovered positions for the unspent share notes that no bet record in `bets` accounts for (see `unaccounted`).
 * The cost is known when every such note carries one. A recovered position keeps the status a sync gave it while its
 * shares stay the same.
 */
export function chainPositions(
  notes: Note[],
  bets: Bet[],
  tokenOf: (asset: bigint) => PositionToken | undefined,
  // Solana: a share note names its market by the pm-AMM market_id; the UI id (and /market/<id>) is the address.
  idOf: (asset: bigint) => string | undefined = () => undefined,
): Bet[] {
  const groups = new Map<string, Note[]>();
  for (const n of notes) {
    if ((n.kind !== KIND.SHARE && n.kind !== KIND.VENUE_SHARE && n.kind !== KIND.TURBO) || n.status !== 'unspent' || n.amount === 0n) continue;
    // A launch pledge shares the turbo stake's kind but is no bet: Portfolio shows it from the notes as a pledge.
    if (isLaunchNote(n)) continue;
    // Venue shares (kind 6) name their venue market by its decimal id, which is also its UI id. Turbo stakes (kind 4)
    // name their round by the round's asset id; the UI id is the round account, which the note's leaf names.
    const key =
      n.kind === KIND.VENUE_SHARE ? `venue:${n.asset}:${n.sub}` : n.kind === KIND.TURBO ? `turbo:${n.asset}:${n.sub}` : `${n.asset}:${n.sub}`;
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  const local = bets.filter((b) => !b.recovered);
  const previous = new Map(bets.filter((b) => b.recovered).map((b) => [b.id, b]));

  const out: Bet[] = [];
  for (const all of groups.values()) {
    const { asset, sub, kind } = all[0];
    const venue = kind === KIND.VENUE_SHARE;
    const turbo = kind === KIND.TURBO;
    const marketId = turbo ? (all[0].market ?? asset.toString()) : venue ? asset.toString() : (idOf(asset) ?? aleoId(asset));
    // A turbo stake is UP (1) or DOWN (2), as the turbo pages record their bets.
    const outcome = turbo ? (sub === 2 ? 'down' : 'up') : outcomeKey(sub);
    const here = local.filter((b) => b.marketId === marketId && b.outcome === outcome);
    const group = unaccounted(
      all,
      here.filter((b) => b.type !== 'sell' && !b.claimed),
      here.some((b) => b.type === 'sell'),
    );
    if (!group.length) continue;
    const shares = group.reduce((s, n) => s + n.amount, 0n);
    // Solana notes carry no cost in their memo: the cost basis comes from this browser's bet records.
    const id = turbo ? `chain:turbo:${asset}:${sub}` : venue ? `chain:venue:${asset}:${sub}` : `chain:${asset}:${sub}`;
    const bet: Bet = {
      id,
      marketId,
      outcome,
      amount: 0n,
      // The cost is unknown: only the shares are read from chain.

      sharesReceived: shares,
      placedAt: Date.now(),
      status: 'active',
      type: 'buy',
      tokenType: venue || turbo ? 'USDCX' : tokenOf(asset),
      recovered: true,
      costUnknown: true,
      // The turbo pages and My Bets' settle sync know a turbo bet by this question.
      ...(turbo ? { marketQuestion: 'Turbo round Up or Down' } : {}),
    };
    const prev = previous.get(id);
    if (prev && prev.sharesReceived === shares) {
      bet.status = prev.status;
      bet.payoutAmount = prev.payoutAmount;
      bet.winningOutcome = prev.winningOutcome;
    }
    out.push(bet);
  }
  return out.sort((a, b) => a.placedAt - b.placedAt);
}
