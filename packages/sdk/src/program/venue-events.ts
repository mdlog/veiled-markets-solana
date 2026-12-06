// Decoders for the `veiled_venue` program's log events (NEAR-PORT §2.2, I-5): every event of the venue IDL, from the
// markets (Stage 1), the resolution stage (votes, disputes, committee, bonds), turbo rounds and parlays. The venue uses
// `emit!`, so its events are `Program data:` log lines; they appear in the venue's own transactions (admin, close,
// resolution, turbo keeper) and inside `veiled` transactions that CPI into it (private actions 5–13). Discriminators
// come from the venue IDL. Evidence pots (docs/solana/EVIDENCE-DESIGN.md §4.2) add six more: the admin's open and
// close, the judge's refresh and verdicts, and the private actions 16–17. Launches (docs/solana/LAUNCH-DESIGN.md §2.2)
// add six: propose, graduate and cancel, and the private pledge, withdrawal and exit (turbo's codes 12–13 against a
// Launch or its Market).
//
// A `Program data:` line counts only while the venue program is the innermost running program (the same rule as
// `parseEvents` for `veiled`), so no other program in the transaction can forge a venue event. A line whose
// discriminator this SDK does not know (an event added by a later program version) is returned as
// `{ name: 'Unknown' }` with its raw bytes instead of being dropped or throwing.
//
// Layouts follow `veiled_venue/src/events.rs`, `src/turbo/events.rs`, `src/parlay/events.rs` and `src/launch/events.rs` field for field. `Resolved` and `Cancelled`
// gained fields after Stage 1 (appended): a payload that ends after the Stage 1 prefix still decodes, with the later
// fields null. Bytes after a known layout are ignored, so a field appended by a later program version does not turn
// an event into `Unknown`.
import { PublicKey } from '@solana/web3.js';
import { type PublicKeyLike, equalBytes } from '../bytes.js';
import { VENUE_PROGRAM_ID } from '../constants.js';
import { Reader } from './borsh.js';
import { pk } from './pda.js';
import { VENUE_IDL } from './venue-idl.js';

export type VenueReserves = [bigint, bigint, bigint, bigint];

// ---------------------------------------------------------------------------------------------- markets (Stage 1)

/**
 * MKT_CREATE (action 11): a market was created with `liquidity` micro-USDC (the amount less `creationFee`); `lp` units
 * went to the creator.
 */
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
  /** The creation fee booked into the market's fee pot; null on an event from before the fee existed. */
  creationFee: bigint | null;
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
/**
 * The winner was set. `by`: 1 admin, 2 votes (undisputed), 3 committee, 4 dispute (the committee sided with the
 * disputer). The fields after `by` were appended by the resolution stage: null when the payload is the Stage 1 prefix.
 */
export interface ResolvedEvent {
  name: 'Resolved';
  market: PublicKey;
  winner: number;
  by: number;
  /** The signer of the instruction that wrote the resolution. */
  actor: PublicKey | null;
  /** When the market became resolved (the winner-claim priority window runs from it). */
  resolvedAt: bigint | null;
  /** Losing bonds (votes and a wrong dispute), shared by the winning side or sent to the fee pot (K-2). */
  slashed: bigint | null;
  /** Part of `slashed` that went to the protocol fee pot because nobody bonded the winner. */
  slashedToFees: bigint | null;
  /** The resolver's reward set aside from the protocol fees. */
  resolverReward: bigint | null;
}
/** Refunds by collateral open (T-1). `reason`: 1 admin, 2 resolution deadline, 3 the committee did not act (null on Stage 1). */
export interface CancelledEvent {
  name: 'Cancelled';
  market: PublicKey;
  actor: PublicKey | null;
  reason: number | null;
}
/** A VenueConfig change (`field` names it: "initialized", "paused", "config_applied", ...). */
export interface VenueConfigChangedEvent {
  name: 'ConfigChanged';
  field: string;
}
/** `set_creation_fee`: every market created from now on pays `fee` micro-USDC into its fee pot (0 = none). */
export interface CreationFeeSetEvent {
  name: 'CreationFeeSet';
  fee: bigint;
}

// ------------------------------------------------------------------------------------------- resolution stage

/** Trading ended before the close time (`close_trading`, or `close_market` by the admin or trading closer). */
export interface TradingClosedEvent {
  name: 'TradingClosed';
  market: PublicKey;
  by: PublicKey;
  previousCloseTs: bigint;
  closeTs: bigint;
  /** A link to the reasoning (≤ 300 bytes; empty when none). */
  evidence: string;
}
/** The admin opened (`allowed`) or withdrew a market from early close by the trading closer. */
export interface EarlyCloseSetEvent {
  name: 'EarlyCloseSet';
  market: PublicKey;
  allowed: boolean;
}
/** A bonded vote (N-19), signed by the voter's wallet. */
export interface VotedEvent {
  name: 'Voted';
  market: PublicKey;
  voter: PublicKey;
  outcome: number;
  /** Micro-USDC moved from the voter into the vault. */
  bond: bigint;
  /** The first bond on this outcome (a record only: every winning bond shares the resolver reward by bond). */
  first: boolean;
  evidence: string;
  votingDeadline: bigint;
  disputeDeadline: bigint;
  totalVoters: number;
  totalBonded: bigint;
}
/** The vote was counted; `outcome` 0 is a tie (it goes to the committee). */
export interface VotesCountedEvent {
  name: 'VotesCounted';
  market: PublicKey;
  outcome: number;
  totalVoters: number;
  totalBonded: bigint;
  disputeDeadline: bigint;
}
/** The voted outcome was disputed (N-20). */
export interface DisputedEvent {
  name: 'Disputed';
  market: PublicKey;
  disputer: PublicKey;
  originalOutcome: number;
  proposedOutcome: number;
  /** `dispute_bond_multiplier × total_bonded`, micro-USDC. */
  bond: bigint;
  disputedAt: bigint;
}
/** The market went to the committee. `reason`: 1 `initiate_escalation`, 2 dispute timeout (T-2), 3 tied vote (R-5). */
export interface EscalatedEvent {
  name: 'Escalated';
  market: PublicKey;
  actor: PublicKey;
  reason: number;
  escalatedAt: bigint;
  /** The committee must decide by then, or the market is cancelled. */
  committeeDeadline: bigint;
}
/** A committee member's vote (N-21). */
export interface CommitteeVotedEvent {
  name: 'CommitteeVoted';
  market: PublicKey;
  member: PublicKey;
  outcome: number;
}
/** The committee reached its quorum on one outcome; the next touch of the market writes `Resolved`. */
export interface CommitteeDecidedEvent {
  name: 'CommitteeDecided';
  market: PublicKey;
  outcome: number;
  /** Votes counted (members still on the committee). */
  votes: number;
  decidedAt: bigint;
}
/** The committee was replaced. */
export interface CommitteeSetEvent {
  name: 'CommitteeSet';
  members: PublicKey[];
  quorum: number;
}
/**
 * A bond was claimed (N-23). `kind`: 1 vote, 2 dispute. `paid` = bond + slash share + reward (0 when slashed).
 * `reward` is the bond's pro-rata share of the resolver reward (every winning bond shares it).
 */
export interface BondClaimedEvent {
  name: 'BondClaimed';
  market: PublicKey;
  claimant: PublicKey;
  kind: number;
  outcome: number;
  bond: bigint;
  slashShare: bigint;
  reward: bigint;
  paid: bigint;
}

// ------------------------------------------------------------------------------------------------- turbo rounds

/** A turbo feed was created or replaced (`set_turbo_feed`). */
export interface TurboFeedSetEvent {
  name: 'TurboFeedSet';
  feed: PublicKey;
  symbol: string;
  priceAccount: PublicKey;
  feedId: Uint8Array;
  duration: bigint;
  closeWindow: bigint;
  enabled: boolean;
}
/** A round opened; the baseline was read on chain from its price account, Pyth or Chainlink (N-32 audit log). */
export interface RoundOpenedEvent {
  name: 'RoundOpened';
  round: PublicKey;
  roundId: Uint8Array;
  assetId: bigint;
  symbol: string;
  opener: PublicKey;
  priceAccount: PublicKey;
  feedId: Uint8Array;
  price: bigint;
  conf: bigint;
  expo: number;
  publishTime: bigint;
  openTs: bigint;
  closeTs: bigint;
  bettingDeadline: bigint;
  closeWindow: bigint;
}
/**
 * A round settled from its price account (Pyth or Chainlink). `winner` 1 UP / 2 DOWN (a tie is DOWN); `status` 2
 * resolved, 3 cancelled.
 */
export interface RoundSettledEvent {
  name: 'RoundSettled';
  round: PublicKey;
  assetId: bigint;
  priceAccount: PublicKey;
  price: bigint;
  conf: bigint;
  expo: number;
  publishTime: bigint;
  baselinePrice: bigint;
  winner: number;
  status: number;
  poolUp: bigint;
  poolDown: bigint;
}
/** A round was cancelled: every stake refunds. */
export interface RoundCancelledEvent {
  name: 'RoundCancelled';
  round: PublicKey;
  assetId: bigint;
  /** The admin's emergency cancel (else: anyone, after the close window). */
  byAdmin: boolean;
  poolUp: bigint;
  poolDown: bigint;
}
/** A round was closed: what it still held went to `veiled`'s Treasury, the rent to `rentTo`. */
export interface RoundClosedEvent {
  name: 'RoundClosed';
  round: PublicKey;
  assetId: bigint;
  swept: bigint;
  feePot: bigint;
  /** Stake units still unclaimed (forfeited by the timeout). */
  unclaimed: bigint;
  rentTo: PublicKey;
}
/** TURBO_BET (action 12). It names no bettor: bets carry no identity. */
export interface TurboBetEvent {
  name: 'TurboBet';
  round: PublicKey;
  assetId: bigint;
  side: number;
  /** USDC in (after the relayer fee), the 0.5 % fee and the net stake minted. */
  amount: bigint;
  fee: bigint;
  stake: bigint;
  poolUp: bigint;
  poolDown: bigint;
}
/** TURBO_CLAIM (action 13). `status` 2: a win; 3: a refund. */
export interface TurboClaimedEvent {
  name: 'TurboClaimed';
  round: PublicKey;
  assetId: bigint;
  side: number;
  stake: bigint;
  payout: bigint;
  status: number;
}

// ------------------------------------------------------------------------------------------------------- parlays

/** One leg of a parlay ticket: the market, the outcome backed and its odds when the ticket was bought (bps, 1e4 = 1x). */
export interface TicketLeg {
  marketId: bigint;
  outcome: number;
  oddsBps: bigint;
}
/** The parlay pool's limits were set (`init_parlay` / `set_parlay_config`). */
export interface ParlayConfigSetEvent {
  name: 'ParlayConfigSet';
  enabled: boolean;
  minStake: bigint;
  maxPayout: bigint;
  feeBps: number;
  maxCombinedOddsBps: bigint;
  defaultLegCapBps: number;
}
/** The parlay pool's risk settings were set (`set_parlay_risk`): the house margin per leg, the aggregate cap per leg market. */
export interface ParlayRiskSetEvent {
  name: 'ParlayRiskSet';
  legMarginBps: number;
  legExposureCapBps: number;
}
/** A market was approved (or withdrawn) as a parlay leg, with its exposure cap. */
export interface ParlayLegSetEvent {
  name: 'ParlayLegSet';
  market: PublicKey;
  marketId: bigint;
  approved: boolean;
  capBps: number;
}
/** PARLAY_BUY (action 14): a ticket was minted. It names no buyer: the ticket is owned by a note asset (`assetId`). */
export interface ParlayPlacedEvent {
  name: 'ParlayPlaced';
  ticket: PublicKey;
  ticketId: Uint8Array;
  assetId: bigint;
  legs: TicketLeg[];
  stake: bigint;
  payout: bigint;
  combinedOddsBps: bigint;
  feeBps: number;
  /** The pool and its exposure after the buy. */
  pool: bigint;
  exposure: bigint;
}
/** The pool was funded (kind 1), withdrawn from (2) or its fees swept (3). */
export interface ParlayPoolChangedEvent {
  name: 'ParlayPoolChanged';
  kind: number;
  amount: bigint;
  pool: bigint;
  exposure: bigint;
  fees: bigint;
}
/** A ticket left ACTIVE (`settle_ticket`, or the claim that settled it), or was claimed (`paid` > 0). */
export interface ParlaySettledEvent {
  name: 'ParlaySettled';
  ticket: PublicKey;
  assetId: bigint;
  legs: TicketLeg[];
  /** Each leg's state at settlement (pending, won, lost, cancelled). */
  legStates: Uint8Array;
  stake: bigint;
  payout: bigint;
  /** Won, lost or cancelled. */
  status: number;
  claimed: boolean;
  /** USDC paid by this claim (0 for a settlement without a claim). */
  paid: bigint;
  /** Win fee kept for the Treasury by this claim. */
  fee: bigint;
  pool: bigint;
  exposure: bigint;
}
/** A settled ticket's account was closed; its rent went to `rentTo`. */
export interface TicketClosedEvent {
  name: 'TicketClosed';
  ticket: PublicKey;
  assetId: bigint;
  status: number;
  rentTo: PublicKey;
}

// ---------------------------------------------------------------------------------------------- evidence pots

/** The admin opened a market's evidence pot and moved the subsidy into the vault. */
export interface EvidencePotOpenedEvent {
  name: 'EvidencePotOpened';
  pot: PublicKey;
  marketId: bigint;
  n: number;
  judge: PublicKey;
  funder: PublicKey;
  stake: bigint;
  subsidy: bigint;
  cutoff: bigint;
  /** The opening forecast, bps (slot o−1). */
  forecast: number[];
}
/** The judge moved the forecast on public information only (credited to no item). */
export interface ForecastRefreshedEvent {
  name: 'ForecastRefreshed';
  pot: PublicKey;
  marketId: bigint;
  forecast: number[];
  receiptHash: Uint8Array;
  /** Items judged so far (all of the committed ones). */
  judged: number;
}
/** EVIDENCE_COMMIT (action 16) created an item; its content stays off chain until the cutoff. */
export interface EvidenceCommittedEvent {
  name: 'EvidenceCommitted';
  pot: PublicKey;
  item: PublicKey;
  itemId: bigint;
  marketId: bigint;
  index: number;
  contentHash: Uint8Array;
  stake: bigint;
  committedAt: bigint;
  committedSlot: bigint;
  /** The pot's balance after the commit. */
  balance: bigint;
}
/** The judge judged item `index`: its verdict, the forecasts around it and what it moved per outcome. */
export interface EvidenceJudgedEvent {
  name: 'EvidenceJudged';
  pot: PublicKey;
  item: PublicKey;
  itemId: bigint;
  index: number;
  verdict: number;
  pRefresh: number[];
  pAfter: number[];
  /** Δ(o) per outcome (slot o−1), ×1e8. */
  delta: bigint[];
  receiptHash: Uint8Array;
  /** The pot's running Σ max(Δ, 0) and Σ max(−Δ, 0) per outcome after this item. */
  pos: bigint[];
  neg: bigint[];
}
/** EVIDENCE_CLAIM (action 17) paid an item (its stake back on a cancelled market or an unjudged item). */
export interface EvidenceClaimedEvent {
  name: 'EvidenceClaimed';
  pot: PublicKey;
  item: PublicKey;
  itemId: bigint;
  marketId: bigint;
  /** The resolved outcome, 0 for a cancelled market. */
  winner: number;
  judged: boolean;
  /** The item's Δ for the winner (0 when unjudged or cancelled). */
  delta: bigint;
  paid: bigint;
  balance: bigint;
}
/** EVIDENCE_CLAIM before the market is final paid an item judged NEW its advance (design §3.5); the claim pays the rest. */
export interface EvidenceAdvancedEvent {
  name: 'EvidenceAdvanced';
  pot: PublicKey;
  item: PublicKey;
  itemId: bigint;
  marketId: bigint;
  amount: bigint;
  /** The pot's balance after paying it. */
  balance: bigint;
}
/** The funder took back the subsidy the items did not earn (`subsidy − gainsOwed`). */
export interface EvidencePotClosedEvent {
  name: 'EvidencePotClosed';
  pot: PublicKey;
  marketId: bigint;
  winner: number;
  gainsOwed: bigint;
  refunded: bigint;
  funder: PublicKey;
  balance: bigint;
}
/** `sweep_evidence_pot`: what a closed pot still held went to Treasury; `unclaimedItems` can no longer claim. */
export interface EvidencePotSweptEvent {
  name: 'EvidencePotSwept';
  pot: PublicKey;
  marketId: bigint;
  amount: bigint;
  unclaimedItems: number;
}

// ---------------------------------------------------------------------------------------------------- launches

/** `propose_launch`: a launch of the market `marketId` opened for pledges until `fundingDeadline`. */
export interface LaunchProposedEvent {
  name: 'LaunchProposed';
  launch: PublicKey;
  marketId: bigint;
  metadataHash: Uint8Array;
  closeTs: bigint;
  resolutionDeadline: bigint;
  fundingDeadline: bigint;
  /** Gross micro-USDC the pledges must reach. */
  threshold: bigint;
  /** The payer of the proposal (the API's relayer in practice). */
  proposer: PublicKey;
}
/** A pledge (TURBO_BET against the launch): `amount` on `side` (1 Yes, 2 No); `pledged` the totals after it [Yes, No]. */
export interface LaunchPledgedEvent {
  name: 'LaunchPledged';
  launch: PublicKey;
  side: number;
  amount: bigint;
  pledged: bigint[];
}
/** A withdrawal (TURBO_CLAIM against the launch): `amount` back 1:1; `pledged` the totals after it. */
export interface LaunchWithdrawnEvent {
  name: 'LaunchWithdrawn';
  launch: PublicKey;
  side: number;
  amount: bigint;
  pledged: bigint[];
}
/** `graduate_launch` opened `market` (a MarketCreated sits beside it). Per side [Yes, No]: the pledges and their net. */
export interface LaunchGraduatedEvent {
  name: 'LaunchGraduated';
  launch: PublicKey;
  market: PublicKey;
  gross: bigint[];
  net: bigint[];
  /** 5 % of each side, into the market's protocol fees. */
  launchFee: bigint;
  /** The market's opening reserves `[N', Y', 0, 0]`. */
  reserves: VenueReserves;
}
/** `cancel_launch` (admin): every pledge withdraws in full; `pledged` the totals still to withdraw. */
export interface LaunchCancelledEvent {
  name: 'LaunchCancelled';
  launch: PublicKey;
  admin: PublicKey;
  pledged: bigint[];
}
/** An exit (TURBO_CLAIM against the final market): `units` of a launch note paid its shares part and its LP part. */
export interface LaunchExitedEvent {
  name: 'LaunchExited';
  market: PublicKey;
  side: number;
  units: bigint;
  /** The winning shares redeemed, or the refund on a cancelled market (0 for a losing side). */
  sharesPaid: bigint;
  /** The note's founder LP slice. */
  lpPaid: bigint;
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
  | MarketCreatedEvent | MarketTradedEvent | LiquidityChangedEvent | ResolvedEvent | CancelledEvent | VenueConfigChangedEvent
  | TradingClosedEvent | EarlyCloseSetEvent | VotedEvent | VotesCountedEvent | DisputedEvent | EscalatedEvent
  | CommitteeVotedEvent | CommitteeDecidedEvent | CommitteeSetEvent | BondClaimedEvent
  | TurboFeedSetEvent | RoundOpenedEvent | RoundSettledEvent | RoundCancelledEvent | RoundClosedEvent | TurboBetEvent | TurboClaimedEvent
  | ParlayConfigSetEvent | ParlayRiskSetEvent | ParlayLegSetEvent | ParlayPlacedEvent | ParlayPoolChangedEvent | ParlaySettledEvent | TicketClosedEvent
  | EvidencePotOpenedEvent | ForecastRefreshedEvent | EvidenceCommittedEvent | EvidenceJudgedEvent | EvidenceClaimedEvent
  | EvidencePotClosedEvent | EvidenceAdvancedEvent | CreationFeeSetEvent | EvidencePotSweptEvent
  | LaunchProposedEvent | LaunchPledgedEvent | LaunchWithdrawnEvent | LaunchGraduatedEvent | LaunchCancelledEvent | LaunchExitedEvent;
export type VenueEvent = KnownVenueEvent | UnknownVenueEvent;

/** Names of the venue events this SDK decodes: every event of the venue IDL. */
export const VENUE_EVENT_NAMES = [
  'MarketCreated', 'MarketTraded', 'LiquidityChanged', 'Resolved', 'Cancelled', 'ConfigChanged',
  'TradingClosed', 'EarlyCloseSet', 'Voted', 'VotesCounted', 'Disputed', 'Escalated',
  'CommitteeVoted', 'CommitteeDecided', 'CommitteeSet', 'BondClaimed',
  'TurboFeedSet', 'RoundOpened', 'RoundSettled', 'RoundCancelled', 'RoundClosed', 'TurboBet', 'TurboClaimed',
  'ParlayConfigSet', 'ParlayRiskSet', 'ParlayLegSet', 'ParlayPlaced', 'ParlayPoolChanged', 'ParlaySettled', 'TicketClosed',
  'EvidencePotOpened', 'ForecastRefreshed', 'EvidenceCommitted', 'EvidenceJudged', 'EvidenceClaimed', 'EvidencePotClosed',
  'EvidenceAdvanced', 'CreationFeeSet', 'EvidencePotSwept',
  'LaunchProposed', 'LaunchPledged', 'LaunchWithdrawn', 'LaunchGraduated', 'LaunchCancelled', 'LaunchExited',
] as const satisfies readonly KnownVenueEvent['name'][];

interface Named {
  name: string;
  discriminator: readonly number[];
}
const EVENTS = (VENUE_IDL.events as unknown as readonly Named[]).map((e) => ({ name: e.name, disc: Uint8Array.from(e.discriminator) }));

/** A committee holds at most 15 members (`MAX_COMMITTEE`); a longer vector is not this layout. */
const MAX_COMMITTEE = 15;
/** A parlay ticket has at most 4 legs (`parlay::constants::MAX_LEGS`); a longer vector is not this layout. */
const MAX_LEGS = 4;

const key = (r: Reader) => new PublicKey(r.fixed(32));
const reserves = (r: Reader): VenueReserves => [r.u64(), r.u64(), r.u64(), r.u64()];
/** A `[u16; 4]` forecast, `[i64; 4]` deltas and `[u64; 4]` sums (one slot per outcome). */
const bps4 = (r: Reader): number[] => [r.u16(), r.u16(), r.u16(), r.u16()];
const i64x4 = (r: Reader): bigint[] => [r.i64(), r.i64(), r.i64(), r.i64()];
/** A `[u64; 2]` per launch side [Yes, No]. */
const sides = (r: Reader): bigint[] => [r.u64(), r.u64()];
const i32 = (r: Reader): number => {
  const b = r.fixed(4);
  return new DataView(b.buffer, b.byteOffset, 4).getInt32(0, true);
};
function legs(r: Reader): TicketLeg[] {
  const n = r.u32();
  if (n > MAX_LEGS) throw new RangeError(`parlay of ${n} legs`);
  return Array.from({ length: n }, () => ({ marketId: r.u64(), outcome: r.u8(), oddsBps: r.u64() }));
}
function legStates(r: Reader): Uint8Array {
  const b = r.bytes();
  if (b.length > MAX_LEGS) throw new RangeError(`${b.length} leg states`);
  return b;
}
function keys(r: Reader): PublicKey[] {
  const n = r.u32();
  if (n > MAX_COMMITTEE) throw new RangeError(`committee of ${n} members`);
  return Array.from({ length: n }, () => key(r));
}

function decodeKnown(name: string, r: Reader, end: number): KnownVenueEvent | null {
  switch (name) {
    case 'MarketCreated': {
      const e = {
        name, market: key(r), marketId: r.u64(), n: r.u8(), metadataHash: r.fixed(32), closeTs: r.i64(), resolutionDeadline: r.i64(),
        liquidity: r.u64(), lp: r.u64(),
      } as const;
      // Before the creation fee the event ended at `lp`.
      return { ...e, creationFee: r.offset === end ? null : r.u64() };
    }
    case 'MarketTraded':
      return {
        name, market: key(r), outcome: r.u8(), direction: r.u8(), usdc: r.u64(), shares: r.u64(), reserves: reserves(r),
        feeProtocol: r.u64(), feeCreator: r.u64(), feeLp: r.u64(),
      };
    case 'LiquidityChanged':
      return { name, market: key(r), added: r.bool(), usdc: r.u64(), lp: r.u64(), totalLp: r.u64(), reserves: reserves(r) };
    case 'Resolved': {
      const market = key(r);
      const winner = r.u8();
      const by = r.u8();
      // Stage 1 emitted only (market, winner, by).
      if (r.offset === end) return { name, market, winner, by, actor: null, resolvedAt: null, slashed: null, slashedToFees: null, resolverReward: null };
      return { name, market, winner, by, actor: key(r), resolvedAt: r.i64(), slashed: r.u64(), slashedToFees: r.u64(), resolverReward: r.u64() };
    }
    case 'Cancelled': {
      const market = key(r);
      if (r.offset === end) return { name, market, actor: null, reason: null };
      return { name, market, actor: key(r), reason: r.u8() };
    }
    case 'ConfigChanged':
      return { name, field: r.string() };
    case 'TradingClosed':
      return { name, market: key(r), by: key(r), previousCloseTs: r.i64(), closeTs: r.i64(), evidence: r.string() };
    case 'EarlyCloseSet':
      return { name, market: key(r), allowed: r.bool() };
    case 'Voted':
      return {
        name, market: key(r), voter: key(r), outcome: r.u8(), bond: r.u64(), first: r.bool(), evidence: r.string(), votingDeadline: r.i64(),
        disputeDeadline: r.i64(), totalVoters: r.u8(), totalBonded: r.u64(),
      };
    case 'VotesCounted':
      return { name, market: key(r), outcome: r.u8(), totalVoters: r.u8(), totalBonded: r.u64(), disputeDeadline: r.i64() };
    case 'Disputed':
      return { name, market: key(r), disputer: key(r), originalOutcome: r.u8(), proposedOutcome: r.u8(), bond: r.u64(), disputedAt: r.i64() };
    case 'Escalated':
      return { name, market: key(r), actor: key(r), reason: r.u8(), escalatedAt: r.i64(), committeeDeadline: r.i64() };
    case 'CommitteeVoted':
      return { name, market: key(r), member: key(r), outcome: r.u8() };
    case 'CommitteeDecided':
      return { name, market: key(r), outcome: r.u8(), votes: r.u8(), decidedAt: r.i64() };
    case 'CommitteeSet':
      return { name, members: keys(r), quorum: r.u8() };
    case 'BondClaimed':
      return {
        name, market: key(r), claimant: key(r), kind: r.u8(), outcome: r.u8(), bond: r.u64(), slashShare: r.u64(), reward: r.u64(), paid: r.u64(),
      };
    case 'TurboFeedSet':
      return {
        name, feed: key(r), symbol: r.string(), priceAccount: key(r), feedId: r.fixed(32), duration: r.i64(), closeWindow: r.i64(), enabled: r.bool(),
      };
    case 'RoundOpened':
      return {
        name, round: key(r), roundId: r.fixed(32), assetId: r.u64(), symbol: r.string(), opener: key(r), priceAccount: key(r), feedId: r.fixed(32),
        price: r.i64(), conf: r.u64(), expo: i32(r), publishTime: r.i64(), openTs: r.i64(), closeTs: r.i64(), bettingDeadline: r.i64(),
        closeWindow: r.i64(),
      };
    case 'RoundSettled':
      return {
        name, round: key(r), assetId: r.u64(), priceAccount: key(r), price: r.i64(), conf: r.u64(), expo: i32(r), publishTime: r.i64(),
        baselinePrice: r.i64(), winner: r.u8(), status: r.u8(), poolUp: r.u64(), poolDown: r.u64(),
      };
    case 'RoundCancelled':
      return { name, round: key(r), assetId: r.u64(), byAdmin: r.bool(), poolUp: r.u64(), poolDown: r.u64() };
    case 'RoundClosed':
      return { name, round: key(r), assetId: r.u64(), swept: r.u64(), feePot: r.u64(), unclaimed: r.u64(), rentTo: key(r) };
    case 'TurboBet':
      return {
        name, round: key(r), assetId: r.u64(), side: r.u8(), amount: r.u64(), fee: r.u64(), stake: r.u64(), poolUp: r.u64(), poolDown: r.u64(),
      };
    case 'TurboClaimed':
      return { name, round: key(r), assetId: r.u64(), side: r.u8(), stake: r.u64(), payout: r.u64(), status: r.u8() };
    case 'ParlayConfigSet':
      return {
        name, enabled: r.bool(), minStake: r.u64(), maxPayout: r.u64(), feeBps: r.u16(), maxCombinedOddsBps: r.u64(), defaultLegCapBps: r.u16(),
      };
    case 'ParlayRiskSet':
      return { name, legMarginBps: r.u16(), legExposureCapBps: r.u16() };
    case 'ParlayLegSet':
      return { name, market: key(r), marketId: r.u64(), approved: r.bool(), capBps: r.u16() };
    case 'ParlayPlaced':
      return {
        name, ticket: key(r), ticketId: r.fixed(32), assetId: r.u64(), legs: legs(r), stake: r.u64(), payout: r.u64(), combinedOddsBps: r.u64(),
        feeBps: r.u16(), pool: r.u64(), exposure: r.u64(),
      };
    case 'ParlayPoolChanged':
      return { name, kind: r.u8(), amount: r.u64(), pool: r.u64(), exposure: r.u64(), fees: r.u64() };
    case 'ParlaySettled':
      return {
        name, ticket: key(r), assetId: r.u64(), legs: legs(r), legStates: legStates(r), stake: r.u64(), payout: r.u64(), status: r.u8(),
        claimed: r.bool(), paid: r.u64(), fee: r.u64(), pool: r.u64(), exposure: r.u64(),
      };
    case 'TicketClosed':
      return { name, ticket: key(r), assetId: r.u64(), status: r.u8(), rentTo: key(r) };
    case 'EvidencePotOpened':
      return {
        name, pot: key(r), marketId: r.u64(), n: r.u8(), judge: key(r), funder: key(r), stake: r.u64(), subsidy: r.u64(), cutoff: r.i64(),
        forecast: bps4(r),
      };
    case 'ForecastRefreshed':
      return { name, pot: key(r), marketId: r.u64(), forecast: bps4(r), receiptHash: r.fixed(32), judged: r.u32() };
    case 'EvidenceCommitted':
      return {
        name, pot: key(r), item: key(r), itemId: r.u64(), marketId: r.u64(), index: r.u32(), contentHash: r.fixed(32), stake: r.u64(),
        committedAt: r.i64(), committedSlot: r.u64(), balance: r.u64(),
      };
    case 'EvidenceJudged':
      return {
        name, pot: key(r), item: key(r), itemId: r.u64(), index: r.u32(), verdict: r.u8(), pRefresh: bps4(r), pAfter: bps4(r), delta: i64x4(r),
        receiptHash: r.fixed(32), pos: reserves(r), neg: reserves(r),
      };
    case 'EvidenceClaimed':
      return {
        name, pot: key(r), item: key(r), itemId: r.u64(), marketId: r.u64(), winner: r.u8(), judged: r.bool(), delta: r.i64(), paid: r.u64(),
        balance: r.u64(),
      };
    case 'EvidencePotClosed':
      return { name, pot: key(r), marketId: r.u64(), winner: r.u8(), gainsOwed: r.u64(), refunded: r.u64(), funder: key(r), balance: r.u64() };
    case 'EvidenceAdvanced':
      return { name, pot: key(r), item: key(r), itemId: r.u64(), marketId: r.u64(), amount: r.u64(), balance: r.u64() };
    case 'CreationFeeSet':
      return { name, fee: r.u64() };
    case 'EvidencePotSwept':
      return { name, pot: key(r), marketId: r.u64(), amount: r.u64(), unclaimedItems: r.u32() };
    case 'LaunchProposed':
      return {
        name, launch: key(r), marketId: r.u64(), metadataHash: r.fixed(32), closeTs: r.i64(), resolutionDeadline: r.i64(),
        fundingDeadline: r.i64(), threshold: r.u64(), proposer: key(r),
      };
    case 'LaunchPledged':
    case 'LaunchWithdrawn':
      return { name, launch: key(r), side: r.u8(), amount: r.u64(), pledged: sides(r) };
    case 'LaunchGraduated':
      return { name, launch: key(r), market: key(r), gross: sides(r), net: sides(r), launchFee: r.u64(), reserves: reserves(r) };
    case 'LaunchCancelled':
      return { name, launch: key(r), admin: key(r), pledged: sides(r) };
    case 'LaunchExited':
      return { name, market: key(r), side: r.u8(), units: r.u64(), sharesPaid: r.u64(), lpPaid: r.u64() };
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
      const ev = decodeKnown(hit.name, new Reader(data, 8), data.length);
      if (ev) return ev;
    } catch {
      // A layout this SDK does not know: kept raw below.
    }
  }
  return { name: 'Unknown', discriminator: disc, data: data.slice(), idlName: hit?.name ?? null };
}

/**
 * The account an event is about: the launch (the launch events but LaunchExited, LaunchGraduated included), the market
 * (market, resolution, ParlayLegSet and LaunchExited events), the round (turbo round events), the feed (TurboFeedSet),
 * the ticket (ParlayPlaced, ParlaySettled, TicketClosed) or the evidence pot (the six evidence events). Null for
 * venue-wide events (ConfigChanged, CommitteeSet, ParlayConfigSet, ParlayRiskSet, ParlayPoolChanged) and unknown ones.
 */
export function venueEventSubject(e: VenueEvent): PublicKey | null {
  if ('launch' in e) return e.launch;
  if ('market' in e) return e.market;
  if ('round' in e) return e.round;
  if ('feed' in e) return e.feed;
  if ('ticket' in e) return e.ticket;
  if ('pot' in e) return e.pot;
  return null;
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
