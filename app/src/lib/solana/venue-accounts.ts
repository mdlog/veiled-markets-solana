// The veiled_venue accounts read straight from chain: Market (the resolution state the API does not serve yet),
// VenueConfig (the resolution parameters), Vote, Committee and CommitteeVote.
//
// NEAR-origin: the contract views of src/lib/near/chain.ts (get_market, get_config, get_vote, get_committee). On
// Solana they are Anchor accounts: this module decodes them from the program's own IDL (packages/sdk VENUE_IDL), so a
// field the program adds is read in its place without a hand-kept layout, and checks the account discriminator.
import { VENUE_IDL } from '@veiled/sdk/program/venue-idl';
import { Reader } from '@veiled/sdk/program/borsh';
import { encodeBase58 } from './base58';
import { RPC_URL } from './config';
import { rpc } from './deposit-tx';
import { cachedView } from './rpc';
import type { VenueMarketState, VenueRules } from './venue-advance';
import { venueIds } from './venue-sdk';

type IdlType = string | { array: [IdlType, number] } | { vec: IdlType } | { option: IdlType } | { defined: { name: string } };
interface IdlField { name: string; type: IdlType }
interface IdlTypeDef { name: string; type: { kind: string; fields?: readonly IdlField[] } }

const IDL = VENUE_IDL as unknown as { types: readonly IdlTypeDef[]; accounts: readonly { name: string; discriminator: readonly number[] }[] };

export type Decoded = { [k: string]: unknown };

function readValue(r: Reader, t: IdlType): unknown {
  if (typeof t === 'string') {
    switch (t) {
      case 'u8': return r.u8();
      case 'bool': return r.bool();
      case 'u16': return r.u16();
      case 'u32': return r.u32();
      case 'i32': return r.u32() | 0;
      case 'u64': return r.u64();
      case 'i64': return r.i64();
      case 'u128': {
        const lo = r.u64();
        return (r.u64() << 64n) | lo;
      }
      case 'pubkey': return encodeBase58(r.fixed(32));
      case 'string': return r.string();
      case 'bytes': return r.bytes();
      default: throw new Error(`venue IDL: unsupported type ${t}`);
    }
  }
  if ('array' in t) {
    const [inner, len] = t.array;
    if (inner === 'u8') return r.fixed(len);
    return Array.from({ length: len }, () => readValue(r, inner));
  }
  if ('vec' in t) {
    const len = r.u32();
    return Array.from({ length: len }, () => readValue(r, t.vec));
  }
  if ('option' in t) return r.option((x) => readValue(x, t.option)) ?? null;
  return readStruct(r, t.defined.name);
}

function readStruct(r: Reader, name: string): Decoded {
  const def = IDL.types.find((x) => x.name === name);
  if (!def || def.type.kind !== 'struct') throw new Error(`venue IDL: no struct ${name}`);
  const out: Decoded = {};
  for (const f of def.type.fields ?? []) out[f.name] = readValue(r, f.type);
  return out;
}

/** Decodes one venue account's data (discriminator first) by its IDL name. Throws on a foreign discriminator. */
export function decodeVenueAccount(name: 'Market' | 'VenueConfig' | 'Vote' | 'Committee' | 'CommitteeVote', data: Uint8Array): Decoded {
  const acc = IDL.accounts.find((a) => a.name === name);
  if (!acc) throw new Error(`venue IDL: no account ${name}`);
  if (data.length < 8 || !acc.discriminator.every((b, i) => data[i] === b)) throw new Error(`Not a venue ${name} account`);
  return readStruct(new Reader(data, 8), name);
}

const DEFAULT_PUBKEY = '11111111111111111111111111111111';
const num = (v: unknown) => Number(v as bigint | number);
const big = (v: unknown) => BigInt(v as bigint | number);

/** A decoded Market as the resolution rules read it (venue-advance.ts). */
export function marketState(d: Decoded): VenueMarketState & { id: bigint; createdAt: number; trades: bigint; reserves: bigint[]; totalLp: bigint; creatorFees: bigint; lpFees: bigint } {
  const bonds = (d.bonds as bigint[]).map(big) as [bigint, bigint, bigint, bigint];
  const disputer = String(d.disputer);
  return {
    id: big(d.id),
    n: num(d.n),
    status: num(d.status),
    winner: num(d.winner),
    flags: num(d.resolution_flags),
    marketCredits: big(d.market_credits),
    protocolFees: big(d.protocol_fees),
    creatorFees: big(d.creator_fees),
    lpFees: big(d.lp_fees),
    closeTs: num(d.close_ts),
    resolutionDeadline: num(d.resolution_deadline),
    createdAt: num(d.created_at),
    resolvedAt: num(d.resolved_at),
    votingDeadline: num(d.voting_deadline),
    disputeDeadline: num(d.dispute_deadline),
    bonds,
    totalVoters: num(d.total_voters),
    totalBonded: big(d.total_bonded),
    tallyFinalized: d.tally_finalized === true,
    votedOutcome: num(d.voted_outcome),
    disputer: disputer === DEFAULT_PUBKEY ? null : disputer,
    disputeBond: big(d.dispute_bond),
    disputedAt: num(d.disputed_at),
    disputeOutcome: num(d.dispute_outcome),
    disputeClaimed: d.dispute_claimed === true,
    escalationTier: num(d.escalation_tier),
    escalatedAt: num(d.escalated_at),
    committeeOutcome: num(d.committee_outcome),
    committeeAt: num(d.committee_at),
    resolvedBy: num(d.resolved_by),
    bondPool: big(d.bond_pool),
    resolverReward: big(d.resolver_reward),
    winClaimed: big(d.win_claimed),
    trades: big(d.trades),
    reserves: (d.reserves as bigint[]).map(big),
    totalLp: big(d.total_lp),
  };
}

/** The VenueConfig fields the app shows and the resolution rules read. */
export interface VenueParams extends VenueRules {
  protocolFeeBps: number;
  creatorFeeBps: number;
  lpFeeBps: number;
  minTrade: bigint;
  minLiquidity: bigint;
  maxBuyBps: number;
  paused: number;
  winnerClaimPriority: number;
  usdcMint: string;
  vault: string;
  admin: string;
}

export function venueParams(d: Decoded): VenueParams {
  return {
    voteWindow: num(d.vote_window),
    disputeWindow: num(d.dispute_window),
    disputedTimeout: num(d.disputed_timeout),
    voteBond: big(d.vote_bond),
    minVoters: num(d.min_voters),
    disputeBondMultiplier: num(d.dispute_bond_multiplier),
    committeeQuorum: num(d.committee_quorum),
    resolverRewardBps: num(d.resolver_reward_bps),
    bondFloorBps: num(d.bond_floor_bps),
    protocolFeeBps: num(d.protocol_fee_bps),
    creatorFeeBps: num(d.creator_fee_bps),
    lpFeeBps: num(d.lp_fee_bps),
    minTrade: big(d.min_trade),
    minLiquidity: big(d.min_liquidity),
    maxBuyBps: num(d.max_buy_bps),
    paused: num(d.paused),
    winnerClaimPriority: num(d.winner_claim_priority),
    usdcMint: String(d.usdc_mint),
    vault: String(d.vault),
    admin: String(d.admin),
  };
}

export interface VenueVote {
  voter: string;
  outcome: number;
  first: boolean;
  bond: bigint;
  votedAt: number;
  evidence: string;
}

export const voteOf = (d: Decoded): VenueVote => ({
  voter: String(d.voter),
  outcome: num(d.outcome),
  first: d.first === true,
  bond: big(d.bond),
  votedAt: num(d.voted_at),
  evidence: String(d.evidence ?? ''),
});

export interface VenueCommittee {
  quorum: number;
  members: string[];
}

export const committeeOf = (d: Decoded): VenueCommittee => ({ quorum: num(d.quorum), members: (d.members as unknown[]).map(String) });

// ------------------------------------------------------------------ RPC reads

const fromBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** One account's data, or null when it does not exist. */
export async function accountData(address: string, rpcUrl = RPC_URL): Promise<Uint8Array | null> {
  const r = await rpc<{ value: { data: [string, string] } | null }>({ url: rpcUrl, retries: 2 }, 'getAccountInfo', [
    address,
    { encoding: 'base64', commitment: 'confirmed' },
  ]);
  return r.value ? fromBase64(r.value.data[0]) : null;
}

/** The Market account of a venue market (by its PDA), decoded, or null. */
export const readMarketAccount = (pda: string) =>
  cachedView(`venue-acct:market:${pda}`, 4000, async () => {
    const data = await accountData(pda);
    return data ? marketState(decodeVenueAccount('Market', data)) : null;
  });

/** VenueConfig (`["venue"]`), decoded, or null before the venue is initialised. */
export const readVenueParams = () =>
  cachedView('venue-acct:config', 30_000, async () => {
    const data = await accountData(venueIds.venueConfigPda().toBase58());
    return data ? venueParams(decodeVenueAccount('VenueConfig', data)) : null;
  });

/** A wallet's Vote on a market, or null when it has not voted (or claimed, which closes the account). */
export const readVoteAccount = (marketPda: string, voter: string) =>
  cachedView(`venue-acct:vote:${marketPda}:${voter}`, 4000, async () => {
    const data = await accountData(venueIds.votePda(marketPda, voter).toBase58());
    return data ? voteOf(decodeVenueAccount('Vote', data)) : null;
  });

/** The resolution committee (`["committee"]`), or null before the admin sets one. */
export const readCommitteeAccount = () =>
  cachedView('venue-acct:committee', 30_000, async () => {
    const data = await accountData(venueIds.committeePda().toBase58());
    return data ? committeeOf(decodeVenueAccount('Committee', data)) : null;
  });

/** A committee member's vote on a market (outcome), or null. */
export const readCommitteeVoteAccount = (marketPda: string, member: string) =>
  cachedView(`venue-acct:cvote:${marketPda}:${member}`, 4000, async () => {
    const data = await accountData(venueIds.committeeVotePda(marketPda, member).toBase58());
    return data ? num(decodeVenueAccount('CommitteeVote', data).outcome) : null;
  });
