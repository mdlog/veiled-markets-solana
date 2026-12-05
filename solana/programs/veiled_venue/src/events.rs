//! Events (I-5). Every one is a log event (`emit!`), so an indexer reads them from `Program data:` lines; the
//! private actions' events carry no note value that is not already public in the instruction (shares, USDC and LP
//! amounts are the pool's public numbers, never a note's owner).
use anchor_lang::prelude::*;

/// A market was created (by private MKT_CREATE or by the public fallback).
#[event]
pub struct MarketCreated {
    pub market: Pubkey,
    pub market_id: u64,
    pub n: u8,
    pub metadata_hash: [u8; 32],
    pub close_ts: i64,
    pub resolution_deadline: i64,
    /// Initial liquidity, in micro-USDC: what the creator put in less the creation fee.
    pub liquidity: u64,
    /// LP units minted to the creator.
    pub lp: u64,
    /// The creation fee booked into the market's protocol fee pot (economics stage; appended, so a decoder of the
    /// older prefix still reads it). 0 while `VenueConfig.creation_fee` is 0.
    pub creation_fee: u64,
}

/// One trade (buy or sell) moved the reserves.
#[event]
pub struct MarketTraded {
    pub market: Pubkey,
    pub outcome: u8,
    /// 1 = buy, 2 = sell.
    pub direction: u8,
    /// USDC that entered the market (buy) or left it (sell).
    pub usdc: u64,
    /// Shares minted (buy) or burned (sell).
    pub shares: u64,
    pub reserves: [u64; 4],
    /// The protocol, creator (LP pot) and LP fees of this trade.
    pub fee_protocol: u64,
    pub fee_creator: u64,
    pub fee_lp: u64,
}

#[event]
pub struct LiquidityChanged {
    pub market: Pubkey,
    /// Added (LP_ADD, CREATE) or removed (LP_WITHDRAW).
    pub added: bool,
    pub usdc: u64,
    pub lp: u64,
    pub total_lp: u64,
    pub reserves: [u64; 4],
}

/// A market got its winner. The fields after `by` were added by the resolution stage (appended, so a decoder of
/// the Stage 1 prefix still reads it).
#[event]
pub struct Resolved {
    pub market: Pubkey,
    pub winner: u8,
    /// `BY_*`: 1 = admin, 2 = votes (undisputed), 3 = committee, 4 = dispute (the committee sided with the
    /// disputer's proposed outcome).
    pub by: u8,
    /// The signer of the instruction that wrote the resolution (for a private action, the caller authority).
    pub actor: Pubkey,
    /// When the market became resolved (the winner-claim priority window runs from it).
    pub resolved_at: i64,
    /// Losing bonds (votes and a wrong dispute) the winning side shares pro rata, or that go to the fee pot when
    /// nobody bonded the winner (K-2).
    pub slashed: u64,
    /// Part of `slashed` that went to the protocol fee pot because nobody bonded the winning outcome.
    pub slashed_to_fees: u64,
    /// The resolver's reward set aside from the protocol fees; paid with the resolver's bond claim.
    pub resolver_reward: u64,
}

/// A market was cancelled: refunds by collateral open (T-1) and every bond is returned in full.
#[event]
pub struct Cancelled {
    pub market: Pubkey,
    /// The signer of the instruction that wrote the cancel.
    pub actor: Pubkey,
    /// `CANCEL_*`: 1 = admin, 2 = resolution deadline without a counted vote, 3 = the committee did not act.
    pub reason: u8,
}

/// A configuration field changed (or a pending change was proposed, applied or cancelled).
#[event]
pub struct ConfigChanged {
    pub field: String,
}

/// The admin set `VenueConfig.creation_fee` (micro-USDC, at most `MAX_CREATION_FEE`; immediate, no timelock).
#[event]
pub struct CreationFeeSet {
    pub fee: u64,
}

/// Trading ended before the close time (`close_trading`, or `close_market` by the admin or trading closer).
#[event]
pub struct TradingClosed {
    pub market: Pubkey,
    pub by: Pubkey,
    pub previous_close_ts: i64,
    pub close_ts: i64,
    /// A link to the reasoning (≤ 300 bytes; empty when none).
    pub evidence: String,
}

/// The admin opened (or withdrew) a market to early close by the trading closer.
#[event]
pub struct EarlyCloseSet {
    pub market: Pubkey,
    pub allowed: bool,
}

/// A bonded vote (N-19).
#[event]
pub struct Voted {
    pub market: Pubkey,
    pub voter: Pubkey,
    pub outcome: u8,
    /// Micro-USDC moved from the voter into the vault.
    pub bond: u64,
    /// The first bond on this outcome. Informational since the economics stage: every winning bond shares the
    /// resolver reward pro rata (`advance::voter_reward`).
    pub first: bool,
    pub evidence: String,
    pub voting_deadline: i64,
    pub dispute_deadline: i64,
    pub total_voters: u8,
    pub total_bonded: u64,
}

/// The vote was counted (`outcome` 0: a tie, which goes to the committee).
#[event]
pub struct VotesCounted {
    pub market: Pubkey,
    pub outcome: u8,
    pub total_voters: u8,
    pub total_bonded: u64,
    pub dispute_deadline: i64,
}

/// The voted outcome was disputed (N-20).
#[event]
pub struct Disputed {
    pub market: Pubkey,
    pub disputer: Pubkey,
    pub original_outcome: u8,
    pub proposed_outcome: u8,
    /// Micro-USDC moved from the disputer into the vault: `dispute_bond_multiplier × total_bonded`.
    pub bond: u64,
    pub disputed_at: i64,
}

/// The market went to the committee (manually, by the dispute timeout, or by a tied vote).
#[event]
pub struct Escalated {
    pub market: Pubkey,
    pub actor: Pubkey,
    /// `ESCALATE_*`: 1 = `initiate_escalation`, 2 = dispute timeout (T-2), 3 = tied vote (R-5).
    pub reason: u8,
    pub escalated_at: i64,
    /// The committee must decide by then, or the market is cancelled.
    pub committee_deadline: i64,
}

/// A committee member's vote (N-21).
#[event]
pub struct CommitteeVoted {
    pub market: Pubkey,
    pub member: Pubkey,
    pub outcome: u8,
}

/// The committee reached its quorum on one outcome; `advance` applies it (the next touch writes `Resolved`).
#[event]
pub struct CommitteeDecided {
    pub market: Pubkey,
    pub outcome: u8,
    /// Votes counted (members still on the committee).
    pub votes: u8,
    pub decided_at: i64,
}

/// The committee was replaced.
#[event]
pub struct CommitteeSet {
    pub members: Vec<Pubkey>,
    pub quorum: u8,
}

/// A bond was claimed (N-23): returned in full on a cancel, with its pro-rata share of the losing bonds and of the
/// resolver reward on a win (`advance::voter_reward`); 0 for a losing vote (its Vote account is closed for the rent).
#[event]
pub struct BondClaimed {
    pub market: Pubkey,
    pub claimant: Pubkey,
    /// `CLAIM_VOTE` or `CLAIM_DISPUTE`.
    pub kind: u8,
    pub outcome: u8,
    pub bond: u64,
    /// Share of the losing bonds (K-2).
    pub slash_share: u64,
    /// Pro-rata share (by stake) of the resolver reward set aside at resolution.
    pub reward: u64,
    /// USDC sent: bond + slash share + reward (0 when the bond was slashed).
    pub paid: u64,
}

// ------------------------------------------------------------------ evidence pots (src/evidence, design §4.2)

/// The admin opened a market's evidence pot and moved the subsidy into the vault.
#[event]
pub struct EvidencePotOpened {
    pub pot: Pubkey,
    pub market_id: u64,
    pub n: u8,
    pub judge: Pubkey,
    pub funder: Pubkey,
    pub stake: u64,
    pub subsidy: u64,
    pub cutoff: i64,
    /// p0, bps.
    pub forecast: [u16; 4],
}

/// The judge moved the forecast on public information only (the "house" move, paid to nobody).
#[event]
pub struct ForecastRefreshed {
    pub pot: Pubkey,
    pub market_id: u64,
    pub forecast: [u16; 4],
    pub receipt_hash: [u8; 32],
    /// Items judged so far (the refresh sits between item `judged − 1` and item `judged`).
    pub judged: u32,
}

/// EVIDENCE_COMMIT created an item (its content is off chain until the cutoff; the hash binds it).
#[event]
pub struct EvidenceCommitted {
    pub pot: Pubkey,
    pub item: Pubkey,
    pub item_id: u64,
    pub market_id: u64,
    pub index: u32,
    pub content_hash: [u8; 32],
    pub stake: u64,
    pub committed_at: i64,
    pub committed_slot: u64,
    /// The pot's balance after the stake.
    pub balance: u64,
}

/// The judge judged item `index`: its verdict, the forecasts around it and what it moved per outcome.
#[event]
pub struct EvidenceJudged {
    pub pot: Pubkey,
    pub item: Pubkey,
    pub item_id: u64,
    pub index: u32,
    pub verdict: u8,
    pub p_refresh: [u16; 4],
    pub p_after: [u16; 4],
    /// Δ(o) per outcome (slot o−1), scaled 1e8.
    pub delta: [i64; 4],
    pub receipt_hash: [u8; 32],
    /// The pot's running sums after this item.
    pub pos: [u64; 4],
    pub neg: [u64; 4],
}

/// EVIDENCE_CLAIM paid an item (its stake back on a cancelled market or an unjudged item).
#[event]
pub struct EvidenceClaimed {
    pub pot: Pubkey,
    pub item: Pubkey,
    pub item_id: u64,
    pub market_id: u64,
    /// The market's winner; 0 when it was cancelled.
    pub winner: u8,
    pub judged: bool,
    /// Δ for the winner (0 when cancelled or unjudged).
    pub delta: i64,
    pub paid: u64,
    /// The pot's balance after the payout.
    pub balance: u64,
}

/// An item judged NEW took its advance before the market was final (design §3.5): `amount` now, the rest of its payout
/// at the final claim.
#[event]
pub struct EvidenceAdvanced {
    pub pot: Pubkey,
    pub item: Pubkey,
    pub item_id: u64,
    pub market_id: u64,
    pub amount: u64,
    /// The pot's balance after the advance.
    pub balance: u64,
}

/// The funder took back the subsidy the items did not earn: `subsidy − gains_owed`.
#[event]
pub struct EvidencePotClosed {
    pub pot: Pubkey,
    pub market_id: u64,
    /// The market's winner; 0 when it was cancelled (every stake refunds, the whole subsidy returns).
    pub winner: u8,
    pub gains_owed: u64,
    pub refunded: u64,
    pub funder: Pubkey,
    /// What stays for the claims (the forfeited parts and the dust stay too, until `sweep_evidence_pot`).
    pub balance: u64,
}

/// `sweep_evidence_pot` moved what a closed pot still held (forfeits, rounding dust and the unclaimed items' share)
/// to `veiled`'s Treasury USDC. The pot's unclaimed items can no longer claim.
#[event]
pub struct EvidencePotSwept {
    pub pot: Pubkey,
    pub market_id: u64,
    pub amount: u64,
    /// Items that had not claimed when the pot was swept (0 when every item had).
    pub unclaimed_items: u32,
}
