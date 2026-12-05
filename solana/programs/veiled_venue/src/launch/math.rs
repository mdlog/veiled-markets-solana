//! Graduation and the exit split as pure functions (design §2.3–§2.4), integer for integer the SDK twin
//! `packages/sdk/src/venue/launch.ts`. Everything runs in u128 and floors, so every rounding is against the pledger
//! and the last exit of a side never fails.
use anchor_lang::prelude::*;

use super::constants::*;
use crate::constants::BPS;
use crate::errors::VenueError;

/// The market a launch opens (design §2.3). Index 0 is Yes (outcome 1), 1 is No; the 4-slot arrays are the Market's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Graduation {
    /// Y, N: the pledges.
    pub gross: [u64; 2],
    /// 5 % of each side, floored (`veiled_fpmm::fee`, the rounding of every venue fee).
    pub fee: [u64; 2],
    /// Y′ = Y − fee_Y, N′ = N − fee_N.
    pub net: [u64; 2],
    /// fee_Y + fee_N, into the market's protocol fees.
    pub launch_fee: u64,
    /// A′ = Y′ + N′: the market's credits, LP units and founder LP units.
    pub liquidity: u64,
    /// `[N′, Y′, 0, 0]`: the opening Yes price is Y′ / A′.
    pub reserves: [u64; 4],
    /// `[Y′, N′, 0, 0]`: the pledgers' shares, held inside their launch notes.
    pub shares: [u64; 4],
    /// `[Y′²/A′, N′²/A′, 0, 0]`: what those shares are worth at the opening price (the refund ledger, T-1).
    pub collateral: [u64; 4],
    /// Σ collateral (`trader_collateral` and `refunds_owed`).
    pub refunds_owed: u64,
    /// `[A′/2, A′ − A′/2]`: each side owns half the pool.
    pub lp_half: [u64; 2],
    /// `lp_half[s] · LP_RATE_ONE / S` with S the side's gross pledges: ≤ 9.5e8 since each side is ≥ 5 %.
    pub lp_rate: [u32; 2],
}

fn narrow(v: u128) -> Result<u64> {
    u64::try_from(v).map_err(|_| error!(VenueError::Overflow))
}

/// The smallest threshold `propose_launch` accepts: 100 USDC, and enough that its 5 % covers the creation fee.
pub fn min_threshold(creation_fee: u64) -> u64 {
    let covering = (creation_fee as u128) * (BPS as u128) / (LAUNCH_FEE_BPS as u128);
    LAUNCH_MIN_THRESHOLD.max(u64::try_from(covering).unwrap_or(u64::MAX))
}

/// May these pledges graduate? The gross total reaches the threshold and each side holds at least 5 % of it.
pub fn check_eligible(pledged: [u64; 2], threshold: u64) -> Result<()> {
    let total = (pledged[0] as u128) + (pledged[1] as u128);
    require!(total >= threshold as u128 && total > 0, VenueError::LaunchBelowThreshold);
    for s in pledged {
        require!((s as u128) * (BPS as u128) >= (LAUNCH_MIN_SIDE_BPS as u128) * total, VenueError::LaunchSideTooSmall);
    }
    Ok(())
}

/// The market that pledges of `gross = [Y, N]` open (design §2.3). Both sides must be non-zero (the 5 % rule already
/// ensures it on chain; the rates divide by them).
pub fn graduation(gross: [u64; 2]) -> Result<Graduation> {
    require!(gross[0] > 0 && gross[1] > 0, VenueError::LaunchSideTooSmall);
    let mut fee = [0u64; 2];
    let mut net = [0u64; 2];
    for k in 0..2 {
        fee[k] = narrow(veiled_fpmm::fee(gross[k] as u128, LAUNCH_FEE_BPS as u128).map_err(crate::market_ops::fpmm_err)?)?;
        net[k] = gross[k] - fee[k];
    }
    let a = (net[0] as u128) + (net[1] as u128);
    require!(a > 0, VenueError::LaunchSideTooSmall);
    let liquidity = narrow(a)?;
    let launch_fee = narrow((fee[0] as u128) + (fee[1] as u128))?;
    let c = |s: u64| narrow((s as u128) * (s as u128) / a);
    let collateral = [c(net[0])?, c(net[1])?, 0, 0];
    let refunds_owed = narrow((collateral[0] as u128) + (collateral[1] as u128))?;
    let half = liquidity / 2;
    let lp_half = [half, liquidity - half];
    let mut lp_rate = [0u32; 2];
    for k in 0..2 {
        let r = (lp_half[k] as u128) * (LP_RATE_ONE as u128) / (gross[k] as u128);
        lp_rate[k] = u32::try_from(r).map_err(|_| error!(VenueError::Overflow))?;
    }
    Ok(Graduation {
        gross,
        fee,
        net,
        launch_fee,
        liquidity,
        reserves: [net[1], net[0], 0, 0],
        shares: [net[0], net[1], 0, 0],
        collateral,
        refunds_owed,
        lp_half,
        lp_rate,
    })
}

/// The shares `units` of a launch note hold: `floor(units · (BPS − LAUNCH_FEE_BPS) / BPS)`, the same for both sides.
pub fn pledge_shares(units: u64) -> u64 {
    ((units as u128) * ((BPS - LAUNCH_FEE_BPS) as u128) / (BPS as u128)) as u64
}

/// The founder LP units `units` of a side's launch note hold: `floor(units · rate / LP_RATE_ONE)`.
pub fn pledge_lp(units: u64, rate: u32) -> u64 {
    ((units as u128) * (rate as u128) / (LP_RATE_ONE as u128)) as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    const USDC: u64 = 1_000_000;

    #[test]
    fn the_worked_example() {
        // A pledges 40 Yes, B 25 No, C 10 Yes + 30 No: Y = 50, N = 55 (design §2.3).
        let g = graduation([50 * USDC, 55 * USDC]).unwrap();
        assert_eq!(g.fee, [2_500_000, 2_750_000]);
        assert_eq!(g.launch_fee, 5_250_000);
        assert_eq!(g.net, [47_500_000, 52_250_000]);
        assert_eq!(g.liquidity, 99_750_000);
        assert_eq!(g.reserves, [52_250_000, 47_500_000, 0, 0]);
        assert_eq!(g.lp_half, [49_875_000, 49_875_000]);
        // A's 40 Yes: 38 shares and 39.9 of the 99.75 LP units.
        assert_eq!(pledge_shares(40 * USDC), 38 * USDC);
        assert_eq!(pledge_lp(40 * USDC, g.lp_rate[0]), 39_900_000);
        assert_eq!(g.lp_rate, [99_750_000, 90_681_818]);
    }

    #[test]
    fn solvency_at_graduation_and_no_over_claim() {
        for gross in [[50 * USDC, 55 * USDC], [5 * USDC, 95 * USDC], [1, 19], [999_999_999, 1_000_000_001], [u64::MAX / 4, u64::MAX / 4]] {
            let g = graduation(gross).unwrap();
            for k in 0..2 {
                // Every outcome's shares plus its reserve are the market's credits.
                assert_eq!(g.reserves[k] as u128 + g.shares[k] as u128, g.liquidity as u128);
                // A whole side exiting at once claims no more than it holds.
                assert!(pledge_shares(gross[k]) <= g.shares[k]);
                assert!(pledge_lp(gross[k], g.lp_rate[k]) <= g.lp_half[k]);
                assert!(g.collateral[k] <= g.shares[k]);
            }
            assert_eq!(g.lp_half[0] + g.lp_half[1], g.liquidity);
            assert_eq!(g.liquidity + g.launch_fee, gross[0] + gross[1]);
        }
    }

    #[test]
    fn eligibility_and_threshold() {
        assert!(check_eligible([50 * USDC, 50 * USDC], 100 * USDC).is_ok());
        assert!(check_eligible([50 * USDC, 49 * USDC], 100 * USDC).is_err());
        // 5 % exactly is enough; below it is not.
        assert!(check_eligible([5 * USDC, 95 * USDC], 100 * USDC).is_ok());
        assert!(check_eligible([5 * USDC - 1, 95 * USDC + 1], 100 * USDC).is_err());
        assert_eq!(min_threshold(0), LAUNCH_MIN_THRESHOLD);
        assert_eq!(min_threshold(5 * USDC), LAUNCH_MIN_THRESHOLD);
        assert_eq!(min_threshold(10 * USDC), 200 * USDC);
        // The largest side share (95 %) still fits a u32 rate.
        assert!(graduation([5 * USDC, 95 * USDC]).unwrap().lp_rate[0] <= 950_000_000);
        assert!(graduation([0, 10]).is_err());
    }
}
