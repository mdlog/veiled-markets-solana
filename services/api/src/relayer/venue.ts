// Relay checks for the venue actions 5–17 (NEAR-PORT §2.2): the market actions 5–11, turbo 12–13 (and the crowd-seeded
// launches that ride on its codes, LAUNCH-DESIGN §4), parlays 14–15 and evidence pots 16–17 (EVIDENCE-DESIGN §3.4). The proof binds action, side, amounts, fee, market and
// recipient, so the relayer cannot change a request: it refuses early, with a stable code, whatever `veiled`'s precheck
// (instructions/transact.rs) or `veiled_venue::execute` (execute.rs, market_ops.rs) would refuse, before any SOL is
// spent. Simulation stays the last line: a rule missed here still costs nothing.
import { PublicKey, SystemProgram } from '@solana/web3.js';
import {
  assetIdFromHash, evidenceAdvanceDue, evidenceClaimPayout, evidenceItemAddress, evidenceItemId, launchMath, LaunchError, parlayAssetId, parlayTicketId,
  transactRemainingAccounts, turboMath, unpackCreateTimes, VERDICT, type EvidenceItem, type EvidencePot,
} from '../sdk.js';
import { hex } from '../util/bytes.js';
import { ApiError, badRequest, unavailable } from '../util/errors.js';
import { be32ToBig } from '../veiled/ext.js';
import {
  CREATE_CLOSE_MAX_DELAY, CREATE_CLOSE_MIN_DELAY, CREATE_DECIDE_MIN_GAP, CREATE_RESOLUTION_MAX_DELAY, isEvidenceAction, isParlayAction, isTurboAction, PARLAY, PARLAY_STATUS_NAMES,
  ROUND_STATUS_NAMES, TURBO, VENUE_ACTION, VENUE_PAUSE, VENUE_STATUS, VENUE_STATUS_NAMES, venueSpendsUsdc, type ParlayGlobalsAccount,
  type ParlayTicketAccount, type TurboRoundAccount, type VenueConfigInfo, type VenueMarket, type VenueProgram,
} from '../venue/program.js';
import { checkClaim, checkSlip, PARLAY_ERRORS, type ParlayErrorName, type SlipCheck } from '../venue/parlay.js';
import { quoteVenue, VenueQuoteError, withSlippage, type VenueQuote, type VenueQuoteAction } from '../venue/quote.js';
import { advanceMarket, advanceMarketAt } from '../venue/advance.js';
import type { GlobalsRead, ItemRead, MarketRead, PotRead, TurboTargetRead, VenueLaunchAccount, VenueState } from '../venue/state.js';
import type { RelayInput } from './request.js';

export interface VenueRelayDeps {
  program: VenueProgram;
  state: VenueState;
  /**
   * The number of outcome labels of the metadata posted under this hash (64 hex), or null when it was never posted:
   * the relayer refuses MKT_CREATE for an unknown hash (NEAR-PORT §2.2, metadata off chain).
   */
  metadataOutcomes(hashHex: string): Promise<number | null>;
  /**
   * Market standards (MARKET_STANDARDS=enforce, docs/solana/MARKET-STANDARDS.md): true when the metadata under this
   * hash is stored and passed the check (`standards_checked_at`). Absent = not enforced.
   */
  metadataChecked?(hashHex: string): Promise<boolean>;
  /**
   * The `decidesAt` of the metadata under this hash, in Unix seconds (the earliest moment the result can be final), or
   * null when the document has none. MKT_CREATE is refused when it is before close_ts or less than
   * CREATE_DECIDE_MIN_GAP before the resolution deadline.
   */
  metadataDecidesAt?(hashHex: string): Promise<number | null>;
  /** VENUE_HIDDEN_MARKETS (decimal market ids): a hidden launch takes no pledge through this relayer. */
  hidden?: ReadonlySet<string>;
}

/** MKT_CREATE of a text that is not stored or never passed the market standards (enforced only). */
export const METADATA_NOT_CHECKED = "Post this market's metadata to /v1/venue/metadata first; it must pass the market standards.";

/** Note kinds (I-2): the spent note's class per action (V1, `veiled` handle_transact). */
const KIND_USDC = 1n;
const KIND_VENUE_LP = 3n;
const KIND_TURBO = 4n;
const KIND_PARLAY = 5n;
const KIND_VENUE_SHARES = 6n;
const KIND_EVIDENCE = 7n;
const USDC_ASSET = 1n;

/** What a checked venue relay needs to build and verify its transaction. */
export interface VenuePlan {
  action: number;
  /**
   * The venue account `veiled` passes: the Market PDA (for MKT_CREATE, the new market's), the TurboRound (12, 13), the
   * Ticket (14 creates it at this PDA, 15 claims it), or the EvidenceItem (16 creates it at this PDA, 17 claims it).
   */
  market: PublicKey;
  /** The market id, or the round's, the ticket's or the item's asset id. */
  marketId: bigint;
  /** The spent note's class, as the program derives it (V1). */
  kind: bigint;
  asset: bigint;
  sub: bigint;
  /** extDataHash `recipient`: the metadata hash for MKT_CREATE, the outcomes for PARLAY_BUY, the content hash for EVIDENCE_COMMIT, else none. */
  extRecipient: PublicKey | null;
  /** Rent of the account the action creates (MKT_CREATE's Market, PARLAY_BUY's Ticket, EVIDENCE_COMMIT's item; lamports, from the cluster); 0 otherwise. */
  marketRentLamports: number;
  /** The accounts after `transact`'s own: `[ParlayGlobals (w), legs …]` for 14–15, `[EvidencePot (w), Market]` for 16–17, none otherwise. */
  remaining: { pubkey: PublicKey; isWritable: boolean }[];
}

/** The venue math action of each relay action 5–10 (MKT_CREATE has none: it creates the market). */
export const QUOTE_ACTION: Record<number, VenueQuoteAction> = {
  [VENUE_ACTION.MKT_BUY]: 'buy',
  [VENUE_ACTION.MKT_SELL]: 'sell',
  [VENUE_ACTION.MKT_REDEEM]: 'redeem',
  [VENUE_ACTION.MKT_REFUND]: 'refund',
  [VENUE_ACTION.LP_ADD]: 'lp_add',
  [VENUE_ACTION.LP_WITHDRAW]: 'lp_withdraw',
};

const isZero = (k: PublicKey) => k.equals(PublicKey.default);

/**
 * The request-only rules (`veiled` precheck for 5–11 and the brief's extra rules). `market` may be null only for
 * MKT_CREATE (it is derived from the metadata hash then).
 */
export function checkVenueShape(input: RelayInput): void {
  const a = input.args;
  const act = a.action;
  // B1: positions are never revealed; the minted note's owner field must be a real blinding (R-1/R-2).
  if (a.revealOrigin !== 0 || be32ToBig(a.originOut) !== 0n) throw badRequest('bad_reveal', 'only withdrawals reveal the origin');
  if (be32ToBig(a.mintOwnerBlind) === 0n) throw badRequest('zero_mint_blind', 'mint_owner_blind must not be zero');
  if (act === VENUE_ACTION.MKT_CREATE) {
    if (a.side < 2 || a.side > 4) throw badRequest('bad_outcome_count', 'side is the number of outcomes for MKT_CREATE: 2, 3 or 4');
    if (isZero(a.recipient)) throw badRequest('metadata_hash_required', 'MKT_CREATE carries the metadata hash as recipient: it must not be zero');
  } else if (act === VENUE_ACTION.PARLAY_BUY) {
    // `veiled` precheck and `parlay_binding`: side = n (2–4), recipient byte i = the outcome of leg i (1–4), the rest 0.
    if (a.side < PARLAY.MIN_LEGS || a.side > PARLAY.MAX_LEGS) throw badRequest('parlay_leg_count', 'side is the leg count for PARLAY_BUY: 2, 3 or 4');
    const r = a.recipient.toBytes();
    if (!r.subarray(0, a.side).every((o) => o >= 1 && o <= 4) || !r.subarray(a.side).every((b) => b === 0)) {
      throw badRequest('parlay_bad_outcomes', 'recipient carries the outcomes for PARLAY_BUY: byte i = the outcome (1–4) of leg i, the rest 0');
    }
    if (!input.legs || input.legs.length !== a.side) {
      throw badRequest('parlay_legs_required', `legs (the ${a.side} leg markets, in slip order) are required for PARLAY_BUY`);
    }
    if (!input.market) throw badRequest('market_required', 'market (the Ticket PDA, plan.parlay.ticket) is required');
  } else if (act === VENUE_ACTION.PARLAY_CLAIM) {
    // The proof binds side 0, min_output 0 and recipient 0 for a claim; the venue refuses anything else (BadExtra).
    if (a.side !== 0) throw badRequest('bad_side', 'side must be 0 for PARLAY_CLAIM');
    if (!isZero(a.recipient)) throw badRequest('unexpected_recipient', 'only withdrawals, MKT_CREATE, PARLAY_BUY and EVIDENCE_COMMIT have a recipient');
    if (a.minOutput !== 0n) throw badRequest('bad_min_output', 'min_output must be 0 for PARLAY_CLAIM');
    if (!input.market) throw badRequest('market_required', 'market (the Ticket account) is required');
  } else if (isEvidenceAction(act)) {
    // `veiled` precheck (side 0; a recipient only for the commit, its content hash) and the venue's `commit` / `claim`
    // (side 0 and min_output 0, else BadExtra; a zero content hash is EvidenceBadContentHash).
    const name = act === VENUE_ACTION.EVIDENCE_COMMIT ? 'EVIDENCE_COMMIT' : 'EVIDENCE_CLAIM';
    if (a.side !== 0) throw badRequest('bad_side', `side must be 0 for ${name}`);
    if (a.minOutput !== 0n) throw badRequest('bad_min_output', `min_output must be 0 for ${name}`);
    if (act === VENUE_ACTION.EVIDENCE_COMMIT) {
      if (isZero(a.recipient)) throw badRequest('content_hash_required', 'EVIDENCE_COMMIT carries the content hash as recipient: it must not be zero');
    } else if (!isZero(a.recipient)) {
      throw badRequest('unexpected_recipient', 'only withdrawals, MKT_CREATE, PARLAY_BUY and EVIDENCE_COMMIT have a recipient');
    }
    if (input.evidenceMarketId === null) {
      throw badRequest('evidence_market_id_required', `evidence_market_id (the venue market id of the pot, a decimal string) is required for ${name}`);
    }
    if (!input.market) throw badRequest('market_required', `market (the EvidenceItem${act === VENUE_ACTION.EVIDENCE_COMMIT ? ' PDA of evidence_market_id and nf1' : ' account'}) is required`);
  } else if (isTurboAction(act)) {
    // `veiled` precheck and `execute_turbo`: UP or DOWN, no recipient, min_output 0 (the venue refuses anything else).
    if (a.side !== TURBO.UP && a.side !== TURBO.DOWN) throw badRequest('bad_side', 'side must be 1 (UP) or 2 (DOWN) for TURBO_BET and TURBO_CLAIM');
    if (!isZero(a.recipient)) throw badRequest('unexpected_recipient', 'only withdrawals and MKT_CREATE have a recipient');
    if (a.minOutput !== 0n) throw badRequest('bad_min_output', 'min_output must be 0 for TURBO_BET and TURBO_CLAIM');
    if (!input.market) throw badRequest('market_required', 'market (the TurboRound account) is required');
  } else {
    if (act === VENUE_ACTION.LP_ADD) {
      if (a.side !== 0) throw badRequest('bad_side', 'side must be 0 for LP_ADD');
    } else if (act === VENUE_ACTION.LP_WITHDRAW) {
      // The side is the LP class the proof spends (the notes' sub): 0 regular, 1 founder (the creator's).
      if (a.side !== 0 && a.side !== 1) throw badRequest('bad_side', 'side must be the LP class for LP_WITHDRAW: 0 (regular) or 1 (founder)');
    } else if (a.side < 1 || a.side > 4) {
      throw badRequest('bad_side', 'side must be an outcome, 1..4');
    }
    if (!isZero(a.recipient)) throw badRequest('unexpected_recipient', 'only withdrawals and MKT_CREATE have a recipient');
    if (!input.market) throw badRequest('market_required', 'market (the venue Market account) is required');
  }
  // The relayer takes a claim's legs from its ticket; only a buy names them.
  if (input.legs && act !== VENUE_ACTION.PARLAY_BUY) throw badRequest('unexpected_legs', 'only PARLAY_BUY carries legs');
  if (input.evidenceMarketId !== null && !isEvidenceAction(act)) {
    throw badRequest('unexpected_evidence_market_id', 'only EVIDENCE_COMMIT and EVIDENCE_CLAIM carry evidence_market_id');
  }
  // §2.2: REDEEM and REFUND pay a fixed amount; their min_output is 0.
  if ((act === VENUE_ACTION.MKT_REDEEM || act === VENUE_ACTION.MKT_REFUND) && a.minOutput !== 0n) {
    throw badRequest('bad_min_output', 'min_output must be 0 for MKT_REDEEM and MKT_REFUND');
  }
  // Amount rule (veiled precheck): USDC-spending actions pay the fee out of out_amount; the others spend shares or LP
  // units and pay the fee from the USDC proceeds (checked against the market below).
  if (venueSpendsUsdc(act)) {
    if (a.outAmount <= a.fee) throw badRequest('bad_amount', 'out_amount must exceed the fee');
  } else if (a.outAmount === 0n) {
    throw badRequest('bad_amount', 'out_amount must be > 0');
  }
}

/** A quote refusal as an API error (400, its own code). */
export function quoteError(e: unknown): ApiError {
  if (e instanceof VenueQuoteError) return badRequest(e.code, e.message, e.details);
  throw e;
}

/**
 * The chain rules: the venue's config and the market account, read now. `now` is the relayer clock; `marginSec`
 * keeps a margin before a market's close time (trading) and above the create minimum (the transaction lands a few
 * seconds after this check); `sellGuardBps` is the price move a SELL's proceeds must survive and still cover the fee.
 */
export async function checkVenueChain(
  deps: VenueRelayDeps,
  input: RelayInput,
  o: { now: number; marginSec: number; sellGuardBps: number },
): Promise<VenuePlan> {
  const a = input.args;
  const act = a.action;
  // A relay acts on accounts read now, never cached: VenueConfig, and (5–10) the Market in the same batch.
  const generic = act !== VENUE_ACTION.MKT_CREATE && !isTurboAction(act) && !isParlayAction(act) && !isEvidenceAction(act);
  const [cfg, read] = await Promise.all([deps.state.getConfig(true), generic ? deps.state.readMarket(input.market!) : null]);
  if (!cfg) throw unavailable('venue_not_initialized', 'the venue program is not initialized on this cluster yet');

  if (act === VENUE_ACTION.MKT_CREATE) return checkCreate(deps, cfg, input, o);
  if (isTurboAction(act)) return checkTurboRelay(deps, cfg, input, o);
  if (isParlayAction(act)) return act === VENUE_ACTION.PARLAY_BUY ? checkParlayBuyRelay(deps, cfg, input, o) : checkParlayClaimRelay(deps, cfg, input, o);
  if (isEvidenceAction(act)) return act === VENUE_ACTION.EVIDENCE_COMMIT ? checkEvidenceCommitRelay(deps, input, o) : checkEvidenceClaimRelay(deps, cfg, input, o);

  const market = input.market!;
  if (read === null) throw new Error('internal: the market of a venue trade was not read');
  if (read.kind === 'missing') throw badRequest('market_not_found', 'no venue market at this address');
  if (read.kind === 'foreign') throw badRequest('not_a_venue_market', `this account is not a venue market (${read.reason})`, { owner: read.owner });
  const m = read.market;
  if (a.side > m.n) throw badRequest('bad_side', `this market has ${m.n} outcomes: side must be 1..${m.n}`, { n: m.n });

  checkVenueMarket(cfg, m, act, o.now, o.marginSec);

  // The amount that enters the venue: USDC after the fee (buy, LP add), or the full shares / LP units (V1, F4).
  const amountIn = venueSpendsUsdc(act) ? a.outAmount - a.fee : a.outAmount;
  const lpWithdraw = act === VENUE_ACTION.LP_WITHDRAW;
  let q: VenueQuote;
  try {
    q = quoteVenue(m, cfg, {
      action: QUOTE_ACTION[act]!,
      outcome: a.side === 0 || lpWithdraw ? null : a.side,
      amountIn,
      now: o.now,
      ...(lpWithdraw ? { lpClass: a.side } : {}),
    });
  } catch (e) {
    throw quoteError(e);
  }
  checkOutputs(act, a.minOutput, a.fee, q, cfg, o.sellGuardBps);

  const [kind, asset, sub] =
    act === VENUE_ACTION.MKT_BUY || act === VENUE_ACTION.LP_ADD
      ? [KIND_USDC, USDC_ASSET, 0n]
      : lpWithdraw
        ? [KIND_VENUE_LP, m.id, BigInt(a.side)]
        : [KIND_VENUE_SHARES, m.id, BigInt(a.side)];
  return { action: act, market, marketId: m.id, kind, asset, sub, extRecipient: null, marketRentLamports: 0, remaining: [] };
}

/**
 * The rules on the market before the venue math: pauses (never on exits, D-8), and for trading (buy, sell, LP add) the
 * status ACTIVE (the program's rule) and the close time not reached. The program only checks the status, which moves to
 * CLOSED when close_market is called after close_ts; the relayer does not relay (nor quote) a trade it knows is late
 * (the pm-AMM path keeps the same margin before a market's end).
 */
export function checkVenueMarket(cfg: VenueConfigInfo, m: VenueMarket, act: number, now: number, marginSec: number): void {
  if ((act === VENUE_ACTION.MKT_BUY || act === VENUE_ACTION.MKT_SELL) && cfg.paused & VENUE_PAUSE.TRADING) {
    throw badRequest('venue_paused', 'trading is paused on the venue');
  }
  if (act === VENUE_ACTION.LP_ADD && cfg.paused & VENUE_PAUSE.LP_ADD) throw badRequest('venue_paused', 'adding liquidity is paused on the venue');
  const trading = act === VENUE_ACTION.MKT_BUY || act === VENUE_ACTION.MKT_SELL || act === VENUE_ACTION.LP_ADD;
  if (trading && m.status !== VENUE_STATUS.ACTIVE) {
    throw badRequest('market_closed', `the market is ${VENUE_STATUS_NAMES[m.status] ?? `in status ${m.status}`}: no more trading`, { status: m.status });
  }
  if (trading && now >= m.closeTs - marginSec) {
    throw badRequest('market_closed', 'the market has reached its close time: no more trading', { close_ts: m.closeTs });
  }
}

/** min_output against what the market gives now, and the fee against the USDC an exit releases. */
function checkOutputs(act: number, minOutput: bigint, fee: bigint, q: VenueQuote, cfg: VenueConfigInfo, sellGuardBps: number): void {
  // `got` is what min_output binds: shares (buy), LP units (deposit, withdrawal: USDC), USDC released before fees (sale).
  const slip = (what: string, got: bigint = q.out) =>
    badRequest('slippage_exceeded', `at the current price this ${what} returns ${got}, below min_output ${minOutput}: quote again and prove again`, {
      expected_output: got.toString(),
      min_output: minOutput.toString(),
    });
  switch (act) {
    case VENUE_ACTION.MKT_BUY:
      if (q.out < minOutput) throw slip('buy');
      return;
    case VENUE_ACTION.LP_ADD:
      if (q.out < minOutput) throw slip('deposit');
      return;
    case VENUE_ACTION.MKT_SELL: {
      // The venue refuses a sale releasing less than min_output (before its fees); the pool then mints net − fee, which
      // must be > 0 (veiled: increase > fee). Worst case accepted here: the quote less `sellGuardBps`, or the net of
      // min_output if that is higher (the sale never releases less than min_output).
      if ((q.gross ?? 0n) < minOutput) throw slip('sale', q.gross ?? 0n);
      const atMin = minOutput - feesOn(minOutput, cfg);
      const guarded = withSlippage(q.out, sellGuardBps);
      const worst = atMin > guarded ? atMin : guarded;
      if (worst <= fee) {
        throw badRequest('proceeds_below_fee', 'the sale would not return more than the relayer fee', {
          expected_proceeds: q.out.toString(),
          min_proceeds: worst.toString(),
          fee: fee.toString(),
        });
      }
      return;
    }
    case VENUE_ACTION.LP_WITHDRAW:
      if (q.out < minOutput) throw slip('withdrawal');
      if (q.out <= fee) throw proceedsBelowFee(q.out, fee);
      return;
    default:
      // REDEEM pays the shares 1:1, REFUND pro rata; neither moves with the price.
      if (q.out <= fee) throw proceedsBelowFee(q.out, fee);
  }
}

/** The venue's sell fees on `released` (protocol + creator + LP, each floored), as `sell_fee_split`. */
function feesOn(released: bigint, cfg: VenueConfigInfo): bigint {
  const f = (bps: number) => (released * BigInt(bps)) / 10_000n;
  return f(cfg.protocolFeeBps) + f(cfg.creatorFeeBps) + f(cfg.lpFeeBps);
}

const proceedsBelowFee = (out: bigint, fee: bigint) =>
  badRequest('proceeds_below_fee', `this action releases ${out} micro-USDC, not more than the relayer fee (${fee})`, {
    expected_proceeds: out.toString(),
    fee: fee.toString(),
  });

/**
 * A metadata's decidesAt (Unix seconds: the earliest moment the result can be final) against the market's own times,
 * for MKT_CREATE and a launch proposal alike. Before close_ts people could trade on a known result; less than
 * CREATE_DECIDE_MIN_GAP before the resolution deadline the votes have no room (none lands after it). Null: it fits, or
 * the document names no such time.
 */
export function decidesAtProblem(
  decidesAt: number | null, closeTs: number, deadline: number,
): { reason: 'decides_before_close' | 'decides_too_late'; message: string; details: Record<string, unknown> } | null {
  if (decidesAt === null) return null;
  if (decidesAt < closeTs) {
    return { reason: 'decides_before_close', message: "the metadata's decidesAt must not be before close_ts", details: { reason: 'decides_before_close', decides_at: decidesAt } };
  }
  const max = deadline - CREATE_DECIDE_MIN_GAP;
  if (decidesAt > max) {
    return {
      reason: 'decides_too_late',
      message: `the resolution deadline must be at least ${CREATE_DECIDE_MIN_GAP / 3_600} hours after the metadata's decidesAt`,
      details: { reason: 'decides_too_late', decides_at: decidesAt, max_decides_at: max },
    };
  }
  return null;
}

/** MKT_CREATE (`veiled` precheck + venue `create_market`): times, liquidity, pause, and a market that does not exist. */
async function checkCreate(
  deps: VenueRelayDeps,
  cfg: VenueConfigInfo,
  input: RelayInput,
  o: { now: number; marginSec: number },
): Promise<VenuePlan> {
  const a = input.args;
  const hash = a.recipient.toBytes();
  const id = assetIdFromHash(hash);
  const pda = deps.program.marketPda(id);
  if (input.market && !input.market.equals(pda)) {
    throw badRequest('bad_market_pda', 'market must be the PDA of the id the metadata hash gives (marketPda(assetIdFromHash(recipient)))', {
      expected: pda.toBase58(),
    });
  }
  if (cfg.paused & VENUE_PAUSE.CREATE) throw badRequest('venue_paused', 'market creation is paused on the venue');
  // Market standards: only a text that passed the check is created by this relayer (nothing is signed before). The
  // program does not enforce it: a creator who relays it themselves gets an unlisted market.
  if (deps.metadataChecked && !(await deps.metadataChecked(hex(hash)))) {
    throw badRequest('metadata_not_checked', METADATA_NOT_CHECKED, { hash: hex(hash) });
  }
  // The body must be on this server first (POST /v1/venue/metadata): a market nobody can read is not created.
  const outcomes = await deps.metadataOutcomes(hex(hash));
  if (outcomes === null) {
    throw badRequest('metadata_unknown', 'post the market metadata to /v1/venue/metadata first: its hash is unknown here', { hash: hex(hash) });
  }
  if (outcomes !== a.side) {
    throw badRequest('metadata_outcome_mismatch', `the metadata has ${outcomes} outcome labels but side (n) is ${a.side}`, { outcomes, n: a.side });
  }

  // F2: min_output packs (close_ts u32) << 32 | (resolution_deadline u32). The bounds are the venue's, at landing time.
  const { closeTs: c, resolutionDeadline: d } = unpackCreateTimes(a.minOutput);
  const closeTs = Number(c);
  const deadline = Number(d);
  const bad = (reason: string, extra: Record<string, unknown> = {}) =>
    badRequest('bad_create_times', `bad create times: ${reason}`, { close_ts: closeTs, resolution_deadline: deadline, ...extra });
  const minClose = o.now + CREATE_CLOSE_MIN_DELAY + o.marginSec;
  if (closeTs < minClose) throw bad('close_ts must be at least 1 hour ahead', { min_close_ts: minClose });
  if (closeTs > o.now + CREATE_CLOSE_MAX_DELAY) throw bad('close_ts must be at most 366 days ahead', { max_close_ts: o.now + CREATE_CLOSE_MAX_DELAY });
  const minResolution = 2 * cfg.voteWindow + cfg.disputeWindow;
  const resolutionDelay = deadline - closeTs;
  if (resolutionDelay < minResolution) {
    throw bad(`the resolution deadline must be at least ${minResolution} s after close_ts (2 × vote window + dispute window)`, { min_resolution_delay: minResolution });
  }
  if (resolutionDelay > CREATE_RESOLUTION_MAX_DELAY) throw bad('the resolution deadline must be at most 90 days after close_ts');
  const late = decidesAtProblem(deps.metadataDecidesAt ? await deps.metadataDecidesAt(hex(hash)) : null, closeTs, deadline);
  if (late) throw bad(late.message, late.details);

  // The pool sends out_amount − fee to the vault; the venue books the creation fee into the market's fee pot and the
  // rest is its liquidity, split evenly over n outcomes.
  const liquidity = a.outAmount - a.fee - cfg.creationFee;
  if (liquidity < cfg.minLiquidity) {
    throw badRequest(
      'below_min_liquidity',
      `a market needs at least ${cfg.minLiquidity} micro-USDC of liquidity (out_amount − fee − creation fee ${cfg.creationFee})`,
      { min_liquidity: cfg.minLiquidity.toString(), creation_fee: cfg.creationFee.toString() },
    );
  }
  if (liquidity / BigInt(a.side) === 0n) throw badRequest('below_min_liquidity', 'the liquidity does not cover one unit per outcome');

  // The PDA must not exist yet (the venue creates it, paid by the relayer: any account there makes create fail).
  const launch = deps.program.launchPda(id);
  const [read, pending] = await Promise.all([deps.state.readMarket(pda), deps.state.readLaunch(launch)]);
  if (read.kind !== 'missing') throw badRequest('market_exists', 'a market with this metadata already exists (or its address is in use)', { market: pda.toBase58() });
  // A launch of this text is funding (or was): its graduation creates this market, so this relayer never races it.
  if (pending.kind !== 'missing') {
    throw badRequest('launch_exists', 'a launch of this market already exists: pledge to it instead', { launch: launch.toBase58() });
  }
  const rent = await deps.state.marketRentLamports();
  return {
    action: a.action,
    market: pda,
    marketId: id,
    kind: KIND_USDC,
    asset: USDC_ASSET,
    sub: 0n,
    extRecipient: a.recipient,
    marketRentLamports: rent,
    remaining: [],
  };
}

// ---- turbo (actions 12, 13) ----

/** What a turbo action gives at the round's current state: the stake a bet mints, or the USDC a claim pays. */
export interface TurboQuote {
  /** USDC into the venue (bet) or the stake claimed (claim). */
  amountIn: bigint;
  /** Bet: the net stake minted (amount − the 0.5 % fee). Claim: the USDC the venue pays (before the relayer fee). */
  out: bigint;
  /** The bet's 0.5 % fee (0 on a claim). */
  fee: bigint;
}

/** A TurboRound read for a relay or quote, or the error a client acts on. */
export async function readTurboRound(state: VenueState, address: PublicKey): Promise<TurboRoundAccount> {
  const read = await state.readRound(address);
  if (read.kind === 'missing') throw badRequest('round_not_found', 'no turbo round at this address (closed rounds are gone from chain)');
  if (read.kind === 'foreign') throw badRequest('not_a_turbo_round', `this account is not a turbo round (${read.reason})`, { owner: read.owner });
  return read.round;
}

/**
 * The venue's rules for a turbo action on round `r` (turbo/execute.rs), before any SOL is spent. A bet needs turbo
 * unpaused, the round active and `now` before its betting deadline less the relayer's margin, and at least the
 * minimum bet after the relayer fee. A claim needs the round settled (the winning side only) or cancelled, a stake the
 * side still owes, and a payout above the relayer fee. `amountIn` is what enters the venue: for a bet `out_amount −
 * fee`, for a claim the stake (`out_amount`).
 */
export function checkTurboRound(cfg: VenueConfigInfo, r: TurboRoundAccount, act: number, side: number, amountIn: bigint, o: { now: number; marginSec: number }): TurboQuote {
  const status = ROUND_STATUS_NAMES[r.status] ?? `status ${r.status}`;
  if (act === VENUE_ACTION.TURBO_BET) {
    if (cfg.paused & VENUE_PAUSE.TURBO) throw badRequest('venue_paused', 'turbo bets are paused on the venue');
    if (r.status !== TURBO.ACTIVE) throw badRequest('round_not_active', `the round is ${status}: no more bets`, { status: r.status });
    if (o.now >= r.bettingDeadline - o.marginSec) {
      throw badRequest('betting_closed', 'betting on this round has closed (bets close a fifth of the round before its end)', {
        betting_deadline: r.bettingDeadline,
      });
    }
    if (amountIn < TURBO.MIN_TRADE) {
      throw badRequest('below_min_trade', `a bet needs at least ${TURBO.MIN_TRADE} micro-USDC after the relayer fee`, { min_trade: TURBO.MIN_TRADE.toString() });
    }
    const fee = turboMath.turboFee(amountIn);
    return { amountIn, out: amountIn - fee, fee };
  }
  if (r.status !== TURBO.RESOLVED && r.status !== TURBO.CANCELLED) {
    throw badRequest('round_not_settled', `the round is ${status}: claims open once it is settled or cancelled`, { status: r.status, close_ts: r.closeTs });
  }
  if (r.status === TURBO.RESOLVED && side !== r.winner) throw badRequest('losing_side', 'only the winning side of a settled round is paid', { winner: r.winner });
  const claimed = side === TURBO.UP ? r.claimedUp : r.claimedDown;
  const pool = side === TURBO.UP ? r.poolUp : r.poolDown;
  if (claimed + amountIn > pool) {
    throw badRequest('turbo_overclaim', 'the claim exceeds the stake this side still owes', { owed: (pool - claimed).toString() });
  }
  // turbo/constants.rs `payout`: stake × payout_pool / winning_stake, floored; a cancelled round refunds the stake.
  const out = r.status === TURBO.CANCELLED ? amountIn : r.winningStake === 0n ? 0n : (amountIn * r.payoutPool) / r.winningStake;
  return { amountIn, out, fee: 0n };
}

/**
 * The venue account of a turbo-coded relay or quote, as the program's alias reads it (a round, a launch, or a launched
 * market), or the error a client acts on: the same codes as `readTurboRound` for anything that is none of them.
 */
export async function readTurboTarget(state: VenueState, address: PublicKey): Promise<Exclude<TurboTargetRead, { kind: 'missing' } | { kind: 'foreign' }>> {
  const read = await state.readTurboTarget(address);
  if (read.kind === 'missing') throw badRequest('round_not_found', 'no turbo round at this address (closed rounds are gone from chain)');
  if (read.kind === 'foreign') throw badRequest('not_a_turbo_round', `this account is not a turbo round (${read.reason})`, { owner: read.owner });
  return read;
}

async function checkTurboRelay(
  deps: VenueRelayDeps,
  cfg: VenueConfigInfo,
  input: RelayInput,
  o: { now: number; marginSec: number },
): Promise<VenuePlan> {
  const a = input.args;
  const target = await readTurboTarget(deps.state, input.market!);
  if (target.kind === 'launch') return checkLaunchRelay(deps, cfg, input, target.launch, o);
  if (target.kind === 'launched_market') return checkLaunchExitRelay(cfg, input, target.market, o);
  const round = target.round;
  const bet = a.action === VENUE_ACTION.TURBO_BET;
  // V1, F4: a bet puts `out_amount − fee` of USDC into the venue; a claim spends the full stake note.
  const q = checkTurboRound(cfg, round, a.action, a.side, bet ? a.outAmount - a.fee : a.outAmount, o);
  // `veiled` mints the payout less the fee and refuses one that does not exceed it (AmountTooSmall).
  if (!bet && q.out <= a.fee) throw proceedsBelowFee(q.out, a.fee);
  return {
    action: a.action,
    market: input.market!,
    marketId: round.assetId,
    // A bet spends a USDC note; a claim spends the kind-4 stake note (4, round asset id, side).
    kind: bet ? KIND_USDC : KIND_TURBO,
    asset: bet ? USDC_ASSET : round.assetId,
    sub: bet ? 0n : BigInt(a.side),
    extRecipient: null,
    marketRentLamports: 0,
    remaining: [],
  };
}

// ---- launches (turbo's codes against a Launch or a launched Market, LAUNCH-DESIGN §2.2, §2.4, §4) ----

/** What a launch action gives now: units minted by a pledge, or the USDC a withdrawal or an exit pays. */
export interface LaunchQuote {
  /** Pledge: USDC into the venue. Withdrawal, exit: the launch note's units spent. */
  amountIn: bigint;
  /** Pledge: the launch note's units (as many as the USDC). Withdrawal, exit: USDC paid (before the relayer fee). */
  out: bigint;
  /** Exit only: the shares part and the founder LP part of `out`. */
  sharesPaid?: bigint;
  lpPaid?: bigint;
}

const LAUNCH_STATUS: Record<number, string> = { [launchMath.LAUNCH_FUNDING]: 'funding', [launchMath.LAUNCH_GRADUATED]: 'graduated', [launchMath.LAUNCH_CANCELLED]: 'cancelled' };

/**
 * The venue's rules for a pledge (TURBO_BET) or a withdrawal (TURBO_CLAIM) on launch `l` (launch/execute.rs), with the
 * relayer's own: no pledge to a hidden launch, and a margin before the funding deadline (the transaction lands a few
 * seconds later). A withdrawal is never paused nor hidden: pledgers always get their USDC back until graduation.
 * `amountIn`: a pledge's `out_amount − fee`, a withdrawal's `out_amount`.
 */
export function checkLaunch(
  cfg: VenueConfigInfo,
  l: VenueLaunchAccount,
  act: number,
  side: number,
  amountIn: bigint,
  o: { now: number; marginSec: number; hidden?: ReadonlySet<string> },
): LaunchQuote {
  const status = LAUNCH_STATUS[l.status] ?? `status ${l.status}`;
  if (act === VENUE_ACTION.TURBO_BET) {
    if (cfg.paused & VENUE_PAUSE.CREATE) throw badRequest('venue_paused', 'launch pledges are paused on the venue');
    if (o.hidden?.has(l.marketId.toString())) throw badRequest('launch_hidden', 'this launch is not offered here', { market_id: l.marketId.toString() });
    if (l.status !== launchMath.LAUNCH_FUNDING) throw badRequest('launch_not_funding', `the launch is ${status}: no more pledges`, { status });
    if (o.now >= Number(l.fundingDeadline) - o.marginSec) {
      throw badRequest('launch_funding_closed', 'the launch has reached its funding deadline: no more pledges', { funding_deadline: Number(l.fundingDeadline) });
    }
    if (amountIn < launchMath.LAUNCH_MIN_PLEDGE) {
      throw badRequest('below_min_pledge', `a pledge needs at least ${launchMath.LAUNCH_MIN_PLEDGE} micro-USDC after the relayer fee`, {
        min_pledge: launchMath.LAUNCH_MIN_PLEDGE.toString(),
      });
    }
    return { amountIn, out: amountIn };
  }
  if (l.status === launchMath.LAUNCH_GRADUATED) {
    throw badRequest('launch_graduated', 'the launch graduated: a pledge exits through its market once that is resolved or cancelled', {
      market: l.marketId.toString(),
    });
  }
  if (l.status !== launchMath.LAUNCH_FUNDING && l.status !== launchMath.LAUNCH_CANCELLED) {
    throw badRequest('launch_not_funding', `the launch is ${status}`, { status });
  }
  const pledged = l.pledged[side - 1]!;
  if (amountIn > pledged) throw badRequest('launch_overclaim', 'the withdrawal exceeds this side\'s pledges', { pledged: pledged.toString() });
  return { amountIn, out: amountIn };
}

/** LaunchError (the SDK twin's refusals, named as the program's) as the API error a client acts on. */
function launchError(e: unknown): ApiError {
  if (!(e instanceof LaunchError)) throw e;
  // The exit refuses one that pays nothing (BelowMinTrade): these units' shares lost and their LP slice is dust.
  if (e.code === 'BelowMinTrade') return badRequest('proceeds_below_fee', 'these launch units pay nothing now', { expected_proceeds: '0', error: e.code });
  const known = VENUE_ERRORS[e.code];
  return badRequest(known?.[0] ?? 'launch_exit_refused', known?.[1] ?? e.message, { error: e.code });
}

/**
 * As MKT_CREATE: this relayer funds only a launch whose text it stores (and, with the standards enforced, that passed
 * them), and the text is a Yes/No question (the market a launch opens has two outcomes).
 */
export async function checkLaunchMetadata(deps: Pick<VenueRelayDeps, 'metadataOutcomes' | 'metadataChecked'>, l: VenueLaunchAccount): Promise<void> {
  const hash = hex(l.metadataHash);
  if (deps.metadataChecked && !(await deps.metadataChecked(hash))) throw badRequest('metadata_not_checked', METADATA_NOT_CHECKED, { hash });
  const outcomes = await deps.metadataOutcomes(hash);
  if (outcomes === null) {
    throw badRequest('metadata_unknown', 'this launch\'s metadata is not stored here: it takes no pledge through this relayer', { hash });
  }
  if (outcomes !== 2) {
    throw badRequest('metadata_outcome_mismatch', `a launch opens a Yes/No market but its metadata has ${outcomes} outcome labels`, { outcomes, n: 2 });
  }
}

/**
 * POST /v1/venue/launches (propose): MKT_CREATE's rule on the text, for a launch. The relayer proposes only a text it
 * stores (and, with the market standards enforced, that passed them), whose market id is not hidden here, and that is
 * a Yes/No question (a launch opens a two-outcome market). Nothing is signed before.
 */
export async function checkProposeMetadata(
  deps: Pick<VenueRelayDeps, 'metadataOutcomes' | 'metadataChecked' | 'hidden'>,
  hash: string,
  marketId: bigint,
): Promise<void> {
  const outcomes = await deps.metadataOutcomes(hash);
  if (outcomes === null) {
    throw badRequest('metadata_unknown', 'post the market metadata to /v1/venue/metadata first: its hash is unknown here', { hash });
  }
  if (deps.metadataChecked && !(await deps.metadataChecked(hash))) throw badRequest('metadata_not_checked', METADATA_NOT_CHECKED, { hash });
  if (deps.hidden?.has(marketId.toString())) {
    throw new ApiError(403, 'market_hidden', 'this market is hidden on this server, so its launch is not proposed here', { market_id: marketId.toString() });
  }
  if (outcomes !== 2) {
    throw badRequest('launch_not_binary', `a launch opens a Yes/No market, but this text has ${outcomes} outcome labels`, { outcomes, n: 2 });
  }
}

/**
 * LAUNCH_EXIT (TURBO_CLAIM against a launched Market, §2.4): the market settled on use as the program does, final, the
 * winners-first window passed on a resolved market, and what `units` of the side's launch note pay now.
 */
export function checkLaunchExit(cfg: VenueConfigInfo, m: VenueMarket, act: number, side: number, units: bigint, o: { now: number }): LaunchQuote {
  // TURBO_BET against a Market is turbo's, which refuses anything but a round.
  if (act === VENUE_ACTION.TURBO_BET) {
    throw badRequest('not_a_turbo_round', 'this market came from a launch: TURBO_BET does not apply to it (TURBO_CLAIM exits a launch note)', { market: m.address });
  }
  const adv = advanceMarketAt(m, cfg, o.now);
  if (adv.error) throw badRequest(...VENUE_ERRORS[adv.error]!);
  if (adv.status !== VENUE_STATUS.RESOLVED && adv.status !== VENUE_STATUS.CANCELLED) {
    throw badRequest('market_not_final', 'the market is not resolved or cancelled yet: a launch note exits once it is final', {
      status: VENUE_STATUS_NAMES[adv.status] ?? adv.status,
    });
  }
  if (adv.status === VENUE_STATUS.RESOLVED && o.now < adv.resolvedAt + cfg.winnerClaimPriority) {
    throw badRequest('launch_exit_too_early', 'winners claim first: a launch note exits after the claim-priority window', {
      opens_at: adv.resolvedAt + cfg.winnerClaimPriority,
    });
  }
  try {
    const x = launchMath.exitPayout({ ...m, status: adv.status, winner: adv.winner, resolvedAt: adv.resolvedAt }, side, units, {
      now: o.now,
      winnerClaimPriority: cfg.winnerClaimPriority,
    });
    return { amountIn: units, out: x.total, sharesPaid: x.sharesPaid, lpPaid: x.lpPaid };
  } catch (e) {
    throw launchError(e);
  }
}

async function checkLaunchRelay(
  deps: VenueRelayDeps,
  cfg: VenueConfigInfo,
  input: RelayInput,
  l: VenueLaunchAccount,
  o: { now: number; marginSec: number },
): Promise<VenuePlan> {
  const a = input.args;
  const pledge = a.action === VENUE_ACTION.TURBO_BET;
  // V1, F4: a pledge puts `out_amount − fee` of USDC into the venue; a withdrawal spends the launch note's units.
  const q = checkLaunch(cfg, l, a.action, a.side, pledge ? a.outAmount - a.fee : a.outAmount, { ...o, hidden: deps.hidden });
  if (pledge) await checkLaunchMetadata(deps, l);
  else if (q.out <= a.fee) throw proceedsBelowFee(q.out, a.fee);
  return {
    action: a.action,
    market: input.market!,
    marketId: l.marketId,
    // A pledge spends a USDC note and mints (4, market id, side); a withdrawal spends that note.
    kind: pledge ? KIND_USDC : KIND_TURBO,
    asset: pledge ? USDC_ASSET : l.marketId,
    sub: pledge ? 0n : BigInt(a.side),
    extRecipient: null,
    marketRentLamports: 0,
    remaining: [],
  };
}

function checkLaunchExitRelay(cfg: VenueConfigInfo, input: RelayInput, m: VenueMarket, o: { now: number }): VenuePlan {
  const a = input.args;
  const q = checkLaunchExit(cfg, m, a.action, a.side, a.outAmount, o);
  // `veiled` mints the payout less the fee and refuses one that does not exceed it (AmountTooSmall).
  if (q.out <= a.fee) throw proceedsBelowFee(q.out, a.fee);
  return {
    action: a.action,
    market: input.market!,
    marketId: m.id,
    // The spent note is the launch note (4, market id, side): the Market carries the id at offset 8, as the Launch did.
    kind: KIND_TURBO,
    asset: m.id,
    sub: BigInt(a.side),
    extRecipient: null,
    marketRentLamports: 0,
    remaining: [],
  };
}

// ---- parlays (actions 14, 15) ----

/** A program refusal of a parlay action as the API error a client acts on (400, its own code; the venue error name in `details.error`). */
export function parlayError(name: ParlayErrorName, extra: Record<string, unknown> = {}): ApiError {
  const [code, message] = PARLAY_ERRORS[name]!;
  if (name === 'ParlayBadGlobals') return unavailable(code, 'the parlay pool is not initialized on this cluster yet');
  return badRequest(code, message, { error: name, ...extra });
}

/** The ParlayGlobals read, or the 503 a client waits on before `init_parlay`. */
export function requireGlobals(r: GlobalsRead): ParlayGlobalsAccount {
  if (r.kind !== 'globals') throw unavailable('parlay_not_initialized', 'the parlay pool is not initialized on this cluster yet');
  return r.globals;
}

/** A slip refusal with the quote's numbers a client needs to fix it (the payout for slippage, the largest stake). */
export function slipError(c: SlipCheck): ApiError {
  const q = c.quote;
  return parlayError(c.refusal!, {
    ...(c.leg === null ? {} : { leg: c.leg }),
    ...(q ? { payout: q.payout.toString(), max_stake: q.maxStake.toString(), combined_odds_bps: q.combinedOddsBps.toString() } : {}),
  });
}

/** Each leg read as the slip needs it: a venue Market, else the error `veiled` (V1) or the venue would fail with. */
function slipLegs(reads: readonly MarketRead[], outcomes: Uint8Array): { marketId: bigint; outcome: number; market: VenueMarket }[] {
  return reads.map((r, i) => {
    if (r.kind === 'missing') throw badRequest('market_not_found', `leg ${i} is not a venue market (no account at this address)`, { leg: i });
    if (r.kind === 'foreign') throw badRequest('not_a_venue_market', `leg ${i} is not a venue market (${r.reason})`, { leg: i, owner: r.owner });
    return { marketId: r.market.id, outcome: outcomes[i]!, market: r.market };
  });
}

/**
 * PARLAY_BUY: `veiled`'s leg binding (the legs are venue Markets, the ticket is the PDA of their ids, the outcomes and
 * nf1) and every check of the venue's `buy` on the pool and the legs read now, in one RPC call at one slot (K-1). The
 * stake is `out_amount − fee`; `min_output` is the minimum payout. The relayer pays the Ticket's rent (in the fee).
 */
async function checkParlayBuyRelay(
  deps: VenueRelayDeps,
  cfg: VenueConfigInfo,
  input: RelayInput,
  o: { now: number; marginSec: number },
): Promise<VenuePlan> {
  const a = input.args;
  const ticket = input.market!;
  if (cfg.paused & VENUE_PAUSE.PARLAY) throw parlayError('Paused');
  const read = await deps.state.readSlip(input.legs!, ticket);
  const g = requireGlobals(read.globals);
  const outcomes = a.recipient.toBytes().subarray(0, a.side);
  const legs = slipLegs(read.legs, outcomes);
  // veiled `parlay_binding`: the ticket account must be ["ticket", sha256(id_1 LE ‖ outcome_1 ‖ … ‖ nf1)].
  const tid = parlayTicketId(legs.map((l) => ({ marketId: l.marketId, outcome: l.outcome })), input.nf1);
  const expected = deps.program.ticketPda(tid);
  if (!expected.equals(ticket)) {
    throw badRequest('parlay_ticket_mismatch', 'market must be the Ticket PDA of these legs (in this order), their outcomes and nf1', {
      error: 'ParlayTicketMismatch',
      expected: expected.toBase58(),
    });
  }
  const c = checkSlip({ cfg, g, legs, stake: a.outAmount - a.fee, minPayout: a.minOutput, now: o.now, slot: read.slot, marginSec: o.marginSec });
  if (c.refusal) throw slipError(c);
  // The venue creates the ticket: the address must be empty and system-owned (lamports alone do not block it).
  const t = read.ticket;
  if (t && !(t.owner.equals(SystemProgram.programId) && t.data.length === 0)) throw parlayError('ParlayTicketExists');
  return {
    action: a.action,
    market: ticket,
    marketId: parlayAssetId(tid),
    kind: KIND_USDC,
    asset: USDC_ASSET,
    sub: 0n,
    // The proof binds the outcomes through ext.recipient (as MKT_CREATE binds its metadata hash).
    extRecipient: a.recipient,
    marketRentLamports: await deps.state.ticketRentLamports(),
    // The legs writable: the venue books the ticket's payout to each leg's parlay_exposure (the aggregate cap).
    remaining: [{ pubkey: deps.program.parlayGlobalsPda, isWritable: true }, ...input.legs!.map((pubkey) => ({ pubkey, isWritable: true }))],
  };
}

/** A ticket for a claim or a quote, or the error a client acts on. */
export async function readParlayTicket(state: VenueState, address: PublicKey): Promise<ParlayTicketAccount> {
  const read = await state.readTicket(address);
  if (read.kind === 'missing') throw badRequest('ticket_not_found', 'no parlay ticket at this address (a finished ticket may be closed)');
  if (read.kind === 'foreign') throw badRequest('not_a_parlay_ticket', `this account is not a parlay ticket (${read.reason})`, { owner: read.owner });
  return read.ticket;
}

/** What a claim of `t` pays now, its fee, and the accounts it passes; throws the program's refusal. */
export async function evaluateClaim(
  deps: Pick<VenueRelayDeps, 'state' | 'program'>,
  cfg: VenueConfigInfo,
  t: ParlayTicketAccount,
  now: number,
): Promise<{ paid: bigint; fee: bigint; status: number; remaining: VenuePlan['remaining'] }> {
  if (t.claimed) throw parlayError('ParlayAlreadyClaimed');
  // An ACTIVE ticket is settled on use: every leg, writable, in order. A settled one needs none.
  const legKeys = t.status === PARLAY.ACTIVE ? t.legs.map((l) => deps.program.marketPda(l.marketId)) : [];
  const read = await deps.state.readSlip(legKeys);
  requireGlobals(read.globals);
  const markets = read.legs.map((r) => (r.kind === 'market' ? r.market : null));
  const c = checkClaim(t, t.status === PARLAY.ACTIVE ? markets : [], cfg, now);
  if (c.refusal) {
    throw parlayError(c.refusal, { status: PARLAY_STATUS_NAMES[c.status] ?? c.status, leg_states: c.legs.map((l) => l.state) });
  }
  return {
    paid: c.paid!,
    fee: c.fee!,
    status: c.status,
    remaining: [{ pubkey: deps.program.parlayGlobalsPda, isWritable: true }, ...legKeys.map((pubkey) => ({ pubkey, isWritable: true }))],
  };
}

/**
 * PARLAY_CLAIM: the ticket (owner, layout, PDA, asset id), unclaimed, the whole note spent (`out_amount` = payout),
 * every leg settled on use with the venue's state machine, and a payment above the relayer fee (F4: the fee comes out
 * of the measured proceeds).
 */
async function checkParlayClaimRelay(
  deps: VenueRelayDeps,
  cfg: VenueConfigInfo,
  input: RelayInput,
  o: { now: number },
): Promise<VenuePlan> {
  const a = input.args;
  const t = await readParlayTicket(deps.state, input.market!);
  if (t.claimed) throw parlayError('ParlayAlreadyClaimed');
  if (a.outAmount !== t.payout) throw parlayError('ParlayWrongAmount', { payout: t.payout.toString() });
  const c = await evaluateClaim(deps, cfg, t, o.now);
  if (c.paid <= a.fee) throw proceedsBelowFee(c.paid, a.fee);
  return {
    action: a.action,
    market: input.market!,
    marketId: t.assetId,
    // The spent note is the kind-5 ticket note (5, asset id, 0); the claim mints USDC.
    kind: KIND_PARLAY,
    asset: t.assetId,
    sub: 0n,
    extRecipient: null,
    marketRentLamports: 0,
    remaining: c.remaining,
  };
}

// ---- evidence pots (16–17) ----

/** A pot read, or the error a client acts on (the venue's `load_pot`: EvidenceBadPot). */
export function requirePot(r: PotRead): EvidencePot & { address: PublicKey } {
  if (r.kind === 'missing') throw badRequest('evidence_pot_not_found', 'this market has no evidence pot');
  if (r.kind === 'foreign') throw badRequest('not_an_evidence_pot', `this account is not an evidence pot (${r.reason})`, { owner: r.owner });
  return { ...r.pot, address: r.address };
}

/** An item read, or the error a client acts on (the venue's `load_item`: EvidenceBadItem). */
export function requireItem(r: ItemRead): EvidenceItem {
  if (r.kind === 'missing') throw badRequest('evidence_item_not_found', 'no evidence item at this address');
  if (r.kind === 'foreign') throw badRequest('not_an_evidence_item', `this account is not an evidence item (${r.reason})`, { owner: r.owner });
  return r.item;
}

/** The pot's Market (`load_pot_market`: a venue Market at the PDA of the pot's market id). */
export function requirePotMarket(r: MarketRead): VenueMarket {
  if (r.kind !== 'market') throw badRequest('not_an_evidence_pot', "the pot's market is not a venue market");
  return r.market;
}

/**
 * The venue's `commit` gate: the pot not closed, now before its cutoff, and its market still trading (ACTIVE, before
 * close_ts), each with the relayer's margin (the transaction lands a few seconds after this check).
 */
export function checkEvidenceOpen(pot: EvidencePot, m: VenueMarket, now: number, marginSec: number): void {
  if (pot.closed) throw badRequest('evidence_cutoff_passed', 'this evidence pot is closed');
  if (BigInt(now + marginSec) >= pot.cutoff) {
    throw badRequest('evidence_cutoff_passed', "commits ended at the pot's cutoff", { cutoff: Number(pot.cutoff) });
  }
  if (m.status !== VENUE_STATUS.ACTIVE || now >= m.closeTs - marginSec) {
    throw badRequest('evidence_cutoff_passed', 'the market has stopped trading: no more commits', { status: m.status, close_ts: m.closeTs });
  }
}

/** EvidenceWrongStake: a commit pays exactly the pot's stake (out_amount − fee); a claim spends the whole note. */
export const evidenceWrongStake = (stake: bigint, what: string, details: Record<string, unknown> = {}) =>
  badRequest('evidence_wrong_stake', `${what} (the pot's stake is ${stake} micro-USDC)`, { stake: stake.toString(), ...details });

/**
 * What EVIDENCE_CLAIM of `amount` units of `item` pays now (execute.rs `claim` and `take_advance`, in their order): the
 * item of this pot, unclaimed, the market settled on use. On a final market the claim spends the whole rest of the note
 * (`amount` = the stake less any advance) and pays the score-scaled amount (judged, resolved) or the stake back, less
 * the advance. Before the market is final, the rest of the note waits (market_not_final) and any other amount asks for
 * the item's advance (design §3.5): judged NEW, not taken yet, and exactly `evidenceAdvance(stake, delta)` > 0.
 * Throws the program's refusal; nothing to pay (a fully lost item, or a payout the advance already covered) is refused
 * as `veiled` does (AmountTooSmall).
 */
export function evaluateEvidenceClaim(
  cfg: VenueConfigInfo,
  pot: EvidencePot,
  item: EvidenceItem,
  m: VenueMarket,
  amount: bigint,
  now: number,
): { paid: bigint; winner: number; status: number; advance: boolean } {
  if (item.marketId !== pot.marketId) {
    throw badRequest('evidence_item_mismatch', 'this item belongs to another market (evidence_market_id)', { market_id: item.marketId.toString() });
  }
  if (item.claimed) throw badRequest('evidence_already_claimed', 'this evidence item was already claimed');
  // An unclaimed item with every item counted claimed: the pot was swept to Treasury (execute.rs EvidencePotSwept).
  if (pot.claimed >= pot.items) {
    throw badRequest('evidence_pot_swept', 'this evidence pot was swept to Treasury: its unclaimed items can no longer claim');
  }
  const rest = item.stake - item.prepaid;
  const a = advanceMarket(m, cfg, now);
  if (a.error) throw badRequest(...VENUE_ERRORS[a.error]!);
  if (a.status !== VENUE_STATUS.RESOLVED && a.status !== VENUE_STATUS.CANCELLED) {
    const due = evidenceAdvanceDue(item);
    if (amount === rest) {
      throw badRequest(
        'market_not_final',
        due > 0n
          ? `the market is not resolved or cancelled yet: claim once it is final (an advance of ${due} micro-USDC is open now: amount ${due})`
          : 'the market is not resolved or cancelled yet: claim once it is final',
        { status: VENUE_STATUS_NAMES[a.status] ?? a.status, advance: due.toString() },
      );
    }
    if (!item.judged || item.verdict !== VERDICT.NEW) {
      throw badRequest('evidence_no_advance', 'only an item judged "new information" takes an advance before the market is final', { verdict: item.verdict });
    }
    if (item.prepaid > 0n) {
      throw badRequest('evidence_advance_taken', 'this item already took its advance: claim the rest once the market is final', {
        prepaid: item.prepaid.toString(),
        rest: rest.toString(),
      });
    }
    if (due === 0n) throw badRequest('evidence_no_advance', 'this item\'s worst outcome pays nothing: there is no advance to take');
    if (amount !== due) {
      throw badRequest('evidence_wrong_advance', `an advance spends exactly ${due} units of the evidence note (amount ${due})`, { advance: due.toString() });
    }
    return { paid: due, winner: 0, status: a.status, advance: true };
  }
  if (amount !== rest) {
    throw evidenceWrongStake(item.stake, 'a claim spends the whole rest of the evidence note: out_amount must be the item\'s stake less its advance', {
      rest: rest.toString(),
      prepaid: item.prepaid.toString(),
    });
  }
  const winner = a.status === VENUE_STATUS.RESOLVED ? a.winner : 0;
  const paid = evidenceClaimPayout(pot, item, winner);
  if (paid === 0n) {
    throw badRequest(
      'evidence_lost',
      item.prepaid > 0n ? 'the advance already paid everything this item earns: there is nothing left to claim' : 'this item lost its whole stake: there is nothing to claim',
    );
  }
  return { paid, winner, status: a.status, advance: false };
}

/** `[EvidencePot (w), Market]` (the Market writable for a claim: settled on use), as the SDK's transact builder passes them. */
function evidenceRemaining(deps: Pick<VenueRelayDeps, 'program'>, action: number, item: PublicKey, marketId: bigint): VenuePlan['remaining'] {
  const args = { action } as Parameters<typeof transactRemainingAccounts>[0]['args'];
  return transactRemainingAccounts({ args, venue: { market: item, programId: deps.program.programId, evidenceMarketId: marketId } }).map((k) => ({
    pubkey: new PublicKey(k.pubkey.toBytes()),
    isWritable: k.isWritable,
  }));
}

/**
 * EVIDENCE_COMMIT: the item (`market`) is the PDA of `evidenceItemId(evidence_market_id, nf1)` and does not exist yet
 * (`veiled`'s `evidence_binding`, the venue's EvidenceItemExists); the pot exists and is open (not closed, before its
 * cutoff, its market trading); out_amount − fee is exactly the pot's stake. The relayer pays the item's rent.
 */
async function checkEvidenceCommitRelay(deps: VenueRelayDeps, input: RelayInput, o: { now: number; marginSec: number }): Promise<VenuePlan> {
  const a = input.args;
  const marketId = input.evidenceMarketId!;
  const itemId = evidenceItemId(marketId, input.nf1);
  const item = evidenceItemAddress(itemId, deps.program.programId);
  if (!item.equals(input.market!)) {
    throw badRequest('evidence_item_mismatch', 'market must be the EvidenceItem PDA of evidence_market_id and nf1 (evidenceItemId)', { expected: item.toBase58() });
  }
  const read = await deps.state.readEvidence(marketId, item);
  const pot = requirePot(read.pot);
  checkEvidenceOpen(pot, requirePotMarket(read.market), o.now, o.marginSec);
  if (a.outAmount - a.fee !== pot.stake) {
    throw evidenceWrongStake(pot.stake, 'a commit pays exactly the stake: out_amount must be the stake plus the relayer fee', {
      out_amount: (pot.stake + a.fee).toString(),
    });
  }
  if (read.item?.kind !== 'missing') throw badRequest('evidence_item_exists', 'this note already committed an item (the item account exists)');
  return {
    action: a.action,
    market: item,
    marketId: itemId,
    // The spent note is USDC; the commit mints the kind-7 note (7, item id, 0) of the stake.
    kind: KIND_USDC,
    asset: USDC_ASSET,
    sub: 0n,
    // The proof binds the content hash through ext.recipient (as PARLAY_BUY binds its outcomes).
    extRecipient: a.recipient,
    marketRentLamports: await deps.state.itemRentLamports(),
    remaining: evidenceRemaining(deps, a.action, item, marketId),
  };
}

/**
 * EVIDENCE_CLAIM: the item (owner, layout, PDA) of evidence_market_id's pot, unclaimed, and a payment above the relayer
 * fee (F4): on a final market the claim of the whole rest of the note, before it the item's advance
 * (`evaluateEvidenceClaim`). An advance on an item older than the advance grows it by 8 bytes: the relayer pays that
 * rent, priced into the fee like a created account's.
 */
async function checkEvidenceClaimRelay(deps: VenueRelayDeps, cfg: VenueConfigInfo, input: RelayInput, o: { now: number }): Promise<VenuePlan> {
  const a = input.args;
  const marketId = input.evidenceMarketId!;
  const read = await deps.state.readEvidence(marketId, input.market!);
  const item = requireItem(read.item!);
  if (item.marketId !== marketId) {
    throw badRequest('evidence_item_mismatch', 'this item belongs to another market (evidence_market_id)', { market_id: item.marketId.toString() });
  }
  const pot = requirePot(read.pot);
  const c = evaluateEvidenceClaim(cfg, pot, item, requirePotMarket(read.market), a.outAmount, o.now);
  if (c.paid <= a.fee) throw proceedsBelowFee(c.paid, a.fee);
  const bytes = read.item?.kind === 'item' ? read.item.bytes : 0;
  return {
    action: a.action,
    market: input.market!,
    marketId: item.itemId,
    // The spent note is the kind-7 item note (7, item id, 0); the claim mints USDC.
    kind: KIND_EVIDENCE,
    asset: item.itemId,
    sub: 0n,
    extRecipient: null,
    marketRentLamports: c.advance ? await deps.state.itemGrowLamports(bytes) : 0,
    remaining: evidenceRemaining(deps, a.action, input.market!, marketId),
  };
}

/** Venue program errors (execute.rs, market_ops.rs) and `veiled`'s venue errors a client acts on, by Anchor name. */
export const VENUE_ERRORS: Record<string, [string, string]> = {
  MarketNotActive: ['market_closed', 'the market is not open for this action'],
  NotResolved: ['market_not_resolved', 'the market is not resolved yet'],
  NotCancelled: ['market_not_cancelled', 'the market is not cancelled'],
  BadOutcome: ['bad_side', 'the outcome is not valid for this market (or is not the winner)'],
  BadOutcomeCount: ['bad_outcome_count', 'a market has 2 to 4 outcomes'],
  BadCloseTime: ['bad_create_times', 'the close time is outside the venue bounds'],
  BadResolutionDeadline: ['bad_create_times', 'the resolution deadline is outside the venue bounds'],
  BadMetadataHash: ['metadata_hash_required', 'the metadata hash must not be zero'],
  BadMarketId: ['bad_market_pda', 'the market account is not the PDA of the metadata hash'],
  MarketExists: ['market_exists', 'a market with this metadata already exists'],
  BelowMinTrade: ['below_min_trade', 'the amount is below the venue minimum trade'],
  BelowMinLiquidity: ['below_min_liquidity', 'the amount is below the venue minimum liquidity (a new market: below creation fee + minimum liquidity)'],
  Slippage: ['slippage_exceeded', 'the price moved: the output is below min_output'],
  InsufficientCollateral: ['insufficient_collateral', 'the market does not hold enough collateral'],
  NothingToWithdraw: ['nothing_to_withdraw', 'no LP units to withdraw'],
  Paused: ['venue_paused', 'this action is paused on the venue'],
  TradingOpen: ['lp_withdraw_locked', 'not yet: the winners-first window has not passed'],
  MathError: ['math_error', 'the market maker math refused this trade'],
  MarketMismatch: ['not_a_venue_market', 'the account is not a venue market'],
  BadVenueAccount: ['not_a_venue_market', 'the venue market account is not owned by the venue (or not the PDA of the hash)'],
  BadVenueProgram: ['bad_venue_program', 'the venue program account is not the venue'],
  BadVenueReturn: ['venue_failed', 'the venue returned no result'],
  VenueMismatch: ['venue_failed', 'the venue moved a different amount than it reported'],
  ZeroMintBlind: ['zero_mint_blind', 'mint_owner_blind must not be zero'],
  // Turbo (turbo/execute.rs).
  TurboRoundMismatch: ['not_a_turbo_round', 'the account is not the turbo round named'],
  TurboRoundNotActive: ['round_not_active', 'the round is not open for bets'],
  TurboBettingClosed: ['betting_closed', 'betting on this round has closed'],
  TurboNotSettled: ['round_not_settled', 'the round is not settled or cancelled yet'],
  TurboNotWinner: ['losing_side', 'only the winning side of a settled round is paid'],
  TurboOverclaim: ['turbo_overclaim', 'the claim exceeds the stake this side still owes'],
  BadExtra: ['bad_min_output', 'the side, min_output or extra bytes are not the action\'s (turbo: min_output 0; parlay claim, evidence: side and min_output 0)'],
  // Evidence pots (evidence/execute.rs) and `veiled`'s EvidenceItemMismatch.
  EvidenceBadPot: ['not_an_evidence_pot', 'not this market\'s evidence pot (accounts: [pot, market])'],
  EvidenceBadItem: ['evidence_item_mismatch', 'not an item of this pot'],
  EvidenceItemMismatch: ['evidence_item_mismatch', 'the item is not the PDA of the market id and nf1'],
  EvidenceItemExists: ['evidence_item_exists', 'the item already exists'],
  EvidenceCutoffPassed: ['evidence_cutoff_passed', 'commits ended at the pot\'s cutoff (or the market stopped trading)'],
  EvidenceWrongStake: ['evidence_wrong_stake', 'the amount must be the pot\'s stake (a claim spends the whole rest of the note: the stake less any advance)'],
  EvidenceBadContentHash: ['content_hash_required', 'the content hash must not be zero'],
  EvidenceAlreadyClaimed: ['evidence_already_claimed', 'the item was already claimed'],
  EvidenceNoAdvance: ['evidence_no_advance', 'only an item judged "new information" takes an advance, before the market is final, when it pays more than 0'],
  EvidenceAdvanceTaken: ['evidence_advance_taken', 'the item already took its advance: claim the rest once the market is final'],
  EvidenceWrongAdvance: ['evidence_wrong_advance', 'an advance spends exactly the item\'s advance'],
  NotFinal: ['market_not_final', 'the market is not resolved or cancelled yet'],
  EvidencePotSwept: ['evidence_pot_swept', 'the evidence pot was swept to Treasury: its unclaimed items can no longer claim'],
  // Launches (launch/*.rs, appended after the evidence errors).
  LaunchMismatch: ['not_a_launch', 'the account is not the launch PDA of its market id'],
  LaunchExists: ['launch_exists', 'a launch of this market already exists'],
  LaunchBadFunding: ['bad_launch_times', 'the funding deadline must be 1 hour to 14 days from now'],
  LaunchBadThreshold: ['bad_launch_threshold', 'the threshold must be at least 100 USDC and 20 times the creation fee'],
  LaunchNotFunding: ['launch_not_funding', 'the launch is not funding (graduated or cancelled)'],
  LaunchExpired: ['launch_funding_closed', 'the launch has reached its funding deadline'],
  LaunchMinPledge: ['below_min_pledge', 'a pledge is at least 1 USDC'],
  LaunchBelowThreshold: ['launch_below_threshold', 'the pledges have not reached the threshold'],
  LaunchSideTooSmall: ['launch_side_too_small', 'each side needs at least 5 % of the pledges'],
  LaunchAlreadyGraduated: ['launch_graduated', 'the launch graduated: a pledge exits through its market once that is final'],
  LaunchOverWithdraw: ['launch_overclaim', 'the withdrawal exceeds this side\'s pledges'],
  LaunchExitTooEarly: ['launch_exit_too_early', 'winners claim first: a launch note exits after the claim-priority window'],
  // Parlays (parlay/execute.rs) and `veiled`'s ParlayTicketMismatch.
  ...Object.fromEntries(Object.entries(PARLAY_ERRORS).filter(([k]) => !['Paused', 'BadOutcome', 'Slippage', 'MarketMismatch', 'BelowMinTrade', 'Overflow'].includes(k))),
};
