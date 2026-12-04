//! Evidence scoring and payout as pure functions (design §3.2–§3.3), integer for integer the SDK twin
//! `packages/sdk/src/venue/evidence.ts`. Forecasts are `[u16; 4]` in basis points (the first `n` sum to 10,000, the
//! rest are 0); scores and deltas are `i64` scaled by `SCORE_ONE` (1e8).
use anchor_lang::prelude::*;

use crate::constants::{BPS, EVIDENCE_ADVANCE_BPS, EVIDENCE_ITEM_DOMAIN, FORECAST_TOTAL, SCORE_ONE};
use crate::errors::VenueError;

/// A forecast over `n` outcomes (2–4): the first `n` slots sum to 10,000 bps and every slot past `n` is 0.
pub fn validate_forecast(p: &[u16; 4], n: u8) -> Result<()> {
    let n = n as usize;
    require!((2..=4).contains(&n), VenueError::EvidenceBadForecast);
    let sum: u32 = p[..n].iter().map(|&v| v as u32).sum();
    require!(sum == FORECAST_TOTAL as u32 && p[n..].iter().all(|&v| v == 0), VenueError::EvidenceBadForecast);
    Ok(())
}

/// The quadratic (Brier) score rescaled to [0, 1] of forecast `p` when outcome `o` (1-based) wins, times 1e8:
/// `(1e8 + 2e4·p_o − Σ p_k²) / 2`, exact for a valid forecast (Σ p_k² has the parity of Σ p_k = 10,000). An `o`
/// outside `1..=n` reads `p_o` as 0.
pub fn score(p: &[u16; 4], n: u8, o: u8) -> i64 {
    let n = (n as usize).min(4);
    let squares: i64 = p[..n].iter().map(|&v| (v as i64) * (v as i64)).sum();
    let po = match (o as usize).checked_sub(1) {
        Some(k) if k < n => p[k] as i64,
        _ => 0,
    };
    (SCORE_ONE + 2 * FORECAST_TOTAL as i64 * po - squares) / 2
}

/// An item's credit for each possible winner (slot o−1): `Q(after, o) − Q(before, o)`, in [−1e8, 1e8]; 0 past `n`.
pub fn deltas(before: &[u16; 4], after: &[u16; 4], n: u8) -> [i64; 4] {
    let mut d = [0i64; 4];
    for (k, slot) in d.iter_mut().enumerate().take((n as usize).min(4)) {
        let o = k as u8 + 1;
        *slot = score(after, n, o) - score(before, n, o);
    }
    d
}

/// What an item of stake `S` with credit `Δ` (for the winner) is paid: `S·(1 + Δ)` when `Δ ≤ 0` (the loss floored,
/// so in the sender's favour by under a micro-USDC), `S·(1 + r·Δ)` when `Δ > 0` with `r = min(1, B / (S·P_w))`
/// (`r = 1` when `P_w = 0`), floored. That is the plan's `S·Δ·min(S·P_w, B·1e8) / (S·P_w·1e8)` with the common
/// factor cancelled, so no product leaves u128: `S·Δ / 1e8` while the subsidy covers every gain, else `Δ·B / P_w`.
/// Gains come from the subsidy only: `neg` (the forfeits) is kept in the signature for the record and never read.
pub fn payout(stake: u64, delta: i64, subsidy: u64, pos: u64, _neg: u64) -> u64 {
    let one = SCORE_ONE as u128;
    let d = delta.unsigned_abs() as u128;
    if delta <= 0 {
        let loss = (stake as u128 * d / one).min(stake as u128) as u64;
        return stake - loss;
    }
    let gain = if (stake as u128) * (pos as u128) <= (subsidy as u128) * one {
        stake as u128 * d / one
    } else {
        d * subsidy as u128 / pos as u128
    };
    stake.saturating_add(u64::try_from(gain).unwrap_or(u64::MAX))
}

/// The advance an item of stake `S` and credits `delta` may take before its market is final (design §3.5):
/// `EVIDENCE_ADVANCE_BPS` of the stake, capped by what the item is paid in its worst outcome. That is its largest
/// loss (`payout` floors it as at the claim, and no later item moves it), or the whole stake when no outcome loses
/// (a gain or a cancelled market never pays less). So whatever wins, `payout − advance ≥ 0`; and the advance is part of
/// the payout, not on top of it, so two opposite items still net at most zero.
pub fn advance(stake: u64, delta: &[i64; 4]) -> u64 {
    let worst = delta.iter().map(|&d| payout(stake, d.min(0), 0, 0, 0)).min().unwrap_or(stake);
    let share = (stake as u128 * EVIDENCE_ADVANCE_BPS as u128 / BPS as u128) as u64;
    share.min(worst)
}

/// The gains the items can still claim once the winner is known: `ceil(r·S·P_w / 1e8) = ceil(min(S·P_w, B·1e8) / 1e8)`.
/// Each item's gain is floored, so their sum never exceeds this; it never exceeds the subsidy.
pub fn gains_owed(stake: u64, subsidy: u64, pos: u64) -> u64 {
    let one = SCORE_ONE as u128;
    let covered = ((stake as u128) * (pos as u128)).min((subsidy as u128) * one);
    covered.div_ceil(one) as u64
}

/// The item id: the low 63 bits of the big-endian bytes 24..32 of `sha256("veiled-evidence" ‖ market_id LE ‖ nf1)`
/// (the market-id rule). `nf1` is the commit's first nullifier, which `veiled` records as spent, so no two commits
/// share an id.
pub fn item_id(market_id: u64, nf1: &[u8; 32]) -> u64 {
    let h = solana_sha256_hasher::hashv(&[EVIDENCE_ITEM_DOMAIN, &market_id.to_le_bytes(), nf1]).to_bytes();
    crate::constants::derive_market_id(&h)
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: u64 = 5_000_000;

    #[test]
    fn score_is_the_rescaled_brier_score() {
        assert_eq!(score(&[7_000, 3_000, 0, 0], 2, 1), 91_000_000);
        assert_eq!(score(&[7_000, 3_000, 0, 0], 2, 2), 51_000_000);
        assert_eq!(score(&[5_000, 3_000, 2_000, 0], 3, 1), 81_000_000);
        assert_eq!(score(&[5_000, 3_000, 2_000, 0], 3, 3), 51_000_000);
        // A certain forecast scores 1 when right and 0 when wrong.
        assert_eq!(score(&[10_000, 0, 0, 0], 2, 1), SCORE_ONE);
        assert_eq!(score(&[10_000, 0, 0, 0], 2, 2), 0);
    }

    #[test]
    fn deltas_of_a_move_and_of_its_reverse_cancel() {
        let even = [5_000, 5_000, 0, 0];
        let moved = [7_000, 3_000, 0, 0];
        assert_eq!(deltas(&even, &moved, 2), [16_000_000, -24_000_000, 0, 0]);
        let back = deltas(&moved, &even, 2);
        let sum: Vec<i64> = deltas(&even, &moved, 2).iter().zip(back.iter()).map(|(a, b)| a + b).collect();
        assert_eq!(sum, vec![0, 0, 0, 0]);
        // No move, no credit; the slots past n stay zero.
        assert_eq!(deltas(&moved, &moved, 2), [0; 4]);
        assert_eq!(deltas(&[5_000, 3_000, 2_000, 0], &[2_000, 3_000, 5_000, 0], 3)[3], 0);
    }

    #[test]
    fn payout_gains_come_from_the_subsidy_only() {
        assert_eq!(payout(S, 16_000_000, 50_000_000, 16_000_000, 0), 5_800_000);
        assert_eq!(payout(S, -24_000_000, 50_000_000, 16_000_000, 0), 3_800_000);
        // r = B / (S·P_w) = 1e6 / (5e6 · 0.5) = 0.4.
        assert_eq!(payout(S, 50_000_000, 1_000_000, 50_000_000, 0), 6_000_000);
        // Forfeits never fund gains: `neg` does not move the payout.
        assert_eq!(payout(S, 50_000_000, 1_000_000, 50_000_000, 900_000_000), 6_000_000);
        // A move all the way to the wrong outcome loses the whole stake; no move refunds it.
        assert_eq!(payout(S, -100_000_000, 50_000_000, 16_000_000, 0), 0);
        assert_eq!(payout(S, 0, 50_000_000, 16_000_000, 0), S);
        assert_eq!(payout(7_777, 0, 0, 0, 0), 7_777);
        // r = 1 when P_w = 0.
        assert_eq!(payout(S, 10_000_000, 50_000_000, 0, 0), 5_500_000);
    }

    #[test]
    fn advance_is_a_tenth_of_the_stake_capped_by_the_worst_outcome() {
        // The live Slovenia item: 7 % → 35 % for Yes. Worst case No: 5 − 0.588 = 4.412, so the full tenth, 0.5.
        let slovenia = deltas(&[700, 9_300, 0, 0], &[3_500, 6_500, 0, 0], 2);
        assert_eq!(advance(S, &slovenia), 500_000);
        // A move that risks more than 90 % of the stake, certain Yes → 5 % Yes: Δ(Yes) = −0.9025, so Yes would pay
        // 5 − 4.5125 = 0.4875, below the tenth: that is the advance.
        let bold = deltas(&[10_000, 0, 0, 0], &[500, 9_500, 0, 0], 2);
        assert_eq!(bold[0], -90_250_000);
        assert_eq!(advance(S, &bold), 487_500);
        let all_in = deltas(&[10_000, 0, 0, 0], &[0, 10_000, 0, 0], 2);
        assert_eq!(advance(S, &all_in), 0, "an item that may lose its whole stake takes no advance");
        let near = deltas(&[10_000, 0, 0, 0], &[100, 9_900, 0, 0], 2);
        assert_eq!(advance(S, &near), payout(S, near[0], 0, 0, 0));
        assert!(advance(S, &near) < 500_000 && advance(S, &near) > 0);
        // No loss in any outcome (no move, or slots past n): the tenth of the stake.
        assert_eq!(advance(S, &[0; 4]), 500_000);
        assert_eq!(advance(7, &[0; 4]), 0, "a tenth of 7 micro-USDC rounds down to nothing");
        // Whatever wins, the payout covers the advance, gains scaled down to a thin subsidy included.
        for (before, after) in [([5_000u16, 5_000, 0, 0], [9_000u16, 1_000, 0, 0]), ([2_000, 3_000, 5_000, 0], [100, 9_800, 100, 0])] {
            let n = if before[2] == 0 { 2 } else { 3 };
            let d = deltas(&before, &after, n);
            let a = advance(S, &d);
            for k in 0..n as usize {
                for (subsidy, pos) in [(50_000_000u64, d[k].max(0) as u64), (1, 100_000_000)] {
                    assert!(payout(S, d[k], subsidy, pos, 0) >= a, "outcome {} pays less than the advance", k + 1);
                }
            }
            assert!(S >= a, "a cancelled market refunds the stake, which covers the advance");
        }
    }

    #[test]
    fn gains_owed_bounds_every_claimable_gain() {
        assert_eq!(gains_owed(S, 1_000_000, 50_000_000), 1_000_000);
        assert_eq!(gains_owed(S, 50_000_000, 50_000_000), 2_500_000);
        assert_eq!(gains_owed(S, 50_000_000, 0), 0);
        // Rounded up: one micro-USDC more than the floor when S·P_w is not a multiple of 1e8.
        assert_eq!(gains_owed(3, 50_000_000, 1), 1);
        // The items' gains, each floored, never exceed it.
        let ds = [33_333_333i64, 33_333_334, 1, 7];
        let pos: u64 = ds.iter().map(|&d| d as u64).sum();
        for subsidy in [1u64, 999, 1_000_000, 50_000_000] {
            let paid: u64 = ds.iter().map(|&d| payout(S, d, subsidy, pos, 0) - S).sum();
            assert!(paid <= gains_owed(S, subsidy, pos), "subsidy {subsidy}: {paid} > {}", gains_owed(S, subsidy, pos));
            assert!(gains_owed(S, subsidy, pos) <= subsidy);
        }
    }

    #[test]
    fn payout_does_not_overflow_at_the_extremes() {
        // S·P_w > B·1e8, so the gain is Δ·B / P_w = 1e8 · MAX / MAX.
        let big = u64::MAX / 2;
        assert_eq!(payout(big, SCORE_ONE, u64::MAX, u64::MAX, 0), big + 100_000_000);
        assert_eq!(payout(u64::MAX, -SCORE_ONE, 0, 0, 0), 0);
        assert!(gains_owed(u64::MAX, u64::MAX, u64::MAX) <= u64::MAX);
    }

    #[test]
    fn item_id_is_the_sdk_preimage() {
        let nf1: [u8; 32] = core::array::from_fn(|i| i as u8);
        assert_eq!(item_id(6_900_538_206_191_021_275, &nf1), 4_698_460_035_404_779_765);
        let mut pre = EVIDENCE_ITEM_DOMAIN.to_vec();
        pre.extend_from_slice(&7u64.to_le_bytes());
        pre.extend_from_slice(&[9u8; 32]);
        let h = solana_sha256_hasher::hash(&pre).to_bytes();
        assert_eq!(item_id(7, &[9u8; 32]), u64::from_be_bytes(h[24..32].try_into().unwrap()) & ((1 << 63) - 1));
    }

    #[test]
    fn validate_forecast_refuses_a_bad_sum_and_a_slot_past_n() {
        assert!(validate_forecast(&[5_000, 5_000, 0, 0], 2).is_ok());
        assert!(validate_forecast(&[10_000, 0, 0, 0], 2).is_ok());
        assert!(validate_forecast(&[2_500, 2_500, 2_500, 2_500], 4).is_ok());
        assert!(validate_forecast(&[5_000, 4_999, 0, 0], 2).is_err());
        assert!(validate_forecast(&[5_000, 5_001, 0, 0], 2).is_err());
        assert!(validate_forecast(&[5_000, 4_999, 1, 0], 2).is_err());
        assert!(validate_forecast(&[5_000, 5_000, 0, 0], 1).is_err());
        assert!(validate_forecast(&[5_000, 5_000, 0, 0], 5).is_err());
        assert_eq!(FORECAST_TOTAL, 10_000);
    }
}
