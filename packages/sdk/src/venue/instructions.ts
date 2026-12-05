// Instruction builders for veiled_venue's public, wallet-signed instructions (NEAR-PORT §2.5 N-18 to N-23): closing a
// market, the bonded vote, the dispute, the committee and the bond claims; and the evidence pot's admin and judge
// instructions (docs/solana/EVIDENCE-DESIGN.md §4.2). On NEAR these were account calls; on
// Solana each is one instruction signed by the wallet that acts, so the voter, disputer or member is public (their
// private positions are not: those live in notes and move only through `veiled`'s relayed `transact`). And the
// launch's public instructions (docs/solana/LAUNCH-DESIGN.md §2.2): propose, graduate and cancel; its pledge,
// withdrawal and exit are private (`transact` with turbo's codes 12–13 against the Launch or its Market).
//
// Everything comes from the IDL (`program/venue-idl.ts`): the 8-byte discriminators, the account order and the
// writable/signer flags. The PDAs are the program's seeds (`veiled_venue/src/constants.rs`):
//   config ["venue"], vault ["vault"], market ["market", id u64 LE], vote ["vote", market, voter],
//   committee ["committee"], cvote ["cvote", market, member], launch ["launch", market id u64 LE].
// The bonds move in USDC between the signer's own token account (by default its associated token account for the
// venue's mint) and the venue vault.
import { PublicKey, TransactionInstruction, type AccountMeta } from '@solana/web3.js';
import { type PublicKeyLike, pubkeyBytes, u64ToLeBytes } from '../bytes.js';
import { VENUE_PROGRAM_ID } from '../constants.js';
import { Writer } from '../program/borsh.js';
import { SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../program/constants.js';
import { associatedTokenAddress } from '../program/pda.js';
import { VENUE_IDL } from '../program/venue-idl.js';
import { VERDICT, evidenceItemAddress, evidencePotAddress, isValidForecast } from './evidence.js';
import { assetIdFromHash, committeePda, committeeVotePda, marketPda, vaultPda, venueConfigPda, votePda } from './ids.js';

/** NEAR `MAX_EVIDENCE` (program `constants.rs`): a vote's evidence is at most 300 bytes of UTF-8. */
export const MAX_EVIDENCE_BYTES = 300;
/** At most 15 committee members (program `MAX_COMMITTEE`). */
export const MAX_COMMITTEE = 15;

/** The public instructions this file builds. */
export const VENUE_PUBLIC_INSTRUCTIONS = [
  'close_market',
  'cancel_market',
  'vote_outcome',
  'finalize_votes',
  'dispute_resolution',
  'confirm_resolution',
  'settle_market',
  'claim_voter_bond',
  'claim_dispute_bond',
  'initiate_escalation',
  'committee_vote_resolve',
  'finalize_committee_vote',
  'close_committee_vote',
  'open_evidence_pot',
  'refresh_forecast',
  'judge_evidence',
  'close_evidence_pot',
  'sweep_evidence_pot',
  'set_creation_fee',
  'propose_launch',
  'graduate_launch',
  'cancel_launch',
] as const;
export type VenuePublicInstruction = (typeof VENUE_PUBLIC_INSTRUCTIONS)[number];

interface IdlAccountItem {
  name: string;
  writable?: boolean;
  signer?: boolean;
  optional?: boolean;
  address?: string;
}
interface IdlIx {
  name: string;
  discriminator: readonly number[];
  accounts: readonly IdlAccountItem[];
  args: readonly { name: string; type: unknown }[];
}
const IXS = VENUE_IDL.instructions as unknown as readonly IdlIx[];

/** The IDL entry of a venue instruction. */
export function venueIdlInstruction(name: VenuePublicInstruction): IdlIx {
  const ix = IXS.find((i) => i.name === name);
  if (!ix) throw new Error(`instruction ${name} is not in the veiled_venue IDL`);
  return ix;
}

/** The 8-byte Anchor discriminator of a venue instruction (sha256("global:<name>")[0..8], from the IDL). */
export const venueDiscriminator = (name: VenuePublicInstruction): Uint8Array => Uint8Array.from(venueIdlInstruction(name).discriminator);

const key = (k: PublicKeyLike): PublicKey => (k instanceof PublicKey ? k : new PublicKey(pubkeyBytes(k)));

/** A market given by its decimal id (bigint) or by its Market PDA. */
export type MarketRef = bigint | PublicKeyLike;

/** The Market PDA of `market` (an id is derived with ["market", id u64 LE]). */
export function marketAddress(market: MarketRef, programId: PublicKeyLike = VENUE_PROGRAM_ID): PublicKey {
  return typeof market === 'bigint' ? marketPda(market, programId) : key(market);
}

type Accounts = Record<string, PublicKeyLike | null | undefined>;

/**
 * Account metas in IDL order, with the fixed accounts filled in (config, committee, vault, token and system
 * programs). `accounts` names the rest by their IDL snake_case names; a missing required account throws.
 */
export function venueAccountMetas(name: VenuePublicInstruction, accounts: Accounts, programId: PublicKeyLike = VENUE_PROGRAM_ID): AccountMeta[] {
  const fixed: Accounts = {
    config: venueConfigPda(programId),
    committee: committeePda(programId),
    vault: vaultPda(programId),
    token_program: TOKEN_PROGRAM_ID,
    system_program: SYSTEM_PROGRAM_ID,
  };
  return venueIdlInstruction(name).accounts.map((a) => {
    const k = accounts[a.name] ?? a.address ?? fixed[a.name];
    if (k === null || k === undefined) throw new Error(`${name}: missing account ${a.name}`);
    return { pubkey: key(k), isSigner: !!a.signer, isWritable: !!a.writable };
  });
}

function build(name: VenuePublicInstruction, accounts: Accounts, args: Uint8Array, programId: PublicKeyLike, remaining: AccountMeta[] = []) {
  return new TransactionInstruction({
    programId: key(programId),
    keys: [...venueAccountMetas(name, accounts, programId), ...remaining],
    data: Buffer.from(new Writer().raw(venueDiscriminator(name)).raw(args).done()),
  });
}

const NO_ARGS = new Uint8Array(0);

function outcomeArg(outcome: number): Uint8Array {
  if (!Number.isInteger(outcome) || outcome < 1 || outcome > 4) throw new RangeError('outcome must be 1..4');
  return new Writer().u8(outcome).done();
}

interface Base {
  /** The market: its decimal id or its Market PDA. */
  market: MarketRef;
  /** Defaults to the deployed venue program. */
  programId?: PublicKeyLike;
}

/** A USDC token account of `owner`: the one given, or its associated token account for `usdcMint`. */
function usdcAccount(owner: PublicKeyLike, given: PublicKeyLike | undefined, usdcMint: PublicKeyLike | undefined, what: string): PublicKeyLike {
  if (given) return given;
  if (!usdcMint) throw new Error(`${what}: pass the USDC token account or the USDC mint`);
  return associatedTokenAddress(owner, usdcMint);
}

// ---------------------------------------------------------------- closing

/** `close_market`: anyone at or after `close_ts`; before it, the admin or the trading closer. */
export function closeMarket(p: Base & { signer: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build('close_market', { signer: p.signer, market: marketAddress(p.market, programId) }, NO_ARGS, programId);
}

/** `cancel_market`: anyone once the clock has cancelled the market; otherwise the admin, before any bonded vote. */
export function cancelMarket(p: Base & { signer: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build('cancel_market', { signer: p.signer, market: marketAddress(p.market, programId) }, NO_ARGS, programId);
}

// ---------------------------------------------------------------- the bonded vote

export interface VoteOutcomeParams extends Base {
  voter: PublicKeyLike;
  /** 1..n. */
  outcome: number;
  /** A link to the reasoning, at most 300 bytes of UTF-8. Empty is allowed. */
  evidence?: string;
  /** The voter's USDC account the bond comes from; defaults to its associated token account for `usdcMint`. */
  voterUsdc?: PublicKeyLike;
  usdcMint?: PublicKeyLike;
  /** The venue vault; defaults to ["vault"] (the program checks it against the config). */
  vault?: PublicKeyLike;
}

/**
 * `vote_outcome(outcome, evidence)`: a bonded vote, from `close_ts` until the resolution deadline. The voter signs,
 * pays the Vote account's rent and bonds `max(vote_bond, bond_floor_bps of the collateral)` USDC from its own account.
 */
export function voteOutcome(p: VoteOutcomeParams): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  const evidence = p.evidence ?? '';
  if (new TextEncoder().encode(evidence).length > MAX_EVIDENCE_BYTES) throw new RangeError(`evidence must be at most ${MAX_EVIDENCE_BYTES} bytes`);
  const market = marketAddress(p.market, programId);
  const args = new Writer().raw(outcomeArg(p.outcome)).string(evidence).done();
  return build(
    'vote_outcome',
    {
      voter: p.voter,
      market,
      vote: votePda(market, p.voter, programId),
      voter_usdc: usdcAccount(p.voter, p.voterUsdc, p.usdcMint, 'vote_outcome'),
      ...(p.vault ? { vault: p.vault } : {}),
    },
    args,
    programId,
  );
}

/** `finalize_votes`: anyone; counts a vote whose window closed with its quorum. */
export function finalizeVotes(p: Base & { caller: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build('finalize_votes', { caller: p.caller, market: marketAddress(p.market, programId) }, NO_ARGS, programId);
}

export interface DisputeParams extends Base {
  disputer: PublicKeyLike;
  /** The outcome the disputer proposes (1..n, not the voted one). */
  outcome: number;
  disputerUsdc?: PublicKeyLike;
  usdcMint?: PublicKeyLike;
  vault?: PublicKeyLike;
}

/** `dispute_resolution(outcome)`: one per market, bond = `dispute_bond_multiplier × total_bonded` USDC. */
export function disputeResolution(p: DisputeParams): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build(
    'dispute_resolution',
    {
      disputer: p.disputer,
      market: marketAddress(p.market, programId),
      disputer_usdc: usdcAccount(p.disputer, p.disputerUsdc, p.usdcMint, 'dispute_resolution'),
      ...(p.vault ? { vault: p.vault } : {}),
    },
    outcomeArg(p.outcome),
    programId,
  );
}

/** `confirm_resolution`: anyone; makes the voted outcome final once the dispute window passed undisputed. */
export function confirmResolution(p: Base & { caller: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build('confirm_resolution', { caller: p.caller, market: marketAddress(p.market, programId) }, NO_ARGS, programId);
}

/** `settle_market`: anyone; writes the stage the clock has reached. */
export function settleMarket(p: Base & { caller: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build('settle_market', { caller: p.caller, market: marketAddress(p.market, programId) }, NO_ARGS, programId);
}

// ---------------------------------------------------------------- bond claims

export interface ClaimVoterBondParams extends Base {
  voter: PublicKeyLike;
  voterUsdc?: PublicKeyLike;
  usdcMint?: PublicKeyLike;
  vault?: PublicKeyLike;
}

/** `claim_voter_bond`: once final. Closes the voter's Vote account (its rent goes back to the voter). */
export function claimVoterBond(p: ClaimVoterBondParams): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  const market = marketAddress(p.market, programId);
  return build(
    'claim_voter_bond',
    {
      voter: p.voter,
      market,
      vote: votePda(market, p.voter, programId),
      voter_usdc: usdcAccount(p.voter, p.voterUsdc, p.usdcMint, 'claim_voter_bond'),
      ...(p.vault ? { vault: p.vault } : {}),
    },
    NO_ARGS,
    programId,
  );
}

export interface ClaimDisputeBondParams extends Base {
  disputer: PublicKeyLike;
  disputerUsdc?: PublicKeyLike;
  usdcMint?: PublicKeyLike;
  vault?: PublicKeyLike;
}

/** `claim_dispute_bond`: the disputer, once final (cancelled: the bond; won: bond + share; lost: refused). */
export function claimDisputeBond(p: ClaimDisputeBondParams): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build(
    'claim_dispute_bond',
    {
      disputer: p.disputer,
      market: marketAddress(p.market, programId),
      disputer_usdc: usdcAccount(p.disputer, p.disputerUsdc, p.usdcMint, 'claim_dispute_bond'),
      ...(p.vault ? { vault: p.vault } : {}),
    },
    NO_ARGS,
    programId,
  );
}

// ---------------------------------------------------------------- the committee

/** `initiate_escalation`: anyone; sends a disputed market to the committee now. */
export function initiateEscalation(p: Base & { caller: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build('initiate_escalation', { caller: p.caller, market: marketAddress(p.market, programId) }, NO_ARGS, programId);
}

/** `committee_vote_resolve(outcome)`: a committee member, once per escalated market (pays the CommitteeVote rent). */
export function committeeVoteResolve(p: Base & { member: PublicKeyLike; outcome: number }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  const market = marketAddress(p.market, programId);
  return build(
    'committee_vote_resolve',
    { member: p.member, market, cvote: committeeVotePda(market, p.member, programId) },
    outcomeArg(p.outcome),
    programId,
  );
}

/**
 * `finalize_committee_vote`: anyone; counts the CommitteeVote accounts of `members` (passed as remaining accounts,
 * read-only, each once). Pass the members who voted: a missing vote can only fail the count, never change it.
 */
export function finalizeCommitteeVote(p: Base & { caller: PublicKeyLike; members: readonly PublicKeyLike[] }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  const market = marketAddress(p.market, programId);
  const seen = new Set<string>();
  const remaining: AccountMeta[] = [];
  for (const m of p.members) {
    const cvote = committeeVotePda(market, m, programId);
    if (seen.has(cvote.toBase58())) continue;
    seen.add(cvote.toBase58());
    remaining.push({ pubkey: cvote, isSigner: false, isWritable: false });
  }
  if (remaining.length > MAX_COMMITTEE) throw new RangeError(`at most ${MAX_COMMITTEE} committee votes`);
  return build('finalize_committee_vote', { caller: p.caller, market }, NO_ARGS, programId, remaining);
}

/** `close_committee_vote`: the member, once the market is final; closes its CommitteeVote (rent back). */
export function closeCommitteeVote(p: Base & { member: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  const market = marketAddress(p.market, programId);
  return build('close_committee_vote', { member: p.member, market, cvote: committeeVotePda(market, p.member, programId) }, NO_ARGS, programId);
}

// ---------------------------------------------------------------- evidence pots (EVIDENCE-DESIGN.md §4.2)
// Pot ["evidence_pot", market_id u64 LE], item ["evidence_item", item_id u64 LE]. The pot's seeds need the market's
// id, so these take `marketId` (not a Market PDA). Forecasts are bps over the market's n outcomes, `[u16; 4]` with
// the slots past n zero; the program checks them against the market's n, these only check the shape.

interface EvidenceBase {
  /** The venue market's id. */
  marketId: bigint;
  /** Defaults to the deployed venue program. */
  programId?: PublicKeyLike;
}

/** A forecast as `[u16; 4]`: 2-4 bps values summing to 10,000, padded with zeros. */
function forecastArg(p: readonly number[], what: string): number[] {
  const f = [...p, 0, 0, 0, 0].slice(0, 4);
  if (p.length < 2 || p.length > 4 || !isValidForecast(f, 4)) throw new RangeError(`${what}: a forecast is 2-4 bps values summing to 10000`);
  return f;
}

function hash32(h: Uint8Array, what: string): Uint8Array {
  if (h.length !== 32) throw new RangeError(`${what} must be 32 bytes`);
  return h;
}

export interface OpenEvidencePotParams extends EvidenceBase {
  /** The venue admin: signs, pays the pot's rent and the subsidy, and is the funder. */
  admin: PublicKeyLike;
  /** What every commit stakes (micro-USDC, > 0). */
  stake: bigint;
  /** B (micro-USDC, > 0), moved from the admin's USDC into the vault. */
  subsidy: bigint;
  /** Commits are taken while now < cutoff (Unix seconds, ≤ the market's close time). */
  cutoff: bigint;
  /** The only key that may post forecasts. */
  judge: PublicKeyLike;
  /** The opening forecast. */
  p0: readonly number[];
  /** The admin's USDC token account; defaults to its associated token account for `usdcMint`. */
  adminUsdc?: PublicKeyLike;
  usdcMint?: PublicKeyLike;
}

/** `open_evidence_pot(stake, subsidy, cutoff, judge, p0)`: the admin, once per market, while it is open. */
export function openEvidencePotIx(p: OpenEvidencePotParams): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  const p0 = forecastArg(p.p0, 'p0');
  const adminUsdc = usdcAccount(p.admin, p.adminUsdc, p.usdcMint, 'open_evidence_pot');
  const args = new Writer().u64(p.stake).u64(p.subsidy).i64(p.cutoff).raw(pubkeyBytes(p.judge));
  for (const x of p0) args.u16(x);
  return build(
    'open_evidence_pot',
    { admin: p.admin, market: marketPda(p.marketId, programId), pot: evidencePotAddress(p.marketId, programId), admin_usdc: adminUsdc },
    args.done(),
    programId,
  );
}

/** `refresh_forecast(p, receipt_hash)`: the pot's judge, with every committed item judged, before the close time. */
export function refreshForecastIx(p: EvidenceBase & { judge: PublicKeyLike; p: readonly number[]; receiptHash: Uint8Array }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  const args = new Writer();
  for (const x of forecastArg(p.p, 'p')) args.u16(x);
  args.raw(hash32(p.receiptHash, 'receiptHash'));
  return build(
    'refresh_forecast',
    { judge: p.judge, market: marketPda(p.marketId, programId), pot: evidencePotAddress(p.marketId, programId) },
    args.done(),
    programId,
  );
}

export interface JudgeEvidenceParams extends EvidenceBase {
  judge: PublicKeyLike;
  /** The item: its id, or its EvidenceItem address. */
  itemId?: bigint;
  item?: PublicKeyLike;
  /** The item's commit index; must be the pot's `judged` (strict commit order). */
  index: number;
  /** The forecast from public information as of now, and the forecast once the item is read. */
  pRefresh: readonly number[];
  pAfter: readonly number[];
  /** A VERDICT; any but NEW must keep pAfter == pRefresh. */
  verdict: number;
  /** sha256 of the judge's published reasoning. */
  receiptHash: Uint8Array;
}

/** `judge_evidence(index, p_refresh, p_after, verdict, receipt_hash)`: the pot's judge, in commit order. */
export function judgeEvidenceIx(p: JudgeEvidenceParams): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  if (!Number.isInteger(p.index) || p.index < 0 || p.index > 0xffff_ffff) throw new RangeError('index must be a u32');
  if (!Number.isInteger(p.verdict) || p.verdict < VERDICT.NEW || p.verdict > VERDICT.IRRELEVANT) throw new RangeError('verdict must be 1..4');
  const pRefresh = forecastArg(p.pRefresh, 'pRefresh');
  const pAfter = forecastArg(p.pAfter, 'pAfter');
  if (p.verdict !== VERDICT.NEW && pAfter.some((x, k) => x !== pRefresh[k])) {
    throw new RangeError('a verdict other than NEW needs p_after == p_refresh');
  }
  const item = p.item ?? (p.itemId === undefined ? undefined : evidenceItemAddress(p.itemId, programId));
  if (!item) throw new Error('judge_evidence: pass the item id or the item address');
  const args = new Writer().u32(p.index);
  for (const x of [...pRefresh, ...pAfter]) args.u16(x);
  args.u8(p.verdict).raw(hash32(p.receiptHash, 'receiptHash'));
  return build(
    'judge_evidence',
    { judge: p.judge, market: marketPda(p.marketId, programId), pot: evidencePotAddress(p.marketId, programId), item },
    args.done(),
    programId,
  );
}

/**
 * `close_evidence_pot()`: the admin, once the market is final (settled on use): pays the funder the subsidy less the
 * gains the items can still claim. `funderUsdc` is a USDC account of the pot's funder (its associated token account
 * for `usdcMint` by default; pass `funder` when the admin is no longer the funder).
 */
export function closeEvidencePotIx(p: EvidenceBase & { admin: PublicKeyLike; funder?: PublicKeyLike; funderUsdc?: PublicKeyLike; usdcMint?: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  const funderUsdc = usdcAccount(p.funder ?? p.admin, p.funderUsdc, p.usdcMint, 'close_evidence_pot');
  return build(
    'close_evidence_pot',
    { admin: p.admin, market: marketPda(p.marketId, programId), pot: evidencePotAddress(p.marketId, programId), funder_usdc: funderUsdc },
    NO_ARGS,
    programId,
  );
}

/**
 * `sweep_evidence_pot()`: anyone, once the pot is closed and its market final, when every item has claimed or
 * EVIDENCE_SWEEP_DELAY (30 days) has passed since the market became final: moves what the pot still holds (the
 * forfeited parts of stakes, rounding dust, and any unclaimed item's share) to Treasury USDC (the IDL's fixed `to`).
 * An item not claimed by then is refused (EvidencePotSwept).
 */
export function sweepEvidencePotIx(p: EvidenceBase & { caller: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build(
    'sweep_evidence_pot',
    { caller: p.caller, market: marketPda(p.marketId, programId), pot: evidencePotAddress(p.marketId, programId) },
    NO_ARGS,
    programId,
  );
}

// ---------------------------------------------------------------- admin

/** The most `set_creation_fee` accepts (program `MAX_CREATION_FEE`, micro-USDC). */
export const MAX_CREATION_FEE = 100_000_000n;

/**
 * `set_creation_fee(fee)`: the venue admin, immediate. Every new market pays `fee` (micro-USDC, ≤ MAX_CREATION_FEE)
 * into its own fee pot out of the create amount; 0 = no fee.
 */
export function setCreationFeeIx(p: { admin: PublicKeyLike; fee: bigint; programId?: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  if (p.fee < 0n || p.fee > MAX_CREATION_FEE) throw new RangeError(`fee must be 0..${MAX_CREATION_FEE} micro-USDC`);
  return build('set_creation_fee', { admin: p.admin }, new Writer().u64(p.fee).done(), programId);
}

// ---------------------------------------------------------------- launches

/** The Launch PDA of a market id: `["launch", market id u64 LE]` (program `launch/constants.rs`). */
function launchPdaOf(marketId: bigint, programId: PublicKeyLike): PublicKey {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode('launch'), u64ToLeBytes(marketId)], key(programId))[0];
}

export interface ProposeLaunchParams {
  /** Signs and pays the Launch's rent; recorded as its proposer (the API's relayer in practice). */
  payer: PublicKeyLike;
  /** sha256 of the market's metadata bytes: the market id (low 63 bits) and the Market's `metadata_hash`. */
  metadataHash: Uint8Array;
  /** The Market's times (Unix seconds): the close at least an hour after `fundingDeadline`, as MKT_CREATE's bounds. */
  closeTs: bigint;
  resolutionDeadline: bigint;
  /** Pledges and graduation stop here: 1 hour to 14 days from now. */
  fundingDeadline: bigint;
  /** Gross micro-USDC the pledges must reach: ≥ 100 USDC and ≥ 20 × the creation fee. */
  threshold: bigint;
  programId?: PublicKeyLike;
}

/**
 * `propose_launch(LaunchParams)`: anyone, while `PAUSE_CREATE` is off and no Market of the hash exists. Creates the
 * Launch `["launch", id]` of the hash's market id; the Market PDA of that id is passed read-only (it must be empty).
 */
export function proposeLaunchIx(p: ProposeLaunchParams): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  const hash = hash32(p.metadataHash, 'metadataHash');
  if (hash.every((b) => b === 0)) throw new RangeError('metadataHash must not be zero');
  const marketId = assetIdFromHash(hash);
  const args = new Writer().raw(hash).i64(p.closeTs).i64(p.resolutionDeadline).i64(p.fundingDeadline).u64(p.threshold).done();
  return build(
    'propose_launch',
    { payer: p.payer, launch: launchPdaOf(marketId, programId), market: marketPda(marketId, programId) },
    args,
    programId,
  );
}

/**
 * `graduate_launch()`: anyone (the payer pays the Market's rent), while the launch is funding, before its deadline,
 * once the pledges reach the threshold with each side at 5 % or more. Opens the Market at the pledged odds.
 */
export function graduateLaunchIx(p: { payer: PublicKeyLike; marketId: bigint; programId?: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build(
    'graduate_launch',
    { payer: p.payer, launch: launchPdaOf(p.marketId, programId), market: marketPda(p.marketId, programId) },
    NO_ARGS,
    programId,
  );
}

/** `cancel_launch()`: the venue admin, while the launch is funding (before or after its deadline); pledgers withdraw. */
export function cancelLaunchIx(p: { admin: PublicKeyLike; marketId: bigint; programId?: PublicKeyLike }): TransactionInstruction {
  const programId = p.programId ?? VENUE_PROGRAM_ID;
  return build('cancel_launch', { admin: p.admin, launch: launchPdaOf(p.marketId, programId) }, NO_ARGS, programId);
}
