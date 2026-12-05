//! Parlay pricing, payout and settlement as pure functions, integer for integer the NEAR `parlay.rs` rules and the
//! SDK twin `packages/sdk/src/venue/parlay.ts` (same floors, same order of checks). `execute` runs these on the
//! leg markets' K-1 snapshot reserves; the tests replay the twin's vectors through both.
//!
//! Every product is computed in `u128` with checked arithmetic; every amount paid out is floored (the pool keeps the
//! rounding).
use super::constants::*;
use crate::errors::VenueError;
use crate::state::Market;

/// Why a quote or a buy is refused. The names are the SDK's `ParlayErrorCode`s; [`Refusal::error`] maps each to the
/// program's error.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    LegCount,
    DuplicateLeg,
    LegOdds,
    CombinedOdds,
    MaxPayout,
    PoolCapacity,
    LegLiquidity,
    MinStake,
    BadOutcome,
    Slippage,
    Overflow,
    /// A leg's odds after the house margin are not above 1× (the ticket could pay less than its stake).
    LegOddsTooLow,
    /// The open tickets on a leg market would pay more than the aggregate cap of its depth.
    LegExposure,
}

impl Refusal {
    /// The SDK twin's error code (`ParlayError.code`).
    pub fn code(self) -> &'static str {
        match self {
            Refusal::LegCount => "LegCount",
            Refusal::DuplicateLeg => "DuplicateLeg",
            Refusal::LegOdds => "LegOdds",
            Refusal::CombinedOdds => "CombinedOdds",
            Refusal::MaxPayout => "MaxPayout",
            Refusal::PoolCapacity => "PoolCapacity",
            Refusal::LegLiquidity => "LegLiquidity",
            Refusal::MinStake => "MinStake",
            Refusal::BadOutcome => "BadOutcome",
            Refusal::Slippage => "Slippage",
            Refusal::Overflow => "Overflow",
            Refusal::LegOddsTooLow => "LegOddsTooLow",
            Refusal::LegExposure => "LegExposure",
        }
    }

    /// The program error a refusal is reported as.
    pub fn error(self) -> VenueError {
        match self {
            Refusal::LegCount => VenueError::ParlayLegCount,
            Refusal::DuplicateLeg => VenueError::ParlayDuplicateLeg,
            Refusal::LegOdds => VenueError::ParlayLegOdds,
            Refusal::CombinedOdds => VenueError::ParlayCombinedOdds,
            Refusal::MaxPayout => VenueError::ParlayMaxPayout,
            Refusal::PoolCapacity => VenueError::ParlayPoolCapacity,
            Refusal::LegLiquidity => VenueError::ParlayLegLiquidity,
            Refusal::MinStake => VenueError::ParlayMinStake,
            Refusal::BadOutcome => VenueError::BadOutcome,
            Refusal::Slippage => VenueError::Slippage,
            Refusal::Overflow => VenueError::Overflow,
            Refusal::LegOddsTooLow => VenueError::ParlayLegOddsTooLow,
            Refusal::LegExposure => VenueError::ParlayLegExposure,
        }
    }
}

impl From<Refusal> for anchor_lang::error::Error {
    fn from(r: Refusal) -> Self {
        r.error().into()
    }
}

type R<T> = core::result::Result<T, Refusal>;

fn mul(a: u128, b: u128) -> R<u128> {
    a.checked_mul(b).ok_or(Refusal::Overflow)
}

fn add(a: u128, b: u128) -> R<u128> {
    a.checked_add(b).ok_or(Refusal::Overflow)
}

/// Leg odds from the pool (NEAR `leg_odds_bps`): `odds_i = Σ_k (1/r_k) / (1/r_i)` in basis points, with the
/// inverse reserves scaled by `WEIGHT_SCALE` and floored exactly where NEAR floors. `outcome` is 1-based.
pub fn leg_odds_bps(reserves: &[u64; 4], n: u8, outcome: u8) -> R<u128> {
    if !(2..=4).contains(&n) || outcome < 1 || outcome > n {
        return Err(Refusal::BadOutcome);
    }
    let mut total = 0u128;
    let mut wi = 0u128;
    for (k, &r) in reserves.iter().take(n as usize).enumerate() {
        let w = WEIGHT_SCALE / (r as u128).max(1);
        total = add(total, w)?;
        if k + 1 == outcome as usize {
            wi = w;
        }
    }
    Ok(mul(total, ODDS_PRECISION)? / wi.max(1))
}

/// Depth of a leg's pool (NEAR `leg_depth`): the outcome count times its smallest reserve.
pub fn leg_depth(reserves: &[u64; 4], n: u8) -> u128 {
    let n = (n as usize).min(4);
    reserves[..n].iter().min().map(|&r| r as u128 * n as u128).unwrap_or(0)
}

/// Combined odds (NEAR `combine_odds`, Aleo `calculate_combined_odds`): multiplied leg by leg, floored at each step.
pub fn combine_odds(odds: &[u128]) -> R<u128> {
    let (first, rest) = odds.split_first().ok_or(Refusal::LegCount)?;
    rest.iter().try_fold(*first, |acc, o| Ok(mul(acc, *o)? / ODDS_PRECISION))
}

/// `stake × combined / 10,000`, floored: the ticket's potential payout (and its note's amount).
pub fn payout_of(stake: u64, combined: u128) -> R<u64> {
    u64::try_from(mul(stake as u128, combined)? / ODDS_PRECISION).map_err(|_| Refusal::Overflow)
}

/// The fee on a won ticket, floored (NEAR `payout × fee_bps / 10,000`, the SDK's `parlayClaimAmount`).
pub fn win_fee(payout: u64, fee_bps: u16) -> u64 {
    // fee_bps ≤ 10,000, so the result is ≤ payout and fits.
    ((payout as u128) * (fee_bps as u128) / ODDS_PRECISION) as u64
}

/// One leg as the buy sees it: its market's id, the chosen outcome, the reserves it is priced on (the K-1 snapshot),
/// the outcome count, the cap (basis points of depth) that applies to it, and what the open tickets on its market
/// already pay (`Market.parlay_exposure`, the aggregate cap's running total).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LegInput {
    pub market_id: u64,
    pub outcome: u8,
    pub reserves: [u64; 4],
    pub n: u8,
    pub cap_bps: u16,
    pub exposure: u64,
}

/// A priced leg: its odds after the house margin, and `depth × cap_bps`, the most (× 10,000) one ticket may pay on it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PricedLeg {
    pub market_id: u64,
    pub outcome: u8,
    pub odds_bps: u128,
    pub depth: u128,
    pub cap_bps: u16,
    pub exposure: u64,
}

impl PricedLeg {
    /// `depth × cap_bps`: the payout bound of this leg, times 10,000.
    pub fn cap_value(&self) -> R<u128> {
        mul(self.depth, self.cap_bps as u128)
    }

    /// The aggregate cap of this leg's market: `depth × cap_bps / 10,000`, floored (`Σ payout ≤ cap` is
    /// `Σ payout × 10,000 ≤ depth × cap_bps`, the per-ticket rule's form).
    pub fn exposure_cap(&self, cap_bps: u16) -> R<u128> {
        Ok(mul(self.depth, cap_bps as u128)? / ODDS_PRECISION)
    }
}

/// The odds a leg is sold at: `odds × (10,000 − margin_bps) / 10,000`, floored (the pool keeps the rounding). A margin
/// of 0 is the fair odds `1 / price` exactly.
pub fn margin_odds(odds: u128, margin_bps: u16) -> R<u128> {
    Ok(mul(odds, ODDS_PRECISION.saturating_sub(margin_bps as u128))? / ODDS_PRECISION)
}

/// Prices one leg (the per-leg part of NEAR `price_legs`): the outcome must be in range and the fair odds above 1×
/// and at most 100×; then the house margin, after which the odds must still be above 1× (`LegOddsTooLow`), so a
/// near-certain leg never makes a ticket pay less than its stake.
pub fn price_leg(l: &LegInput, margin_bps: u16) -> R<PricedLeg> {
    let fair = leg_odds_bps(&l.reserves, l.n, l.outcome)?;
    if fair <= ODDS_PRECISION || fair > MAX_LEG_ODDS {
        return Err(Refusal::LegOdds);
    }
    let odds = margin_odds(fair, margin_bps)?;
    if odds <= ODDS_PRECISION {
        return Err(Refusal::LegOddsTooLow);
    }
    Ok(PricedLeg {
        market_id: l.market_id,
        outcome: l.outcome,
        odds_bps: odds,
        depth: leg_depth(&l.reserves, l.n),
        cap_bps: l.cap_bps,
        exposure: l.exposure,
    })
}

/// The SDK's `priceLegs` (NEAR `price_legs` minus the market-status checks, which `execute` makes on the accounts):
/// 2–4 legs, no market twice, each priced with the house margin.
pub fn price_legs(legs: &[LegInput], margin_bps: u16, out: &mut [PricedLeg; MAX_LEGS]) -> R<usize> {
    if legs.len() < MIN_LEGS || legs.len() > MAX_LEGS {
        return Err(Refusal::LegCount);
    }
    for (i, l) in legs.iter().enumerate() {
        if legs[..i].iter().any(|o| o.market_id == l.market_id) {
            return Err(Refusal::DuplicateLeg);
        }
        out[i] = price_leg(l, margin_bps)?;
    }
    Ok(legs.len())
}

/// The pool's limits a buy is checked against (`ParlayGlobals`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub min_stake: u64,
    pub max_payout: u64,
    pub fee_bps: u16,
    pub max_combined_odds_bps: u64,
    /// The house margin on each leg (`price_legs`).
    pub leg_margin_bps: u16,
    /// The aggregate cap per leg market, bps of its depth; 0 = none.
    pub leg_exposure_cap_bps: u16,
}

/// What a buy of `stake` on these legs gives (NEAR `ParlayQuote`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Quote {
    pub combined_odds_bps: u128,
    pub payout: u64,
    pub fee_if_won: u64,
    pub net_if_won: u64,
    /// Largest stake the pool, `max_payout`, the leg caps and the aggregate caps accept now (NEAR
    /// `quote_parlay.max_stake`, plus the aggregate room).
    pub max_stake: u128,
}

/// The smallest `depth_i × cap_i` over the legs. With one cap for every leg this is `cap × depth of the thinnest
/// leg`, NEAR's bound; with per-market caps it is the tightest leg's.
pub fn leg_bound(legs: &[PricedLeg]) -> R<u128> {
    let mut min = u128::MAX;
    for l in legs {
        min = min.min(l.cap_value()?);
    }
    Ok(min)
}

/// The most one more ticket on these legs may pay under the aggregate cap: the smallest `cap_i − exposure_i` over the
/// legs (0 where a market is at or over its cap). `None` when there is no aggregate cap (`cap_bps` 0).
pub fn exposure_room(legs: &[PricedLeg], cap_bps: u16) -> R<Option<u128>> {
    if cap_bps == 0 {
        return Ok(None);
    }
    let mut min = u128::MAX;
    for l in legs {
        min = min.min(l.exposure_cap(cap_bps)?.saturating_sub(l.exposure as u128));
    }
    Ok(Some(min))
}

/// NEAR `quote_parlay` (and the SDK's `quoteParlay`): combined odds (capped by `max_combined_odds_bps`), payout, the
/// fee and net on a win, and the largest stake accepted now.
pub fn quote(stake: u64, legs: &[PricedLeg], lim: &Limits, pool: u64, exposure: u64) -> R<Quote> {
    let mut odds = [0u128; MAX_LEGS];
    let n = legs.len().min(MAX_LEGS);
    for (o, l) in odds.iter_mut().zip(legs.iter()) {
        *o = l.odds_bps;
    }
    let combined = combine_odds(&odds[..n])?;
    if combined > lim.max_combined_odds_bps as u128 {
        return Err(Refusal::CombinedOdds);
    }
    let payout = payout_of(stake, combined)?;
    let fee = win_fee(payout, lim.fee_bps);
    // Largest s with (exposure + s·c) · 1.1 ≤ pool + s, i.e. s · (1.1c − 1) ≤ pool − 1.1 · exposure.
    let room = mul(pool as u128, ODDS_PRECISION)?.saturating_sub(mul(exposure as u128, SAFETY_BPS)?);
    let per_stake = (mul(combined, SAFETY_BPS)? / ODDS_PRECISION).saturating_sub(ODDS_PRECISION).max(1);
    let by_pool = room / per_stake;
    let by_cap = mul(lim.max_payout as u128, ODDS_PRECISION)? / combined.max(1);
    let by_leg = mul(leg_bound(legs)? / ODDS_PRECISION, ODDS_PRECISION)? / combined.max(1);
    // Largest s with s·c ≤ room × 10,000 (as `by_leg`), so the payout fits the aggregate room of every leg.
    let by_agg = match exposure_room(legs, lim.leg_exposure_cap_bps)? {
        Some(r) => mul(r, ODDS_PRECISION)? / combined.max(1),
        None => u128::MAX,
    };
    Ok(Quote {
        combined_odds_bps: combined,
        payout,
        fee_if_won: fee,
        net_if_won: payout - fee,
        max_stake: by_pool.min(by_cap).min(by_leg).min(by_agg),
    })
}

/// Every acceptance check of NEAR `act_parlay_buy` after the legs are priced, in NEAR's order (the SDK's
/// `checkParlayBuy`): combined odds, slippage (`payout ≥ min_payout`), `max_payout`, the pool at 110 % of its
/// exposure once the stake is in, and the payout within every leg's cap; then the aggregate cap: every leg market's
/// open tickets, this one included, pay at most `depth × leg_exposure_cap_bps / 10,000`. Returns the quote.
pub fn check_buy(stake: u64, legs: &[PricedLeg], lim: &Limits, pool: u64, exposure: u64, min_payout: u64) -> R<Quote> {
    if stake < lim.min_stake {
        return Err(Refusal::MinStake);
    }
    let q = quote(stake, legs, lim, pool, exposure)?;
    if q.payout < min_payout {
        return Err(Refusal::Slippage);
    }
    if q.payout > lim.max_payout {
        return Err(Refusal::MaxPayout);
    }
    let exposure_after = add(exposure as u128, q.payout as u128)?;
    let pool_after = add(pool as u128, stake as u128)?;
    if mul(pool_after, ODDS_PRECISION)? < mul(exposure_after, SAFETY_BPS)? {
        return Err(Refusal::PoolCapacity);
    }
    if mul(q.payout as u128, ODDS_PRECISION)? > leg_bound(legs)? {
        return Err(Refusal::LegLiquidity);
    }
    if let Some(room) = exposure_room(legs, lim.leg_exposure_cap_bps)? {
        if q.payout as u128 > room {
            return Err(Refusal::LegExposure);
        }
    }
    Ok(q)
}

/// The SDK's `checkParlayBuy` end to end, in its order: the stake, then the legs (`price_legs` with the margin), then
/// `check_buy`. Returns the priced legs and the quote. (`execute` runs the same steps on the accounts, with the market
/// checks NEAR's `price_legs` makes between them.)
pub fn check_parlay_buy(
    stake: u64,
    legs: &[LegInput],
    lim: &Limits,
    pool: u64,
    exposure: u64,
    min_payout: u64,
) -> R<([PricedLeg; MAX_LEGS], usize, Quote)> {
    if stake < lim.min_stake {
        return Err(Refusal::MinStake);
    }
    let mut priced = [PricedLeg::default(); MAX_LEGS];
    let n = price_legs(legs, lim.leg_margin_bps, &mut priced)?;
    let q = check_buy(stake, &priced[..n], lim, pool, exposure, min_payout)?;
    Ok((priced, n, q))
}

/// A leg's state as its market stands (NEAR `leg_state`). The market must have been advanced first.
pub fn leg_state(m: &Market, outcome: u8) -> u8 {
    if m.is_cancelled() {
        LEG_CANCELLED
    } else if m.is_resolved() {
        if m.winner == outcome {
            LEG_WON
        } else {
            LEG_LOST
        }
    } else {
        LEG_PENDING
    }
}

/// NEAR `settle_status`: lost if any leg lost (a resolved market never moves, so this is final at once); otherwise
/// active while a leg is pending; then cancelled if any leg was cancelled; else won.
pub fn settle_status(states: &[u8]) -> u8 {
    if states.contains(&LEG_LOST) {
        PARLAY_LOST
    } else if states.contains(&LEG_PENDING) {
        PARLAY_ACTIVE
    } else if states.contains(&LEG_CANCELLED) {
        PARLAY_CANCELLED
    } else {
        PARLAY_WON
    }
}

/// What a claim pays (NEAR `act_parlay_claim`, the SDK's `parlayClaimAmount`): `(paid, fee)`. Won: the payout less
/// the fee; cancelled: the stake back, no fee. Anything else pays nothing.
pub fn claim_amount(status: u8, payout: u64, stake: u64, fee_bps: u16) -> Option<(u64, u64)> {
    match status {
        PARLAY_WON => {
            let fee = win_fee(payout, fee_bps);
            Some((payout - fee, fee))
        }
        PARLAY_CANCELLED => Some((stake, 0)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leg(id: u64, outcome: u8, reserves: [u64; 4], n: u8) -> LegInput {
        LegInput { market_id: id, outcome, reserves, n, cap_bps: DEFAULT_LEG_CAP_BPS, exposure: 0 }
    }

    const LIM: Limits = Limits {
        min_stake: DEFAULT_MIN_STAKE,
        max_payout: DEFAULT_MAX_PAYOUT,
        fee_bps: DEFAULT_FEE_BPS,
        max_combined_odds_bps: MAX_COMBINED_ODDS_BPS,
        leg_margin_bps: 0,
        leg_exposure_cap_bps: 0,
    };

    #[test]
    fn leg_odds_are_the_inverse_of_the_fpmm_price() {
        // NEAR parlay.rs unit test, verbatim.
        assert_eq!(leg_odds_bps(&[10_000, 10_000, 0, 0], 2, 1), Ok(20_000));
        assert_eq!(leg_odds_bps(&[5_000, 5_000, 5_000, 5_000], 4, 3), Ok(40_000));
        assert_eq!(leg_odds_bps(&[9_090, 11_000, 0, 0], 2, 1), Ok(18_263));
        assert_eq!(leg_odds_bps(&[9_090, 11_000, 0, 0], 2, 2), Ok(22_101));
        assert_eq!(leg_odds_bps(&[9_090, 11_000, 0, 0], 2, 3), Err(Refusal::BadOutcome));
        assert_eq!(leg_odds_bps(&[9_090, 11_000, 0, 0], 2, 0), Err(Refusal::BadOutcome));
        assert_eq!(leg_depth(&[50, 80, 0, 0], 2), 100);
        // The largest reserves cannot overflow the weights.
        assert!(leg_odds_bps(&[u64::MAX, 1, u64::MAX, 1], 4, 1).is_ok());
    }

    #[test]
    fn combined_odds_floor_at_each_step_like_leo() {
        assert_eq!(combine_odds(&[20_000, 20_000]), Ok(40_000));
        assert_eq!(combine_odds(&[18_263, 22_101, 30_000]), Ok(18_263 * 22_101 / 10_000 * 30_000 / 10_000));
        assert_eq!(combine_odds(&[]), Err(Refusal::LegCount));
    }

    #[test]
    fn near_behaviour_numbers() {
        // Two even 100-unit markets (50/50 → 2× each) and a 50-unit pool: 0.2 at 4× pays 0.8.
        let r = [50_000_000, 50_000_000, 0, 0];
        let mut out = [PricedLeg::default(); MAX_LEGS];
        let n = price_legs(&[leg(1, 1, r, 2), leg(2, 1, r, 2)], 0, &mut out).unwrap();
        let q = check_buy(200_000, &out[..n], &LIM, 50_000_000, 0, 0).unwrap();
        assert_eq!((q.combined_odds_bps, q.payout, q.fee_if_won, q.net_if_won), (40_000, 800_000, 16_000, 784_000));
        // 0.3 at 4× = 1.2 > 1 % of the 100-unit depth.
        assert_eq!(check_buy(300_000, &out[..n], &LIM, 50_000_000, 0, 0), Err(Refusal::LegLiquidity));
        assert_eq!(quote(1, &out[..n], &LIM, 50_000_000, 0).unwrap().max_stake, 250_000);
        assert_eq!(check_buy(99_999, &out[..n], &LIM, 50_000_000, 0, 0), Err(Refusal::MinStake));
        assert_eq!(check_buy(200_000, &out[..n], &LIM, 50_000_000, 0, 800_001), Err(Refusal::Slippage));
        assert_eq!(check_buy(100_000, &out[..n], &LIM, 0, 0, 0), Err(Refusal::PoolCapacity));
        assert_eq!(price_legs(&[leg(1, 1, r, 2), leg(1, 2, r, 2)], 0, &mut out), Err(Refusal::DuplicateLeg));
        assert_eq!(price_legs(&[leg(1, 1, r, 2)], 0, &mut out), Err(Refusal::LegCount));
    }

    #[test]
    fn per_leg_caps_bind_on_the_tightest_leg() {
        let r = [50_000_000, 50_000_000, 0, 0];
        let mut a = leg(1, 1, r, 2);
        let b = leg(2, 1, [500_000_000, 500_000_000, 0, 0], 2);
        a.cap_bps = 5_000;
        let mut out = [PricedLeg::default(); MAX_LEGS];
        let n = price_legs(&[a, b], 0, &mut out).unwrap();
        // Leg 2 is deeper (1,000 units) but at 1 %: 10 units; leg 1 at 50 % of 100: 50 units. Bound: 10 units.
        assert_eq!(leg_bound(&out[..n]), Ok(1_000_000_000 * 100));
        assert!(check_buy(2_500_000, &out[..n], &LIM, 1_000_000_000, 0, 0).is_ok());
        assert_eq!(check_buy(2_500_001, &out[..n], &LIM, 1_000_000_000, 0, 0), Err(Refusal::LegLiquidity));
    }

    #[test]
    fn the_house_margin_lowers_every_leg_and_refuses_one_at_or_below_1x() {
        let r = [50_000_000, 50_000_000, 0, 0];
        let lim = Limits { leg_margin_bps: 300, ..LIM };
        // 2× each at 3 %: 1.94× each, 3.7636× combined; 0.2 pays 0.75272 (fair: 0.8).
        let (p, n, q) = check_parlay_buy(200_000, &[leg(1, 1, r, 2), leg(2, 1, r, 2)], &lim, 50_000_000, 0, 0).unwrap();
        assert_eq!(p[..n].iter().map(|l| l.odds_bps).collect::<Vec<_>>(), vec![19_400, 19_400]);
        assert_eq!((q.combined_odds_bps, q.payout, q.fee_if_won, q.net_if_won), (37_636, 752_720, 15_054, 737_666));
        // The 1 USDC leg cap at 3.7636×.
        assert_eq!(q.max_stake, 265_703);
        // A margin of 0 is the fair odds exactly.
        let (p, _, q) = check_parlay_buy(200_000, &[leg(1, 1, r, 2), leg(2, 1, r, 2)], &LIM, 50_000_000, 0, 0).unwrap();
        assert_eq!((p[0].odds_bps, q.payout), (20_000, 800_000));
        // Floored, in the pool's favour; the result must stay above 1×.
        assert_eq!((margin_odds(10_102, 100), margin_odds(10_103, 100)), (Ok(10_000), Ok(10_001)));
        assert_eq!(margin_odds(20_000, 0), Ok(20_000));
        // A 1.03× leg (3 : 100) sells at 0.9991× under 3 %: refused, never a ticket paying less than its stake.
        let likely = leg(3, 1, [3_000_000, 100_000_000, 0, 0], 2);
        assert_eq!(leg_odds_bps(&likely.reserves, 2, 1), Ok(10_300));
        assert_eq!(price_leg(&likely, 300), Err(Refusal::LegOddsTooLow));
        assert_eq!(price_leg(&likely, 0).map(|l| l.odds_bps), Ok(10_300));
        let mut out = [PricedLeg::default(); MAX_LEGS];
        assert_eq!(price_legs(&[leg(1, 1, r, 2), likely], 300, &mut out), Err(Refusal::LegOddsTooLow));
        // The 100× bound is on the fair odds, checked first.
        assert_eq!(price_leg(&leg(4, 1, [100_000_000_000, 900_000_000, 0, 0], 2), 300), Err(Refusal::LegOdds));
    }

    #[test]
    fn the_aggregate_cap_bounds_every_open_ticket_on_a_leg() {
        // Two 100-unit legs (4× combined, 1 unit per ticket), an aggregate cap of 2 % of depth (2 units); leg 1 already
        // pays 1.5 units to open tickets.
        let r = [50_000_000, 50_000_000, 0, 0];
        let lim = Limits { leg_exposure_cap_bps: 200, ..LIM };
        let legs = [LegInput { exposure: 1_500_000, ..leg(1, 1, r, 2) }, leg(2, 1, r, 2)];
        let mut out = [PricedLeg::default(); MAX_LEGS];
        let n = price_legs(&legs, 0, &mut out).unwrap();
        assert_eq!((out[0].exposure_cap(200), exposure_room(&out[..n], 200)), (Ok(2_000_000), Ok(Some(500_000))));
        assert_eq!(exposure_room(&out[..n], 0), Ok(None));
        // 0.5 units of room at 4×: 0.125 staked.
        assert_eq!(quote(1, &out[..n], &lim, 50_000_000, 0).unwrap().max_stake, 125_000);
        assert_eq!(check_buy(125_000, &out[..n], &lim, 50_000_000, 0, 0).map(|q| q.payout), Ok(500_000));
        assert_eq!(check_buy(125_001, &out[..n], &lim, 50_000_000, 0, 0), Err(Refusal::LegExposure));
        // No aggregate cap: only the per-ticket cap (0.25).
        assert_eq!(quote(1, &out[..n], &LIM, 50_000_000, 0).unwrap().max_stake, 250_000);
        assert!(check_buy(250_000, &out[..n], &LIM, 50_000_000, 0, 0).is_ok());
        // The per-ticket cap is checked first.
        assert_eq!(check_buy(250_001, &out[..n], &lim, 50_000_000, 0, 0), Err(Refusal::LegLiquidity));
        // A market over its cap (its depth fell, or the cap was lowered) takes nothing more.
        out[1].exposure = 2_100_000;
        assert_eq!(exposure_room(&out[..n], 200), Ok(Some(0)));
        assert_eq!(quote(1, &out[..n], &lim, 50_000_000, 0).unwrap().max_stake, 0);
        assert_eq!(check_buy(100_000, &out[..n], &lim, 50_000_000, 0, 0), Err(Refusal::LegExposure));
    }

    #[test]
    fn settlement_and_claims() {
        assert_eq!(settle_status(&[LEG_WON, LEG_WON]), PARLAY_WON);
        assert_eq!(settle_status(&[LEG_WON, LEG_LOST]), PARLAY_LOST);
        assert_eq!(settle_status(&[LEG_PENDING, LEG_LOST]), PARLAY_LOST);
        assert_eq!(settle_status(&[LEG_WON, LEG_PENDING]), PARLAY_ACTIVE);
        assert_eq!(settle_status(&[LEG_CANCELLED, LEG_PENDING]), PARLAY_ACTIVE);
        assert_eq!(settle_status(&[LEG_WON, LEG_CANCELLED]), PARLAY_CANCELLED);
        assert_eq!(claim_amount(PARLAY_WON, 800_000, 200_000, 200), Some((784_000, 16_000)));
        assert_eq!(claim_amount(PARLAY_CANCELLED, 800_000, 200_000, 200), Some((200_000, 0)));
        assert_eq!(claim_amount(PARLAY_LOST, 800_000, 200_000, 200), None);
        assert_eq!(claim_amount(PARLAY_ACTIVE, 800_000, 200_000, 200), None);
    }

    #[test]
    fn ticket_id_is_the_sdk_preimage() {
        let nf1 = [7u8; 32];
        let id = ticket_id(&[(1, 2), (0x0102_0304_0506_0708, 3)], &nf1);
        let mut pre = vec![];
        pre.extend_from_slice(&1u64.to_le_bytes());
        pre.push(2);
        pre.extend_from_slice(&0x0102_0304_0506_0708u64.to_le_bytes());
        pre.push(3);
        pre.extend_from_slice(&nf1);
        assert_eq!(id, solana_sha256_hasher::hash(&pre).to_bytes());
        assert_eq!(asset_id(&id), u64::from_be_bytes(id[24..32].try_into().unwrap()) & ((1 << 63) - 1));
    }
}
