//! Shared helpers of the parlay tests (`parlay_venue.rs`, `parlay_transact.rs`): the parlay instructions, leg
//! markets, the direct `execute` path with the remaining accounts, and the venue's solvency rule with parlays:
//! `vault = Σ market books + parlay pool + parlay fees` (no turbo rounds in these tests).
#![allow(dead_code, unused_imports)]

pub use anchor_lang::{AccountSerialize, Space};
pub use veiled_tests::*;
pub use venue::parlay::{self, ParlayGlobals, Ticket, TicketLeg};
pub use venue::{ParlayParams, VenueCall};

pub fn meta(label: &str) -> [u8; 32] {
    let mut h = [0u8; 32];
    h.copy_from_slice(&Sha256::digest(label.as_bytes()));
    h
}

/// The venue's books with parlays: every market's credits, fee pots, bonds and resolver reward, plus the parlay
/// pool and its fee pot, equal the vault; and the pool never holds less than its exposure.
#[track_caller]
pub fn check_solvent(env: &Env, markets: &[u64]) {
    let mut sum = 0u128;
    for &id in markets {
        let m = env.venue_market(id);
        sum += m.market_credits as u128 + m.protocol_fees as u128 + m.bond_pool as u128 + m.resolver_reward as u128;
    }
    if env.exists(&parlay_globals_pda()) {
        let g = env.parlay_globals();
        assert!(g.pool >= g.exposure, "parlay pool {} < exposure {}", g.pool, g.exposure);
        sum += g.pool as u128 + g.fees as u128;
    }
    assert_eq!(sum, env.vault() as u128, "Σ market books + parlay pool + parlay fees != vault");
}

pub fn admin_ix<A: ToAccountMetas, D: InstructionData>(accounts: A, data: D) -> Instruction {
    Instruction { program_id: VENUE, accounts: accounts.to_account_metas(None), data: data.data() }
}

pub fn init_parlay(env: &mut Env, params: ParlayParams) -> Res {
    let admin = env.admin.insecure_clone();
    let ix = admin_ix(
        venue::accounts::InitParlay { admin: admin.pubkey(), config: VENUE_CONFIG, globals: parlay_globals_pda(), system_program: SYSTEM },
        venue::instruction::InitParlay { params },
    );
    env.send(&[ix], &[&admin])
}

pub fn set_parlay_config_by(env: &mut Env, signer: &Keypair, params: ParlayParams) -> Res {
    let ix = admin_ix(
        venue::accounts::SetParlayConfig { admin: signer.pubkey(), config: VENUE_CONFIG, globals: parlay_globals_pda() },
        venue::instruction::SetParlayConfig { params },
    );
    env.send(&[ix], &[signer])
}

pub fn set_parlay_config(env: &mut Env, params: ParlayParams) -> Res {
    let admin = env.admin.insecure_clone();
    set_parlay_config_by(env, &admin, params)
}

pub fn set_parlay_risk_by(env: &mut Env, signer: &Keypair, leg_margin_bps: u16, leg_exposure_cap_bps: u16) -> Res {
    let ix = admin_ix(
        venue::accounts::SetParlayConfig { admin: signer.pubkey(), config: VENUE_CONFIG, globals: parlay_globals_pda() },
        venue::instruction::SetParlayRisk { leg_margin_bps, leg_exposure_cap_bps },
    );
    env.send(&[ix], &[signer])
}

/// `set_parlay_risk`: the house margin per leg and the aggregate cap per leg market (bps of depth, 0 = none).
pub fn set_parlay_risk(env: &mut Env, leg_margin_bps: u16, leg_exposure_cap_bps: u16) -> Res {
    let admin = env.admin.insecure_clone();
    set_parlay_risk_by(env, &admin, leg_margin_bps, leg_exposure_cap_bps)
}

/// The admin's own USDC token account (created on first use with 1,000,000 USDC).
pub fn admin_usdc(env: &mut Env) -> Pubkey {
    let key = Pubkey::find_program_address(&[b"admin-usdc-for-tests"], &SYSTEM).0;
    if !env.exists(&key) {
        let (mint, admin) = (env.usdc, env.admin.pubkey());
        env.token_account_of(key, &mint, &admin, 1_000_000 * USDC);
    }
    key
}

pub fn fund_parlay_by(env: &mut Env, signer: &Keypair, from: Pubkey, amount: u64) -> Res {
    let ix = admin_ix(
        venue::accounts::FundParlayPool {
            admin: signer.pubkey(),
            config: VENUE_CONFIG,
            globals: parlay_globals_pda(),
            admin_usdc: from,
            vault: VENUE_VAULT,
            token_program: TOKEN_PROGRAM_ID,
        },
        venue::instruction::FundParlayPool { amount },
    );
    env.send(&[ix], &[signer])
}

pub fn fund_parlay(env: &mut Env, amount: u64) -> Res {
    let admin = env.admin.insecure_clone();
    let from = admin_usdc(env);
    fund_parlay_by(env, &admin, from, amount)
}

pub fn withdraw_parlay_accounts(signer: &Pubkey, treasury: Pubkey) -> venue::accounts::WithdrawParlayPool {
    venue::accounts::WithdrawParlayPool {
        admin: *signer,
        config: VENUE_CONFIG,
        globals: parlay_globals_pda(),
        vault: VENUE_VAULT,
        treasury,
        token_program: TOKEN_PROGRAM_ID,
    }
}

pub fn withdraw_parlay_by(env: &mut Env, signer: &Keypair, treasury: Pubkey, amount: u64) -> Res {
    let ix = admin_ix(withdraw_parlay_accounts(&signer.pubkey(), treasury), venue::instruction::WithdrawParlayPool { amount });
    env.send(&[ix], &[signer])
}

pub fn withdraw_parlay(env: &mut Env, amount: u64) -> Res {
    let admin = env.admin.insecure_clone();
    withdraw_parlay_by(env, &admin, TREASURY_ADDRESS, amount)
}

pub fn withdraw_parlay_fees(env: &mut Env) -> Res {
    let admin = env.admin.insecure_clone();
    let ix = admin_ix(withdraw_parlay_accounts(&admin.pubkey(), TREASURY_ADDRESS), venue::instruction::WithdrawParlayFees {});
    env.send(&[ix], &[&admin])
}

pub fn set_leg_by(env: &mut Env, signer: &Keypair, id: u64, approved: bool, cap_bps: u16) -> Res {
    let ix = admin_ix(
        venue::accounts::SetParlayLeg { admin: signer.pubkey(), config: VENUE_CONFIG, market: venue_market_pda(id) },
        venue::instruction::SetParlayLeg { approved, cap_bps },
    );
    env.send(&[ix], &[signer])
}

pub fn set_leg(env: &mut Env, id: u64, approved: bool, cap_bps: u16) -> Res {
    let admin = env.admin.insecure_clone();
    set_leg_by(env, &admin, id, approved, cap_bps)
}

/// `settle_ticket`, signed by a fresh keypair (anyone may), with the legs in the order given (writable).
pub fn settle_ticket(env: &mut Env, ticket: Pubkey, legs: &[u64]) -> Res {
    let anyone = Keypair::new();
    env.svm.airdrop(&anyone.pubkey(), 1_000_000_000).unwrap();
    let mut ix = admin_ix(
        venue::accounts::SettleTicket { signer: anyone.pubkey(), config: VENUE_CONFIG, globals: parlay_globals_pda(), ticket },
        venue::instruction::SettleTicket {},
    );
    ix.accounts.extend(legs.iter().map(|&id| AccountMeta::new(venue_market_pda(id), false)));
    env.send(&[ix], &[&anyone])
}

/// `close_ticket`, sent by a fresh keypair (anyone may); the rent goes to `payer`.
pub fn close_ticket(env: &mut Env, ticket: Pubkey, payer: Pubkey) -> Res {
    let anyone = Keypair::new();
    env.svm.airdrop(&anyone.pubkey(), 1_000_000_000).unwrap();
    let ix = admin_ix(venue::accounts::CloseTicket { ticket, payer }, venue::instruction::CloseTicket {});
    env.send(&[ix], &[&anyone])
}

pub fn set_paused(env: &mut Env, paused: bool, bits: u8) {
    let g = env.guardian.insecure_clone();
    let ix = admin_ix(
        venue::accounts::SetPaused { signer: g.pubkey(), config: VENUE_CONFIG },
        venue::instruction::SetPaused { paused, actions: bits },
    );
    ok(env.send(&[ix], &[&g]));
}

/// Admin resolution of market `id` to `winner` once its trading is over (the clock moves to its close time if it
/// is earlier).
pub fn resolve(env: &mut Env, id: u64, winner: u8) {
    let close = env.venue_market(id).close_ts;
    if env.now() < close {
        env.set_time(close);
    }
    let admin = env.admin.insecure_clone();
    let ix = admin_ix(
        venue::accounts::ResolveAdmin { admin: admin.pubkey(), config: VENUE_CONFIG, market: venue_market_pda(id) },
        venue::instruction::ResolveAdmin { winner },
    );
    ok(env.send(&[ix], &[&admin]));
    assert!(env.venue_market(id).is_resolved());
}

/// Admin cancellation of market `id` (refunds).
pub fn cancel(env: &mut Env, id: u64) {
    let admin = env.admin.insecure_clone();
    let ix = admin_ix(
        venue::accounts::CancelMarket { signer: admin.pubkey(), config: VENUE_CONFIG, market: venue_market_pda(id) },
        venue::instruction::CancelMarket {},
    );
    ok(env.send(&[ix], &[&admin]));
    assert!(env.venue_market(id).is_cancelled());
}

/// Rewrites a market's reserves (test-only: the twin vectors and the odds bounds need exact reserves; the market's
/// books are not touched, so a test that does this does not check solvency). The snapshot is cleared so the buy
/// prices on these reserves.
pub fn write_reserves(env: &mut Env, id: u64, reserves: [u64; 4]) {
    let key = venue_market_pda(id);
    let mut a = env.svm.get_account(&key).unwrap();
    let mut m = VenueMarket::try_deserialize(&mut a.data.as_slice()).unwrap();
    m.reserves = reserves;
    m.snap_reserves = [0; 4];
    m.snap_slot = u64::MAX;
    let mut data = vec![];
    m.try_serialize(&mut data).unwrap();
    a.data[..data.len()].copy_from_slice(&data);
    env.svm.set_account(key, a).unwrap();
}

/// Rewrites a market's `parlay_exposure` (test-only: the twin vectors' open tickets on a leg, and an account as the
/// aggregate cap left it).
pub fn write_exposure(env: &mut Env, id: u64, exposure: u64) {
    let key = venue_market_pda(id);
    let mut a = env.svm.get_account(&key).unwrap();
    let mut m = VenueMarket::try_deserialize(&mut a.data.as_slice()).unwrap();
    m.parlay_exposure = exposure;
    let mut data = vec![];
    m.try_serialize(&mut data).unwrap();
    a.data[..data.len()].copy_from_slice(&data);
    env.svm.set_account(key, a).unwrap();
}

/// Rewrites a ticket as one bought before the aggregate cap (test-only): `exposure_booked` false, as every Ticket
/// created by the earlier program reads.
pub fn unbook_ticket(env: &mut Env, ticket: &Pubkey) {
    let mut a = env.svm.get_account(ticket).unwrap();
    let mut t = Ticket::try_deserialize(&mut a.data.as_slice()).unwrap();
    t.exposure_booked = false;
    let mut data = vec![];
    t.try_serialize(&mut data).unwrap();
    a.data[..data.len()].copy_from_slice(&data);
    env.svm.set_account(*ticket, a).unwrap();
}

/// Rewrites the parlay pool and exposure (test-only, for the twin vectors). The vault follows the pool, so the
/// books still balance; the exposure written has no tickets behind it.
pub fn write_pool(env: &mut Env, pool: u64, exposure: u64) {
    let key = parlay_globals_pda();
    let mut a = env.svm.get_account(&key).unwrap();
    let mut g = ParlayGlobals::try_deserialize(&mut a.data.as_slice()).unwrap();
    let old = g.pool;
    g.pool = pool;
    g.exposure = exposure;
    let mut data = vec![];
    g.try_serialize(&mut data).unwrap();
    a.data[..data.len()].copy_from_slice(&data);
    env.svm.set_account(key, a).unwrap();
    let vault = env.vault() - old + pool;
    set_token_amount(env, &VENUE_VAULT, vault);
}

/// Test-only: a token account's amount.
pub fn set_token_amount(env: &mut Env, key: &Pubkey, amount: u64) {
    let mut a = env.svm.get_account(key).unwrap();
    a.data[64..72].copy_from_slice(&amount.to_le_bytes());
    env.svm.set_account(*key, a).unwrap();
}

/// `(minted, usdc_out)` from the venue's return data.
pub fn result_of(s: &Sent) -> (u64, u64) {
    let d = &s.meta.return_data.data;
    assert_eq!(s.meta.return_data.program_id, VENUE);
    assert_eq!(d.len(), 16);
    (u64::from_le_bytes(d[..8].try_into().unwrap()), u64::from_le_bytes(d[8..].try_into().unwrap()))
}

/// Asserts a venue custom error.
#[track_caller]
pub fn venue_err(r: Res, e: VenueError) -> Failed {
    match r {
        Ok(s) => panic!("expected {e:?}, transaction succeeded\n{}", s.meta.logs.join("\n")),
        Err(f) => {
            assert_eq!(f.code(), Some(venue_code_of(e)), "expected {e:?}, got {:?}\n{}", f.err, f.logs.join("\n"));
            f
        }
    }
}

/// System `Transfer` of `lamports` from `from` (signer) to `to`.
pub fn lamports_ix(from: &Pubkey, to: &Pubkey, lamports: u64) -> Instruction {
    let mut data = 2u32.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    Instruction { program_id: SYSTEM, accounts: vec![AccountMeta::new(*from, true), AccountMeta::new(*to, false)], data }
}

/// SPL `Transfer` of `amount` from `from` (owned by `auth`) into the vault: what `veiled` does before the CPI.
pub fn to_vault_ix(from: Pubkey, auth: &Pubkey, amount: u64) -> Instruction {
    let mut data = vec![3u8];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![AccountMeta::new(from, false), AccountMeta::new(VENUE_VAULT, false), AccountMeta::new_readonly(*auth, true)],
        data,
    }
}

/// The venue alone, with a test keypair as its caller authority (as `veiled`'s Authority PDA would be): markets,
/// trades and parlays through `execute` directly, no proofs.
pub struct PW {
    pub env: Env,
    pub auth: Keypair,
    pub auth_usdc: Pubkey,
    /// Every market created (for the solvency check).
    pub markets: Vec<u64>,
}

pub fn relayer_of(w: &PW) -> Pubkey {
    w.env.relayer.pubkey()
}

impl PW {
    /// The venue initialized, the parlay globals created with `params`, and the pool funded with `pool` USDC.
    pub fn new(params: ParlayParams, pool: u64) -> PW {
        let mut env = Env::new();
        let auth = Keypair::new();
        env.svm.airdrop(&auth.pubkey(), 100_000_000_000).unwrap();
        let auth_usdc = Pubkey::new_unique();
        let usdc = env.usdc;
        env.token_account_of(auth_usdc, &usdc, &auth.pubkey(), 1_000_000 * USDC);
        ok(env.venue_initialize(auth.pubkey()));
        ok(init_parlay(&mut env, params));
        if pool > 0 {
            ok(fund_parlay(&mut env, pool));
        }
        let w = PW { env, auth, auth_usdc, markets: vec![] };
        w.solvent();
        w
    }

    #[track_caller]
    pub fn solvent(&self) {
        check_solvent(&self.env, &self.markets);
    }

    /// Creates an `n`-outcome market with `liquidity` (closing in `close_in` s), approves it as a leg (default cap),
    /// returns its id.
    pub fn leg(&mut self, n: u8, liquidity: u64, close_in: i64) -> u64 {
        let id = self.market(n, liquidity, close_in);
        ok(set_leg(&mut self.env, id, true, 0));
        id
    }

    /// Creates an `n`-outcome market (not a leg).
    pub fn market(&mut self, n: u8, liquidity: u64, close_in: i64) -> u64 {
        let hash = meta(&format!("parlay-leg-{n}-{liquidity}-{}", rand::random::<u64>()));
        let id = venue_id(&hash);
        let close_ts = self.env.now() + close_in;
        let mut extra = vec![n];
        extra.extend_from_slice(&close_ts.to_le_bytes());
        extra.extend_from_slice(&(close_ts + 3_600).to_le_bytes());
        extra.extend_from_slice(&hash);
        let call = VenueCall { action: ACTION_MKT_CREATE, amount_in: liquidity, side: n, min_output: 0, extra };
        let fund = to_vault_ix(self.auth_usdc, &self.auth.pubkey(), liquidity);
        let ix = self.env.execute_ix(&self.auth.pubkey(), &self.env.relayer.pubkey(), self.auth_usdc, venue_market_pda(id), call);
        let (a, r) = (self.auth.insecure_clone(), self.env.relayer.insecure_clone());
        ok(self.env.send(&[fund, ix], &[&a, &r]));
        self.markets.push(id);
        self.solvent();
        id
    }

    /// A private MKT_BUY of `amount` on `side` (the USDC moved into the vault in the same transaction).
    pub fn trade(&mut self, id: u64, side: u8, amount: u64) -> Res {
        let call = VenueCall { action: ACTION_MKT_BUY, amount_in: amount, side, min_output: 0, extra: vec![] };
        let fund = to_vault_ix(self.auth_usdc, &self.auth.pubkey(), amount);
        let ix = self.env.execute_ix(&self.auth.pubkey(), &self.env.relayer.pubkey(), self.auth_usdc, venue_market_pda(id), call);
        let (a, r) = (self.auth.insecure_clone(), self.env.relayer.insecure_clone());
        let res = self.env.send(&[fund, ix], &[&a, &r]);
        self.solvent();
        res
    }

    /// The PARLAY_BUY call of `legs` with `nf1`: the ticket PDA, the call, and the remaining accounts.
    pub fn buy_call(legs: &[(u64, u8)], nf1: &[u8; 32], stake: u64, min_payout: u64) -> (Pubkey, VenueCall, Vec<AccountMeta>) {
        let tid = parlay_ticket_id(legs, nf1);
        let mut extra = nf1.to_vec();
        extra.extend(legs.iter().map(|l| l.1));
        let call = VenueCall { action: ACTION_PARLAY_BUY, amount_in: stake, side: legs.len() as u8, min_output: min_payout, extra };
        let ids: Vec<u64> = legs.iter().map(|l| l.0).collect();
        (parlay_ticket_pda(&tid), call, parlay_remaining(&ids, true))
    }

    /// Sends a PARLAY_BUY as `veiled` would: the stake into the vault, then `execute` (one transaction, so a refused
    /// buy moves nothing). Checks solvency afterwards either way.
    pub fn send_buy(&mut self, ticket: Pubkey, call: VenueCall, remaining: Vec<AccountMeta>) -> Res {
        let fund = to_vault_ix(self.auth_usdc, &self.auth.pubkey(), call.amount_in);
        let mut ix = self.env.execute_ix(&self.auth.pubkey(), &self.env.relayer.pubkey(), self.auth_usdc, ticket, call);
        ix.accounts.extend(remaining);
        let (a, r) = (self.auth.insecure_clone(), self.env.relayer.insecure_clone());
        let res = self.env.send(&[fund, ix], &[&a, &r]);
        self.solvent();
        res
    }

    /// PARLAY_BUY of `legs` for `stake` with a fresh nf1: (result, ticket PDA).
    pub fn buy(&mut self, legs: &[(u64, u8)], stake: u64, min_payout: u64) -> (Res, Pubkey) {
        let nf1 = random_field();
        let (ticket, call, rem) = Self::buy_call(legs, &nf1, stake, min_payout);
        (self.send_buy(ticket, call, rem), ticket)
    }

    /// PARLAY_CLAIM of `amount` on `ticket` with the remaining accounts `[globals, legs (writable)]`.
    pub fn claim(&mut self, ticket: Pubkey, amount: u64, legs: &[u64]) -> Res {
        self.claim_with(ticket, amount, parlay_remaining(legs, true))
    }

    pub fn claim_with(&mut self, ticket: Pubkey, amount: u64, remaining: Vec<AccountMeta>) -> Res {
        let call = VenueCall { action: ACTION_PARLAY_CLAIM, amount_in: amount, side: 0, min_output: 0, extra: vec![] };
        let mut ix = self.env.execute_ix(&self.auth.pubkey(), &self.env.relayer.pubkey(), self.auth_usdc, ticket, call);
        ix.accounts.extend(remaining);
        let (a, r) = (self.auth.insecure_clone(), self.env.relayer.insecure_clone());
        let res = self.env.send(&[ix], &[&a, &r]);
        self.solvent();
        res
    }

    /// `close_ticket` with the rent to the relayer (the payer of every ticket here).
    pub fn close(&mut self, ticket: Pubkey) -> Res {
        let r = self.env.relayer.pubkey();
        close_ticket(&mut self.env, ticket, r)
    }

    pub fn globals(&self) -> ParlayGlobals {
        self.env.parlay_globals()
    }

    pub fn ticket(&self, key: &Pubkey) -> Ticket {
        self.env.ticket(key)
    }
}

/// Decodes the `ParlayPlaced` / `ParlaySettled` log events of a sent transaction.
pub fn placed(s: &Sent) -> Vec<parlay::events::ParlayPlaced> {
    decode_events::<parlay::events::ParlayPlaced>(&s.meta.logs)
}

pub fn settled(s: &Sent) -> Vec<parlay::events::ParlaySettled> {
    decode_events::<parlay::events::ParlaySettled>(&s.meta.logs)
}

/// Host-side leg odds (the program's own math, for expected values built from the reserves a test reads).
pub fn odds(reserves: [u64; 4], n: u8, outcome: u8) -> u64 {
    parlay::math::leg_odds_bps(&reserves, n, outcome).unwrap() as u64
}
