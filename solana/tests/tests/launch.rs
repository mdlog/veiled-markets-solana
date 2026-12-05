//! Private crowd-seeded launches (docs/solana/LAUNCH-DESIGN.md §2, the minimal cut) on the venue alone, with a test
//! keypair as the caller authority (as in `evidence.rs`): `propose_launch`, `graduate_launch`, `cancel_launch`, and the
//! private pledge, withdrawal and exit through `execute` on turbo's codes (§4 "Alias"): TURBO_BET against a Launch
//! pledges, TURBO_CLAIM against it withdraws, TURBO_CLAIM against its graduated Market exits. The venue's books with
//! launches: `vault = Σ market books + Σ round holdings + Σ pledged of every launch not graduated`. The SDK twin's
//! vectors (`packages/sdk/test/vectors/launch.json`) are written by `sdk_vectors` (`LAUNCH_VECTORS_OUT=<file>`) and
//! checked against the file otherwise.
mod parlay_common;
mod turbo_common;

use parlay_common::*;
use venue::events::MarketCreated;
use venue::launch::events::{LaunchCancelled, LaunchExited, LaunchGraduated, LaunchPledged, LaunchProposed, LaunchWithdrawn};
use venue::launch::math;
use venue::launch::{
    Launch, LAUNCH_ACCOUNT_LEN, LAUNCH_CANCELLED, LAUNCH_FUNDING, LAUNCH_GRADUATED, LAUNCH_MAX_FUNDING, LAUNCH_MIN_FUNDING,
    LP_RATE_ONE,
};
use venue::LaunchParams;

const DAY: i64 = 86_400;
/// Anchor's AccountDiscriminatorMismatch: turbo's refusal of any account that is not a round, as before the alias.
const NOT_A_ROUND: u32 = 3002;
/// The §2.3 worked example: A pledges 40 Yes, B 25 No, C 10 Yes and 30 No (Y = 50, N = 55).
const WORKED: [(u8, u64); 4] = [(YES, 40 * USDC), (NO, 25 * USDC), (YES, 10 * USDC), (NO, 30 * USDC)];

fn launch_pda(id: u64) -> Pubkey {
    venue::launch::launch_address(id).0
}

fn launch_of(env: &Env, id: u64) -> Launch {
    let a = env.svm.get_account(&launch_pda(id)).unwrap_or_else(|| panic!("launch {id} was not proposed"));
    Launch::try_deserialize(&mut a.data.as_slice()).unwrap()
}

/// The venue's books with launches: every market's credits, fee pots, bonds and resolver reward, every open round's
/// holdings, and the pledges of every launch not graduated (funding, expired or cancelled) equal the vault. A
/// graduated launch's pledges are its market's books.
#[track_caller]
fn check_books(env: &Env, markets: &[u64], launches: &[u64], rounds: &[Pubkey]) {
    let mut sum = 0u128;
    for &id in markets {
        let m = env.venue_market(id);
        sum += m.market_credits as u128 + m.protocol_fees as u128 + m.bond_pool as u128 + m.resolver_reward as u128;
    }
    for &id in launches {
        let l = launch_of(env, id);
        if l.status != LAUNCH_GRADUATED {
            sum += l.pledged[0] as u128 + l.pledged[1] as u128;
        }
    }
    for key in rounds {
        if env.exists(key) {
            sum += turbo_common::held(&turbo_common::round(env, *key)) as u128;
        }
    }
    assert_eq!(sum, env.vault() as u128, "Σ market books + Σ rounds + Σ pledged of launches not graduated != vault");
}

/// Terms inside every bound: funding `funding_in` s from `now`, the close `close_after` s after the funding deadline,
/// the resolution deadline `resolution_after` s after the close.
fn terms_at(now: i64, label: &str, funding_in: i64, close_after: i64, resolution_after: i64, threshold: u64) -> LaunchParams {
    let funding_deadline = now + funding_in;
    let close_ts = funding_deadline + close_after;
    LaunchParams { metadata_hash: meta(label), close_ts, resolution_deadline: close_ts + resolution_after, funding_deadline, threshold }
}

fn propose_ix_at(payer: &Pubkey, p: &LaunchParams, launch: Pubkey, market: Pubkey) -> Instruction {
    admin_ix(
        venue::accounts::ProposeLaunch { payer: *payer, config: VENUE_CONFIG, launch, market, system_program: SYSTEM },
        venue::instruction::ProposeLaunch { params: p.clone() },
    )
}

fn propose_ix(payer: &Pubkey, p: &LaunchParams) -> Instruction {
    let id = venue_id(&p.metadata_hash);
    propose_ix_at(payer, p, launch_pda(id), venue_market_pda(id))
}

fn graduate_ix_at(payer: &Pubkey, launch: Pubkey, market: Pubkey) -> Instruction {
    admin_ix(
        venue::accounts::GraduateLaunch { payer: *payer, config: VENUE_CONFIG, launch, market, system_program: SYSTEM },
        venue::instruction::GraduateLaunch {},
    )
}

fn cancel_ix(admin: &Pubkey, id: u64) -> Instruction {
    admin_ix(venue::accounts::CancelLaunch { admin: *admin, config: VENUE_CONFIG, launch: launch_pda(id) }, venue::instruction::CancelLaunch {})
}

fn call(action: u8, amount_in: u64, side: u8) -> VenueCall {
    VenueCall { action, amount_in, side, min_output: 0, extra: vec![] }
}

/// Test-only: `VenueConfig.winner_claim_priority` (0 in the test config; the timelocked update is tested elsewhere).
fn set_winner_priority(env: &mut Env, secs: i64) {
    let mut a = env.svm.get_account(&VENUE_CONFIG).unwrap();
    let mut c = VenueConfig::try_deserialize(&mut a.data.as_slice()).unwrap();
    c.winner_claim_priority = secs;
    let mut data = vec![];
    c.try_serialize(&mut data).unwrap();
    a.data[..data.len()].copy_from_slice(&data);
    env.svm.set_account(VENUE_CONFIG, a).unwrap();
}

/// The venue alone, with a test keypair as its caller authority (as `veiled`'s Authority PDA would be).
struct LW {
    env: Env,
    auth: Keypair,
    auth_usdc: Pubkey,
    markets: Vec<u64>,
    launches: Vec<u64>,
    rounds: Vec<Pubkey>,
}

impl LW {
    fn new() -> LW {
        let mut env = Env::new();
        let auth = Keypair::new();
        env.svm.airdrop(&auth.pubkey(), 100_000_000_000).unwrap();
        let auth_usdc = Pubkey::new_unique();
        let usdc = env.usdc;
        env.token_account_of(auth_usdc, &usdc, &auth.pubkey(), 10_000_000 * USDC);
        ok(env.venue_initialize(auth.pubkey()));
        LW { env, auth, auth_usdc, markets: vec![], launches: vec![], rounds: vec![] }
    }

    #[track_caller]
    fn books(&self) {
        check_books(&self.env, &self.markets, &self.launches, &self.rounds);
    }

    fn now(&self) -> i64 {
        self.env.now()
    }

    fn launch(&self, id: u64) -> Launch {
        launch_of(&self.env, id)
    }

    /// Funding for a day, trading for a week after it, the resolution deadline a day after the close.
    fn terms(&self, label: &str, threshold: u64) -> LaunchParams {
        terms_at(self.now(), label, DAY, 7 * DAY, DAY, threshold)
    }

    fn send_ix(&mut self, ix: Instruction, signer: &Keypair) -> Res {
        let r = self.env.send(&[ix], &[signer]);
        self.books();
        r
    }

    fn propose_by(&mut self, payer: &Keypair, p: &LaunchParams) -> Res {
        let r = self.env.send(&[propose_ix(&payer.pubkey(), p)], &[payer]);
        if r.is_ok() {
            self.launches.push(venue_id(&p.metadata_hash));
        }
        self.books();
        r
    }

    /// `propose_launch` paid by the relayer (the API's path).
    fn propose(&mut self, p: &LaunchParams) -> Res {
        let relayer = self.env.relayer.insecure_clone();
        self.propose_by(&relayer, p)
    }

    /// A launch with the default terms and a 100 USDC threshold: its market id.
    fn proposed(&mut self, label: &str) -> u64 {
        let p = self.terms(label, 100 * USDC);
        ok(self.propose(&p));
        venue_id(&p.metadata_hash)
    }

    /// A launch with `pledges` made.
    fn funded(&mut self, label: &str, pledges: &[(u8, u64)]) -> u64 {
        let id = self.proposed(label);
        for &(side, amount) in pledges {
            ok(self.pledge(id, side, amount));
        }
        id
    }

    /// A launch with `pledges` made, then graduated.
    fn graduated(&mut self, label: &str, pledges: &[(u8, u64)]) -> u64 {
        let id = self.funded(label, pledges);
        ok(self.graduate(id));
        id
    }

    /// `execute` against `account` as the caller authority, with `fund` USDC moved into the vault first in the same
    /// transaction (what `veiled` does before a USDC-spending action), so a refused call moves nothing.
    fn exec(&mut self, account: Pubkey, c: VenueCall, fund: u64) -> Res {
        let mut ixs = vec![];
        if fund > 0 {
            ixs.push(to_vault_ix(self.auth_usdc, &self.auth.pubkey(), fund));
        }
        ixs.push(self.env.execute_ix(&self.auth.pubkey(), &self.env.relayer.pubkey(), self.auth_usdc, account, c));
        let (a, r) = (self.auth.insecure_clone(), self.env.relayer.insecure_clone());
        let res = self.env.send(&ixs, &[&a, &r]);
        self.books();
        res
    }

    /// LAUNCH_PLEDGE: TURBO_BET of `amount` on `side` against the launch.
    fn pledge(&mut self, id: u64, side: u8, amount: u64) -> Res {
        self.exec(launch_pda(id), call(ACTION_TURBO_BET, amount, side), amount)
    }

    /// LAUNCH_WITHDRAW: TURBO_CLAIM of `amount` launch units against the launch.
    fn withdraw(&mut self, id: u64, side: u8, amount: u64) -> Res {
        self.exec(launch_pda(id), call(ACTION_TURBO_CLAIM, amount, side), 0)
    }

    /// LAUNCH_EXIT: TURBO_CLAIM of `units` launch units against the graduated market.
    fn exit(&mut self, id: u64, side: u8, units: u64) -> Res {
        self.exec(venue_market_pda(id), call(ACTION_TURBO_CLAIM, units, side), 0)
    }

    /// An exit that must pay: `(shares part, LP part)` from its event, checked against the return data and the
    /// caller's USDC.
    #[track_caller]
    fn exit_ok(&mut self, id: u64, side: u8, units: u64) -> (u64, u64) {
        let b0 = self.env.balance(&self.auth_usdc);
        let s = ok(self.exit(id, side, units));
        let ev = decode_events::<LaunchExited>(&s.meta.logs);
        assert_eq!(ev.len(), 1);
        let e = &ev[0];
        assert_eq!((e.market, e.side, e.units), (venue_market_pda(id), side, units));
        let total = e.shares_paid + e.lp_paid;
        assert_eq!(result_of(&s), (total, total));
        assert_eq!(self.env.balance(&self.auth_usdc) - b0, total);
        (e.shares_paid, e.lp_paid)
    }

    fn graduate_by(&mut self, payer: &Keypair, id: u64) -> Res {
        let r = self.env.send(&[graduate_ix_at(&payer.pubkey(), launch_pda(id), venue_market_pda(id))], &[payer]);
        if r.is_ok() {
            self.markets.push(id);
        }
        self.books();
        r
    }

    /// `graduate_launch` by anyone (here the relayer).
    fn graduate(&mut self, id: u64) -> Res {
        let relayer = self.env.relayer.insecure_clone();
        self.graduate_by(&relayer, id)
    }

    fn cancel_by(&mut self, signer: &Keypair, id: u64) -> Res {
        self.send_ix(cancel_ix(&signer.pubkey(), id), signer)
    }

    fn cancel(&mut self, id: u64) -> Res {
        let admin = self.env.admin.insecure_clone();
        self.cancel_by(&admin, id)
    }

    /// MKT_CREATE of `hash` with 100 USDC, as any market is created today.
    fn create_market(&mut self, hash: [u8; 32], close_in: i64) -> u64 {
        let id = venue_id(&hash);
        let close_ts = self.now() + close_in;
        let mut extra = vec![2u8];
        extra.extend_from_slice(&close_ts.to_le_bytes());
        extra.extend_from_slice(&(close_ts + 3_600).to_le_bytes());
        extra.extend_from_slice(&hash);
        let c = VenueCall { action: ACTION_MKT_CREATE, amount_in: 100 * USDC, side: 2, min_output: 0, extra };
        self.markets.push(id);
        ok(self.exec(venue_market_pda(id), c, 100 * USDC));
        id
    }

    /// A market action of the caller authority: `(minted, usdc_out)`.
    fn trade(&mut self, id: u64, action: u8, amount: u64, side: u8) -> (u64, u64) {
        let fund = if action == ACTION_MKT_BUY || action == ACTION_LP_ADD { amount } else { 0 };
        result_of(&ok(self.exec(venue_market_pda(id), call(action, amount, side), fund)))
    }
}

/// The §2.3 worked example's launch, funded (not graduated).
fn worked_example(w: &mut LW, label: &str) -> u64 {
    w.funded(label, &WORKED)
}

/// Every order of `0..n`.
fn orders(n: usize) -> Vec<Vec<usize>> {
    if n == 0 {
        return vec![vec![]];
    }
    let mut out = vec![];
    for rest in orders(n - 1) {
        for at in 0..=rest.len() {
            let mut o = rest.clone();
            o.insert(at, n - 1);
            out.push(o);
        }
    }
    out
}

// ------------------------------------------------------------------ layout

#[test]
fn launch_layout_is_the_contract() {
    let mut w = LW::new();
    let p = w.terms("layout", 100 * USDC);
    let id = venue_id(&p.metadata_hash);
    let relayer = w.env.relayer.pubkey();
    let s = ok(w.propose(&p));
    let ev = decode_events::<LaunchProposed>(&s.meta.logs);
    assert_eq!(ev.len(), 1);
    let e = &ev[0];
    assert_eq!((e.launch, e.market_id, e.metadata_hash, e.proposer), (launch_pda(id), id, p.metadata_hash, relayer));
    assert_eq!((e.close_ts, e.resolution_deadline, e.funding_deadline, e.threshold), (p.close_ts, p.resolution_deadline, p.funding_deadline, p.threshold));
    ok(w.pledge(id, YES, 60 * USDC));
    ok(w.pledge(id, NO, 45 * USDC));
    let raw = w.env.svm.get_account(&launch_pda(id)).unwrap();
    assert_eq!(raw.owner, VENUE);
    assert_eq!((raw.data.len(), LAUNCH_ACCOUNT_LEN, 8 + Launch::INIT_SPACE), (190, 190, 190));
    let d = &raw.data;
    let u64_at = |o: usize| u64::from_le_bytes(d[o..o + 8].try_into().unwrap());
    let i64_at = |o: usize| i64::from_le_bytes(d[o..o + 8].try_into().unwrap());
    assert_eq!(&d[..8], Launch::DISCRIMINATOR);
    // The contract's Borsh order: market_id at 8, where Market.id sits, so `veiled` reads the note asset unchanged.
    assert_eq!(u64_at(8), id);
    let (_, bump) = venue::launch::launch_address(id);
    assert_eq!((d[16], d[17]), (bump, LAUNCH_FUNDING));
    assert_eq!(d[18..50], p.metadata_hash);
    assert_eq!((i64_at(50), i64_at(58), i64_at(66)), (p.close_ts, p.resolution_deadline, p.funding_deadline));
    assert_eq!((u64_at(74), u64_at(82), u64_at(90)), (100 * USDC, 60 * USDC, 45 * USDC));
    assert_eq!(u32::from_le_bytes(d[98..102].try_into().unwrap()), 2);
    assert_eq!(d[102..134], relayer.to_bytes());
    assert_eq!((i64_at(134), i64_at(142), u64_at(150)), (w.now(), 0, 0));
    assert!(d[158..190].iter().all(|&b| b == 0), "reserved is zero");
    // Graduated: status, graduated_at and launch_fee; the market's last 8 bytes are its LP rates (u32 LE per side).
    ok(w.graduate(id));
    let d = w.env.svm.get_account(&launch_pda(id)).unwrap().data;
    let g = math::graduation([60 * USDC, 45 * USDC]).unwrap();
    assert_eq!(d[17], LAUNCH_GRADUATED);
    assert_eq!(i64::from_le_bytes(d[142..150].try_into().unwrap()), w.now());
    assert_eq!(u64::from_le_bytes(d[150..158].try_into().unwrap()), g.launch_fee);
    let md = w.env.svm.get_account(&venue_market_pda(id)).unwrap().data;
    assert_eq!(md.len(), 472);
    assert_eq!(u32::from_le_bytes(md[464..468].try_into().unwrap()), g.lp_rate[0]);
    assert_eq!(u32::from_le_bytes(md[468..472].try_into().unwrap()), g.lp_rate[1]);
    assert_eq!(w.env.venue_market(id).launch_lp_rate, g.lp_rate);
}

// ------------------------------------------------------------------ propose_launch

#[test]
fn propose_bounds() {
    let mut w = LW::new();
    let now = w.now();
    let t = |label: &str, funding_in: i64, close_after: i64, resolution_after: i64| terms_at(now, label, funding_in, close_after, resolution_after, 100 * USDC);
    // A zero metadata hash.
    let mut p = t("zero", DAY, 7 * DAY, DAY);
    p.metadata_hash = [0; 32];
    venue_err(w.propose(&p), VenueError::BadMetadataHash);
    // The funding deadline: 1 hour to 14 days from now, both ends included.
    for f in [-1, 0, LAUNCH_MIN_FUNDING - 1, LAUNCH_MAX_FUNDING + 1] {
        venue_err(w.propose(&t("funding-out", f, 7 * DAY, DAY)), VenueError::LaunchBadFunding);
    }
    ok(w.propose(&t("funding-min", LAUNCH_MIN_FUNDING, 7 * DAY, DAY)));
    ok(w.propose(&t("funding-max", LAUNCH_MAX_FUNDING, 7 * DAY, DAY)));
    // The close: at least an hour after the funding deadline (a graduation before it always trades that long), and
    // no further than MKT_CREATE's limit from now.
    venue_err(w.propose(&t("close-early", DAY, 3_599, DAY)), VenueError::BadCloseTime);
    ok(w.propose(&t("close-min", DAY, 3_600, DAY)));
    venue_err(w.propose(&t("close-late", DAY, 365 * DAY + 1, DAY)), VenueError::BadCloseTime);
    ok(w.propose(&t("close-max", DAY, 365 * DAY, DAY)));
    // The resolution delay: 2 × vote window + dispute window (2,700 s here) to 90 days, as MKT_CREATE's.
    venue_err(w.propose(&t("resolution-short", DAY, 7 * DAY, 2_699)), VenueError::BadResolutionDeadline);
    ok(w.propose(&t("resolution-min", DAY, 7 * DAY, 2_700)));
    venue_err(w.propose(&t("resolution-long", DAY, 7 * DAY, 90 * DAY + 1)), VenueError::BadResolutionDeadline);
    ok(w.propose(&t("resolution-max", DAY, 7 * DAY, 90 * DAY)));
    // The threshold: 100 USDC, and enough that its 5 % covers the creation fee.
    let mut p = t("threshold", DAY, 7 * DAY, DAY);
    p.threshold = 100 * USDC - 1;
    venue_err(w.propose(&p), VenueError::LaunchBadThreshold);
    let admin = w.env.admin.insecure_clone();
    ok(w.env.venue_set_creation_fee(&admin, 10 * USDC));
    p.threshold = 200 * USDC - 1;
    venue_err(w.propose(&p), VenueError::LaunchBadThreshold);
    p.threshold = 200 * USDC;
    ok(w.propose(&p));
    // Proposed once only.
    venue_err(w.propose(&p), VenueError::LaunchExists);
    // The accounts: the launch and market PDAs of the hash's id.
    let mut p = t("accounts", DAY, 7 * DAY, DAY);
    p.threshold = 200 * USDC;
    let id = venue_id(&p.metadata_hash);
    let relayer = w.env.relayer.insecure_clone();
    let ix = propose_ix_at(&relayer.pubkey(), &p, launch_pda(id), venue_market_pda(id + 1));
    venue_err(w.send_ix(ix, &relayer), VenueError::BadMarketId);
    let ix = propose_ix_at(&relayer.pubkey(), &p, launch_pda(id + 1), venue_market_pda(id));
    venue_err(w.send_ix(ix, &relayer), VenueError::LaunchMismatch);
    // MKT_CREATE of the same metadata got there first.
    let taken = t("taken", DAY, 7 * DAY, DAY);
    w.create_market(taken.metadata_hash, 7 * DAY);
    venue_err(w.propose(&taken), VenueError::MarketExists);
    // PAUSE_CREATE stops proposals.
    set_paused(&mut w.env, true, venue::PAUSE_CREATE);
    venue_err(w.propose(&p), VenueError::Paused);
    set_paused(&mut w.env, false, venue::PAUSE_CREATE);
    // Anyone may pay for one; the payer is the proposer.
    let (anyone, _) = w.env.venue_caller(0);
    ok(w.propose_by(&anyone, &p));
    assert_eq!(w.launch(id).proposer, anyone.pubkey());
}

#[test]
fn propose_survives_a_prefunded_launch_address() {
    let mut w = LW::new();
    let p = w.terms("prefunded", 100 * USDC);
    let id = venue_id(&p.metadata_hash);
    // The address is public once the metadata is: lamports sent there first cannot block the launch.
    w.env.svm.airdrop(&launch_pda(id), 1_000_000).unwrap();
    ok(w.propose(&p));
    let l = w.launch(id);
    assert_eq!((l.market_id, l.status, l.threshold), (id, LAUNCH_FUNDING, 100 * USDC));
}

// ------------------------------------------------------------------ pledge

#[test]
fn pledge_rules_and_totals() {
    let mut w = LW::new();
    let id = w.proposed("pledges");
    let acct = launch_pda(id);
    for side in [0u8, 3] {
        venue_err(w.pledge(id, side, USDC), VenueError::BadOutcome);
    }
    venue_err(w.pledge(id, YES, USDC - 1), VenueError::LaunchMinPledge);
    // As turbo: min_output is 0 and there are no extra bytes.
    let mut c = call(ACTION_TURBO_BET, USDC, YES);
    c.min_output = 1;
    venue_err(w.exec(acct, c, USDC), VenueError::BadExtra);
    let mut c = call(ACTION_TURBO_BET, USDC, YES);
    c.extra = vec![0];
    venue_err(w.exec(acct, c, USDC), VenueError::BadExtra);
    // The caller's own USDC account, as every venue action.
    let other = Pubkey::new_unique();
    let usdc = w.env.usdc;
    w.env.token_account_of(other, &usdc, &Pubkey::new_unique(), 0);
    let fund = to_vault_ix(w.auth_usdc, &w.auth.pubkey(), USDC);
    let ix = w.env.execute_ix(&w.auth.pubkey(), &w.env.relayer.pubkey(), other, acct, call(ACTION_TURBO_BET, USDC, YES));
    let (a, r) = (w.auth.insecure_clone(), w.env.relayer.insecure_clone());
    venue_err(w.env.send(&[fund, ix], &[&a, &r]), VenueError::BadTokenAccount);
    // A pledge mints its amount (the launch note) and moves nothing out; the totals follow.
    let s = ok(w.pledge(id, YES, 40 * USDC));
    assert_eq!(result_of(&s), (40 * USDC, 0));
    let ev = decode_events::<LaunchPledged>(&s.meta.logs);
    assert_eq!(ev.len(), 1);
    assert_eq!((ev[0].launch, ev[0].side, ev[0].amount, ev[0].pledged), (acct, YES, 40 * USDC, [40 * USDC, 0]));
    ok(w.pledge(id, NO, 25 * USDC));
    ok(w.pledge(id, YES, 10 * USDC));
    ok(w.pledge(id, NO, USDC));
    let l = w.launch(id);
    assert_eq!((l.pledged, l.pledge_count), ([50 * USDC, 26 * USDC], 4));
    assert_eq!(w.env.vault(), 76 * USDC);
    // PAUSE_CREATE stops pledges; turbo's own pause does not (a launch is not a round).
    set_paused(&mut w.env, true, venue::PAUSE_CREATE);
    venue_err(w.pledge(id, YES, USDC), VenueError::Paused);
    set_paused(&mut w.env, false, venue::PAUSE_CREATE);
    set_paused(&mut w.env, true, venue::PAUSE_TURBO);
    ok(w.pledge(id, YES, USDC));
    set_paused(&mut w.env, false, venue::PAUSE_TURBO);
    // The funding deadline ends pledging.
    w.env.set_time(l.funding_deadline - 1);
    ok(w.pledge(id, NO, USDC));
    w.env.set_time(l.funding_deadline);
    venue_err(w.pledge(id, NO, USDC), VenueError::LaunchExpired);
    // Graduated or cancelled launches take no pledges.
    let g = w.graduated("pledges-graduated", &[(YES, 50 * USDC), (NO, 50 * USDC)]);
    venue_err(w.pledge(g, YES, USDC), VenueError::LaunchNotFunding);
    let c = w.funded("pledges-cancelled", &[(YES, USDC)]);
    ok(w.cancel(c));
    venue_err(w.pledge(c, YES, USDC), VenueError::LaunchNotFunding);
}

// ------------------------------------------------------------------ withdraw

#[test]
fn withdraw_while_funding_expired_or_cancelled_never_once_graduated() {
    let mut w = LW::new();
    let id = w.funded("withdraw", &[(YES, 30 * USDC), (NO, 20 * USDC)]);
    let acct = launch_pda(id);
    let b0 = w.env.balance(&w.auth_usdc);
    let s = ok(w.withdraw(id, YES, 10 * USDC));
    assert_eq!(result_of(&s), (10 * USDC, 10 * USDC), "1:1 back to USDC");
    assert_eq!(w.env.balance(&w.auth_usdc) - b0, 10 * USDC);
    let ev = decode_events::<LaunchWithdrawn>(&s.meta.logs);
    assert_eq!((ev[0].launch, ev[0].side, ev[0].amount, ev[0].pledged), (acct, YES, 10 * USDC, [20 * USDC, 20 * USDC]));
    venue_err(w.withdraw(id, NO, 20 * USDC + 1), VenueError::LaunchOverWithdraw);
    venue_err(w.withdraw(id, YES, 0), VenueError::BelowMinTrade);
    for side in [0u8, 3] {
        venue_err(w.withdraw(id, side, USDC), VenueError::BadOutcome);
    }
    // Never paused (D-8).
    set_paused(&mut w.env, true, venue::PAUSE_ALL);
    ok(w.withdraw(id, NO, 5 * USDC));
    set_paused(&mut w.env, false, venue::PAUSE_ALL);
    // Expired (nobody graduated in time): every pledge comes back in full.
    let l = w.launch(id);
    w.env.set_time(l.funding_deadline + DAY);
    venue_err(w.graduate(id), VenueError::LaunchExpired);
    ok(w.withdraw(id, YES, 20 * USDC));
    ok(w.withdraw(id, NO, 15 * USDC));
    assert_eq!(w.launch(id).pledged, [0, 0]);
    assert_eq!(w.env.vault(), 0);
    // Cancelled: the same.
    let c = w.funded("withdraw-cancelled", &[(YES, 7 * USDC), (NO, 3 * USDC)]);
    ok(w.cancel(c));
    ok(w.withdraw(c, YES, 7 * USDC));
    ok(w.withdraw(c, NO, 3 * USDC));
    // Graduated: the value is in the market now, and leaves through an exit once it is final.
    let g = w.graduated("withdraw-graduated", &[(YES, 60 * USDC), (NO, 60 * USDC)]);
    venue_err(w.withdraw(g, YES, USDC), VenueError::LaunchAlreadyGraduated);
}

#[test]
fn a_copy_of_a_launch_or_its_market_elsewhere_is_refused() {
    let mut w = LW::new();
    let id = w.graduated("copies", &[(YES, 60 * USDC), (NO, 40 * USDC)]);
    let fake = Pubkey::new_unique();
    let data = w.env.svm.get_account(&launch_pda(id)).unwrap().data;
    w.env.put(fake, data, VENUE);
    venue_err(w.exec(fake, call(ACTION_TURBO_BET, USDC, YES), USDC), VenueError::LaunchMismatch);
    venue_err(w.exec(fake, call(ACTION_TURBO_CLAIM, USDC, YES), 0), VenueError::LaunchMismatch);
    resolve(&mut w.env, id, YES);
    let data = w.env.svm.get_account(&venue_market_pda(id)).unwrap().data;
    let fake = Pubkey::new_unique();
    w.env.put(fake, data, VENUE);
    venue_err(w.exec(fake, call(ACTION_TURBO_CLAIM, USDC, YES), 0), VenueError::MarketMismatch);
    w.exit_ok(id, YES, 60 * USDC);
}

// ------------------------------------------------------------------ cancel_launch

#[test]
fn cancel_is_the_admins_while_funding() {
    let mut w = LW::new();
    let id = w.funded("cancel", &[(YES, 10 * USDC)]);
    let (stranger, _) = w.env.venue_caller(0);
    venue_err(w.cancel_by(&stranger, id), VenueError::NotAdmin);
    let s = ok(w.cancel(id));
    let ev = decode_events::<LaunchCancelled>(&s.meta.logs);
    assert_eq!((ev[0].launch, ev[0].admin, ev[0].pledged), (launch_pda(id), w.env.admin.pubkey(), [10 * USDC, 0]));
    assert_eq!(w.launch(id).status, LAUNCH_CANCELLED);
    venue_err(w.cancel(id), VenueError::LaunchNotFunding);
    // A cancelled launch never graduates, even past its threshold.
    venue_err(w.graduate(id), VenueError::LaunchNotFunding);
    // An expired launch is still funding: the admin may cancel it.
    let e = w.proposed("cancel-expired");
    w.env.set_time(w.launch(e).funding_deadline + 1);
    ok(w.cancel(e));
    // A graduated one is a market: its cancellation is the market's (cancel_market), not the launch's.
    let g = w.graduated("cancel-graduated", &[(YES, 50 * USDC), (NO, 50 * USDC)]);
    venue_err(w.cancel(g), VenueError::LaunchNotFunding);
}

// ------------------------------------------------------------------ graduate_launch

#[test]
fn graduate_refusals() {
    let mut w = LW::new();
    let id = w.proposed("graduate-refusals");
    venue_err(w.graduate(id), VenueError::LaunchBelowThreshold);
    ok(w.pledge(id, YES, 95 * USDC));
    ok(w.pledge(id, NO, 4 * USDC));
    venue_err(w.graduate(id), VenueError::LaunchBelowThreshold);
    // 100 gross with No at 5 %: enough; 4.95 % (5 of 101) is not.
    ok(w.pledge(id, YES, USDC));
    ok(w.pledge(id, NO, USDC));
    venue_err(w.graduate(id), VenueError::LaunchSideTooSmall);
    ok(w.withdraw(id, YES, USDC));
    // The market PDA of the launch's id, nothing else.
    let relayer = w.env.relayer.insecure_clone();
    let ix = graduate_ix_at(&relayer.pubkey(), launch_pda(id), venue_market_pda(id + 1));
    venue_err(w.send_ix(ix, &relayer), VenueError::BadMarketId);
    // PAUSE_CREATE stops graduation.
    set_paused(&mut w.env, true, venue::PAUSE_CREATE);
    venue_err(w.graduate(id), VenueError::Paused);
    set_paused(&mut w.env, false, venue::PAUSE_CREATE);
    // Not at or after the funding deadline.
    let l = w.launch(id);
    w.env.set_time(l.funding_deadline);
    venue_err(w.graduate(id), VenueError::LaunchExpired);
    w.env.set_time(l.funding_deadline - 1);
    ok(w.graduate(id));
    assert_eq!(w.env.venue_market(id).outcome_shares[..2], [90_250_000, 4_750_000]);
    venue_err(w.graduate(id), VenueError::LaunchNotFunding);
}

#[test]
fn a_direct_create_of_the_same_hash_blocks_graduation_and_pledgers_withdraw() {
    let mut w = LW::new();
    let p = w.terms("front-run", 100 * USDC);
    let id = venue_id(&p.metadata_hash);
    ok(w.propose(&p));
    ok(w.pledge(id, YES, 60 * USDC));
    ok(w.pledge(id, NO, 60 * USDC));
    // MKT_CREATE never sees the launch: it cannot be stopped on chain, so graduation fails (design §2.6).
    w.create_market(p.metadata_hash, 7 * DAY);
    venue_err(w.graduate(id), VenueError::MarketExists);
    // The market is not launched: a claim of a launch note against it is turbo's refusal, as before.
    assert!(!w.env.venue_market(id).is_launched());
    assert_code(w.exit(id, YES, USDC), NOT_A_ROUND);
    // Pledgers withdraw against the launch, in full.
    ok(w.withdraw(id, YES, 60 * USDC));
    ok(w.withdraw(id, NO, 60 * USDC));
    ok(w.cancel(id));
}

#[test]
fn graduation_opens_the_market_of_the_design() {
    let mut w = LW::new();
    let id = worked_example(&mut w, "graduation");
    let l = w.launch(id);
    // Anyone may graduate, and lamports sent to the market's address first cannot block it.
    w.env.svm.airdrop(&venue_market_pda(id), 1_000_000).unwrap();
    let (anyone, _) = w.env.venue_caller(0);
    let s = ok(w.graduate_by(&anyone, id));
    let m = w.env.venue_market(id);
    // §2.3: Y = 50, N = 55; fee 2.5 + 2.75; Y' = 47.5, N' = 52.25, A' = 99.75.
    assert_eq!((m.id, m.n, m.status, m.metadata_hash), (id, 2, venue::STATUS_ACTIVE, l.metadata_hash));
    assert_eq!((m.close_ts, m.resolution_deadline, m.created_at), (l.close_ts, l.resolution_deadline, w.now()));
    assert_eq!(m.reserves, [52_250_000, 47_500_000, 0, 0]);
    assert_eq!(m.snap_reserves, m.reserves);
    assert_eq!(m.outcome_shares, [47_500_000, 52_250_000, 0, 0]);
    // Y'²/A' and N'²/A', floored.
    assert_eq!(m.outcome_collateral, [22_619_047, 27_369_047, 0, 0]);
    assert_eq!((m.trader_collateral, m.refunds_owed), (49_988_094, 49_988_094));
    assert_eq!((m.market_credits, m.protocol_fees), (99_750_000, 5_250_000));
    assert_eq!((m.total_lp, m.founder_lp), (99_750_000, 99_750_000));
    assert_eq!(m.launch_lp_rate, [99_750_000, 90_681_818]);
    assert_eq!((m.creator_fees, m.creator_paid, m.lp_fees, m.trades, m.bond_pool, m.resolver_reward), (0, 0, 0, 0, 0, 0));
    assert!(m.is_launched() && !m.parlay_leg);
    // Solvency at graduation: every outcome's reserve plus shares is the market's credits.
    for k in 0..2 {
        assert_eq!(m.reserves[k] + m.outcome_shares[k], m.market_credits);
    }
    // The opening Yes price is Y'/A' within a basis point.
    let mut out = [0u128; 4];
    let prices = veiled_fpmm::prices_bps(m.reserves.map(|r| r as u128), 2, &mut out).unwrap();
    let want = 47_500_000f64 * 10_000.0 / 99_750_000.0;
    assert!((prices[0] as f64 - want).abs() <= 1.0, "Yes opens at {} bps, want {want:.1}", prices[0]);
    // MarketCreated as MKT_CREATE emits it (the creation fee is the launch fee), then LaunchGraduated.
    let mc = decode_events::<MarketCreated>(&s.meta.logs);
    assert_eq!(mc.len(), 1);
    let e = &mc[0];
    assert_eq!((e.market, e.market_id, e.n, e.metadata_hash), (venue_market_pda(id), id, 2, l.metadata_hash));
    assert_eq!((e.close_ts, e.resolution_deadline, e.liquidity, e.lp, e.creation_fee), (l.close_ts, l.resolution_deadline, 99_750_000, 99_750_000, 5_250_000));
    let lg = decode_events::<LaunchGraduated>(&s.meta.logs);
    assert_eq!(lg.len(), 1);
    let e = &lg[0];
    assert_eq!((e.launch, e.market, e.gross, e.net), (launch_pda(id), venue_market_pda(id), [50 * USDC, 55 * USDC], [47_500_000, 52_250_000]));
    assert_eq!((e.launch_fee, e.reserves), (5_250_000, [52_250_000, 47_500_000, 0, 0]));
    // The launch: graduated, its pledges frozen; the vault holds exactly the market's books.
    let l = w.launch(id);
    assert_eq!((l.status, l.graduated_at, l.launch_fee, l.pledged), (LAUNCH_GRADUATED, w.now(), 5_250_000, [50 * USDC, 55 * USDC]));
    assert_eq!(w.env.vault(), 105 * USDC);
    // A market like any other: it trades.
    let (shares, _) = w.trade(id, ACTION_MKT_BUY, 10 * USDC, NO);
    assert!(shares > 10 * USDC);
}

// ------------------------------------------------------------------ exit

#[test]
fn exits_on_the_worked_example() {
    let mut w = LW::new();
    let id = worked_example(&mut w, "exits");
    ok(w.graduate(id));
    venue_err(w.exit(id, YES, 40 * USDC), VenueError::NotFinal);
    let open = w.env.svm.clone();
    let a_prime = 99_750_000f64;
    let (y, n, y1, n1) = (50e6f64, 55e6f64, 47.5e6f64, 52.25e6f64);
    // Per note, what its shares plus its LP slice are worth (design §2.3), by result.
    let ideal = |side: u8, u: f64, result: u8| -> f64 {
        match result {
            0 => 0.95 * u,
            r if r == side => 0.95 * u + if side == YES { u * n1 / (2.0 * y) } else { u * y1 / (2.0 * n) },
            _ => if side == YES { u * y1 / (2.0 * y) } else { u * n1 / (2.0 * n) },
        }
    };
    for result in [YES, NO, 0] {
        w.env.svm = open.clone();
        if result == 0 {
            cancel(&mut w.env, id);
        } else {
            resolve(&mut w.env, id, result);
        }
        let mut paid = 0u64;
        for (i, &(side, u)) in WORKED.iter().enumerate() {
            let (shares_paid, lp_paid) = w.exit_ok(id, side, u);
            let got = shares_paid + lp_paid;
            paid += got;
            let want = ideal(side, u as f64, result);
            assert!((got as f64 - want).abs() <= 2.0, "result {result}, note {i}: paid {got}, worth {want:.1}");
            if i == 0 && result != 0 {
                // A, first out: 38 shares and 39.9 LP units; 58.9 if Yes wins, 19.0 if No wins.
                assert_eq!((shares_paid, lp_paid), if result == YES { (38_000_000, 20_900_000) } else { (0, 19_000_000) });
            }
            if result != 0 && side != result {
                assert_eq!(shares_paid, 0, "a losing side's exit is its LP slice alone");
            }
        }
        // Everything the pledgers put in, less the launch fee, comes back but for the floors' dust.
        let m = w.env.venue_market(id);
        assert!(a_prime as u64 - paid <= WORKED.len() as u64, "result {result}: paid {paid} of {a_prime}");
        assert_eq!(m.market_credits, a_prime as u64 - paid);
        w.books();
    }
}

#[test]
fn exit_refusals() {
    let mut w = LW::new();
    let id = worked_example(&mut w, "exit-refusals");
    ok(w.graduate(id));
    venue_err(w.exit(id, YES, 40 * USDC), VenueError::NotFinal);
    // A market that did not come from a launch: turbo's own refusal, exactly as before the alias.
    let plain = w.create_market(meta("plain-market"), 7 * DAY);
    resolve(&mut w.env, plain, YES);
    assert_code(w.exit(plain, YES, USDC), NOT_A_ROUND);
    // The Launch account after graduation.
    venue_err(w.withdraw(id, YES, 40 * USDC), VenueError::LaunchAlreadyGraduated);
    resolve(&mut w.env, id, YES);
    // Winners claim first: the exit waits out the window, as the LP part must.
    set_winner_priority(&mut w.env, 600);
    venue_err(w.exit(id, YES, 40 * USDC), VenueError::LaunchExitTooEarly);
    let now = w.now();
    w.env.set_time(now + 600);
    for side in [0u8, 3] {
        venue_err(w.exit(id, side, USDC), VenueError::BadOutcome);
    }
    let mut c = call(ACTION_TURBO_CLAIM, USDC, YES);
    c.min_output = 1;
    venue_err(w.exec(venue_market_pda(id), c, 0), VenueError::BadExtra);
    venue_err(w.exit(id, YES, 0), VenueError::BelowMinTrade);
    // One unit of a losing note: no shares and no LP unit, nothing to pay.
    venue_err(w.exit(id, NO, 1), VenueError::BelowMinTrade);
    // More than a side pledged: the market's own books refuse it.
    venue_err(w.exit(id, YES, 51 * USDC), VenueError::InsufficientCollateral);
    w.exit_ok(id, YES, 40 * USDC);
    // Never paused (D-8).
    set_paused(&mut w.env, true, venue::PAUSE_ALL);
    w.exit_ok(id, NO, 25 * USDC);
}

/// Buys, a sell and an LP_ADD between graduation and the result, then the four notes exit in every order: all succeed,
/// each note's payout moves by at most a few units with the order, and what stays is the floors' dust.
#[test]
fn trading_then_exits_in_every_order() {
    let mut w = LW::new();
    let notes: [(u8, u64); 4] = [(YES, 40_333_333), (NO, 25_123_457), (YES, 10_777_777), (NO, 30_000_001)];
    let id = w.graduated("every-order", &notes);
    let (yes_shares, _) = w.trade(id, ACTION_MKT_BUY, 15 * USDC, YES);
    let (no_shares, _) = w.trade(id, ACTION_MKT_BUY, 7 * USDC, NO);
    let (lp, _) = w.trade(id, ACTION_LP_ADD, 30 * USDC, 0);
    let sold = yes_shares / 3;
    w.trade(id, ACTION_MKT_SELL, sold, YES);
    let yes_shares = yes_shares - sold;
    assert!(w.env.venue_market(id).creator_fees > 0, "the trades paid the founder class a creator fee");
    let open = w.env.svm.clone();
    for result in [YES, 0] {
        w.env.svm = open.clone();
        if result == 0 {
            cancel(&mut w.env, id);
        } else {
            resolve(&mut w.env, id, result);
        }
        let closed = w.env.svm.clone();
        let mut by_note: Vec<Vec<u64>> = vec![vec![]; notes.len()];
        for order in orders(notes.len()) {
            w.env.svm = closed.clone();
            for &i in &order {
                let (side, u) = notes[i];
                let (shares_paid, lp_paid) = w.exit_ok(id, side, u);
                by_note[i].push(shares_paid + lp_paid);
            }
            // The traders leave too: winning (or refunded) shares, then the regular LP.
            let mut exits = notes.len() as u64;
            if result == YES {
                w.trade(id, ACTION_MKT_REDEEM, yes_shares, YES);
                exits += 1;
            } else {
                w.trade(id, ACTION_MKT_REFUND, yes_shares, YES);
                w.trade(id, ACTION_MKT_REFUND, no_shares, NO);
                exits += 2;
            }
            w.trade(id, ACTION_LP_WITHDRAW, lp, venue::LP_REGULAR);
            exits += 1;
            let m = w.env.venue_market(id);
            assert!(m.market_credits <= exits, "result {result}, order {order:?}: {} left after {exits} exits", m.market_credits);
            w.books();
        }
        for (i, paid) in by_note.iter().enumerate() {
            let (lo, hi) = (paid.iter().min().unwrap(), paid.iter().max().unwrap());
            assert!(hi - lo <= notes.len() as u64, "result {result}, note {i}: {lo}..{hi} by order");
        }
    }
}

// ------------------------------------------------------------------ the alias

#[test]
fn alias_regressions() {
    use turbo_common::{feed_params, open_round, round, round_pda, settle, set_feed, sol_feed, sol_now, sol_price, Px, SOL_PRICE, SOL_PRICE_ACCOUNT};
    let mut w = LW::new();
    // A launch funding alongside a real round: both books hold.
    let id = w.funded("alias", &[(YES, 30 * USDC), (NO, 30 * USDC)]);
    ok(set_feed(&mut w.env, "SOL", feed_params(SOL_PRICE_ACCOUNT, sol_feed(), 300, 60)));
    let keeper = Keypair::new();
    w.env.svm.airdrop(&keeper.pubkey(), 10_000_000_000).unwrap();
    let t = turbo_common::aligned(w.now(), 300) + 300;
    sol_now(&mut w.env, t, SOL_PRICE, 3);
    ok(open_round(&mut w.env, &keeper, "SOL", t, SOL_PRICE_ACCOUNT));
    let r = round_pda("SOL", t);
    w.rounds.push(r);
    // A real round still bets and claims through the same codes, its fee and payout as before.
    let s = ok(w.exec(r, call(ACTION_TURBO_BET, 6 * USDC, turbo_common::turbo::UP), 6 * USDC));
    assert_eq!(result_of(&s), (6 * USDC - turbo_common::turbo::bet_fee(6 * USDC), 0));
    ok(w.exec(r, call(ACTION_TURBO_BET, 4 * USDC, turbo_common::turbo::DOWN), 4 * USDC));
    ok(w.pledge(id, YES, 5 * USDC));
    let c = round(&w.env, r).close_ts;
    w.env.set_time(c + 2);
    sol_price(&mut w.env, Px::at(SOL_PRICE + 10, c + 1));
    ok(settle(&mut w.env, &keeper, r, SOL_PRICE_ACCOUNT));
    w.books();
    let rd = round(&w.env, r);
    let stake = rd.pool_up;
    let s = ok(w.exec(r, call(ACTION_TURBO_CLAIM, stake, turbo_common::turbo::UP), 0));
    let want = (stake as u128 * rd.payout_pool as u128 / rd.winning_stake as u128) as u64;
    assert_eq!(result_of(&s), (want, want));
    // TURBO_BET on a Market, launched or not, and TURBO_CLAIM on one not launched: turbo's refusal, as before.
    let plain = w.create_market(meta("alias-plain"), 7 * DAY);
    assert_code(w.exec(venue_market_pda(plain), call(ACTION_TURBO_BET, USDC, YES), USDC), NOT_A_ROUND);
    assert_code(w.exec(venue_market_pda(plain), call(ACTION_TURBO_CLAIM, USDC, YES), 0), NOT_A_ROUND);
    ok(w.pledge(id, NO, 40 * USDC));
    ok(w.graduate(id));
    assert_code(w.exec(venue_market_pda(id), call(ACTION_TURBO_BET, USDC, YES), USDC), NOT_A_ROUND);
}

// ------------------------------------------------------------------ the SDK twin's vectors

fn s(v: u64) -> serde_json::Value {
    serde_json::Value::String(v.to_string())
}

fn ss<const N: usize>(v: [u64; N]) -> serde_json::Value {
    serde_json::Value::Array(v.iter().map(|&x| s(x)).collect())
}

/// The Market fields a graduation writes (§2.3) and an exit reads (§2.4), u64 as decimal strings.
fn market_json(m: &VenueMarket) -> serde_json::Value {
    serde_json::json!({
        "n": m.n, "status": m.status, "winner": m.winner, "resolvedAt": m.resolved_at.to_string(),
        "reserves": ss(m.reserves), "snapReserves": ss(m.snap_reserves), "outcomeShares": ss(m.outcome_shares),
        "outcomeCollateral": ss(m.outcome_collateral), "traderCollateral": s(m.trader_collateral),
        "refundsOwed": s(m.refunds_owed), "marketCredits": s(m.market_credits), "protocolFees": s(m.protocol_fees),
        "totalLp": s(m.total_lp), "founderLp": s(m.founder_lp), "creatorFees": s(m.creator_fees),
        "creatorPaid": s(m.creator_paid), "launchLpRate": m.launch_lp_rate,
    })
}

fn graduation_json(name: &str, w: &mut LW, label: &str, pledged: [u64; 2]) -> serde_json::Value {
    let id = w.graduated(label, &[(YES, pledged[0]), (NO, pledged[1])]);
    let m = w.env.venue_market(id);
    let g = math::graduation(pledged).unwrap();
    // The host math is the program's: it must have written exactly these.
    assert_eq!((m.reserves, m.outcome_shares, m.outcome_collateral, m.launch_lp_rate), (g.reserves, g.shares, g.collateral, g.lp_rate));
    let mut out = [0u128; 4];
    let prices: Vec<u64> = veiled_fpmm::prices_bps(m.reserves.map(|r| r as u128), 2, &mut out).unwrap().iter().map(|&p| p as u64).collect();
    serde_json::json!({
        "name": name, "pledged": ss(pledged), "fee": ss(g.fee), "net": ss(g.net), "launchFee": s(g.launch_fee),
        "liquidity": s(g.liquidity), "lpHalf": ss(g.lp_half), "market": market_json(&m), "pricesBps": prices,
    })
}

/// An exit on chain: the market as it stood, the note, and what the program paid.
fn exit_json(name: &str, w: &mut LW, id: u64, side: u8, units: u64) -> serde_json::Value {
    let before = w.env.venue_market(id);
    let cfg = w.env.venue_config();
    let now = w.now();
    let (shares_paid, lp_paid) = w.exit_ok(id, side, units);
    let k = (side - 1) as usize;
    serde_json::json!({
        "name": name, "side": side, "units": s(units), "now": now.to_string(),
        "winnerClaimPriority": cfg.winner_claim_priority.to_string(), "market": market_json(&before),
        "shares": s(math::pledge_shares(units)), "lp": s(math::pledge_lp(units, before.launch_lp_rate[k])),
        "sharesPaid": s(shares_paid), "lpPaid": s(lp_paid), "payout": s(shares_paid + lp_paid),
    })
}

#[test]
fn sdk_vectors() {
    let mut w = LW::new();
    let graduations = vec![
        graduation_json("worked example (design §2.3): Y 50, N 55", &mut w, "vec-worked", [50 * USDC, 55 * USDC]),
        graduation_json("even 100 / 100", &mut w, "vec-even", [100 * USDC, 100 * USDC]),
        graduation_json("No at exactly 5 %", &mut w, "vec-no-5", [95 * USDC, 5 * USDC]),
        graduation_json("Yes at exactly 5 %", &mut w, "vec-yes-5", [5 * USDC, 95 * USDC]),
        graduation_json("odd amounts", &mut w, "vec-odd", [51_111_110, 55_123_458]),
        graduation_json("large", &mut w, "vec-large", [1_234_567_891_011, 987_654_321_007]),
    ];
    let eligibility: Vec<serde_json::Value> = [
        ([50 * USDC, 50 * USDC], 100 * USDC),
        ([50 * USDC, 50 * USDC - 1], 100 * USDC),
        ([95 * USDC, 5 * USDC], 100 * USDC),
        ([95 * USDC + 1, 5 * USDC - 1], 100 * USDC),
        ([96 * USDC, 5 * USDC], 100 * USDC),
        ([150 * USDC, 50 * USDC], 200 * USDC),
        ([0, 0], 100 * USDC),
    ]
    .iter()
    .map(|&(pledged, threshold)| {
        let error = match math::check_eligible(pledged, threshold) {
            Ok(()) => serde_json::Value::Null,
            Err(anchor_lang::error::Error::AnchorError(a)) if a.error_code_number == venue_code_of(VenueError::LaunchBelowThreshold) => {
                "LaunchBelowThreshold".into()
            }
            Err(anchor_lang::error::Error::AnchorError(a)) if a.error_code_number == venue_code_of(VenueError::LaunchSideTooSmall) => {
                "LaunchSideTooSmall".into()
            }
            Err(e) => panic!("unexpected {e:?}"),
        };
        serde_json::json!({ "pledged": ss(pledged), "threshold": s(threshold), "eligible": error.is_null(), "error": error })
    })
    .collect();
    let min_threshold: Vec<serde_json::Value> = [0, 5 * USDC, 5 * USDC + 1, 10 * USDC, 12_345_678]
        .iter()
        .map(|&fee| serde_json::json!({ "creationFee": s(fee), "minThreshold": s(math::min_threshold(fee)) }))
        .collect();

    // Exits: the worked example's notes in order, resolved Yes, resolved No and cancelled; then a market traded
    // after graduation, resolved Yes.
    let mut exits = vec![];
    let id = worked_example(&mut w, "vec-exits");
    ok(w.graduate(id));
    let open = w.env.svm.clone();
    let names = ["A 40 Yes", "B 25 No", "C 10 Yes", "C 30 No"];
    for (result, label) in [(YES, "Yes wins"), (NO, "No wins"), (0, "cancelled")] {
        w.env.svm = open.clone();
        if result == 0 {
            cancel(&mut w.env, id);
        } else {
            resolve(&mut w.env, id, result);
        }
        for (i, &(side, u)) in WORKED.iter().enumerate() {
            exits.push(exit_json(&format!("worked example, {label}: {}", names[i]), &mut w, id, side, u));
        }
    }
    let notes: [(u8, u64); 4] = [(YES, 40_333_333), (NO, 25_123_457), (YES, 10_777_777), (NO, 30_000_001)];
    let id = w.graduated("vec-traded", &notes);
    w.trade(id, ACTION_MKT_BUY, 15 * USDC, YES);
    w.trade(id, ACTION_MKT_BUY, 7 * USDC, NO);
    w.trade(id, ACTION_LP_ADD, 30 * USDC, 0);
    resolve(&mut w.env, id, YES);
    for (i, &(side, u)) in notes.iter().enumerate() {
        exits.push(exit_json(&format!("traded after graduation, Yes wins: note {i}"), &mut w, id, side, u));
    }
    // A partial exit, then the rest from the change note.
    let id = worked_example(&mut w, "vec-partial");
    ok(w.graduate(id));
    resolve(&mut w.env, id, NO);
    exits.push(exit_json("worked example, No wins: B exits 10 of 25", &mut w, id, NO, 10 * USDC));
    exits.push(exit_json("worked example, No wins: B exits the other 15", &mut w, id, NO, 15 * USDC));

    let v = serde_json::json!({
        "comment": "Written by solana/tests/tests/launch.rs sdk_vectors (LAUNCH_VECTORS_OUT=<this file>). u64 values are decimal strings. graduations: pledged [Yes, No] -> the launch math (fee, net, launchFee, liquidity, lpHalf) and the Market fields the program wrote (launchLpRate u32 per side). exits: the Market as it stood before the exit, the note (side 1 Yes / 2 No, units) -> shares, lp (the note's parts) and what the program paid (sharesPaid, lpPaid, payout).",
        "constants": {
            "feeBps": venue::launch::LAUNCH_FEE_BPS, "minSideBps": venue::launch::LAUNCH_MIN_SIDE_BPS,
            "minPledge": s(venue::launch::LAUNCH_MIN_PLEDGE), "minThreshold": s(venue::launch::LAUNCH_MIN_THRESHOLD),
            "minFunding": LAUNCH_MIN_FUNDING, "maxFunding": LAUNCH_MAX_FUNDING, "lpRateOne": s(LP_RATE_ONE),
            "statusFunding": LAUNCH_FUNDING, "statusGraduated": LAUNCH_GRADUATED, "statusCancelled": LAUNCH_CANCELLED,
            "accountLen": LAUNCH_ACCOUNT_LEN,
        },
        "graduations": graduations,
        "eligibility": eligibility,
        "minThreshold": min_threshold,
        "exits": exits,
    });
    let path = repo_root().join("packages/sdk/test/vectors/launch.json");
    if let Ok(out) = std::env::var("LAUNCH_VECTORS_OUT") {
        std::fs::write(&out, serde_json::to_string_pretty(&v).unwrap() + "\n").unwrap();
        println!("wrote {out}");
    } else if path.exists() {
        let on_disk: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(on_disk, v, "packages/sdk/test/vectors/launch.json is stale: rerun with LAUNCH_VECTORS_OUT=<it>");
    }
}
