//! Parlays on the venue alone (NEAR `parlay.rs`, NEAR-PORT N-33…N-38): PARLAY_BUY / PARLAY_CLAIM through `execute`
//! with a test keypair as the caller authority, the admin instructions, `settle_ticket`, `close_ticket`, K-1, and
//! the SDK twin's vectors (`packages/sdk/test/vectors/parlay.json`) replayed on the host math and on chain.
//! Every step that moves USDC is followed by the solvency check `vault = Σ market books + parlay pool + fees`.
mod parlay_common;

use std::collections::HashMap;

use parlay_common::*;
use venue::parlay::math;
use venue::parlay::{
    LEG_CANCELLED, LEG_LOST, LEG_PENDING, LEG_WON, PARLAY_ACTIVE, PARLAY_CANCELLED, PARLAY_LOST, PARLAY_WON,
};

const POOL: u64 = 50 * USDC;

/// The NEAR behaviour test's world: two even 2-outcome legs of 100 USDC (depth 100 USDC, 2× each, so 4× combined
/// and a 1 USDC payout cap per ticket at the default 1 %) and a 50 USDC pool.
fn near_world() -> (PW, u64, u64) {
    let mut w = PW::new(ParlayParams::default(), POOL);
    let a = w.leg(2, 100 * USDC, 3_600);
    let b = w.leg(2, 100 * USDC, 3_600);
    (w, a, b)
}

/// The NEAR world with one 0.2 USDC ticket on outcome 1 of both legs (pays 0.8 USDC).
fn near_ticket() -> (PW, u64, u64, Pubkey) {
    let (mut w, a, b) = near_world();
    let (r, ticket) = w.buy(&[(a, 1), (b, 1)], 200_000, 800_000);
    ok(r);
    (w, a, b, ticket)
}

/// What a refused buy must leave untouched.
fn books(w: &PW) -> (u64, u64, u64, u64, u64, u64) {
    let g = w.globals();
    (w.env.vault(), g.pool, g.exposure, g.fees, g.tickets, w.env.balance(&w.auth_usdc))
}

#[test]
fn parlay_accounts_have_fixed_sizes() {
    assert_eq!(8 + ParlayGlobals::INIT_SPACE, 110);
    assert_eq!(8 + Ticket::INIT_SPACE, 218);
    let (w, _, _, ticket) = near_ticket();
    let ga = w.env.svm.get_account(&parlay_globals_pda()).unwrap();
    let ta = w.env.svm.get_account(&ticket).unwrap();
    assert_eq!((ga.data.len(), ta.data.len()), (110, 218));
    assert_eq!((ga.owner, ta.owner), (VENUE, VENUE));
    assert_eq!(ga.lamports, w.env.svm.minimum_balance_for_rent_exemption(110));
    assert_eq!(ta.lamports, w.env.svm.minimum_balance_for_rent_exemption(218));
    // The reserved tails are zero. The globals' last 32 bytes are the margin, the aggregate cap (both 0 by default)
    // and `reserved`; the ticket's last 16 are `exposure_booked` (true on every new ticket) and `reserved`.
    let g = w.globals();
    let t = w.ticket(&ticket);
    assert!(g.reserved.iter().all(|&b| b == 0) && t.reserved.iter().all(|&b| b == 0));
    assert_eq!((g.leg_margin_bps, g.leg_exposure_cap_bps, t.exposure_booked), (0, 0, true));
    assert!(ga.data[110 - 32..].iter().all(|&b| b == 0) && ta.data[218 - 15..].iter().all(|&b| b == 0));
    assert_eq!(ta.data[218 - 16], 1);
}

#[test]
fn near_behaviour_two_even_legs() {
    let (mut w, a, b) = near_world();
    let relayer = w.env.relayer.pubkey();
    let lamports0 = w.env.lamports(&relayer);
    let caller0 = w.env.balance(&w.auth_usdc);
    let nf1 = random_field();
    let (ticket, call, rem) = PW::buy_call(&[(a, 1), (b, 1)], &nf1, 200_000, 800_000);
    let s = ok(w.send_buy(ticket, call, rem));
    // The venue mints a kind-5 note of the payout and pays nothing out.
    assert_eq!(result_of(&s), (800_000, 0));
    let t = w.ticket(&ticket);
    let tid = parlay_ticket_id(&[(a, 1), (b, 1)], &nf1);
    assert_eq!(t.ticket_id, tid);
    assert_eq!(t.asset_id, parlay_asset(&tid));
    assert_eq!((t.n, t.stake, t.payout, t.combined_odds_bps, t.fee_bps), (2, 200_000, 800_000, 40_000, 200));
    assert_eq!((t.status, t.claimed, t.settled_ts), (PARLAY_ACTIVE, false, 0));
    assert_eq!(t.legs(), &[
        TicketLeg { market_id: a, outcome: 1, odds_bps: 20_000 },
        TicketLeg { market_id: b, outcome: 1, odds_bps: 20_000 },
    ]);
    assert_eq!(t.legs[2..], [TicketLeg::default(); 2]);
    assert_eq!((t.created_ts, t.payer), (w.env.now(), relayer));
    // The relayer paid the ticket's rent (the caller is the fee payer of these venue-alone transactions).
    let rent = w.env.svm.minimum_balance_for_rent_exemption(218);
    assert_eq!(lamports0 - w.env.lamports(&relayer), rent);
    // The stake went in from the caller; the pool holds it; the payout is owed.
    assert_eq!(caller0 - w.env.balance(&w.auth_usdc), 200_000);
    let g = w.globals();
    assert_eq!((g.pool, g.exposure, g.fees, g.tickets, g.active_tickets), (POOL + 200_000, 800_000, 0, 1, 1));
    let ev = placed(&s);
    assert_eq!(ev.len(), 1);
    assert_eq!((ev[0].ticket, ev[0].ticket_id, ev[0].asset_id), (ticket, tid, t.asset_id));
    assert_eq!((ev[0].stake, ev[0].payout, ev[0].combined_odds_bps, ev[0].fee_bps), (200_000, 800_000, 40_000, 200));
    assert_eq!((ev[0].pool, ev[0].exposure), (POOL + 200_000, 800_000));
    assert_eq!(ev[0].legs, t.legs().to_vec());
    // The legs were not traded; each books the payout against its aggregate cap (none is set here).
    assert_eq!(w.env.venue_market(a).trades, 0);
    assert_eq!((w.env.venue_market(a).parlay_exposure, w.env.venue_market(b).parlay_exposure), (800_000, 800_000));
    assert!(t.exposure_booked);

    // 0.3 at 4× is above 1 % of the 100 USDC depth; 0.25 is exactly the cap (NEAR max_stake).
    let before = books(&w);
    venue_err(w.buy(&[(a, 1), (b, 1)], 300_000, 0).0, VenueError::ParlayLegLiquidity);
    assert_eq!(books(&w), before);
    venue_err(w.buy(&[(a, 1), (b, 1)], 250_001, 0).0, VenueError::ParlayLegLiquidity);
    let (r, t2) = w.buy(&[(a, 2), (b, 1)], 250_000, 1_000_000);
    ok(r);
    assert_eq!(w.ticket(&t2).payout, 1_000_000);
    // The cap is per ticket: another ticket on the same legs is priced on its own.
    let (r, _) = w.buy(&[(a, 1), (b, 2)], 250_000, 0);
    ok(r);
    let g = w.globals();
    assert_eq!((g.tickets, g.active_tickets, g.exposure), (3, 3, 2_800_000));
    assert_eq!((w.env.venue_market(a).parlay_exposure, w.env.venue_market(b).parlay_exposure), (2_800_000, 2_800_000));
}

#[test]
fn buy_refusals_move_nothing() {
    // The NEAR legs (two even 100 USDC markets), open for two hours; `early` closes after one.
    let mut w = PW::new(ParlayParams::default(), POOL);
    let a = w.leg(2, 100 * USDC, 7_200);
    let b = w.leg(2, 100 * USDC, 7_200);
    let unapproved = w.market(2, 100 * USDC, 7_200);
    let c = w.leg(3, 300 * USDC, 7_200);
    let d = w.leg(4, 400 * USDC, 7_200);
    let e = w.leg(2, 100 * USDC, 7_200);
    let early = w.leg(2, 100 * USDC, 3_600);
    let before = books(&w);
    let refuse = |w: &mut PW, legs: &[(u64, u8)], stake: u64, min: u64, e: VenueError| {
        let before = books(w);
        let nf1 = random_field();
        let (ticket, call, rem) = PW::buy_call(legs, &nf1, stake, min);
        venue_err(w.send_buy(ticket, call, rem), e);
        assert_eq!(books(w), before, "{e:?} moved the books");
        assert!(!w.env.exists(&ticket));
    };

    // Approved legs only; approval can be withdrawn.
    refuse(&mut w, &[(a, 1), (unapproved, 1)], 200_000, 0, VenueError::ParlayLegNotApproved);
    ok(set_leg(&mut w.env, unapproved, true, 0));
    let (r, _) = w.buy(&[(a, 1), (unapproved, 1)], 100_000, 0);
    ok(r);
    ok(set_leg(&mut w.env, unapproved, false, 0));
    refuse(&mut w, &[(unapproved, 1), (b, 1)], 200_000, 0, VenueError::ParlayLegNotApproved);
    // Leg count, duplicates, outcomes, stake.
    refuse(&mut w, &[(a, 1)], 200_000, 0, VenueError::ParlayLegCount);
    refuse(&mut w, &[(a, 1), (b, 1), (c, 1), (d, 1), (e, 1)], 200_000, 0, VenueError::ParlayLegCount);
    refuse(&mut w, &[(a, 1), (a, 2)], 200_000, 0, VenueError::ParlayDuplicateLeg);
    refuse(&mut w, &[(a, 1), (b, 1), (a, 1)], 200_000, 0, VenueError::ParlayDuplicateLeg);
    refuse(&mut w, &[(a, 1), (b, 3)], 200_000, 0, VenueError::BadOutcome);
    refuse(&mut w, &[(a, 0), (b, 1)], 200_000, 0, VenueError::BadOutcome);
    refuse(&mut w, &[(a, 1), (b, 1)], 99_999, 0, VenueError::ParlayMinStake);
    // Slippage: the payout must reach min_output.
    refuse(&mut w, &[(a, 1), (b, 1)], 200_000, 800_001, VenueError::Slippage);
    // Leg odds above 100× (a market rewritten to a 1 : 111 pool).
    let skewed = w.leg(2, 100 * USDC, 7_200);
    write_reserves(&mut w.env, skewed, [100_000 * USDC, 900 * USDC, 0, 0]);
    refuse(&mut w, &[(a, 1), (skewed, 1)], 200_000, 0, VenueError::ParlayLegOdds);
    // Combined odds above the configured cap; max payout; the pool's 110 %.
    ok(set_parlay_config(&mut w.env, ParlayParams { max_combined_odds_bps: 39_999, ..ParlayParams::default() }));
    refuse(&mut w, &[(a, 1), (b, 1)], 200_000, 0, VenueError::ParlayCombinedOdds);
    ok(set_parlay_config(&mut w.env, ParlayParams { max_payout: 799_999, ..ParlayParams::default() }));
    refuse(&mut w, &[(a, 1), (b, 1)], 200_000, 0, VenueError::ParlayMaxPayout);
    ok(set_parlay_config(&mut w.env, ParlayParams::default()));
    // Disabled.
    ok(set_parlay_config(&mut w.env, ParlayParams { enabled: false, ..ParlayParams::default() }));
    refuse(&mut w, &[(a, 1), (b, 1)], 200_000, 0, VenueError::ParlayDisabled);
    ok(set_parlay_config(&mut w.env, ParlayParams::default()));
    // Paused: PAUSE_PARLAY alone, and PAUSE_ALL includes it; the other pauses do not stop parlays.
    assert_ne!(venue::PAUSE_ALL & venue::PAUSE_PARLAY, 0);
    set_paused(&mut w.env, true, venue::PAUSE_PARLAY);
    refuse(&mut w, &[(a, 1), (b, 1)], 200_000, 0, VenueError::Paused);
    set_paused(&mut w.env, false, venue::PAUSE_PARLAY);
    set_paused(&mut w.env, true, venue::PAUSE_ALL);
    refuse(&mut w, &[(a, 1), (b, 1)], 200_000, 0, VenueError::Paused);
    set_paused(&mut w.env, false, venue::PAUSE_ALL);
    set_paused(&mut w.env, true, venue::PAUSE_TRADING);
    let (r, _) = w.buy(&[(a, 1), (b, 1)], 100_000, 0);
    ok(r);
    set_paused(&mut w.env, false, venue::PAUSE_TRADING);

    // The accounts: the ticket must be the PDA of the legs and nf1, the globals the parlay PDA, the legs markets.
    let nf1 = random_field();
    let (_, call, rem) = PW::buy_call(&[(a, 1), (b, 1)], &nf1, 200_000, 0);
    let other = parlay_ticket_pda(&parlay_ticket_id(&[(b, 1), (a, 1)], &nf1));
    venue_err(w.send_buy(other, call.clone(), rem.clone()), VenueError::ParlayBadTicket);
    let mut bad = rem.clone();
    bad[0] = AccountMeta::new(venue_market_pda(a), false);
    let (ticket, _, _) = PW::buy_call(&[(a, 1), (b, 1)], &nf1, 200_000, 0);
    venue_err(w.send_buy(ticket, call.clone(), bad), VenueError::ParlayBadGlobals);
    venue_err(w.send_buy(ticket, call.clone(), vec![]), VenueError::ParlayBadGlobals);
    let mut bad = rem.clone();
    bad[2] = AccountMeta::new_readonly(parlay_globals_pda(), false);
    venue_err(w.send_buy(ticket, call.clone(), bad), VenueError::MarketMismatch);
    let mut bad = rem.clone();
    bad[2] = AccountMeta::new_readonly(w.auth_usdc, false);
    venue_err(w.send_buy(ticket, call.clone(), bad), VenueError::MarketMismatch);
    // The legs must be writable: the buy books its payout to each.
    let mut bad = rem.clone();
    bad[2] = AccountMeta::new_readonly(venue_market_pda(b), false);
    venue_err(w.send_buy(ticket, call.clone(), bad), VenueError::ParlayLegAccounts);
    let mut bad = rem.clone();
    bad.push(AccountMeta::new(venue_market_pda(c), false));
    venue_err(w.send_buy(ticket, call.clone(), bad), VenueError::ParlayLegAccounts);
    venue_err(w.send_buy(ticket, call.clone(), rem[..2].to_vec()), VenueError::ParlayLegAccounts);
    let mut short = call.clone();
    short.extra.pop();
    venue_err(w.send_buy(ticket, short, rem.clone()), VenueError::BadExtra);
    let mut long = call.clone();
    long.extra.push(1);
    venue_err(w.send_buy(ticket, long, rem.clone()), VenueError::BadExtra);
    // The same legs and nf1 twice: the ticket exists.
    ok(w.send_buy(ticket, call.clone(), rem.clone()));
    venue_err(w.send_buy(ticket, call.clone(), rem.clone()), VenueError::ParlayTicketExists);

    // A leg past its close time, a resolved leg, a cancelled leg.
    w.env.set_time(w.env.venue_market(early).close_ts);
    refuse(&mut w, &[(a, 1), (early, 1)], 200_000, 0, VenueError::ParlayLegClosed);
    resolve(&mut w.env, early, 1);
    refuse(&mut w, &[(early, 1), (b, 1)], 200_000, 0, VenueError::ParlayLegClosed);
    cancel(&mut w.env, e);
    refuse(&mut w, &[(e, 1), (b, 1)], 200_000, 0, VenueError::ParlayLegClosed);
    assert!(books(&w) != before, "the accepted buys above moved the books");
    w.solvent();
}

#[test]
fn pool_capacity_is_110_percent_of_exposure() {
    // 0.8 owed on a 0.2 stake: the pool plus the stake must cover 0.88.
    let mut w = PW::new(ParlayParams::default(), 0);
    let a = w.leg(2, 100 * USDC, 3_600);
    let b = w.leg(2, 100 * USDC, 3_600);
    venue_err(w.buy(&[(a, 1), (b, 1)], 200_000, 0).0, VenueError::ParlayPoolCapacity);
    ok(fund_parlay(&mut w.env, 679_999));
    venue_err(w.buy(&[(a, 1), (b, 1)], 200_000, 0).0, VenueError::ParlayPoolCapacity);
    ok(fund_parlay(&mut w.env, 1));
    let (r, _) = w.buy(&[(a, 1), (b, 1)], 200_000, 0);
    ok(r);
    let g = w.globals();
    assert_eq!((g.pool, g.exposure), (880_000, 800_000));
    assert_eq!(g.pool as u128 * 10_000, g.exposure as u128 * 11_000);
    // Full: the next ticket needs more pool.
    venue_err(w.buy(&[(a, 2), (b, 2)], 100_000, 0).0, VenueError::ParlayPoolCapacity);
}

#[test]
fn parlay_buy_survives_a_prefunded_ticket_address() {
    let (mut w, a, b) = near_world();
    let nf1 = random_field();
    let (ticket, call, rem) = PW::buy_call(&[(a, 1), (b, 1)], &nf1, 200_000, 0);
    // Anyone can send lamports to the ticket's address before the buy (it is derivable from the legs and nf1).
    let griefer = Keypair::new();
    w.env.svm.airdrop(&griefer.pubkey(), 10_000_000_000).unwrap();
    let ix = lamports_ix(&griefer.pubkey(), &ticket, 1_000_000);
    ok(w.env.send(&[ix], &[&griefer]));
    assert_eq!(w.env.lamports(&ticket), 1_000_000);
    let relayer = w.env.relayer.pubkey();
    let l0 = w.env.lamports(&relayer);
    ok(w.send_buy(ticket, call, rem));
    let rent = w.env.svm.minimum_balance_for_rent_exemption(218);
    let acc = w.env.svm.get_account(&ticket).unwrap();
    assert_eq!((acc.owner, acc.data.len(), acc.lamports), (VENUE, 218, rent));
    // The relayer only topped the account up to the rent.
    assert_eq!(l0 - w.env.lamports(&relayer), rent - 1_000_000);
    assert_eq!(w.ticket(&ticket).payout, 800_000);

    // Prefunded with more than the rent: nothing to top up, the account is still allocated and assigned.
    let nf1 = random_field();
    let (ticket, call, rem) = PW::buy_call(&[(a, 2), (b, 2)], &nf1, 200_000, 0);
    let ix = lamports_ix(&griefer.pubkey(), &ticket, 5_000_000);
    ok(w.env.send(&[ix], &[&griefer]));
    let l0 = w.env.lamports(&relayer);
    ok(w.send_buy(ticket, call, rem));
    let acc = w.env.svm.get_account(&ticket).unwrap();
    assert_eq!((acc.owner, acc.data.len(), acc.lamports), (VENUE, 218, 5_000_000));
    assert_eq!(l0, w.env.lamports(&relayer));
}

#[test]
fn k1_a_same_slot_trade_does_not_move_the_odds() {
    let mut w = PW::new(ParlayParams::default(), 1_000 * USDC);
    let a = w.leg(2, 1_000 * USDC, 3_600);
    let b = w.leg(2, 1_000 * USDC, 3_600);
    w.env.warp_slots(1);
    let before = w.env.venue_market(a).reserves;
    ok(w.trade(a, 1, 100 * USDC));
    let after = w.env.venue_market(a).reserves;
    assert_ne!(odds(before, 2, 2), odds(after, 2, 2));
    // In the trade's slot the leg is priced on the reserves before it (K-1): the buy cannot ride the move.
    let (r, t1) = w.buy(&[(a, 2), (b, 1)], USDC, 0);
    ok(r);
    let t = w.ticket(&t1);
    assert_eq!(t.legs[0].odds_bps, odds(before, 2, 2));
    assert_eq!(t.created_slot, w.env.svm.get_sysvar::<Clock>().slot);
    // The next slot prices on the live reserves.
    w.env.warp_slots(1);
    let (r, t2) = w.buy(&[(a, 2), (b, 1)], USDC, 0);
    ok(r);
    assert_eq!(w.ticket(&t2).legs[0].odds_bps, odds(after, 2, 2));
    assert_eq!(w.ticket(&t2).legs[1].odds_bps, 20_000);
}

#[test]
fn k1_a_same_slot_lp_add_does_not_raise_the_leg_cap() {
    // Leg a: 100 USDC deep (1 USDC cap); after an LP add of 100 USDC it is 200 deep (2 USDC cap).
    let mut w = PW::new(ParlayParams::default(), 1_000 * USDC);
    let a = w.leg(2, 100 * USDC, 3_600);
    let b = w.leg(2, 1_000 * USDC, 3_600);
    w.env.warp_slots(1);
    let call = VenueCall { action: ACTION_LP_ADD, amount_in: 100 * USDC, side: 0, min_output: 0, extra: vec![] };
    let fund = to_vault_ix(w.auth_usdc, &w.auth.pubkey(), 100 * USDC);
    let ix = w.env.execute_ix(&w.auth.pubkey(), &w.env.relayer.pubkey(), w.auth_usdc, venue_market_pda(a), call);
    let (au, re) = (w.auth.insecure_clone(), w.env.relayer.insecure_clone());
    ok(w.env.send(&[fund, ix], &[&au, &re]));
    w.solvent();
    let m = w.env.venue_market(a);
    assert_eq!(m.snap_reserves[..2], [50 * USDC; 2]);
    assert!(m.reserves[0] == m.reserves[1] && m.reserves[0] >= 80 * USDC, "{:?}", m.reserves);
    // 0.4 at 4× pays 1.6: above the snapshot's 1 USDC cap in the add's slot, within the live 2 USDC next slot.
    venue_err(w.buy(&[(a, 1), (b, 1)], 400_000, 0).0, VenueError::ParlayLegLiquidity);
    w.env.warp_slots(1);
    let (r, _) = w.buy(&[(a, 1), (b, 1)], 400_000, 0);
    ok(r);
}

#[test]
fn the_house_margin_prices_every_leg_below_fair_odds() {
    // The NEAR world at a 3 % margin: 1.94× a leg, 3.7636× combined; 0.2 pays 0.75272 (0.8 at fair odds).
    let (mut w, a, b) = near_world();
    ok(set_parlay_risk(&mut w.env, 300, 0));
    let (r, ticket) = w.buy(&[(a, 1), (b, 1)], 200_000, 752_720);
    let s = ok(r);
    assert_eq!(result_of(&s), (752_720, 0));
    let t = w.ticket(&ticket);
    // The ticket stores and pays the margined odds.
    assert_eq!(t.legs().iter().map(|l| l.odds_bps).collect::<Vec<_>>(), vec![19_400, 19_400]);
    assert_eq!((t.combined_odds_bps, t.payout, t.stake), (37_636, 752_720, 200_000));
    assert_eq!((placed(&s)[0].legs.clone(), placed(&s)[0].payout), (t.legs().to_vec(), 752_720));
    assert_eq!(w.globals().exposure, 752_720);
    // A min_output from a fair-odds quote is not met.
    venue_err(w.buy(&[(a, 2), (b, 2)], 200_000, 800_000).0, VenueError::Slippage);
    // The per-ticket cap (1 USDC) at 3.7636×: 0.265703 is the largest stake.
    venue_err(w.buy(&[(a, 2), (b, 2)], 265_704, 0).0, VenueError::ParlayLegLiquidity);
    let (r, _) = w.buy(&[(a, 2), (b, 2)], 265_703, 0);
    ok(r);

    // A near-certain leg (1.03×, a 3 : 100 pool, cap 100 %) sells at 0.9991× under 3 %: refused, so no ticket can pay
    // less than its stake. Without the margin it is a leg as before.
    let likely = w.leg(2, 100 * USDC, 3_600);
    write_reserves(&mut w.env, likely, [3 * USDC, 100 * USDC, 0, 0]);
    ok(set_leg(&mut w.env, likely, true, 10_000));
    assert_eq!(odds([3 * USDC, 100 * USDC, 0, 0], 2, 1), 10_300);
    let before = books(&w);
    venue_err(w.buy(&[(a, 1), (likely, 1)], 100_000, 0).0, VenueError::ParlayLegOddsTooLow);
    assert_eq!(books(&w), before);

    // Margin 0: the fair odds exactly, as before the margin existed. Open tickets keep the odds they were bought at.
    ok(set_parlay_risk(&mut w.env, 0, 0));
    let (r, fair) = w.buy(&[(a, 1), (b, 2)], 200_000, 800_000);
    ok(r);
    assert_eq!((w.ticket(&fair).legs[0].odds_bps, w.ticket(&fair).payout), (20_000, 800_000));
    let (r, sure) = w.buy(&[(a, 1), (likely, 1)], 100_000, 0);
    ok(r);
    assert_eq!((w.ticket(&sure).combined_odds_bps, w.ticket(&sure).payout), (20_600, 206_000));
    assert_eq!(w.ticket(&ticket).payout, 752_720);

    // The won margined ticket pays its payout less the win fee.
    resolve(&mut w.env, a, 1);
    resolve(&mut w.env, b, 1);
    let s = ok(w.claim(ticket, 752_720, &[a, b]));
    assert_eq!(result_of(&s), (752_720 - 15_054, 752_720 - 15_054));
}

/// The parlay exposure booked on each of `ids`' markets.
fn exposures<const N: usize>(w: &PW, ids: [u64; N]) -> [u64; N] {
    ids.map(|id| w.env.venue_market(id).parlay_exposure)
}

/// The host quote's `max_stake` on these legs as they stand (the program's own math on the accounts).
fn max_stake(w: &PW, legs: &[(u64, u8)]) -> u128 {
    let g = w.globals();
    let slot = w.env.svm.get_sysvar::<Clock>().slot;
    let inputs: Vec<math::LegInput> = legs
        .iter()
        .map(|&(id, outcome)| {
            let m = w.env.venue_market(id);
            math::LegInput {
                market_id: id,
                outcome,
                reserves: if m.snap_slot == slot { m.snap_reserves } else { m.reserves },
                n: m.n,
                cap_bps: if m.parlay_leg_cap_bps == 0 { g.default_leg_cap_bps } else { m.parlay_leg_cap_bps },
                exposure: m.parlay_exposure,
            }
        })
        .collect();
    let mut priced = [math::PricedLeg::default(); parlay::MAX_LEGS];
    let n = math::price_legs(&inputs, g.leg_margin_bps, &mut priced).unwrap();
    math::quote(1, &priced[..n], &g.limits(), g.pool, g.exposure).unwrap().max_stake
}

#[test]
fn the_aggregate_cap_books_each_leg_and_settlement_releases_it() {
    // Three 100 USDC legs (4× a pair, 1 USDC per ticket at the 1 % cap) and an aggregate cap of 2 % of depth: the
    // open tickets on one market may pay 2 USDC together.
    let mut w = PW::new(ParlayParams::default(), POOL);
    let a = w.leg(2, 100 * USDC, 3_600);
    let b = w.leg(2, 100 * USDC, 7_200);
    let c = w.leg(2, 100 * USDC, 7_200);
    ok(set_parlay_risk(&mut w.env, 0, 200));
    let (r, t1) = w.buy(&[(a, 1), (c, 1)], 250_000, 0);
    ok(r);
    let (r, t2) = w.buy(&[(b, 1), (c, 1)], 250_000, 0);
    ok(r);
    assert_eq!(exposures(&w, [a, b, c]), [1_000_000, 1_000_000, 2_000_000]);
    // c is full: the smallest ticket on it is refused and moves nothing; the quote's max stake is 0 there, and 0.25
    // (the per-ticket cap, b's 1 USDC of room) elsewhere.
    let before = (books(&w), exposures(&w, [a, b, c]));
    venue_err(w.buy(&[(b, 2), (c, 2)], 100_000, 0).0, VenueError::ParlayLegExposure);
    assert_eq!((books(&w), exposures(&w, [a, b, c])), before);
    assert_eq!((max_stake(&w, &[(b, 2), (c, 2)]), max_stake(&w, &[(a, 2), (b, 2)])), (0, 250_000));
    // Without the aggregate cap the same ticket is accepted (only the per-ticket cap binds); with it, refused again.
    ok(set_parlay_risk(&mut w.env, 0, 0));
    assert_eq!(max_stake(&w, &[(b, 2), (c, 2)]), 250_000);
    ok(set_parlay_risk(&mut w.env, 0, 200));

    // t1 loses (a resolves to 2): settle_ticket releases its 1 USDC from a and c.
    resolve(&mut w.env, a, 2);
    ok(settle_ticket(&mut w.env, t1, &[a, c]));
    assert_eq!(exposures(&w, [a, b, c]), [0, 1_000_000, 1_000_000]);
    assert_eq!(max_stake(&w, &[(b, 2), (c, 2)]), 250_000);
    let (r, t3) = w.buy(&[(b, 2), (c, 2)], 125_000, 0);
    ok(r);
    let (r, t4) = w.buy(&[(b, 1), (c, 1)], 125_000, 0);
    ok(r);
    assert_eq!(exposures(&w, [b, c]), [2_000_000, 2_000_000]);
    venue_err(w.buy(&[(c, 1), (b, 1)], 100_000, 0).0, VenueError::ParlayLegExposure);

    // b and c resolve to 1: t2 and t4 won, t3 lost. A claim settles t2 on use and releases it.
    resolve(&mut w.env, b, 1);
    resolve(&mut w.env, c, 1);
    ok(w.claim(t2, 1_000_000, &[b, c]));
    assert_eq!(exposures(&w, [b, c]), [1_000_000, 1_000_000]);
    // t4 settled first, then claimed without its legs: released once.
    ok(settle_ticket(&mut w.env, t4, &[b, c]));
    assert_eq!(exposures(&w, [b, c]), [500_000, 500_000]);
    ok(w.claim(t4, 500_000, &[]));
    assert_eq!(exposures(&w, [b, c]), [500_000, 500_000]);
    ok(settle_ticket(&mut w.env, t3, &[b, c]));
    assert_eq!(exposures(&w, [a, b, c]), [0, 0, 0]);
    venue_err(settle_ticket(&mut w.env, t3, &[b, c]), VenueError::ParlayAlreadySettled);
    assert_eq!(w.globals().exposure, 0);
}

#[test]
fn a_ticket_bought_before_the_aggregate_cap_releases_nothing() {
    // As the earlier program left it: the ticket not booked, its markets' exposure 0 (the field was reserved space).
    let (mut w, a, b, old) = near_ticket();
    unbook_ticket(&mut w.env, &old);
    write_exposure(&mut w.env, a, 0);
    write_exposure(&mut w.env, b, 0);
    ok(set_parlay_risk(&mut w.env, 0, 200));
    // A ticket bought now books as usual.
    let (r, new) = w.buy(&[(b, 2), (a, 2)], 100_000, 0);
    ok(r);
    assert_eq!(exposures(&w, [a, b]), [400_000, 400_000]);
    resolve(&mut w.env, a, 1);
    resolve(&mut w.env, b, 1);
    // The old ticket wins and is claimed (settled on use) as before; it releases nothing. The new one, lost, releases
    // its own payout.
    let s = ok(w.claim(old, 800_000, &[a, b]));
    assert_eq!(result_of(&s), (784_000, 784_000));
    assert_eq!(exposures(&w, [a, b]), [400_000, 400_000]);
    ok(settle_ticket(&mut w.env, new, &[b, a]));
    assert_eq!(exposures(&w, [a, b]), [0, 0]);

    // An old ticket settled by settle_ticket (lost) likewise.
    let (mut w, a, b, old) = near_ticket();
    unbook_ticket(&mut w.env, &old);
    write_exposure(&mut w.env, a, 300_000);
    resolve(&mut w.env, a, 2);
    ok(settle_ticket(&mut w.env, old, &[a, b]));
    assert_eq!(exposures(&w, [a, b]), [300_000, 800_000]);

    // A booked ticket whose market reads less than its payout still settles: the release saturates at 0.
    let (mut w, a, b, t) = near_ticket();
    write_exposure(&mut w.env, a, 300_000);
    resolve(&mut w.env, a, 2);
    ok(settle_ticket(&mut w.env, t, &[a, b]));
    assert_eq!(exposures(&w, [a, b]), [0, 0]);
}

#[test]
fn parlay_risk_is_admin_only_and_bounded() {
    let mut w = PW::new(ParlayParams::default(), 0);
    let stranger = Keypair::new();
    w.env.svm.airdrop(&stranger.pubkey(), 10_000_000_000).unwrap();
    venue_err(set_parlay_risk_by(&mut w.env, &stranger, 300, 500), VenueError::NotAdmin);
    venue_err(set_parlay_risk(&mut w.env, 2_001, 0), VenueError::BadConfig);
    venue_err(set_parlay_risk(&mut w.env, 0, 10_001), VenueError::BadConfig);
    let s = ok(set_parlay_risk(&mut w.env, 2_000, 10_000));
    let ev = decode_events::<parlay::events::ParlayRiskSet>(&s.meta.logs);
    assert_eq!((ev[0].leg_margin_bps, ev[0].leg_exposure_cap_bps), (2_000, 10_000));
    ok(set_parlay_risk(&mut w.env, 300, 500));
    let g = w.globals();
    assert_eq!((g.leg_margin_bps, g.leg_exposure_cap_bps), (300, 500));
    // set_parlay_config (its arguments as old clients send them) leaves both as they are.
    ok(set_parlay_config(&mut w.env, ParlayParams { fee_bps: 100, ..ParlayParams::default() }));
    let g = w.globals();
    assert_eq!((g.leg_margin_bps, g.leg_exposure_cap_bps, g.fee_bps), (300, 500, 100));
    let r: [u8; 28] = g.reserved;
    assert!(r.iter().all(|&x| x == 0));
}

#[test]
fn claim_win_pays_the_payout_less_the_fee_and_keeps_the_fee() {
    let (mut w, a, b, ticket) = near_ticket();
    // Not final yet: nothing to claim.
    venue_err(w.claim(ticket, 800_000, &[a, b]), VenueError::ParlayNotFinal);
    resolve(&mut w.env, a, 1);
    venue_err(w.claim(ticket, 800_000, &[a, b]), VenueError::ParlayNotFinal);
    resolve(&mut w.env, b, 1);
    w.solvent();
    // The whole ticket note, the ticket's legs in order, side 0 and no extra.
    venue_err(w.claim(ticket, 799_999, &[a, b]), VenueError::ParlayWrongAmount);
    venue_err(w.claim(ticket, 400_000, &[a, b]), VenueError::ParlayWrongAmount);
    venue_err(w.claim(ticket, 800_000, &[b, a]), VenueError::ParlayLegAccounts);
    venue_err(w.claim(ticket, 800_000, &[a]), VenueError::ParlayLegAccounts);
    venue_err(w.claim_with(ticket, 800_000, vec![]), VenueError::ParlayBadGlobals);
    let call = VenueCall { action: ACTION_PARLAY_CLAIM, amount_in: 800_000, side: 1, min_output: 0, extra: vec![] };
    let mut ix = w.env.execute_ix(&w.auth.pubkey(), &w.env.relayer.pubkey(), w.auth_usdc, ticket, call);
    ix.accounts.extend(parlay_remaining(&[a, b], true));
    let (au, re) = (w.auth.insecure_clone(), w.env.relayer.insecure_clone());
    venue_err(w.env.send(&[ix], &[&au, &re]), VenueError::BadExtra);
    // A market account is not a ticket.
    venue_err(w.claim(venue_market_pda(a), 800_000, &[a, b]), VenueError::ParlayBadTicket);

    let caller0 = w.env.balance(&w.auth_usdc);
    let vault0 = w.env.vault();
    let s = ok(w.claim(ticket, 800_000, &[a, b]));
    assert_eq!(result_of(&s), (784_000, 784_000));
    assert_eq!(w.env.balance(&w.auth_usdc) - caller0, 784_000);
    assert_eq!(vault0 - w.env.vault(), 784_000);
    let g = w.globals();
    assert_eq!((g.pool, g.exposure, g.fees, g.active_tickets), (POOL + 200_000 - 800_000, 0, 16_000, 0));
    let t = w.ticket(&ticket);
    assert_eq!((t.status, t.claimed, t.settled_ts), (PARLAY_WON, true, w.env.now()));
    let ev = settled(&s);
    assert_eq!(ev.len(), 1);
    assert_eq!((ev[0].status, ev[0].claimed, ev[0].paid, ev[0].fee), (PARLAY_WON, true, 784_000, 16_000));
    assert_eq!(ev[0].leg_states, vec![LEG_WON, LEG_WON]);
    assert_eq!((ev[0].pool, ev[0].exposure), (g.pool, 0));
    // Once.
    venue_err(w.claim(ticket, 800_000, &[a, b]), VenueError::ParlayAlreadyClaimed);
    venue_err(settle_ticket(&mut w.env, ticket, &[a, b]), VenueError::ParlayAlreadySettled);

    // The fee pot goes to the Treasury, all of it, once.
    let treasury0 = w.env.balance(&TREASURY_ADDRESS);
    let s = ok(withdraw_parlay_fees(&mut w.env));
    w.solvent();
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, 16_000);
    assert_eq!(w.globals().fees, 0);
    let ev = decode_events::<parlay::events::ParlayPoolChanged>(&s.meta.logs);
    assert_eq!((ev[0].kind, ev[0].amount, ev[0].fees), (parlay::FEES_WITHDRAWN, 16_000, 0));
    venue_err(withdraw_parlay_fees(&mut w.env), VenueError::NothingToWithdraw);

    // The ticket owes nothing: its rent goes back to the relayer that paid it.
    let relayer = w.env.relayer.pubkey();
    let l0 = w.env.lamports(&relayer);
    let rent = w.env.lamports(&ticket);
    ok(close_ticket(&mut w.env, ticket, relayer));
    assert!(!w.env.exists(&ticket));
    assert_eq!(w.env.lamports(&relayer) - l0, rent);
    w.solvent();
}

#[test]
fn claim_lost_and_settle_ticket() {
    let (mut w, a, b, ticket) = near_ticket();
    // One lost leg is final even while the other is pending.
    resolve(&mut w.env, a, 2);
    venue_err(w.claim(ticket, 800_000, &[a, b]), VenueError::TicketLost);
    assert_eq!(w.ticket(&ticket).status, PARLAY_ACTIVE, "a refused claim settles nothing");
    // Anyone settles it: the exposure is released, the pool keeps the stake.
    let s = ok(settle_ticket(&mut w.env, ticket, &[a, b]));
    w.solvent();
    let ev = settled(&s);
    assert_eq!((ev[0].status, ev[0].claimed, ev[0].paid, ev[0].fee), (PARLAY_LOST, false, 0, 0));
    assert_eq!(ev[0].leg_states, vec![LEG_LOST, LEG_PENDING]);
    let g = w.globals();
    assert_eq!((g.pool, g.exposure, g.active_tickets), (POOL + 200_000, 0, 0));
    assert_eq!(w.ticket(&ticket).status, PARLAY_LOST);
    venue_err(settle_ticket(&mut w.env, ticket, &[a, b]), VenueError::ParlayAlreadySettled);
    venue_err(w.claim(ticket, 800_000, &[a, b]), VenueError::TicketLost);
    venue_err(w.claim(ticket, 800_000, &[]), VenueError::TicketLost);
    // A lost ticket can be closed (rent to its payer only).
    venue_err(close_ticket(&mut w.env, ticket, w.auth.pubkey()), VenueError::ParlayBadTicket);
    ok(w.close(ticket));
    // With no exposure, the whole pool can be withdrawn.
    ok(withdraw_parlay(&mut w.env, POOL + 200_000));
    w.solvent();
    assert_eq!(w.globals().pool, 0);
}

#[test]
fn settle_ticket_rules() {
    let (mut w, a, b, ticket) = near_ticket();
    venue_err(settle_ticket(&mut w.env, ticket, &[a, b]), VenueError::ParlayNotFinal);
    resolve(&mut w.env, a, 1);
    resolve(&mut w.env, b, 1);
    venue_err(settle_ticket(&mut w.env, ticket, &[b, a]), VenueError::ParlayLegAccounts);
    venue_err(settle_ticket(&mut w.env, ticket, &[a]), VenueError::ParlayLegAccounts);
    venue_err(w.close(ticket), VenueError::ParlayTicketOpen);
    let s = ok(settle_ticket(&mut w.env, ticket, &[a, b]));
    w.solvent();
    assert_eq!(settled(&s)[0].leg_states, vec![LEG_WON, LEG_WON]);
    // WON keeps the payout owed until the claim.
    let g = w.globals();
    assert_eq!((g.pool, g.exposure, g.active_tickets), (POOL + 200_000, 800_000, 0));
    assert_eq!(w.ticket(&ticket).status, PARLAY_WON);
    // Won but unclaimed: still open.
    venue_err(w.close(ticket), VenueError::ParlayTicketOpen);
    // A settled ticket is claimed without its legs, or with exactly them.
    venue_err(w.claim(ticket, 800_000, &[b, a]), VenueError::ParlayLegAccounts);
    let s = ok(w.claim(ticket, 800_000, &[]));
    assert_eq!(result_of(&s), (784_000, 784_000));
    assert!(settled(&s)[0].leg_states.is_empty());
    let g = w.globals();
    assert_eq!((g.pool, g.exposure, g.fees), (POOL + 200_000 - 800_000, 0, 16_000));
    ok(w.close(ticket));
}

#[test]
fn claim_cancelled_refunds_the_stake() {
    // A cancelled leg with the others won: the stake back, no fee.
    let (mut w, a, b, ticket) = near_ticket();
    cancel(&mut w.env, a);
    venue_err(w.claim(ticket, 800_000, &[a, b]), VenueError::ParlayNotFinal);
    resolve(&mut w.env, b, 1);
    let caller0 = w.env.balance(&w.auth_usdc);
    let s = ok(w.claim(ticket, 800_000, &[a, b]));
    assert_eq!(result_of(&s), (200_000, 200_000));
    assert_eq!(w.env.balance(&w.auth_usdc) - caller0, 200_000);
    let ev = settled(&s);
    assert_eq!((ev[0].status, ev[0].paid, ev[0].fee), (PARLAY_CANCELLED, 200_000, 0));
    assert_eq!(ev[0].leg_states, vec![LEG_CANCELLED, LEG_WON]);
    let g = w.globals();
    assert_eq!((g.pool, g.exposure, g.fees, g.active_tickets), (POOL, 0, 0, 0));

    // A cancelled leg and a lost one: lost.
    let (mut w, a, b, ticket) = near_ticket();
    cancel(&mut w.env, a);
    resolve(&mut w.env, b, 2);
    venue_err(w.claim(ticket, 800_000, &[a, b]), VenueError::TicketLost);
    ok(settle_ticket(&mut w.env, ticket, &[a, b]));
    assert_eq!(w.ticket(&ticket).status, PARLAY_LOST);
    w.solvent();

    // Cancelled through settle_ticket first: the claim refunds from the settled state.
    let (mut w, a, b, ticket) = near_ticket();
    cancel(&mut w.env, a);
    cancel(&mut w.env, b);
    ok(settle_ticket(&mut w.env, ticket, &[a, b]));
    let g = w.globals();
    assert_eq!((g.pool, g.exposure), (POOL + 200_000, 200_000), "a cancelled ticket owes its stake");
    let s = ok(w.claim(ticket, 800_000, &[]));
    assert_eq!(result_of(&s), (200_000, 200_000));
    assert_eq!((w.globals().pool, w.globals().exposure), (POOL, 0));
    w.solvent();
}

#[test]
fn claim_settles_legs_on_use_past_their_deadline() {
    // Nobody resolved the legs by their resolution deadline: the claim itself cancels them and refunds.
    let (mut w, a, b, ticket) = near_ticket();
    let deadline = w.env.venue_market(a).resolution_deadline.max(w.env.venue_market(b).resolution_deadline);
    w.env.set_time(deadline + 1);
    assert!(w.env.venue_market(a).is_active(), "nothing has written the cancellation yet");
    let s = ok(w.claim(ticket, 800_000, &[a, b]));
    assert_eq!(result_of(&s), (200_000, 200_000));
    assert!(w.env.venue_market(a).is_cancelled() && w.env.venue_market(b).is_cancelled(), "the legs were written back");
    assert_eq!(w.ticket(&ticket).status, PARLAY_CANCELLED);
}

#[test]
fn claims_are_never_paused() {
    let (mut w, a, b, ticket) = near_ticket();
    resolve(&mut w.env, a, 1);
    resolve(&mut w.env, b, 1);
    set_paused(&mut w.env, true, venue::PAUSE_ALL);
    ok(w.claim(ticket, 800_000, &[a, b]));
    ok(w.close(ticket));
}

#[test]
fn fund_and_withdraw_limits() {
    let mut w = PW::new(ParlayParams::default(), 0);
    let stranger = Keypair::new();
    w.env.svm.airdrop(&stranger.pubkey(), 10_000_000_000).unwrap();
    let theirs = Pubkey::new_unique();
    let usdc = w.env.usdc;
    w.env.token_account_of(theirs, &usdc, &stranger.pubkey(), 100 * USDC);
    let mine = admin_usdc(&mut w.env);
    let admin = w.env.admin.insecure_clone();
    // Admin only, from the admin's own USDC account, a positive amount.
    venue_err(fund_parlay_by(&mut w.env, &stranger, theirs, 10 * USDC), VenueError::NotAdmin);
    venue_err(fund_parlay_by(&mut w.env, &admin, theirs, 10 * USDC), VenueError::BadTokenAccount);
    venue_err(fund_parlay(&mut w.env, 0), VenueError::BelowMinTrade);
    let s = ok(fund_parlay_by(&mut w.env, &admin, mine, 10 * USDC));
    w.solvent();
    let ev = decode_events::<parlay::events::ParlayPoolChanged>(&s.meta.logs);
    assert_eq!((ev[0].kind, ev[0].amount, ev[0].pool), (parlay::POOL_FUNDED, 10 * USDC, 10 * USDC));
    assert_eq!(w.env.vault(), 10 * USDC);

    let a = w.leg(2, 100 * USDC, 3_600);
    let b = w.leg(2, 100 * USDC, 3_600);
    let (r, _) = w.buy(&[(a, 1), (b, 1)], 250_000, 0);
    ok(r);
    let g = w.globals();
    assert_eq!((g.pool, g.exposure), (10 * USDC + 250_000, 1_000_000));
    // 110 % of 1 USDC stays: 1.1 USDC.
    let keep = (g.exposure as u128 * 11_000).div_ceil(10_000) as u64;
    assert_eq!(keep, 1_100_000);
    assert_eq!(g.reserved_for_exposure().unwrap(), keep);
    let free = g.pool - keep;
    venue_err(withdraw_parlay(&mut w.env, 0), VenueError::NothingToWithdraw);
    venue_err(withdraw_parlay(&mut w.env, g.pool + 1), VenueError::NothingToWithdraw);
    venue_err(withdraw_parlay(&mut w.env, free + 1), VenueError::ParlayPoolReserved);
    venue_err(withdraw_parlay_by(&mut w.env, &stranger, TREASURY_ADDRESS, USDC), VenueError::NotAdmin);
    venue_err(withdraw_parlay_by(&mut w.env, &admin, mine, USDC), VenueError::BadTokenAccount);
    let treasury0 = w.env.balance(&TREASURY_ADDRESS);
    let s = ok(withdraw_parlay(&mut w.env, free));
    w.solvent();
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, free);
    let g = w.globals();
    assert_eq!((g.pool, g.exposure), (keep, 1_000_000));
    let ev = decode_events::<parlay::events::ParlayPoolChanged>(&s.meta.logs);
    assert_eq!((ev[0].kind, ev[0].amount, ev[0].pool), (parlay::POOL_WITHDRAWN, free, keep));
    venue_err(withdraw_parlay(&mut w.env, 1), VenueError::ParlayPoolReserved);
    // No fees yet.
    venue_err(withdraw_parlay_fees(&mut w.env), VenueError::NothingToWithdraw);
}

#[test]
fn parlay_config_and_legs_are_admin_only_and_bounded() {
    let mut env = Env::new();
    let auth = Keypair::new();
    ok(env.venue_initialize(auth.pubkey()));
    let stranger = Keypair::new();
    env.svm.airdrop(&stranger.pubkey(), 10_000_000_000).unwrap();
    // init_parlay: admin only, once.
    let ix = admin_ix(
        venue::accounts::InitParlay { admin: stranger.pubkey(), config: VENUE_CONFIG, globals: parlay_globals_pda(), system_program: SYSTEM },
        venue::instruction::InitParlay { params: ParlayParams::default() },
    );
    venue_err(env.send(&[ix], &[&stranger]), VenueError::NotAdmin);
    venue_err(init_parlay(&mut env, ParlayParams { fee_bps: 1_001, ..ParlayParams::default() }), VenueError::BadConfig);
    let s = ok(init_parlay(&mut env, ParlayParams::default()));
    let ev = decode_events::<parlay::events::ParlayConfigSet>(&s.meta.logs);
    assert_eq!((ev[0].enabled, ev[0].min_stake, ev[0].fee_bps), (true, 100_000, 200));
    assert_failed(init_parlay(&mut env, ParlayParams::default()));
    let g = env.parlay_globals();
    assert_eq!((g.enabled, g.min_stake, g.max_payout, g.fee_bps), (true, 100_000, 100_000_000_000, 200));
    assert_eq!((g.max_combined_odds_bps, g.default_leg_cap_bps), (10_000_000, 100));
    assert_eq!((g.pool, g.exposure, g.fees, g.tickets, g.active_tickets), (0, 0, 0, 0, 0));
    // Bounds.
    let d = ParlayParams::default;
    for bad in [
        ParlayParams { min_stake: 0, ..d() },
        ParlayParams { max_payout: 0, ..d() },
        ParlayParams { fee_bps: 1_001, ..d() },
        ParlayParams { max_combined_odds_bps: 10_000, ..d() },
        ParlayParams { max_combined_odds_bps: 10_000_001, ..d() },
        ParlayParams { default_leg_cap_bps: 0, ..d() },
        ParlayParams { default_leg_cap_bps: 10_001, ..d() },
    ] {
        venue_err(set_parlay_config(&mut env, bad.clone()), VenueError::BadConfig);
    }
    for good in [
        ParlayParams { fee_bps: 1_000, max_combined_odds_bps: 10_001, default_leg_cap_bps: 1, ..d() },
        ParlayParams { fee_bps: 0, max_combined_odds_bps: 10_000_000, default_leg_cap_bps: 10_000, min_stake: 1, max_payout: 1, enabled: false },
    ] {
        ok(set_parlay_config(&mut env, good.clone()));
        let g = env.parlay_globals();
        assert_eq!((g.enabled, g.min_stake, g.max_payout, g.fee_bps), (good.enabled, good.min_stake, good.max_payout, good.fee_bps));
        assert_eq!((g.max_combined_odds_bps, g.default_leg_cap_bps), (good.max_combined_odds_bps, good.default_leg_cap_bps));
    }
    venue_err(set_parlay_config_by(&mut env, &stranger, d()), VenueError::NotAdmin);

    // set_parlay_leg: admin only, cap at most 100 %.
    let ta = Pubkey::new_unique();
    let usdc = env.usdc;
    env.token_account_of(ta, &usdc, &auth.pubkey(), 1_000 * USDC);
    env.svm.airdrop(&auth.pubkey(), 10_000_000_000).unwrap();
    let hash = meta("parlay-config-leg");
    let fund = to_vault_ix(ta, &auth.pubkey(), 100 * USDC);
    let mut extra = vec![2u8];
    let close = env.now() + 3_600;
    extra.extend_from_slice(&close.to_le_bytes());
    extra.extend_from_slice(&(close + 3_600).to_le_bytes());
    extra.extend_from_slice(&hash);
    let call = VenueCall { action: ACTION_MKT_CREATE, amount_in: 100 * USDC, side: 2, min_output: 0, extra };
    let id = venue_id(&hash);
    let ix = env.execute_ix(&auth.pubkey(), &env.relayer.pubkey(), ta, venue_market_pda(id), call);
    let r = env.relayer.insecure_clone();
    ok(env.send(&[fund, ix], &[&auth, &r]));
    let m = env.venue_market(id);
    assert_eq!((m.parlay_leg, m.parlay_leg_cap_bps), (false, 0));
    venue_err(set_leg_by(&mut env, &stranger, id, true, 0), VenueError::NotAdmin);
    venue_err(set_leg(&mut env, id, true, 10_001), VenueError::BadConfig);
    let s = ok(set_leg(&mut env, id, true, 2_500));
    let m = env.venue_market(id);
    assert_eq!((m.parlay_leg, m.parlay_leg_cap_bps), (true, 2_500));
    let ev = decode_events::<parlay::events::ParlayLegSet>(&s.meta.logs);
    assert_eq!((ev[0].market, ev[0].market_id, ev[0].approved, ev[0].cap_bps), (venue_market_pda(id), id, true, 2_500));
    ok(set_leg(&mut env, id, false, 10_000));
    let m = env.venue_market(id);
    assert_eq!((m.parlay_leg, m.parlay_leg_cap_bps), (false, 10_000));
}

// ------------------------------------------------------------------ the SDK twin's vectors

fn vectors() -> serde_json::Value {
    let p = repo_root().join("packages/sdk/test/vectors/parlay.json");
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

fn num<T: std::str::FromStr>(v: &serde_json::Value) -> T
where
    T::Err: std::fmt::Debug,
{
    v.as_str().unwrap_or_else(|| panic!("{v} is not a decimal string")).parse().unwrap()
}

/// The vector's config over the defaults.
fn params_of(c: &serde_json::Value) -> ParlayParams {
    let mut p = ParlayParams::default();
    if let Some(cfg) = c.get("config").and_then(|v| v.as_object()) {
        for (k, v) in cfg {
            match k.as_str() {
                "minStake" => p.min_stake = num(v),
                "maxPayout" => p.max_payout = num(v),
                "feeBps" => p.fee_bps = num(v),
                "maxCombinedOddsBps" => p.max_combined_odds_bps = num(v),
                "legPayoutBps" => p.default_leg_cap_bps = num(v),
                "legMarginBps" | "legExposureCapBps" => {}
                _ => panic!("unknown config key {k}"),
            }
        }
    }
    p
}

/// The vector's `set_parlay_risk`: (leg margin, aggregate cap), 0 when absent.
fn risk_of(c: &serde_json::Value) -> (u16, u16) {
    let get = |k: &str| c.get("config").and_then(|v| v.get(k)).map(num).unwrap_or(0);
    (get("legMarginBps"), get("legExposureCapBps"))
}

struct VLeg {
    id: u64,
    outcome: u8,
    reserves: [u64; 4],
    n: u8,
    cap_bps: u16,
    /// `Market.parlay_exposure`: what the open tickets on the market already pay.
    exposure: u64,
}

fn legs_of(c: &serde_json::Value) -> Vec<VLeg> {
    c["legs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| {
            let r: Vec<u64> = l["reserves"].as_array().unwrap().iter().map(num).collect();
            VLeg {
                id: num(&l["marketId"]),
                outcome: l["outcome"].as_u64().unwrap() as u8,
                reserves: [r[0], r[1], r[2], r[3]],
                n: l["numOutcomes"].as_u64().unwrap() as u8,
                cap_bps: l.get("capBps").map(num).unwrap_or(0),
                exposure: l.get("exposure").map(num).unwrap_or(0),
            }
        })
        .collect()
}

fn refusal_error(code: &str) -> VenueError {
    match code {
        "MinStake" => VenueError::ParlayMinStake,
        "LegCount" => VenueError::ParlayLegCount,
        "DuplicateLeg" => VenueError::ParlayDuplicateLeg,
        "BadOutcome" => VenueError::BadOutcome,
        "LegOdds" => VenueError::ParlayLegOdds,
        "CombinedOdds" => VenueError::ParlayCombinedOdds,
        "Slippage" => VenueError::Slippage,
        "MaxPayout" => VenueError::ParlayMaxPayout,
        "PoolCapacity" => VenueError::ParlayPoolCapacity,
        "LegLiquidity" => VenueError::ParlayLegLiquidity,
        "LegOddsTooLow" => VenueError::ParlayLegOddsTooLow,
        "LegExposure" => VenueError::ParlayLegExposure,
        _ => panic!("unknown refusal {code}"),
    }
}

#[test]
fn twin_vectors_on_the_host_math() {
    let v = vectors();
    let d = &v["defaults"];
    assert_eq!(
        (num::<u64>(&d["minStake"]), num::<u64>(&d["maxPayout"]), num::<u16>(&d["feeBps"])),
        (parlay::DEFAULT_MIN_STAKE, parlay::DEFAULT_MAX_PAYOUT, parlay::DEFAULT_FEE_BPS)
    );
    assert_eq!(
        (num::<u64>(&d["maxCombinedOddsBps"]), num::<u16>(&d["legPayoutBps"])),
        (parlay::MAX_COMBINED_ODDS_BPS, parlay::DEFAULT_LEG_CAP_BPS)
    );
    let buys = v["buys"].as_array().unwrap();
    assert!(buys.len() > 25);
    for c in buys {
        let name = c["name"].as_str().unwrap();
        let p = params_of(c);
        let (leg_margin_bps, leg_exposure_cap_bps) = risk_of(c);
        let lim = math::Limits {
            min_stake: p.min_stake,
            max_payout: p.max_payout,
            fee_bps: p.fee_bps,
            max_combined_odds_bps: p.max_combined_odds_bps,
            leg_margin_bps,
            leg_exposure_cap_bps,
        };
        let inputs: Vec<math::LegInput> = legs_of(c)
            .iter()
            .map(|l| math::LegInput {
                market_id: l.id,
                outcome: l.outcome,
                reserves: l.reserves,
                n: l.n,
                cap_bps: if l.cap_bps == 0 { p.default_leg_cap_bps } else { l.cap_bps },
                exposure: l.exposure,
            })
            .collect();
        let r = math::check_parlay_buy(num(&c["stake"]), &inputs, &lim, num(&c["pool"]), num(&c["exposure"]), num(&c["minPayout"]));
        let e = &c["expect"];
        if let Some(code) = e.get("error") {
            let refusal = r.expect_err(name);
            assert_eq!(refusal.code(), code.as_str().unwrap(), "{name}");
            assert_eq!(refusal.error() as u32, refusal_error(code.as_str().unwrap()) as u32, "{name}");
            continue;
        }
        let (priced, n, q) = r.unwrap_or_else(|x| panic!("{name}: {x:?}"));
        let odds: Vec<u128> = e["legOddsBps"].as_array().unwrap().iter().map(num).collect();
        assert_eq!(priced[..n].iter().map(|l| l.odds_bps).collect::<Vec<_>>(), odds, "{name}");
        assert_eq!(q.combined_odds_bps, num::<u128>(&e["combinedOddsBps"]), "{name}");
        assert_eq!(q.payout, num::<u64>(&e["payout"]), "{name}");
        assert_eq!(q.fee_if_won, num::<u64>(&e["feeIfWon"]), "{name}");
        assert_eq!(q.net_if_won, num::<u64>(&e["netIfWon"]), "{name}");
        assert_eq!(q.max_stake, num::<u128>(&e["maxStake"]), "{name}");
    }
    for c in v["claims"].as_array().unwrap() {
        let status = c["status"].as_u64().unwrap() as u8;
        let (paid, fee) = math::claim_amount(status, num(&c["payout"]), num(&c["stake"]), num(&c["feeBps"])).unwrap();
        assert_eq!(paid, num::<u64>(&c["paid"]));
        if status == PARLAY_WON {
            assert_eq!(paid + fee, num::<u64>(&c["payout"]));
        }
    }
    assert_eq!(math::claim_amount(PARLAY_LOST, 800_000, 200_000, 200), None);
    assert_eq!(math::claim_amount(PARLAY_ACTIVE, 800_000, 200_000, 200), None);
    for s in v["settle"].as_array().unwrap() {
        let states: Vec<u8> = s["legStates"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u8).collect();
        assert_eq!(math::settle_status(&states), s["status"].as_u64().unwrap() as u8, "{states:?}");
    }
}

#[test]
fn twin_vectors_on_chain() {
    let v = vectors();
    let mut w = PW::new(ParlayParams::default(), 0);
    let mut accepted = 0;
    let mut refused = 0;
    for c in v["buys"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let p = params_of(c);
        ok(set_parlay_config(&mut w.env, p.clone()));
        let (margin, cap) = risk_of(c);
        ok(set_parlay_risk(&mut w.env, margin, cap));
        // Fresh markets for this case, one per distinct vector market id, with the vector's reserves and cap.
        let mut ids: HashMap<u64, u64> = HashMap::new();
        let vlegs = legs_of(c);
        for l in &vlegs {
            if ids.contains_key(&l.id) {
                continue;
            }
            let id = w.market(l.n, 100 * USDC, 86_400);
            write_reserves(&mut w.env, id, l.reserves);
            write_exposure(&mut w.env, id, l.exposure);
            ok(set_leg(&mut w.env, id, true, l.cap_bps));
            ids.insert(l.id, id);
        }
        write_pool(&mut w.env, num(&c["pool"]), num(&c["exposure"]));
        w.solvent();
        let legs: Vec<(u64, u8)> = vlegs.iter().map(|l| (ids[&l.id], l.outcome)).collect();
        let stake: u64 = num(&c["stake"]);
        let (r, ticket) = w.buy(&legs, stake, num(&c["minPayout"]));
        let e = &c["expect"];
        if let Some(code) = e.get("error") {
            let f = assert_failed(r);
            let want = refusal_error(code.as_str().unwrap());
            assert_eq!(f.code(), Some(venue_code_of(want)), "{name}: expected {want:?}, got {:?}", f.err);
            assert!(!w.env.exists(&ticket), "{name}");
            refused += 1;
            continue;
        }
        let s = r.unwrap_or_else(|f| panic!("{name}: {:?}\n{}", f.err, f.logs.join("\n")));
        let t = w.ticket(&ticket);
        let odds: Vec<u64> = e["legOddsBps"].as_array().unwrap().iter().map(num).collect();
        assert_eq!(t.legs().iter().map(|l| l.odds_bps).collect::<Vec<_>>(), odds, "{name}");
        assert_eq!(t.combined_odds_bps, num::<u64>(&e["combinedOddsBps"]), "{name}");
        assert_eq!(t.payout, num::<u64>(&e["payout"]), "{name}");
        assert_eq!((t.stake, t.fee_bps), (stake, p.fee_bps), "{name}");
        assert_eq!(math::win_fee(t.payout, t.fee_bps), num::<u64>(&e["feeIfWon"]), "{name}");
        assert_eq!(result_of(&s).0, t.payout, "{name}");
        let g = w.globals();
        assert_eq!((g.pool, g.exposure), (num::<u64>(&c["pool"]) + stake, num::<u64>(&c["exposure"]) + t.payout), "{name}");
        // Each leg booked the payout on top of what its market already carried.
        for l in &vlegs {
            assert_eq!(w.env.venue_market(ids[&l.id]).parlay_exposure, l.exposure + t.payout, "{name}");
        }
        accepted += 1;
    }
    assert!(accepted >= 25 && refused >= 21, "accepted {accepted}, refused {refused}");
}
