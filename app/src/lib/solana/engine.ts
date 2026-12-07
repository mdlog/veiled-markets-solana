// The private engine: everything that touches notes. Notes are read from the indexer's tree, proofs are built in the
// browser (spend_v2), and the relayer submits the transaction (ARCHITECTURE §8). The wallet signs deposits only.
//
// NEAR-origin: web/src/private/{engine.ts, sdk-engine.ts, selection.ts, sdk-compat.ts}. The NEAR app's engine spoke to
// its contract's tree; this one speaks to the Solana services API and the SDK (packages/sdk). Rules it follows:
//  - a market not registered with Veiled is registered by the relayer before the first private trade (no wallet
//    signature), shown as its own step;
//  - the fee comes from /v1/quote, never below min_fee and never above Config.max_fee (F-01);
//  - BUY only in listed markets, and at most max_buy_bps of the market's liquidity (F-05); SELL/REDEEM always;
//  - one proof spends notes of one tree; a larger order runs as several private actions (F-02);
//  - on UnknownRoot the proof is rebuilt against the current tree and sent again (F-03).
import { ACTION, CLUSTER, KIND, SIDE, USDC_ASSET } from '@veiled/sdk/constants';
import {
  planTransact,
  prepareDeposit,
  proveAndSubmit,
  UnknownRootError,
  PlanExpiredError,
  type PlannedEvidence,
  type TransactArgs,
  type TransactPlan,
  type TransactRequest,
} from '@veiled/sdk/wallet';
import { evidenceItemAddress, evidencePotAddress } from '@veiled/sdk/venue/evidence';
import { IncrementalTree } from '@veiled/sdk/tree';
import { proof256To128, type SpendCircuitInputs } from '@veiled/sdk/spend';
import { scanNotes as sdkScanNotes, type OwnedNote as SdkOwnedNote } from '@veiled/sdk/wallet';
import type { Transaction } from '@solana/web3.js';
import type { QuoteResponse, RelayRequest as WireRelayRequest } from '@veiled/sdk/api/types';
import { adaptLeaf, readConfig, quote as readQuote, readScreen, createApi, toDataError, type ApiConfig, type ApiTreeLeaf } from './api';
import { RPC_URL, USDC_MINT, VEILED_PROGRAM } from './config';
import { DataError } from './errors';
import { proveSpend, type Prover } from './prover';
import { partOf, MAX_PARTS, type Part, type Selection } from './selection';
import { depositTransaction, confirmSignature, latestBlockhash, simulateDeposit, walletFunds, checkWalletFunds, checkDeposit } from './deposit-tx';
import { sendWalletTransaction } from './wallet-store';
import type { NoteKeys } from './private';
import { fromHex } from './hex';
import { isLaunchNote, launchActionOf } from './launch-notes';
import { positionTimes, type PositionTimes } from './position-times';

export type { Part, Selection };

// ------------------------------------------------------------------ steps and results

export type StepId = 'register' | 'screen' | 'sign' | 'submit' | 'select' | 'download' | 'witness' | 'prove' | 'verify' | 'relay' | 'confirm' | 'refresh';

export interface StepEvent {
  step: StepId;
  pct?: number;
  detail?: string;
  /** When one order goes as several private actions: which one this is, 0-based. */
  part?: { index: number; count: number };
}
export type OnStep = (e: StepEvent) => void;

/** An SDK note plus what the indexer says about the leaf it sits in. */
export interface OwnedNote extends SdkOwnedNote {
  /** leaf action that created it: 0 deposit, 1 BUY, 2 SELL, 3 REDEEM, 4 WITHDRAW */
  action: number;
  /** pm-AMM market account, for shares notes */
  market: string | null;
  /** Unix seconds (not ms) of the block its transaction landed in (/v1/tree `block_time`); 0 when unknown. */
  t: number;
}

export interface PositionView {
  marketId: string;
  market: string | null;
  side: 'yes' | 'no';
  shares: bigint;
  notes: OwnedNote[];
  /**
   * Note kind: 2 pm-AMM shares (the default), 6 venue outcome shares, 3 venue LP units, 4 a turbo stake, 5 a parlay
   * ticket, 7 an evidence stake (`marketId` = the item id, `market` = the EvidenceItem PDA).
   */
  kind?: number;
  /** Venue positions: the outcome (1..4); for LP units the LP class (0 regular, 1 the creator's founder LP). */
  outcome?: number;
  /** A launch pledge: a kind-4 note minted with a Launch as the venue account (lib/solana/launch-notes), not a turbo stake. */
  launch?: boolean;
  /** When the holding was opened and last added to (lib/solana/position-times), from every note of its class. */
  times?: PositionTimes;
}

export type HistoryKind =
  | 'deposit' | 'buy' | 'sell' | 'redeem' | 'withdraw' | 'refund' | 'lp_add' | 'lp_withdraw' | 'create'
  | 'turbo_bet' | 'turbo_claim' | 'parlay_buy' | 'parlay_claim' | 'evidence_commit' | 'evidence_claim' | 'evidence_advance';

export interface HistoryEntry {
  id: string;
  /** Unix seconds (not ms) of the block the transaction landed in; 0 when unknown. */
  t: number;
  kind: HistoryKind;
  usdc: bigint;
  shares: bigint;
  side?: 'yes' | 'no';
  marketId?: string;
  market?: string | null;
  /** Venue entries: the outcome traded (1..4), and true for every venue action (kinds 3 and 6). */
  outcome?: number;
  venue?: boolean;
  /** Turbo entries (kind 4): `marketId` is the round's asset id, `market` its TurboRound PDA, `outcome` the side. */
  turbo?: boolean;
  /**
   * Launch entries (kind 4 through the turbo alias, never `turbo`): what the transaction did, a pledge (TURBO_BET on
   * the Launch), a withdrawal (TURBO_CLAIM on the Launch) or an exit (TURBO_CLAIM on the market it opened). `marketId`
   * is the launch's market id, `outcome` the side.
   */
  launch?: 'pledge' | 'withdraw' | 'exit';
  /** Parlay entries (kind 5): `marketId` is the ticket's asset id, `market` its Ticket PDA. */
  parlay?: boolean;
  /** Evidence entries (kind 7): `marketId` is the item id, `market` its EvidenceItem PDA, `shares` the stake. */
  evidence?: boolean;
  leafIndex: number;
  tree: number;
  signature?: string;
}

export interface PrivateSnapshot {
  notes: OwnedNote[];
  balance: bigint;
  positions: PositionView[];
  history: HistoryEntry[];
  leafCount: number;
  trees: number[];
  treeCount: number;
  syncedAt: number;
}

export interface FootprintLine {
  label: string;
  value: string;
  mono?: boolean;
}

export interface ActionResult {
  signature: string;
  signatures?: string[];
  signer: string;
  simulated: boolean;
  footprint: FootprintLine[];
  proofMs?: number;
}

export interface TradeInput {
  keys: NoteKeys;
  wallet: string;
  /** The pm-AMM market (base58 address, market id). */
  market: { address: string; marketId: string; name: string; registered: boolean; listed?: boolean; endTs: number; price: number; liquidity: number };
  action: 'buy' | 'sell';
  side: 'yes' | 'no';
  amount: bigint;
  minOutput: bigint;
  fee: bigint;
  snapshot: PrivateSnapshot;
}

/** A private venue action (NEAR-PORT §2.2, actions 5–11): what the engine's `venue` method takes. */
export type VenueAction = 'buy' | 'sell' | 'redeem' | 'refund' | 'lp_add' | 'lp_withdraw' | 'create';

export interface VenueInput {
  keys: NoteKeys;
  wallet: string;
  snapshot: PrivateSnapshot;
  action: VenueAction;
  /** The venue market: its PDA (base58), its decimal id (the notes' asset) and its question. */
  market: { address: string; marketId: string; name: string };
  /**
   * 1..n for a trade, a redeem or a refund; the outcome count n (2..4) to create; 0 for LP_ADD; for LP_WITHDRAW the LP
   * class it spends (the notes' sub: 0 regular, 1 the creator's founder LP).
   */
  outcome: number;
  /** USDC (buy, lp_add, create), shares (sell, redeem, refund) or LP units (lp_withdraw). */
  amount: bigint;
  /** The slippage the quote's min_output allows, in basis points (default 100). */
  slippageBps?: number;
  /** MKT_CREATE: the metadata already posted, its sha256 (hex) and the times the proof binds. */
  create?: { metadata: import('@veiled/sdk/api/types').VenueMetadata; metadataHash: string; closeTs: number; resolutionDeadline: number };
}

/** The I-1 action numbers and the relayer's quote names. */
export const VENUE_ACTION: Record<VenueAction, { action: number; quote: 'mkt_buy' | 'mkt_sell' | 'mkt_redeem' | 'mkt_refund' | 'lp_add' | 'lp_withdraw' | 'mkt_create' }> = {
  buy: { action: ACTION.MKT_BUY, quote: 'mkt_buy' },
  sell: { action: ACTION.MKT_SELL, quote: 'mkt_sell' },
  redeem: { action: ACTION.MKT_REDEEM, quote: 'mkt_redeem' },
  refund: { action: ACTION.MKT_REFUND, quote: 'mkt_refund' },
  lp_add: { action: ACTION.LP_ADD, quote: 'lp_add' },
  lp_withdraw: { action: ACTION.LP_WITHDRAW, quote: 'lp_withdraw' },
  create: { action: ACTION.MKT_CREATE, quote: 'mkt_create' },
};

/**
 * The note class a venue action spends: USDC for buy, LP add and create; the outcome's shares; or the LP units of the
 * class `outcome` names (one proof spends one class, so regular and creator LP never mix).
 */
export function venueSpend(a: Pick<VenueInput, 'action' | 'market' | 'outcome'>): { kind: number; asset: bigint; sub: number } {
  if (a.action === 'buy' || a.action === 'lp_add' || a.action === 'create') return { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };
  if (a.action === 'lp_withdraw') return { kind: KIND.LP, asset: BigInt(a.market.marketId), sub: a.outcome };
  return { kind: KIND.VENUE_SHARES, asset: BigInt(a.market.marketId), sub: a.outcome };
}

/** Actions whose quote carries a price bound (min_output); redeem, refund and create bind 0. */
export const VENUE_BOUNDED: readonly VenueAction[] = ['buy', 'sell', 'lp_add', 'lp_withdraw'];

/** The footprint lines of a venue action: what the chain shows, which is never the user's wallet. */
export function venueFootprint(a: Pick<VenueInput, 'action' | 'market' | 'amount'>, relayer: string, what: string): FootprintLine[] {
  return [
    { label: 'Transaction', value: what },
    { label: 'Market', value: a.market.name },
    { label: 'Signed and paid by', value: `${relayer.length > 20 ? `${relayer.slice(0, 6)}…${relayer.slice(-6)}` : relayer} (Veiled relayer)`, mono: true },
    { label: 'Your wallet', value: 'Not in this transaction' },
  ];
}

/**
 * A private turbo action (actions 12–13): a bet spends USDC notes for a kind-4 stake note `(4, round asset id, side)`;
 * a claim spends the stake note for USDC (the pari-mutuel payout, or the stake back on a cancelled round).
 */
export interface TurboInput {
  keys: NoteKeys;
  wallet: string;
  snapshot: PrivateSnapshot;
  action: 'bet' | 'claim';
  /** The round as the keeper opened it: its PDA, the notes' asset id, and (symbol, open_ts) the planner checks. */
  round: { address: string; assetId: string; symbol: string; openTs: number };
  /** 1 UP, 2 DOWN. */
  side: 1 | 2;
  /** bet: the USDC to spend (the relayer fee comes off first); claim: the stake to claim. */
  amount: bigint;
}

/**
 * A private launch action through the turbo alias (LAUNCH-DESIGN §4): a pledge is TURBO_BET (12) with the Launch PDA
 * as the venue account, spending USDC for the launch note `(4, market id, side)`; a withdrawal is TURBO_CLAIM (13) on
 * the Launch, an exit TURBO_CLAIM on the Market it opened, each spending launch notes for USDC.
 */
export interface LaunchInput {
  keys: NoteKeys;
  wallet: string;
  snapshot: PrivateSnapshot;
  action: 'pledge' | 'withdraw' | 'exit';
  /** The launch: its market id (the notes' asset), its Launch PDA, the Market PDA it opens, its question and labels. */
  launch: { marketId: string; address: string; market: string; question: string; labels: readonly [string, string] };
  /** 1 Yes, 2 No. */
  side: 1 | 2;
  /** pledge: the USDC that goes into the launch (the relayer fee comes on top); withdraw, exit: the launch units spent. */
  amount: bigint;
  /** pledge: the relayer fee the form showed; the quote settles it. */
  fee?: bigint;
}

/** The venue account a launch action names: the Launch for a pledge or a withdrawal, the Market for an exit. */
export const launchVenue = (a: Pick<LaunchInput, 'action' | 'launch'>): string => (a.action === 'exit' ? a.launch.market : a.launch.address);

/**
 * The relayer's TURBO_BET quote for a pledge of exactly `pledge` on the Launch: `amount = pledge + fee` (the fee comes
 * off first, the rest is pledged). The fee does not depend on the amount, so when the first guess was off, the next
 * quote settles it.
 */
export async function quoteLaunchPledge(
  api: { quote(q: { action: 'turbo_bet'; amount: bigint; market: string; side: number }): Promise<QuoteResponse> },
  launch: string,
  side: 1 | 2,
  pledge: bigint,
  feeGuess: bigint,
): Promise<QuoteResponse> {
  let fee = feeGuess;
  for (let i = 0; i < 3; i++) {
    const q = await api.quote({ action: 'turbo_bet', amount: pledge + fee, market: launch, side }).catch((e: unknown) => {
      throw toDataError(e, '/v1/quote');
    });
    if (BigInt(q.relayer_fee) === fee && BigInt(q.expected_output) === pledge) return q;
    fee = BigInt(q.relayer_fee);
  }
  throw new DataError('relayer-refused', 'The relayer fee kept moving while this pledge was priced.', 'Nothing was spent. Try again in a moment.');
}

/** A private parlay action (actions 14–15). */
export interface ParlayInput {
  keys: NoteKeys;
  wallet: string;
  snapshot: PrivateSnapshot;
  action: 'buy' | 'claim';
  /** buy: the slip, 2..4 legs (venue market id, outcome 1..4) in order, and the stake. */
  legs?: readonly { marketId: string; outcome: number }[];
  stake?: bigint;
  /** buy: how far the payout may fall below the quote, in basis points (default 200, as parlay-smoke). */
  slippageBps?: number;
  /** claim: the ticket (its PDA and the kind-5 note's asset id). */
  ticket?: { address: string; assetId: string };
}

/** What a parlay buy or claim leaves: the ticket (PDA, asset id) and, for a buy, the payout the note holds. */
export interface ParlayResult extends ActionResult {
  ticket: string;
  assetId: string;
  payout?: bigint;
}

/**
 * A private evidence action (EVIDENCE-DESIGN §4.1). commit (EVIDENCE_COMMIT, 16) spends `stake + fee` of USDC: the
 * relayer creates the item, whose id the planner derives from (market id, nf1), and the wallet gets a kind-7 note of
 * the stake. claim (EVIDENCE_CLAIM, 17) spends that whole note: the venue pays the item's payout, less the fee.
 */
export interface EvidenceInput {
  keys: NoteKeys;
  wallet: string;
  snapshot: PrivateSnapshot;
  /** advance: the item's advance before its market is final (design §3.5), part of the note; claim: the rest, once final. */
  action: 'commit' | 'claim' | 'advance';
  /** The venue market the pot is on (decimal id). */
  marketId: string;
  /** commit: the pot's stake (micro-USDC) and the content hash the item binds. */
  stake?: bigint;
  contentHash?: Uint8Array;
  /** claim, advance: the item (its id, the kind-7 note's asset). */
  itemId?: string;
  /** advance: exactly the item's advance (the API's item `advance`), the units of the note it spends. */
  amount?: bigint;
}

/** What an evidence commit or claim leaves: the item (id and PDA), the relayer fee, and what it put in or paid out. */
export interface EvidenceResult extends ActionResult {
  itemId: string;
  item: string;
  fee: bigint;
  /** commit: the stake now in the pot; claim, advance: the USDC the private balance got (the payout or advance, less the fee). */
  received: bigint;
}

/** The program refusals a turbo or parlay action names, in plain words (moved to ./relayer, where refusals are explained). */
import { VENUE_REFUSAL_TEXT } from './relayer';
export { VENUE_REFUSAL_TEXT };

const hexBytes = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));

const hex32 = (x: bigint) => x.toString(16).padStart(64, '0');
const ACTION_KIND: Record<number, HistoryKind> = {
  0: 'deposit', 1: 'buy', 2: 'sell', 3: 'redeem', 4: 'withdraw',
  5: 'buy', 6: 'sell', 7: 'redeem', 8: 'refund', 9: 'lp_add', 10: 'lp_withdraw', 11: 'create',
  12: 'turbo_bet', 13: 'turbo_claim', 14: 'parlay_buy', 15: 'parlay_claim', 16: 'evidence_commit', 17: 'evidence_claim',
};
/** Venue note kinds: outcome shares (6) and LP units (3); their asset is the venue market id. */
const isVenueKind = (kind: number) => kind === KIND.VENUE_SHARES || kind === KIND.LP;
/**
 * Notes whose leaf names a venue account: the TurboRound of a stake (4), the Ticket of a parlay (5) and the
 * EvidenceItem of an evidence stake (7).
 */
const isVenueAccountKind = (kind: number) => kind === KIND.TURBO || kind === KIND.PARLAY || kind === KIND.EVIDENCE;
/** Actions that spend USDC notes for something else: their USDC is what the notes lost. */
const SPENDS_USDC: readonly HistoryKind[] = ['buy', 'withdraw', 'lp_add', 'create', 'turbo_bet', 'parlay_buy', 'evidence_commit'];
/** Actions that pay USDC for shares or LP units: their USDC is the note they minted. */
const PAYS_USDC: readonly HistoryKind[] = ['sell', 'redeem', 'refund', 'lp_withdraw', 'turbo_claim', 'parlay_claim', 'evidence_claim', 'evidence_advance'];
/** Actions that mint the position note (the right leaf): its amount is the shares, stake or ticket payout. */
const MINTS_POSITION: readonly HistoryKind[] = ['buy', 'lp_add', 'create', 'turbo_bet', 'parlay_buy', 'evidence_commit'];

// ------------------------------------------------------------------ scanning

const normHex = (h: string) => h.replace(/^0x/, '').toLowerCase();

/**
 * The leaves with the nullifiers their transaction spent. /v1/tree serves no nullifiers; /v1/nullifiers serves each
 * with its transaction's signature, as the leaves have theirs. Without them the history finds no spent note: a claim
 * or a sale is not named by the position it closed, and what a bet or a buy cost is not known. A leaf that has its
 * nullifiers, or no signature, is kept as it is.
 */
export function withLeafNullifiers(
  leaves: readonly ApiTreeLeaf[],
  spentBy: readonly { nullifier: string; signature: string }[],
): ApiTreeLeaf[] {
  const bySig = new Map<string, string[]>();
  for (const { nullifier, signature } of spentBy) {
    if (!signature) continue;
    const list = bySig.get(signature) ?? [];
    list.push(normHex(nullifier));
    bySig.set(signature, list);
  }
  return leaves.map((l) => {
    if (l.nullifiers?.length || !l.signature) return l;
    const nfs = bySig.get(l.signature);
    return nfs ? { ...l, nullifiers: nfs } : l;
  });
}

/** Find this wallet's notes among the tree's leaves (SDK scanNotes), then derive balance, positions and history. */
export function scanNotes(
  keys: NoteKeys,
  leaves: readonly ApiTreeLeaf[],
  spent: ReadonlySet<string>,
  marketById: (marketId: string) => string | null = () => null,
): PrivateSnapshot {
  const trees = new Map<number, ApiTreeLeaf[]>();
  for (const l of leaves) {
    const t = l.tree ?? 0;
    const list = trees.get(t) ?? [];
    list.push(l);
    trees.set(t, list);
  }
  const notes: OwnedNote[] = [];
  for (const [tree, list] of [...trees.entries()].sort((a, b) => a[0] - b[0])) {
    const found = scanTree(keys, tree, list, spent);
    const leafAt = new Map(list.map((l) => [l.index, l]));
    for (const n of found) {
      const leaf = leafAt.get(n.index);
      notes.push({
        ...n,
        tree,
        market:
          n.kind === KIND.SHARES || isVenueKind(n.kind)
            ? (leaf?.market ?? marketById(n.asset.toString()))
            : isVenueAccountKind(n.kind)
              ? (leaf?.market ?? null)
              : null,
        action: leaf?.action ?? 0,
        t: leaf?.t ?? 0,
      });
    }
  }
  const live = notes.filter((n) => n.status !== 'spent' && n.amount > 0n);
  const balance = live.filter((n) => n.kind === KIND.USDC).reduce((s, n) => s + n.amount, 0n);
  const posMap = new Map<string, PositionView>();
  for (const n of live.filter((x) => x.kind === KIND.SHARES || isVenueKind(x.kind) || isVenueAccountKind(x.kind))) {
    const key = `${n.kind}:${n.asset}:${n.sub}`;
    const venue = isVenueKind(n.kind) || isVenueAccountKind(n.kind);
    const p = posMap.get(key) ?? {
      marketId: n.asset.toString(),
      market: n.market,
      side: (n.sub === 2 ? 'no' : 'yes') as 'yes' | 'no',
      shares: 0n,
      notes: [],
      ...(venue ? { kind: n.kind, outcome: n.sub } : {}),
      ...(isLaunchNote(n) ? { launch: true } : {}),
    };
    p.shares += n.amount;
    p.notes.push(n);
    posMap.set(key, p);
  }
  // When each position was opened and last added to: from every note of its class, spent ones included.
  const byClass = new Map<string, OwnedNote[]>();
  for (const n of notes) {
    const key = `${n.kind}:${n.asset}:${n.sub}`;
    const list = byClass.get(key) ?? [];
    list.push(n);
    byClass.set(key, list);
  }
  for (const [key, p] of posMap) {
    const times = positionTimes(byClass.get(key) ?? p.notes, p.notes);
    if (times) p.times = times;
  }

  // History: one entry per transaction (leaf pair) that touched this wallet's notes, in every tree.
  const byNullifier = new Map(notes.filter((n) => n.nullifier !== null).map((n) => [hex32(n.nullifier as bigint), n]));
  const mine = new Map(notes.map((n) => [`${n.tree}:${n.index}`, n]));
  const history: HistoryEntry[] = [];
  for (const [tree, list] of trees) {
    for (let i = 0; i < list.length; i += 2) {
      const left = list[i];
      if (!left) continue;
      const change = mine.get(`${tree}:${left.index}`);
      const minted = mine.get(`${tree}:${left.index + 1}`);
      if (!change && !minted) continue;
      const action = ACTION_KIND[left.action] ?? 'deposit';
      // An evidence advance (design §3.5) is an EVIDENCE_CLAIM whose change keeps the rest of the stake as a kind-7 note.
      const kind: HistoryKind = action === 'evidence_claim' && change?.kind === KIND.EVIDENCE && change.amount > 0n ? 'evidence_advance' : action;
      const spentInputs = (left.nullifiers ?? []).map((h) => byNullifier.get(h)).filter((n): n is OwnedNote => !!n);
      const inputTotal = spentInputs.reduce((s, n) => s + n.amount, 0n);
      const consumed = kind === 'deposit' || spentInputs.length === 0 ? 0n : inputTotal - (change?.amount ?? 0n);
      const shareNote = MINTS_POSITION.includes(kind) ? minted : spentInputs[0];
      const entry: HistoryEntry = {
        id: `${tree}:${left.index}`,
        t: left.t ?? 0,
        ...(left.signature ? { signature: left.signature } : {}),
        kind,
        usdc:
          kind === 'deposit'
            ? (change?.amount ?? 0n)
            : SPENDS_USDC.includes(kind)
              ? consumed
              : PAYS_USDC.includes(kind) && minted?.kind === KIND.USDC
                ? minted.amount
                : (minted?.amount ?? 0n),
        shares:
          MINTS_POSITION.includes(kind)
            ? (minted && minted.kind !== KIND.USDC ? minted.amount : 0n)
            : PAYS_USDC.includes(kind)
              ? consumed
              : 0n,
        leafIndex: left.index,
        tree,
      };
      if (shareNote && shareNote.kind === KIND.SHARES) {
        entry.side = shareNote.sub === 2 ? 'no' : 'yes';
        entry.marketId = shareNote.asset.toString();
        entry.market = shareNote.market;
      } else if (shareNote && isVenueKind(shareNote.kind)) {
        entry.venue = true;
        entry.marketId = shareNote.asset.toString();
        entry.market = shareNote.market;
        if (shareNote.kind === KIND.VENUE_SHARES) entry.outcome = shareNote.sub;
      } else if (shareNote && isVenueAccountKind(shareNote.kind)) {
        if (shareNote.kind === KIND.TURBO && isLaunchNote(shareNote)) {
          entry.launch = launchActionOf(kind === 'turbo_bet', shareNote.asset, left.market);
          entry.outcome = shareNote.sub;
        } else if (shareNote.kind === KIND.TURBO) {
          entry.turbo = true;
          entry.outcome = shareNote.sub;
        } else if (shareNote.kind === KIND.EVIDENCE) entry.evidence = true;
        else entry.parlay = true;
        entry.marketId = shareNote.asset.toString();
        entry.market = shareNote.market;
      }
      history.push(entry);
    }
  }
  history.sort((a, b) => b.t - a.t || b.tree - a.tree || b.leafIndex - a.leafIndex);

  return {
    notes,
    balance,
    positions: [...posMap.values()],
    history,
    leafCount: leaves.length,
    trees: [...new Set(live.map((n) => n.tree))].sort((a, b) => a - b),
    treeCount: trees.size,
    syncedAt: Math.floor(Date.now() / 1000),
  };
}

/** One tree's leaves scanned for this wallet; the SDK does the trial decryption and commitment rebuild. */
function scanTree(keys: NoteKeys, tree: number, list: ApiTreeLeaf[], spent: ReadonlySet<string>): Omit<OwnedNote, 'market' | 'action' | 't'>[] {
  return sdkScanNotes(
    keys,
    list.map((l) => ({
      tree,
      index: l.index,
      commitment: BigInt('0x' + l.commitment),
      // /v1/tree serves the memo in hex, like the commitment (services/api indexer: hex(e.memo)).
      memo: l.memo ? fromHex(l.memo) : new Uint8Array(),
      mintedAmount: l.mintedAmount > 0 ? BigInt(l.mintedAmount) : null,
    })),
    { spent: (nf) => spent.has(hex32(nf)) },
  );
}


// ------------------------------------------------------------------ selection (SDK, with the app's fee fitting)

/** The parts an order goes as: one private action, or several when one tree's notes cannot cover it (F-02). */
export function partsFor(notes: readonly OwnedNote[], kind: number, asset: bigint, sub: number, amount: bigint, minPart = 0n): Part<OwnedNote>[] {
  const sel = select(notes, { kind, asset, sub }, amount, { minPart });
  if (sel.kind === 'ready') return [{ tree: sel.tree, notes: sel.notes, amount }];
  if (sel.kind === 'split') {
    if (sel.parts.length > MAX_PARTS) {
      throw new DataError(
        'note-fragmented',
        `This amount is spread over many small notes and would need ${sel.parts.length} private actions.`,
        'Place a smaller order first; each private action combines up to two notes into one.',
      );
    }
    return sel.parts;
  }
  const shares = kind !== KIND.USDC;
  if (sel.available >= amount) {
    throw new DataError(
      'note-fragmented',
      'Part of this amount sits in notes too small to pay their own relayer fee.',
      'Place a smaller order, or combine notes with a smaller trade first.',
    );
  }
  throw new DataError('insufficient-balance', shares ? 'You hold fewer shares than that.' : 'Your private balance is too small for this.');
}

/** The SDK's own selection, normalised, with each part made to carry more than its own fee. */
function select(
  notes: readonly OwnedNote[],
  cls: { kind: number; asset: bigint; sub: number },
  amount: bigint,
  opts: { minPart?: bigint } = {},
): Selection<OwnedNote> {
  return partOf(notes, cls, amount, opts);
}

/** Split a bound (min output) across parts in proportion to their amounts; rounds down, so each part stays safe. */
export function shareOf(total: bigint, part: bigint, whole: bigint): bigint {
  return whole === 0n ? 0n : (total * part) / whole;
}

/** Run one private action per part, in sequence; every step says which action it belongs to. */
export async function runParts<P, T>(parts: readonly P[], on: OnStep, each: (part: P, index: number, on: OnStep) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index] as P;
    const count = parts.length;
    const onPart: OnStep = count > 1 ? (e) => on({ ...e, part: { index, count } }) : on;
    out.push(await each(part, index, onPart));
  }
  return out;
}

/** The footprint line added when an order went as several private actions. */
export function splitLine(n: number): FootprintLine[] {
  return n > 1
    ? [{ label: 'Private actions', value: `${n}, one after another: your notes sit in more than one tree or more than two notes` }]
    : [];
}

/** SDK planner errors in words the UI can show. */
export function planError(e: unknown): never {
  const msg = e instanceof Error ? e.message : String(e);
  if (/minimum proceeds/.test(msg)) throw new DataError('unknown', 'This sale would not cover the relayer fee.', 'Nothing was spent. Sell more shares, or allow less slippage.');
  if (/exceed the fee/.test(msg)) throw new DataError('unknown', 'The amount must be larger than the relayer fee.', msg);
  if (/origin mismatch/.test(msg)) throw new DataError('relayer-refused', 'Withdrawals go only to the wallet that deposited.', msg);
  if (/max_fee|maxFee|above the cap|fee cap/i.test(msg)) throw new DataError('fee-too-high', "The relayer fee is above the program's fee cap.", 'Nothing was spent. Reload and try again.');
  if (/one tree|same tree|different trees/i.test(msg)) throw new DataError('note-fragmented', 'These notes sit in different trees; one private action spends notes of one tree.', msg);
  if (/Insufficient|insufficient/.test(msg)) throw new DataError('insufficient-balance', 'Your private balance is too small for this.');
  throw new DataError('unknown', 'Could not prepare this private action.', msg);
}

// ------------------------------------------------------------------ the engine

/** TransactArgs → the relayer's JSON (hex byte fields, decimal u64s, base58 recipient, the proof's tree id). */
export function toRelayArgs(a: TransactArgs): WireRelayRequest['args'] {
  return {
    proof: toHex(a.proof),
    root: toHex(a.root),
    tree_id: a.treeId,
    change_commitment: toHex(a.changeCommitment),
    out_amount: a.outAmount.toString(),
    action: a.action,
    side: a.side,
    min_output: a.minOutput.toString(),
    fee: a.fee.toString(),
    mint_owner_blind: toHex(a.mintOwnerBlind),
    reveal_origin: a.revealOrigin,
    origin_out: toHex(a.originOut),
    valid_until: Number(a.validUntil),
    // As the SDK planned it: the payee of a WITHDRAW, MKT_CREATE's metadata hash, else 32 zero bytes (the system program).
    recipient: encodeBase58(a.recipient),
    new_memo: toHex(a.newMemo),
    change_memo: toHex(a.changeMemo),
  };
}

/**
 * The relay request of EVIDENCE_COMMIT (16) or EVIDENCE_CLAIM (17): the item PDA is the venue account and
 * `evidence_market_id` names the pot's venue market (a decimal string). No `legs`: the relayer refuses them on any
 * action but PARLAY_BUY, and derives the extra accounts [EvidencePot, Market] itself from the market id.
 */
export function evidenceRelayRequest(
  plan: { nf1: Uint8Array; nf2: Uint8Array },
  args: TransactArgs,
  ev: Pick<PlannedEvidence, 'item' | 'marketId'>,
): WireRelayRequest {
  return {
    nf1: toHex(plan.nf1),
    nf2: toHex(plan.nf2),
    args: toRelayArgs(args),
    market: ev.item.toBase58(),
    evidence_market_id: ev.marketId.toString(),
  };
}

export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function encodeBase58(bytes: Uint8Array): string {
  const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = '1' + out;
  }
  return out || '1';
}

/** The fee for one action: the quote, never below min_fee; a quote above Config.max_fee is refused (F-01). */
export function feeFor(quoted: bigint, floor: bigint, cfg: Pick<ApiConfig, 'maxFee'>): bigint {
  const fee = quoted > floor ? quoted : floor;
  const cap = BigInt(Math.min(cfg.maxFee || 1_000_000, 1_000_000));
  if (fee > cap) throw new DataError('fee-too-high', `The relayer asked ${fee} micro-USDC, above the ${cap} fee cap.`, 'Nothing was spent. Try again later.');
  return fee;
}

/** valid_until to bind: the relayer's suggestion, within the program's window (at most now + 3600). */
export function validUntilFor(suggested: number, cfg: Pick<ApiConfig, 'maxValidFor'>, now = Math.floor(Date.now() / 1000)): bigint {
  const max = now + (cfg.maxValidFor ?? 3_600) - 60;
  const v = suggested > now + 60 ? suggested : now + 600;
  return BigInt(Math.min(v, max));
}

interface Sent {
  signature: string;
  ms: number;
  relayer: string;
  fee: bigint;
}

export class SdkEngine {
  readonly kind = 'sdk' as const;
  private readonly api = createApi();

  constructor(
    private readonly prove: Prover = proveSpend,
    private readonly sendTx: (tx: Transaction) => Promise<string> = sendWalletTransaction,
    private readonly rpcUrl: string = RPC_URL,
  ) {}

  static async create(): Promise<SdkEngine> {
    return new SdkEngine();
  }

  /** Read the pool: every tree's leaves, the spent nullifiers, and the market list that names share notes. */
  async sync(keys: NoteKeys, _wallet: string): Promise<PrivateSnapshot> {
    const [leaves, r] = await Promise.all([this.allLeaves(), this.api.allNullifiers(0)]);
    const spent = new Set(r.nullifiers.map(normHex));
    return scanNotes(keys, withLeafNullifiers(leaves, r.spentBy ?? []), spent);
  }

  /**
   * Every leaf of every tree, oldest tree first (a note in a closed tree stays spendable, F-02), each with its block
   * time and signature (the notes' and history's times, the history's explorer links). Read whole on every sync:
   * nothing keeps leaves between syncs, so leaves synced before the API served `block_time` get it on the next one.
   */
  private async allLeaves(): Promise<ApiTreeLeaf[]> {
    return (await this.api.allTrees()).map((l) => adaptLeaf(l));
  }

  private async latestTree(id: number): Promise<IncrementalTree> {
    const leaves = await this.api.allLeaves(0, undefined, id);
    return IncrementalTree.fromLeaves(leaves.map((l) => BigInt('0x' + l.commitment)), { id });
  }

  /** The relayer registers the market (and pays); the wallet is not involved. */
  private async ensureRegistered(market: { address: string; registered: boolean }, on: OnStep) {
    if (market.registered) return;
    on({ step: 'register', detail: 'One time per market. The relayer signs and pays; your wallet does nothing.' });
    await this.api.registerMarket(market.address);
  }

  /**
   * The deposit: the one transaction the wallet signs: the screening attestation's Ed25519 instruction, then
   * deposit(amount, inner, memo) into the active tree. Public by design (wallet and amount).
   */
  async deposit(a: { keys: NoteKeys; wallet: string; amount: bigint }, on: OnStep): Promise<ActionResult> {
    const cfg = await readConfig();
    checkDeposit(cfg, a.amount);
    checkWalletFunds(await walletFunds(this.rpcUrl, a.wallet, cfg.usdcMint), a.amount, cfg.cluster);
    on({ step: 'screen' });
    const [, root, recentBlockhash] = await Promise.all([readScreen(a.wallet), this.api.treeRoot().catch(() => null), latestBlockhash(this.rpcUrl)]);
    const plan = prepareDeposit(a.keys, a.amount);
    const tx = await depositTransaction({
      depositor: a.wallet,
      programId: cfg.programId,
      usdcMint: cfg.usdcMint,
      cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster] ?? CLUSTER.devnet,
      activeTree: root?.active_tree ?? cfg.activeTree ?? 0,
      amount: a.amount,
      inner: plan.innerBytes,
      memo: plan.memo,
      attestation: await readScreen(a.wallet),
      ...(cfg.screeningSigner ? { screeningSigner: cfg.screeningSigner } : {}),
      recentBlockhash,
    });
    await simulateDeposit(this.rpcUrl, tx, cfg.cluster, cfg.usdcMint);
    on({ step: 'sign', detail: 'Your wallet signs this one transaction. Deposits are public: wallet and amount.' });
    const signature = await this.sendTx(tx);
    on({ step: 'confirm' });
    await confirmSignature(this.rpcUrl, signature);
    return {
      signature,
      signer: a.wallet,
      simulated: false,
      footprint: [
        { label: 'Transaction', value: `Deposit ${(Number(a.amount) / 1_000_000).toFixed(2)} USDC into the Veiled pool` },
        { label: 'Signed by', value: a.wallet, mono: true },
        { label: 'Visible to anyone', value: 'Your wallet and the amount. Deposits are public by design.' },
      ],
    };
  }

  /** Every private action of one order: checks, then one proof per part (usually one), each re-proved if stale. */
  private async send(
    keys: NoteKeys,
    snapshot: PrivateSnapshot,
    p: { action: number; side: number; market: TradeInput['market'] | null; outAmount: bigint; minOutput: bigint; fee: bigint },
    on: OnStep,
  ): Promise<Sent[]> {
    const cfg = await readConfig();
    const buy = p.action === ACTION.BUY;
    if (p.market && (buy || p.action === ACTION.SELL)) await this.ensureRegistered(p.market, on);
    on({ step: 'select' });
    const spendsShares = p.action === ACTION.SELL || p.action === ACTION.REDEEM;
    const marketId = p.market ? BigInt(p.market.marketId) : null;
    const parts = partsFor(
      snapshot.notes,
      spendsShares ? KIND.SHARES : KIND.USDC,
      spendsShares ? (marketId ?? 0n) : USDC_ASSET,
      spendsShares ? p.side : 0,
      p.outAmount,
      p.action === ACTION.SELL ? 0n : p.fee,
    );
    return runParts(parts, on, async (part, index, onPart) => {
      if (index > 0) onPart({ step: 'select' });
      const quote = await readQuote({
        action: (['', 'buy', 'sell', 'redeem', 'withdraw'] as const)[p.action] as 'buy' | 'sell' | 'redeem' | 'withdraw',
        amount: part.amount,
        ...(p.market ? { market: p.market.address } : {}),
        ...(p.side === SIDE.YES || p.side === SIDE.NO ? { side: p.side as 1 | 2 } : {}),
        ...(p.action === ACTION.WITHDRAW ? { recipient: keys.wallet } : {}),
      });
      const feeRecipient = cfg.relayerFeeAccount;
      if (!feeRecipient) throw new DataError('relayer-down', 'The relayer has no fee account configured.', 'Nothing was spent. Try again later.');
      if (quote.fee_recipient && quote.fee_recipient !== feeRecipient) {
        throw new DataError('relayer-refused', 'The relayer quoted a different fee account than its config.', 'Nothing was spent. Reload and try again.');
      }
      if (buy && quote.listed === false) throw new DataError('market-unlisted', 'This market is not yet open for private buys.', 'Selling or redeeming shares you hold still works.');
      const fee = feeFor(BigInt(quote.relayer_fee), p.fee, quote.max_fee != null ? { maxFee: Number(quote.max_fee) } : cfg);
      if (buy && quote.buy_cap != null && part.amount - fee > BigInt(quote.buy_cap)) {
        throw new DataError('buy-too-large', 'This buy is larger than a private buy can be in this market.', 'Enter a smaller amount.');
      }
      const minOutput =
        parts.length === 1 ? p.minOutput : buy ? shareOf(p.minOutput, part.amount - fee, p.outAmount - p.fee) : shareOf(p.minOutput, part.amount, p.outAmount);
      const validUntil = validUntilFor(quote.valid_until_suggested, cfg);
      const tree = await this.latestTree(part.tree);
      let plan: TransactPlan;
      try {
        const req: TransactRequest = {
          keys,
          tree,
          notes: part.notes,
          action: p.action,
          side: p.side,
          market: p.market?.address ?? null,
          marketId,
          outAmount: part.amount,
          fee,
          minOutput,
          recipient: p.action === ACTION.WITHDRAW ? keys.wallet : null,
          programId: cfg.programId,
          cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster],
          feeRecipient,
          validUntil,
          maxFee: BigInt(Math.min(cfg.maxFee || 1_000_000, 1_000_000)),
        };
        plan = planTransact(req);
      } catch (e) {
        planError(e);
      }
      let registered = false;
      const relay = async (args: TransactArgs, current: TransactPlan): Promise<string> => {
        onPart({ step: 'relay' });
        const wire: WireRelayRequest = {
          nf1: toHex(current.nf1),
          nf2: toHex(current.nf2),
          args: toRelayArgs(args),
          ...(p.market ? { market: p.market.address } : {}),
        };
        try {
          return (await this.api.relay(wire)).signature;
        } catch (e) {
          if (!(e instanceof DataError) || e.code !== 'market-not-registered' || !p.market || registered) throw e;
          registered = true;
          await this.ensureRegistered({ ...p.market, registered: false }, onPart);
          onPart({ step: 'relay' });
          return (await this.api.relay(wire)).signature;
        }
      };
      let ms = 0;
      let signature: string;
      try {
        const result = await proveAndSubmit(plan, {
          prove: async (inputs: SpendCircuitInputs) => {
            const pr = await this.prove(inputs, { onProgress: (e) => onPart({ step: e.stage, pct: e.pct }) });
            ms += pr.ms;
            return { proof128: proof256To128(pr.proof256) };
          },
          submit: relay,
          latestTree: (id: number) => this.latestTree(id),
          maxAttempts: 3,
          isUnknownRoot: (e: unknown) => e instanceof DataError && e.code === 'stale-root',
          onRetry: (e: { reproved: boolean }) =>
            onPart({
              step: 'refresh',
              detail: e.reproved ? 'The pool moved on while your proof was built. Nothing was spent.' : 'Waiting for the relayer to see the newest pool state. Nothing was spent.',
            }),
        });
        signature = result.result;
      } catch (e) {
        if (e instanceof UnknownRootError) throw new DataError('stale-root', 'The pool kept moving while your proof was built.', 'Nothing was spent. Try again in a moment.');
        if (e instanceof PlanExpiredError) throw new DataError('relayer-refused', 'This order expired before it was accepted.', 'Nothing was spent. Try again.');
        throw e;
      }
      onPart({ step: 'confirm' });
      return { signature, ms, relayer: cfg.relayer ?? 'the Veiled relayer', fee };
    });
  }

  private result(sent: Sent[], footprint: FootprintLine[]): ActionResult {
    const last = sent[sent.length - 1] as Sent;
    return {
      signature: last.signature,
      ...(sent.length > 1 ? { signatures: sent.map((s) => s.signature) } : {}),
      signer: last.relayer,
      simulated: false,
      proofMs: sent.reduce((s, x) => s + x.ms, 0),
      footprint: [...footprint, ...splitLine(sent.length)],
    };
  }

  async trade(a: TradeInput, on: OnStep): Promise<ActionResult> {
    const buy = a.action === 'buy';
    const sent = await this.send(
      a.keys,
      a.snapshot,
      { action: buy ? ACTION.BUY : ACTION.SELL, side: a.side === 'yes' ? SIDE.YES : SIDE.NO, market: a.market, outAmount: a.amount, minOutput: a.minOutput, fee: a.fee },
      on,
    );
    const fees = sent.reduce((s, x) => s + x.fee, 0n);
    return this.result(sent, [
      { label: 'Transaction', value: buy ? `Veiled pool bought ${a.side.toUpperCase()} with ${usdc(Number(a.amount - fees))}` : `Veiled pool sold ${shares(Number(a.amount), a.side)}` },
      { label: 'Market', value: a.market.name },
      { label: 'Signed and paid by', value: `${short(a.market.registered ? (sent[0] as Sent).relayer : 'the relayer')} (Veiled relayer)`, mono: true },
      { label: 'Your wallet', value: 'Not in this transaction' },
    ]);
  }

  async redeem(
    a: { keys: NoteKeys; wallet: string; market: TradeInput['market']; side: 'yes' | 'no'; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult> {
    const sharesHeld = a.snapshot.positions.find((p) => !p.kind && p.marketId === a.market.marketId && p.side === a.side)?.shares ?? 0n;
    const sent = await this.send(
      a.keys,
      a.snapshot,
      { action: ACTION.REDEEM, side: a.side === 'yes' ? SIDE.YES : SIDE.NO, market: a.market, outAmount: sharesHeld, minOutput: 0n, fee: a.fee },
      on,
    );
    return this.result(sent, [
      { label: 'Transaction', value: `Veiled pool redeemed ${shares(Number(sharesHeld), a.side)}` },
      { label: 'Your wallet', value: 'Not in this transaction' },
    ]);
  }

  async withdraw(a: { keys: NoteKeys; wallet: string; amount: bigint; fee: bigint; snapshot: PrivateSnapshot }, on: OnStep): Promise<ActionResult> {
    on({ step: 'screen' });
    await this.api.screen(a.wallet);
    const sent = await this.send(a.keys, a.snapshot, { action: ACTION.WITHDRAW, side: 0, market: null, outAmount: a.amount, minOutput: 0n, fee: a.fee }, on);
    const fees = sent.reduce((s, x) => s + x.fee, 0n);
    return this.result(sent, [
      { label: 'Transaction', value: `Veiled pool paid ${usdc(Number(a.amount - fees))} to your wallet` },
      { label: 'Recipient', value: a.wallet, mono: true },
      { label: 'Not visible', value: 'Which trades the money came from' },
    ]);
  }

  /**
   * A private venue action (actions 5–11) through `veiled::transact` into veiled_venue: the relayer quotes and signs,
   * the proof is built here, and the user's wallet is in no transaction. MKT_CREATE goes as one action (a market is
   * created once), and binds the metadata hash and both times through the proof.
   */
  async venue(a: VenueInput, on: OnStep): Promise<ActionResult> {
    const cfg = await readConfig();
    const feeRecipient = cfg.relayerFeeAccount;
    if (!feeRecipient) throw new DataError('relayer-down', 'The relayer has no fee account configured.', 'Nothing was spent. Try again later.');
    const { action, quote: quoteName } = VENUE_ACTION[a.action];
    on({ step: 'select' });
    const cls = venueSpend(a);
    // A create is one private action (a market is created once): however far the notes are spread, it says so, with the
    // way out (one deposit lands as one note, which the create spends with your largest).
    const fragmented = new DataError('note-fragmented', 'Creating a market spends one private action, and your balance is split over more notes than one action can combine.', 'Deposit the liquidity in one go, then create: the deposit is one note.');
    let parts: Part<OwnedNote>[];
    try {
      parts = partsFor(a.snapshot.notes, cls.kind, cls.asset, cls.sub, a.amount);
    } catch (e) {
      if (a.action === 'create' && e instanceof DataError && e.code === 'note-fragmented') throw fragmented;
      throw e;
    }
    if (a.action === 'create' && parts.length > 1) throw fragmented;
    const marketId = BigInt(a.market.marketId);
    const sent = await runParts(parts, on, async (part, index, onPart) => {
      if (index > 0) onPart({ step: 'select' });
      const q = await this.api.quote({ action: quoteName, amount: part.amount, market: a.market.address, side: a.outcome, slippageBps: a.slippageBps ?? 100 }).catch((e: unknown) => {
        throw toDataError(e, '/v1/quote');
      });
      if (q.fee_recipient && q.fee_recipient !== feeRecipient) {
        throw new DataError('relayer-refused', 'The relayer quoted a different fee account than its config.', 'Nothing was spent. Reload and try again.');
      }
      const fee = feeFor(BigInt(q.relayer_fee), 0n, q.max_fee != null ? { maxFee: Number(q.max_fee) } : cfg);
      if (a.action === 'buy' && q.buy_cap != null && part.amount - fee > BigInt(q.buy_cap)) {
        throw new DataError('buy-too-large', `This buy is larger than the market takes at once: at most ${(Number(q.buy_cap) / 1e6).toFixed(2)} USDC now, after the relayer fee.`, 'Nothing was spent. Enter a smaller amount.');
      }
      const minOutput = VENUE_BOUNDED.includes(a.action) ? BigInt(q.min_output ?? '0') : 0n;
      if (VENUE_BOUNDED.includes(a.action) && minOutput <= 0n) {
        throw new DataError('relayer-refused', 'The relayer quoted no price bound for this action.', 'Nothing was spent. Reload and try again.');
      }
      const tree = await this.latestTree(part.tree);
      let plan: TransactPlan;
      try {
        plan = planTransact({
          keys: a.keys,
          tree,
          notes: part.notes,
          action,
          side: a.outcome,
          market: a.market.address,
          marketId,
          outAmount: part.amount,
          fee,
          minOutput,
          recipient: null,
          programId: cfg.programId,
          cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster],
          feeRecipient,
          validUntil: validUntilFor(q.valid_until_suggested, cfg),
          maxFee: BigInt(Math.min(cfg.maxFee || 1_000_000, 1_000_000)),
          now: BigInt(Math.floor(Date.now() / 1000)),
          ...(a.create
            ? { create: { metadataHash: hexBytes(a.create.metadataHash), closeTs: BigInt(a.create.closeTs), resolutionDeadline: BigInt(a.create.resolutionDeadline) } }
            : {}),
        });
      } catch (e) {
        planError(e);
      }
      let ms = 0;
      try {
        const result = await proveAndSubmit(plan, {
          prove: async (inputs: SpendCircuitInputs) => {
            const pr = await this.prove(inputs, { onProgress: (e) => onPart({ step: e.stage, pct: e.pct }) });
            ms += pr.ms;
            return { proof128: proof256To128(pr.proof256) };
          },
          submit: async (args: TransactArgs, current: TransactPlan) => {
            onPart({ step: 'relay' });
            const wire: WireRelayRequest = { nf1: toHex(current.nf1), nf2: toHex(current.nf2), args: toRelayArgs(args), market: a.market.address };
            try {
              return (await this.api.relay(wire)).signature;
            } catch (e) {
              throw toDataError(e, '/v1/relay');
            }
          },
          latestTree: (id: number) => this.latestTree(id),
          maxAttempts: 3,
          isUnknownRoot: (e: unknown) => e instanceof DataError && e.code === 'stale-root',
          onRetry: (e: { reproved: boolean }) =>
            onPart({ step: 'refresh', detail: e.reproved ? 'The pool moved on while your proof was built. Nothing was spent.' : 'Waiting for the relayer to see the newest pool state. Nothing was spent.' }),
        });
        onPart({ step: 'confirm' });
        return { signature: result.result, ms, relayer: cfg.relayer ?? 'the Veiled relayer', fee };
      } catch (e) {
        if (e instanceof UnknownRootError) throw new DataError('stale-root', 'The pool kept moving while your proof was built.', 'Nothing was spent. Try again in a moment.');
        if (e instanceof PlanExpiredError) throw new DataError('relayer-refused', 'This order expired before it was accepted.', 'Nothing was spent. Try again.');
        throw toDataError(e, '/v1/relay');
      }
    });
    const what = venueWhat(a, sent.reduce((s, x) => s + x.fee, 0n));
    return this.result(sent, venueFootprint(a, (sent[0] as Sent).relayer, what));
  }

  /** One private action through veiled → veiled_venue: prove here, the relayer submits (the shared tail of 12–15). */
  private async proveRelay(plan: TransactPlan, wire: (args: TransactArgs, current: TransactPlan) => WireRelayRequest, onPart: OnStep): Promise<{ signature: string; ms: number }> {
    let ms = 0;
    try {
      const result = await proveAndSubmit(plan, {
        prove: async (inputs: SpendCircuitInputs) => {
          const pr = await this.prove(inputs, { onProgress: (e) => onPart({ step: e.stage, pct: e.pct }) });
          ms += pr.ms;
          return { proof128: proof256To128(pr.proof256) };
        },
        submit: async (args: TransactArgs, current: TransactPlan) => {
          onPart({ step: 'relay' });
          try {
            return (await this.api.relay(wire(args, current))).signature;
          } catch (e) {
            throw toDataError(e, '/v1/relay');
          }
        },
        latestTree: (id: number) => this.latestTree(id),
        maxAttempts: 3,
        isUnknownRoot: (e: unknown) => e instanceof DataError && e.code === 'stale-root',
        onRetry: (e: { reproved: boolean }) =>
          onPart({ step: 'refresh', detail: e.reproved ? 'The pool moved on while your proof was built. Nothing was spent.' : 'Waiting for the relayer to see the newest pool state. Nothing was spent.' }),
      });
      onPart({ step: 'confirm' });
      return { signature: result.result, ms };
    } catch (e) {
      if (e instanceof UnknownRootError) throw new DataError('stale-root', 'The pool kept moving while your proof was built.', 'Nothing was spent. Try again in a moment.');
      if (e instanceof PlanExpiredError) throw new DataError('relayer-refused', 'This order expired before it was accepted.', 'Nothing was spent. Try again.');
      throw toDataError(e, '/v1/relay');
    }
  }

  /**
   * TURBO_BET (12) or TURBO_CLAIM (13). The relayer quotes `turbo_bet` / `turbo_claim` on the round; the plan binds
   * the round's (symbol, open_ts), so the planner refuses a note bet into, or claimed from, another round.
   */
  async turbo(a: TurboInput, on: OnStep): Promise<ActionResult> {
    const cfg = await readConfig();
    const feeRecipient = cfg.relayerFeeAccount;
    if (!feeRecipient) throw new DataError('relayer-down', 'The relayer has no fee account configured.', 'Nothing was spent. Try again later.');
    const bet = a.action === 'bet';
    on({ step: 'select' });
    const assetId = BigInt(a.round.assetId);
    const parts = bet ? partsFor(a.snapshot.notes, KIND.USDC, USDC_ASSET, 0, a.amount) : partsFor(a.snapshot.notes, KIND.TURBO, assetId, a.side, a.amount);
    const sent = await runParts(parts, on, async (part, index, onPart) => {
      if (index > 0) onPart({ step: 'select' });
      const q = await this.api.quote({ action: bet ? 'turbo_bet' : 'turbo_claim', amount: part.amount, market: a.round.address, side: a.side }).catch((e: unknown) => {
        throw toDataError(e, '/v1/quote');
      });
      if (q.fee_recipient && q.fee_recipient !== feeRecipient) {
        throw new DataError('relayer-refused', 'The relayer quoted a different fee account than its config.', 'Nothing was spent. Reload and try again.');
      }
      const fee = feeFor(BigInt(q.relayer_fee), 0n, q.max_fee != null ? { maxFee: Number(q.max_fee) } : cfg);
      const tree = await this.latestTree(part.tree);
      let plan: TransactPlan;
      try {
        plan = planTransact({
          keys: a.keys,
          tree,
          notes: part.notes,
          action: bet ? ACTION.TURBO_BET : ACTION.TURBO_CLAIM,
          side: a.side,
          market: a.round.address,
          marketId: assetId,
          outAmount: part.amount,
          fee,
          minOutput: 0n,
          recipient: null,
          programId: cfg.programId,
          cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster],
          feeRecipient,
          validUntil: validUntilFor(q.valid_until_suggested, cfg),
          maxFee: BigInt(Math.min(cfg.maxFee || 1_000_000, 1_000_000)),
          now: BigInt(Math.floor(Date.now() / 1000)),
          round: { symbol: a.round.symbol, openTs: BigInt(a.round.openTs) },
        });
      } catch (e) {
        planError(e);
      }
      const r = await this.proveRelay(plan, (args, current) => ({ nf1: toHex(current.nf1), nf2: toHex(current.nf2), args: toRelayArgs(args), market: a.round.address }), onPart);
      return { ...r, relayer: cfg.relayer ?? 'the Veiled relayer', fee };
    });
    const fees = sent.reduce((s, x) => s + x.fee, 0n);
    return this.result(sent, turboFootprint(a, (sent[0] as Sent).relayer, fees));
  }

  /**
   * A launch action through the turbo alias (LAUNCH-DESIGN §4, §7): turbo's path above with the Launch (pledge,
   * withdrawal) or the Market it opened (exit) as the venue account, and no round to bind. A pledge is exactly one
   * private action: `out_amount` is the pledge plus the quoted fee, so the launch note holds exactly the pledge. A
   * withdrawal or an exit spends launch notes `(4, market id, side)`, in as many actions as its notes need (F-02).
   */
  async launch(a: LaunchInput, on: OnStep): Promise<ActionResult & { fees: bigint }> {
    const cfg = await readConfig();
    const feeRecipient = cfg.relayerFeeAccount;
    if (!feeRecipient) throw new DataError('relayer-down', 'The relayer has no fee account configured.', 'Nothing was spent. Try again later.');
    const pledge = a.action === 'pledge';
    const venue = launchVenue(a);
    const marketId = BigInt(a.launch.marketId);
    on({ step: 'select' });
    const checkRecipient = (q: { fee_recipient: string | null }) => {
      if (q.fee_recipient && q.fee_recipient !== feeRecipient) {
        throw new DataError('relayer-refused', 'The relayer quoted a different fee account than its config.', 'Nothing was spent. Reload and try again.');
      }
    };
    const send = async (part: Part<OwnedNote>, outAmount: bigint, q: { relayer_fee: string; max_fee: string | null; valid_until_suggested: number }, onPart: OnStep): Promise<Sent> => {
      const fee = feeFor(BigInt(q.relayer_fee), 0n, q.max_fee != null ? { maxFee: Number(q.max_fee) } : cfg);
      const tree = await this.latestTree(part.tree);
      let plan: TransactPlan;
      try {
        plan = planTransact({
          keys: a.keys,
          tree,
          notes: part.notes,
          action: pledge ? ACTION.TURBO_BET : ACTION.TURBO_CLAIM,
          side: a.side,
          market: venue,
          marketId,
          outAmount,
          fee,
          minOutput: 0n,
          recipient: null,
          programId: cfg.programId,
          cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster],
          feeRecipient,
          validUntil: validUntilFor(q.valid_until_suggested, cfg),
          maxFee: BigInt(Math.min(cfg.maxFee || 1_000_000, 1_000_000)),
          now: BigInt(Math.floor(Date.now() / 1000)),
        });
      } catch (e) {
        planError(e);
      }
      const r = await this.proveRelay(plan, (args, current) => ({ nf1: toHex(current.nf1), nf2: toHex(current.nf2), args: toRelayArgs(args), market: venue }), onPart);
      return { ...r, relayer: cfg.relayer ?? 'the Veiled relayer', fee };
    };
    let sent: Sent[];
    if (pledge) {
      const q = await quoteLaunchPledge(this.api, venue, a.side, a.amount, a.fee ?? 0n);
      checkRecipient(q);
      const parts = partsFor(a.snapshot.notes, KIND.USDC, USDC_ASSET, 0, a.amount + BigInt(q.relayer_fee));
      if (parts.length > 1) {
        throw new DataError(
          'note-fragmented',
          'A pledge on one side is one private action, and your balance is split over more notes than one action can combine.',
          'Nothing was spent. Pledge a smaller amount first, or deposit the pledge in one go.',
        );
      }
      sent = [await send(parts[0] as Part<OwnedNote>, a.amount + BigInt(q.relayer_fee), q, on)];
    } else {
      const parts = partsFor(a.snapshot.notes, KIND.TURBO, marketId, a.side, a.amount);
      sent = await runParts(parts, on, async (part, index, onPart) => {
        if (index > 0) onPart({ step: 'select' });
        const q = await this.api.quote({ action: 'turbo_claim', amount: part.amount, market: venue, side: a.side }).catch((e: unknown) => {
          throw toDataError(e, '/v1/quote');
        });
        checkRecipient(q);
        return send(part, part.amount, q, onPart);
      });
    }
    const fees = sent.reduce((s, x) => s + x.fee, 0n);
    return { ...this.result(sent, launchFootprint(a, (sent[0] as Sent).relayer)), fees };
  }

  /**
   * PARLAY_BUY (14) or PARLAY_CLAIM (15), in parlay-smoke's order: quote the slip (/v1/venue/parlay/quote), plan with
   * `parlay.legs` (the planner derives the ticket from the legs and nf1), prove, then relay with `market` = the ticket
   * and `legs` = the leg markets. A buy is one private action: the ticket is bound to its first note.
   */
  async parlay(a: ParlayInput, on: OnStep): Promise<ParlayResult> {
    const cfg = await readConfig();
    const feeRecipient = cfg.relayerFeeAccount;
    if (!feeRecipient) throw new DataError('relayer-down', 'The relayer has no fee account configured.', 'Nothing was spent. Try again later.');
    const maxFee = BigInt(Math.min(cfg.maxFee || 1_000_000, 1_000_000));
    const now = BigInt(Math.floor(Date.now() / 1000));
    on({ step: 'select' });
    if (a.action === 'buy') {
      const legs = (a.legs ?? []).map((l) => ({ marketId: BigInt(l.marketId), outcome: l.outcome }));
      const q = await this.api.parlayQuote({ legs, stake: a.stake ?? 0n, slippageBps: a.slippageBps ?? 200 }).catch((e: unknown) => {
        throw toDataError(e, '/v1/venue/parlay/quote');
      });
      if (!q.ok || !q.out_amount || !q.relayer_fee || !q.min_payout || !q.payout) {
        throw new DataError('relayer-refused', VENUE_REFUSAL_TEXT[q.refusal ?? ''] ?? 'The venue would refuse this parlay now.', `${q.refusal ?? 'No relayer quote'}. Nothing was spent.`);
      }
      const fee = feeFor(BigInt(q.relayer_fee), 0n, cfg);
      const parts = partsFor(a.snapshot.notes, KIND.USDC, USDC_ASSET, 0, BigInt(q.out_amount));
      if (parts.length > 1) {
        throw new DataError('note-fragmented', 'A parlay is one private action, and your balance is split over more notes than one action can combine.', 'Make a smaller trade first to combine notes, or lower the stake.');
      }
      const part = parts[0] as Part<OwnedNote>;
      let plan: TransactPlan;
      try {
        plan = planTransact({
          keys: a.keys,
          tree: await this.latestTree(part.tree),
          notes: part.notes,
          action: ACTION.PARLAY_BUY,
          side: legs.length,
          market: null,
          marketId: null,
          outAmount: BigInt(q.out_amount),
          fee,
          minOutput: BigInt(q.min_payout),
          recipient: null,
          programId: cfg.programId,
          cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster],
          feeRecipient,
          validUntil: now + 600n,
          maxFee,
          now,
          parlay: { legs },
        });
      } catch (e) {
        planError(e);
      }
      const ticket = plan.parlay;
      if (!ticket) throw new DataError('unknown', 'The planner did not derive a ticket for this parlay.');
      const r = await this.proveRelay(
        plan,
        (args, current) => ({
          nf1: toHex(current.nf1),
          nf2: toHex(current.nf2),
          args: toRelayArgs(args),
          market: (current.parlay ?? ticket).ticket.toBase58(),
          legs: (current.parlay ?? ticket).remaining.slice(1).map((k) => k.toBase58()),
        }),
        on,
      );
      const relayer = cfg.relayer ?? 'the Veiled relayer';
      return {
        ...this.result([{ ...r, relayer, fee }], parlayFootprint('buy', relayer, BigInt(a.stake ?? 0n), legs.length)),
        ticket: ticket.ticket.toBase58(),
        assetId: ticket.assetId.toString(),
        payout: BigInt(q.payout),
      };
    }
    const t = a.ticket;
    if (!t) throw new DataError('unknown', 'No ticket to claim.');
    const assetId = BigInt(t.assetId);
    const notes = a.snapshot.notes.filter((n) => n.kind === KIND.PARLAY && n.asset === assetId && n.status !== 'spent' && n.amount > 0n);
    const total = notes.reduce((s, n) => s + n.amount, 0n);
    if (!notes.length) throw new DataError('insufficient-balance', 'The private ticket for this parlay is not in this wallet, or it was already claimed.');
    const parts = partsFor(a.snapshot.notes, KIND.PARLAY, assetId, 0, total);
    if (parts.length > 1) throw new DataError('note-fragmented', 'This ticket is split over notes in different trees.', 'A claim spends the whole ticket in one action.');
    const part = parts[0] as Part<OwnedNote>;
    const q = await this.api.quote({ action: 'parlay_claim', amount: total, market: t.address }).catch((e: unknown) => {
      throw toDataError(e, '/v1/quote');
    });
    if (q.fee_recipient && q.fee_recipient !== feeRecipient) {
      throw new DataError('relayer-refused', 'The relayer quoted a different fee account than its config.', 'Nothing was spent. Reload and try again.');
    }
    const fee = feeFor(BigInt(q.relayer_fee), 0n, q.max_fee != null ? { maxFee: Number(q.max_fee) } : cfg);
    let plan: TransactPlan;
    try {
      plan = planTransact({
        keys: a.keys,
        tree: await this.latestTree(part.tree),
        notes: part.notes,
        action: ACTION.PARLAY_CLAIM,
        side: 0,
        market: t.address,
        marketId: assetId,
        outAmount: total,
        fee,
        minOutput: 0n,
        recipient: null,
        programId: cfg.programId,
        cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster],
        feeRecipient,
        validUntil: validUntilFor(q.valid_until_suggested, cfg),
        maxFee,
        now,
      });
    } catch (e) {
      planError(e);
    }
    const r = await this.proveRelay(plan, (args, current) => ({ nf1: toHex(current.nf1), nf2: toHex(current.nf2), args: toRelayArgs(args), market: t.address }), on);
    const relayer = cfg.relayer ?? 'the Veiled relayer';
    return { ...this.result([{ ...r, relayer, fee }], parlayFootprint('claim', relayer, total, 0)), ticket: t.address, assetId: t.assetId };
  }

  /**
   * EVIDENCE_COMMIT (16) or EVIDENCE_CLAIM (17), in PARLAY_BUY / PARLAY_CLAIM's order: quote, plan with `evidence`
   * (the planner derives the item from the market id and nf1 and binds the content hash in `recipient`), prove, then
   * relay with `market` = the item PDA and `evidence_market_id` (the relayer adds the pot and the market as the extra
   * accounts). One private action each. The quote prices both: a commit proves `amount` = stake + fee and stakes
   * `expected_output`; a claim spends the whole stake note and pays `expected_output` = the item's payout less the fee.
   */
  async evidence(a: EvidenceInput, on: OnStep): Promise<EvidenceResult> {
    const cfg = await readConfig();
    const feeRecipient = cfg.relayerFeeAccount;
    if (!feeRecipient) throw new DataError('relayer-down', 'The relayer has no fee account configured.', 'Nothing was spent. Try again later.');
    const maxFee = BigInt(Math.min(cfg.maxFee || 1_000_000, 1_000_000));
    const now = BigInt(Math.floor(Date.now() / 1000));
    const marketId = BigInt(a.marketId);
    on({ step: 'select' });
    const commit = a.action === 'commit';
    let plan: TransactPlan;
    let fee: bigint;
    let amount: bigint;
    let received: bigint;
    if (commit) {
      const stake = a.stake ?? 0n;
      if (stake <= 0n || !a.contentHash) throw new DataError('unknown', 'No stake or content to commit.');
      const q = await this.api.quote({ action: 'evidence_commit', amount: stake, market: evidencePotAddress(marketId).toBase58() }).catch((e: unknown) => {
        throw toDataError(e, '/v1/quote');
      });
      if (q.fee_recipient && q.fee_recipient !== feeRecipient) {
        throw new DataError('relayer-refused', 'The relayer quoted a different fee account than its config.', 'Nothing was spent. Reload and try again.');
      }
      fee = feeFor(BigInt(q.relayer_fee), 0n, q.max_fee != null ? { maxFee: Number(q.max_fee) } : cfg);
      const outAmount = BigInt(q.amount);
      if (BigInt(q.expected_output) !== stake || outAmount !== stake + fee) {
        throw new DataError('relayer-refused', 'The stake for this market changed.', 'Nothing was spent. Reload the market and try again.');
      }
      amount = stake;
      received = stake;
      const parts = partsFor(a.snapshot.notes, KIND.USDC, USDC_ASSET, 0, outAmount);
      if (parts.length > 1) {
        throw new DataError('note-fragmented', 'Sending evidence is one private action, and your balance is split over more notes than one action can combine.', 'Make a small trade first to combine notes.');
      }
      const part = parts[0] as Part<OwnedNote>;
      try {
        plan = planTransact({
          keys: a.keys,
          tree: await this.latestTree(part.tree),
          notes: part.notes,
          action: ACTION.EVIDENCE_COMMIT,
          side: 0,
          market: null,
          marketId: null,
          outAmount,
          fee,
          minOutput: 0n,
          recipient: null,
          programId: cfg.programId,
          cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster],
          feeRecipient,
          validUntil: validUntilFor(q.valid_until_suggested, cfg),
          maxFee,
          now,
          evidence: { marketId, contentHash: a.contentHash, stake },
        });
      } catch (e) {
        planError(e);
      }
    } else {
      if (!a.itemId) throw new DataError('unknown', 'No evidence item to claim.');
      const itemId = BigInt(a.itemId);
      const advance = a.action === 'advance';
      const notes = a.snapshot.notes.filter((n) => n.kind === KIND.EVIDENCE && n.asset === itemId && n.status !== 'spent' && n.amount > 0n);
      const total = notes.reduce((s, n) => s + n.amount, 0n);
      if (!notes.length) throw new DataError('insufficient-balance', 'The private stake for this evidence is not in this wallet, or it was already claimed.');
      // An advance spends exactly the advance; the proof's change note keeps the rest of the stake for the claim.
      const spend = advance ? (a.amount ?? 0n) : total;
      if (advance && (spend <= 0n || spend >= total)) throw new DataError('relayer-refused', 'This evidence has no advance to take.', 'Nothing was spent.');
      const parts = partsFor(a.snapshot.notes, KIND.EVIDENCE, itemId, 0, total);
      if (parts.length > 1) throw new DataError('note-fragmented', 'This stake is split over notes in different trees.', 'A claim spends the whole stake in one action.');
      const part = parts[0] as Part<OwnedNote>;
      const item = evidenceItemAddress(itemId).toBase58();
      const q = await this.api.quote({ action: 'evidence_claim', amount: spend, market: item }).catch((e: unknown) => {
        throw toDataError(e, '/v1/quote');
      });
      if (q.fee_recipient && q.fee_recipient !== feeRecipient) {
        throw new DataError('relayer-refused', 'The relayer quoted a different fee account than its config.', 'Nothing was spent. Reload and try again.');
      }
      if (advance !== (q.evidence?.advance === true) || BigInt(q.amount) !== spend) {
        throw new DataError('relayer-refused', advance ? 'The advance for this evidence changed.' : 'The claim for this evidence changed.', 'Nothing was spent. Reload and try again.');
      }
      fee = feeFor(BigInt(q.relayer_fee), 0n, q.max_fee != null ? { maxFee: Number(q.max_fee) } : cfg);
      amount = spend;
      received = BigInt(q.expected_output);
      if (received <= 0n) throw new DataError('relayer-refused', 'This evidence lost its stake, so there is nothing to claim.', 'Nothing was spent.');
      try {
        plan = planTransact({
          keys: a.keys,
          tree: await this.latestTree(part.tree),
          notes: part.notes,
          action: ACTION.EVIDENCE_CLAIM,
          side: 0,
          market: item,
          marketId: itemId,
          outAmount: spend,
          fee,
          minOutput: 0n,
          recipient: null,
          programId: cfg.programId,
          cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster],
          feeRecipient,
          validUntil: validUntilFor(q.valid_until_suggested, cfg),
          maxFee,
          now,
          evidence: advance ? { marketId, advance: spend } : { marketId },
        });
      } catch (e) {
        planError(e);
      }
    }
    const planned = plan.evidence;
    if (!planned) throw new DataError('unknown', 'The planner did not derive the evidence item.');
    const r = await this.proveRelay(
      plan,
      (args, current) => evidenceRelayRequest(current, args, current.evidence ?? planned),
      on,
    );
    const relayer = cfg.relayer ?? 'the Veiled relayer';
    return {
      ...this.result([{ ...r, relayer, fee }], evidenceFootprint(a.action, relayer, amount)),
      itemId: planned.itemId.toString(),
      item: planned.item.toBase58(),
      fee,
      received,
    };
  }
}

/** The footprint of an evidence commit, advance or claim: the relayer signs; the item and its hash are public, the wallet is not. */
export function evidenceFootprint(action: 'commit' | 'claim' | 'advance', relayer: string, amount: bigint): FootprintLine[] {
  return [
    {
      label: 'Transaction',
      value: action === 'commit'
        ? `Veiled pool staked ${usdc(Number(amount))} on a piece of evidence`
        : action === 'advance' ? `Veiled pool took a ${usdc(Number(amount))} advance on an evidence stake` : 'Veiled pool claimed an evidence stake',
    },
    {
      label: 'Visible to anyone',
      value: action === 'commit'
        ? 'The hash of your evidence and the stake. The text and any files stay hidden until the cutoff.'
        : action === 'advance' ? 'The evidence item and its advance' : 'The evidence item and its payout',
    },
    { label: 'Signed and paid by', value: `${relayer.length > 20 ? short(relayer) : relayer} (Veiled relayer)`, mono: true },
    { label: 'Your wallet', value: 'Not in this transaction' },
  ];
}

/** The footprint of a turbo bet or claim: the relayer signs; the round and the side are public, the wallet is not. */
export function turboFootprint(a: Pick<TurboInput, 'action' | 'round' | 'side' | 'amount'>, relayer: string, fees: bigint): FootprintLine[] {
  const side = a.side === 1 ? 'UP' : 'DOWN';
  return [
    { label: 'Transaction', value: a.action === 'bet' ? `Veiled pool bet ${usdc(Number(a.amount - fees))} on ${side}` : `Veiled pool claimed a ${side} stake of ${usdc(Number(a.amount))}` },
    { label: 'Round', value: `${a.round.symbol}/USD, opened ${new Date(a.round.openTs * 1000).toISOString().slice(11, 19)} UTC` },
    { label: 'Signed and paid by', value: `${relayer.length > 20 ? short(relayer) : relayer} (Veiled relayer)`, mono: true },
    { label: 'Your wallet', value: 'Not in this transaction' },
  ];
}

/** The footprint of a launch action: the relayer signs; the launch, the side and the amount are public, the wallet is not. */
export function launchFootprint(a: Pick<LaunchInput, 'action' | 'launch' | 'side' | 'amount'>, relayer: string): FootprintLine[] {
  const side = a.launch.labels[a.side - 1] ?? (a.side === 1 ? 'Yes' : 'No');
  const what =
    a.action === 'pledge'
      ? `Veiled pool pledged ${usdc(Number(a.amount))} on ${side}`
      : a.action === 'withdraw'
        ? `Veiled pool withdrew a ${side} pledge of ${usdc(Number(a.amount))}`
        : `Veiled pool exited a ${side} pledge of ${usdc(Number(a.amount))}`;
  return [
    { label: 'Transaction', value: what },
    { label: 'Launch', value: a.launch.question },
    { label: 'Signed and paid by', value: `${relayer.length > 20 ? short(relayer) : relayer} (Veiled relayer)`, mono: true },
    { label: 'Your wallet', value: 'Not in this transaction' },
  ];
}

/** The footprint of a parlay buy or claim. */
export function parlayFootprint(action: 'buy' | 'claim', relayer: string, amount: bigint, legs: number): FootprintLine[] {
  return [
    { label: 'Transaction', value: action === 'buy' ? `Veiled pool bought a ${legs}-leg parlay ticket for ${usdc(Number(amount))}` : 'Veiled pool claimed a parlay ticket' },
    { label: 'Signed and paid by', value: `${relayer.length > 20 ? short(relayer) : relayer} (Veiled relayer)`, mono: true },
    { label: 'Your wallet', value: 'Not in this transaction' },
  ];
}

const usdc = (micro: number) => `${(micro / 1_000_000).toFixed(2)} USDC`;

/** What a venue action did, in words (the footprint's first line). */
export function venueWhat(a: Pick<VenueInput, 'action' | 'amount' | 'outcome'>, fees: bigint): string {
  const amount = (x: bigint) => `${(Number(x) / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  switch (a.action) {
    case 'buy': return `Veiled pool bought outcome ${a.outcome} with ${usdc(Number(a.amount - fees))}`;
    case 'sell': return `Veiled pool sold ${amount(a.amount)} shares of outcome ${a.outcome}`;
    case 'redeem': return `Veiled pool redeemed ${amount(a.amount)} winning shares at 1 USDC each`;
    case 'refund': return `Veiled pool refunded ${amount(a.amount)} shares of a cancelled market`;
    case 'lp_add': return `Veiled pool added ${usdc(Number(a.amount - fees))} of liquidity`;
    case 'lp_withdraw': return `Veiled pool withdrew ${amount(a.amount)} LP units`;
    case 'create': return `Veiled pool created a ${a.outcome}-outcome market with ${usdc(Number(a.amount - fees))} of liquidity`;
  }
}
const shares = (n: number, side: 'yes' | 'no') => `${(n / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${side.toUpperCase()}`;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-6)}`;

/** The engine for the current mode: the demo pool's MockEngine with ?source=mock, the SDK engine otherwise. */
export async function getEngine(): Promise<SdkEngine | import('./mock-engine').MockEngine> {
  const { currentPrivateMode } = await import('./mode');
  if ((await currentPrivateMode()) === 'mock') {
    const { MockEngine } = await import('./mock-engine');
    return new MockEngine();
  }
  return SdkEngine.create();
}

export { USDC_MINT, VEILED_PROGRAM };
