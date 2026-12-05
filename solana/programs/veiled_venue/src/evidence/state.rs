//! Evidence accounts (design §4.2): `EvidencePot` (`["evidence_pot", market_id u64 LE]`, admin-paid) and
//! `EvidenceItem` (`["evidence_item", item_id u64 LE]`, relayer-paid). Field order is the design's: the services and
//! the app decode these bytes against the same list, so a new field only ever goes at the end.
use anchor_lang::prelude::*;

/// One pot per venue market: its terms, the judge's running forecast, and what the judged items moved per outcome.
/// `balance` is USDC the vault holds for this pot (the subsidy, plus every stake, less every payout, the funder's
/// refund and a sweep to Treasury): the venue's solvency rule counts it with the markets' books.
#[account]
#[derive(InitSpace)]
pub struct EvidencePot {
    /// The venue market (also at byte offset 8, like `Market.id`).
    pub market_id: u64,
    pub bump: u8,
    /// The market's outcome count (2-4): the forecasts' length.
    pub n: u8,
    /// The only key that may post forecasts (`refresh_forecast`, `judge_evidence`).
    pub judge: Pubkey,
    /// Who put the subsidy in, and gets back what the items did not earn (`close_evidence_pot`).
    pub funder: Pubkey,
    /// What one item puts at risk (micro-USDC): every commit is exactly this.
    pub stake: u64,
    /// B: the most the pot pays out beyond the stakes.
    pub subsidy: u64,
    pub balance: u64,
    /// Commits are taken while `now < cutoff` (≤ the market's close time).
    pub cutoff: i64,
    /// Items committed; the next commit gets this index.
    pub items: u32,
    /// Items judged; the judge's next index (strictly in commit order).
    pub judged: u32,
    /// The judge's current forecast, bps over the first `n` slots.
    pub forecast: [u16; 4],
    /// Per outcome o (slot o−1): Σ max(Δ_i(o), 0) and Σ max(−Δ_i(o), 0) over the judged items, scaled 1e8.
    pub pos: [u64; 4],
    pub neg: [u64; 4],
    /// Items claimed. `sweep_evidence_pot` sets it to `items` (the unclaimed ones forfeit): an unclaimed item with
    /// `claimed == items` is how a claim knows the pot was swept.
    pub claimed: u32,
    /// The funder took back the unearned subsidy; claims keep working.
    pub closed: bool,
}

/// One committed item: its content hash (the content itself is off chain until the cutoff), the judge's verdict and
/// what it moved. The kind-7 note `(7, item_id, 0, stake)` stands for it in the pool.
#[account]
#[derive(InitSpace)]
pub struct EvidenceItem {
    /// At byte offset 8 (where `Market.id` sits), so `veiled`'s `market_id_of` reads the note asset unchanged: the
    /// low 63 bits of `sha256("veiled-evidence" ‖ market_id LE ‖ nf1)` (big-endian bytes 24..32).
    pub item_id: u64,
    pub market_id: u64,
    /// Commit order within the pot.
    pub index: u32,
    /// sha256 of the canonical content JSON (`recipient` of the commit, bound by the proof).
    pub content_hash: [u8; 32],
    pub committed_slot: u64,
    pub committed_at: i64,
    pub stake: u64,
    /// 0 until judged, then a `VERDICT_*`.
    pub verdict: u8,
    pub judged: bool,
    /// Δ(o) = Q(p_after, o) − Q(p_refresh, o) per outcome (slot o−1), scaled 1e8; zero unless the verdict is NEW.
    pub delta: [i64; 4],
    pub p_refresh: [u16; 4],
    pub p_after: [u16; 4],
    /// sha256 of the judge's published reasoning for this item.
    pub receipt_hash: [u8; 32],
    pub claimed: bool,
    /// The PDA bump (not in the design's list; appended at the end so every listed field keeps its offset).
    pub bump: u8,
    /// What the item took as an advance before its market was final (design §3.5); its final claim pays the rest. An
    /// item committed before this field existed is `EVIDENCE_ITEM_LEGACY_LEN` bytes long and reads it as 0.
    pub prepaid: u64,
}

/// The length of an item committed before `prepaid` existed (devnet, until the advance shipped). `load_item` reads its
/// `prepaid` as 0; it grows to the full length the first time it takes an advance.
pub const EVIDENCE_ITEM_LEGACY_LEN: usize = 168;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_and_the_item_id_offset() {
        assert_eq!(8 + EvidencePot::INIT_SPACE, 199);
        assert_eq!(8 + EvidenceItem::INIT_SPACE, 176);
        assert_eq!(EVIDENCE_ITEM_LEGACY_LEN + 8, 8 + EvidenceItem::INIT_SPACE, "prepaid is the one field past the legacy end");
        let it = EvidenceItem {
            item_id: 0x0102_0304_0506_0708,
            market_id: 9,
            index: 0,
            content_hash: [0; 32],
            committed_slot: 0,
            committed_at: 0,
            stake: 0,
            verdict: 0,
            judged: false,
            delta: [0; 4],
            p_refresh: [0; 4],
            p_after: [0; 4],
            receipt_hash: [0; 32],
            claimed: false,
            bump: 0,
            prepaid: 0,
        };
        let mut data = vec![];
        it.try_serialize(&mut data).unwrap();
        assert_eq!(data.len(), 176);
        assert_eq!(u64::from_le_bytes(data[8..16].try_into().unwrap()), 0x0102_0304_0506_0708);
        assert_eq!(u64::from_le_bytes(data[16..24].try_into().unwrap()), 9);
    }
}
