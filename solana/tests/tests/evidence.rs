//! Evidence pots (docs/solana/EVIDENCE-DESIGN.md §3–§4): the venue's pot and items, the judge's instructions, the
//! funder's close, and actions 16–17 two ways: through `execute` directly (a test keypair as the caller authority,
//! no proofs) and through `veiled` with the prover (EVIDENCE_COMMIT spends a USDC note and mints `(7, item_id, 0)`;
//! EVIDENCE_CLAIM spends it and mints USDC). The venue's books with pots: `vault = Σ market books + Σ pot.balance`.
mod parlay_common;

use parlay_common::*;
use venue::evidence::math;
use venue::evidence::{EvidenceItem, EvidencePot, EVIDENCE_ITEM_LEGACY_LEN};
use venue::events::{
    EvidenceAdvanced, EvidenceClaimed, EvidenceCommitted, EvidenceJudged, EvidencePotClosed, EvidencePotOpened, EvidencePotSwept,
    ForecastRefreshed,
};
use venue::{VERDICT_DUPLICATE, VERDICT_IRRELEVANT, VERDICT_NEW, VERDICT_UNVERIFIABLE};

const STAKE: u64 = 5 * USDC;
const SUBSIDY: u64 = 50 * USDC;
const EVEN: [u16; 4] = [5_000, 5_000, 0, 0];
const DAY: i64 = 86_400;

/// A two-outcome forecast: `yes` bps on outcome 1.
fn f2(yes: u16) -> [u16; 4] {
    [yes, 10_000 - yes, 0, 0]
}

fn receipt(label: &str) -> [u8; 32] {
    meta(&format!("receipt-{label}"))
}

/// The venue's books with pots: every market's credits, fee pots, bonds and resolver reward, plus every pot's balance,
/// equal the vault.
#[track_caller]
fn check_books(env: &Env, markets: &[u64]) {
    let mut sum = 0u128;
    for &id in markets {
        let m = env.venue_market(id);
        sum += m.market_credits as u128 + m.protocol_fees as u128 + m.bond_pool as u128 + m.resolver_reward as u128;
        if env.exists(&evidence_pot_pda(id)) {
            sum += env.evidence_pot(id).balance as u128;
        }
    }
    assert_eq!(sum, env.vault() as u128, "Σ market books + Σ pot balances != vault");
}

fn open_ix(signer: &Pubkey, admin_usdc: Pubkey, id: u64, stake: u64, subsidy: u64, cutoff: i64, judge: Pubkey, p0: [u16; 4]) -> Instruction {
    admin_ix(
        venue::accounts::OpenEvidencePot {
            admin: *signer,
            config: VENUE_CONFIG,
            market: venue_market_pda(id),
            pot: evidence_pot_pda(id),
            admin_usdc,
            vault: VENUE_VAULT,
            token_program: TOKEN_PROGRAM_ID,
            system_program: SYSTEM,
        },
        venue::instruction::OpenEvidencePot { stake, subsidy, cutoff, judge, p0 },
    )
}

fn refresh_ix(judge: &Pubkey, id: u64, p: [u16; 4], receipt_hash: [u8; 32]) -> Instruction {
    admin_ix(
        venue::accounts::RefreshForecast { judge: *judge, market: venue_market_pda(id), pot: evidence_pot_pda(id) },
        venue::instruction::RefreshForecast { p, receipt_hash },
    )
}

fn judge_ix(judge: &Pubkey, id: u64, item: Pubkey, index: u32, p_refresh: [u16; 4], p_after: [u16; 4], verdict: u8) -> Instruction {
    admin_ix(
        venue::accounts::JudgeEvidence { judge: *judge, market: venue_market_pda(id), pot: evidence_pot_pda(id), item },
        venue::instruction::JudgeEvidence { index, p_refresh, p_after, verdict, receipt_hash: receipt(&format!("{id}-{index}")) },
    )
}

fn close_ix(signer: &Pubkey, id: u64, funder_usdc: Pubkey) -> Instruction {
    admin_ix(
        venue::accounts::CloseEvidencePot {
            admin: *signer,
            config: VENUE_CONFIG,
            market: venue_market_pda(id),
            pot: evidence_pot_pda(id),
            funder_usdc,
            vault: VENUE_VAULT,
            token_program: TOKEN_PROGRAM_ID,
        },
        venue::instruction::CloseEvidencePot {},
    )
}

/// `sweep_evidence_pot` of market `id`'s pot, by `caller` (anyone), to `to` (only Treasury USDC is accepted).
fn sweep_ix(caller: &Pubkey, id: u64, to: Pubkey) -> Instruction {
    admin_ix(
        venue::accounts::SweepEvidencePot {
            caller: *caller,
            config: VENUE_CONFIG,
            market: venue_market_pda(id),
            pot: evidence_pot_pda(id),
            vault: VENUE_VAULT,
            to,
            token_program: TOKEN_PROGRAM_ID,
        },
        venue::instruction::SweepEvidencePot {},
    )
}

/// The venue alone, with a test keypair as its caller authority (as `veiled`'s Authority PDA would be), and a judge.
struct EW {
    env: Env,
    auth: Keypair,
    auth_usdc: Pubkey,
    judge: Keypair,
    markets: Vec<u64>,
}

impl EW {
    fn new() -> EW {
        let mut env = Env::new();
        let auth = Keypair::new();
        env.svm.airdrop(&auth.pubkey(), 100_000_000_000).unwrap();
        let auth_usdc = Pubkey::new_unique();
        let usdc = env.usdc;
        env.token_account_of(auth_usdc, &usdc, &auth.pubkey(), 1_000_000 * USDC);
        ok(env.venue_initialize(auth.pubkey()));
        let judge = Keypair::new();
        env.svm.airdrop(&judge.pubkey(), 10_000_000_000).unwrap();
        admin_usdc(&mut env);
        EW { env, auth, auth_usdc, judge, markets: vec![] }
    }

    #[track_caller]
    fn books(&self) {
        check_books(&self.env, &self.markets);
    }

    /// An `n`-outcome market with 100 USDC, closing in `close_in` seconds (resolution deadline one hour later).
    fn market(&mut self, n: u8, close_in: i64) -> u64 {
        let hash = meta(&format!("evidence-market-{n}-{}", rand::random::<u64>()));
        let id = venue_id(&hash);
        let close_ts = self.env.now() + close_in;
        let mut extra = vec![n];
        extra.extend_from_slice(&close_ts.to_le_bytes());
        extra.extend_from_slice(&(close_ts + 3_600).to_le_bytes());
        extra.extend_from_slice(&hash);
        let call = VenueCall { action: ACTION_MKT_CREATE, amount_in: 100 * USDC, side: n, min_output: 0, extra };
        let fund = to_vault_ix(self.auth_usdc, &self.auth.pubkey(), 100 * USDC);
        let ix = self.env.execute_ix(&self.auth.pubkey(), &self.env.relayer.pubkey(), self.auth_usdc, venue_market_pda(id), call);
        let (a, r) = (self.auth.insecure_clone(), self.env.relayer.insecure_clone());
        ok(self.env.send(&[fund, ix], &[&a, &r]));
        self.markets.push(id);
        self.books();
        id
    }

    fn close_ts(&self, id: u64) -> i64 {
        self.env.venue_market(id).close_ts
    }

    fn open_full(&mut self, signer: &Keypair, from: Pubkey, id: u64, stake: u64, subsidy: u64, cutoff: i64, judge: Pubkey, p0: [u16; 4]) -> Res {
        let ix = open_ix(&signer.pubkey(), from, id, stake, subsidy, cutoff, judge, p0);
        let r = self.env.send(&[ix], &[signer]);
        self.books();
        r
    }

    /// The admin opens a pot with the devnet defaults (5 USDC stake, 50 USDC subsidy).
    fn open(&mut self, id: u64, cutoff: i64, p0: [u16; 4]) -> Res {
        self.open_with(id, STAKE, SUBSIDY, cutoff, p0)
    }

    fn open_with(&mut self, id: u64, stake: u64, subsidy: u64, cutoff: i64, p0: [u16; 4]) -> Res {
        let admin = self.env.admin.insecure_clone();
        let from = admin_usdc(&mut self.env);
        let judge = self.judge.pubkey();
        self.open_full(&admin, from, id, stake, subsidy, cutoff, judge, p0)
    }

    fn refresh_by(&mut self, signer: &Keypair, id: u64, p: [u16; 4]) -> Res {
        let ix = refresh_ix(&signer.pubkey(), id, p, receipt("refresh"));
        self.env.send(&[ix], &[signer])
    }

    fn refresh(&mut self, id: u64, p: [u16; 4]) -> Res {
        let j = self.judge.insecure_clone();
        self.refresh_by(&j, id, p)
    }

    fn judge_by(&mut self, signer: &Keypair, id: u64, item: Pubkey, index: u32, p_refresh: [u16; 4], p_after: [u16; 4], verdict: u8) -> Res {
        let ix = judge_ix(&signer.pubkey(), id, item, index, p_refresh, p_after, verdict);
        let r = self.env.send(&[ix], &[signer]);
        self.books();
        r
    }

    fn judge(&mut self, id: u64, item: Pubkey, index: u32, p_refresh: [u16; 4], p_after: [u16; 4], verdict: u8) -> Res {
        let j = self.judge.insecure_clone();
        self.judge_by(&j, id, item, index, p_refresh, p_after, verdict)
    }

    /// The EVIDENCE_COMMIT call of `nf1` on market `id`: the item PDA, the call, the remaining accounts.
    fn commit_call(id: u64, nf1: &[u8; 32], content_hash: [u8; 32], stake: u64) -> (Pubkey, VenueCall, Vec<AccountMeta>) {
        let item = evidence_item_pda(evidence_item_id(id, nf1));
        let mut extra = nf1.to_vec();
        extra.extend_from_slice(&content_hash);
        let call = VenueCall { action: ACTION_EVIDENCE_COMMIT, amount_in: stake, side: 0, min_output: 0, extra };
        (item, call, evidence_remaining(id, false))
    }

    /// Sends a commit as `veiled` would: the stake into the vault, then `execute`, in one transaction.
    fn send_commit(&mut self, item: Pubkey, call: VenueCall, remaining: Vec<AccountMeta>) -> Res {
        let fund = to_vault_ix(self.auth_usdc, &self.auth.pubkey(), call.amount_in);
        let mut ix = self.env.execute_ix(&self.auth.pubkey(), &self.env.relayer.pubkey(), self.auth_usdc, item, call);
        ix.accounts.extend(remaining);
        let (a, r) = (self.auth.insecure_clone(), self.env.relayer.insecure_clone());
        let res = self.env.send(&[fund, ix], &[&a, &r]);
        self.books();
        res
    }

    /// A commit of the pot's stake with a fresh nf1: (result, item PDA).
    fn commit(&mut self, id: u64) -> (Res, Pubkey) {
        let (item, call, rem) = Self::commit_call(id, &random_field(), meta(&format!("content-{}", rand::random::<u64>())), STAKE);
        (self.send_commit(item, call, rem), item)
    }

    /// A successful commit: the item PDA.
    fn item_ok(&mut self, id: u64) -> Pubkey {
        let (r, item) = self.commit(id);
        ok(r);
        item
    }

    fn claim_with(&mut self, item: Pubkey, amount: u64, remaining: Vec<AccountMeta>) -> Res {
        let call = VenueCall { action: ACTION_EVIDENCE_CLAIM, amount_in: amount, side: 0, min_output: 0, extra: vec![] };
        let mut ix = self.env.execute_ix(&self.auth.pubkey(), &self.env.relayer.pubkey(), self.auth_usdc, item, call);
        ix.accounts.extend(remaining);
        let (a, r) = (self.auth.insecure_clone(), self.env.relayer.insecure_clone());
        let res = self.env.send(&[ix], &[&a, &r]);
        self.books();
        res
    }

    /// EVIDENCE_CLAIM of the whole stake note of `item` on market `id`.
    fn claim(&mut self, item: Pubkey, id: u64) -> Res {
        self.claim_with(item, STAKE, evidence_remaining(id, true))
    }

    /// EVIDENCE_CLAIM of `amount` units of `item`'s note before the market is final: its advance (design §3.5).
    fn advance(&mut self, item: Pubkey, id: u64, amount: u64) -> Res {
        self.claim_with(item, amount, evidence_remaining(id, true))
    }

    /// The final claim of what is left of `item`'s note once it took an advance of `taken`.
    fn claim_rest(&mut self, item: Pubkey, id: u64, taken: u64) -> Res {
        self.claim_with(item, STAKE - taken, evidence_remaining(id, true))
    }

    fn close_by(&mut self, signer: &Keypair, id: u64, funder_usdc: Pubkey) -> Res {
        let ix = close_ix(&signer.pubkey(), id, funder_usdc);
        let r = self.env.send(&[ix], &[signer]);
        self.books();
        r
    }

    fn close(&mut self, id: u64) -> Res {
        let admin = self.env.admin.insecure_clone();
        let to = admin_usdc(&mut self.env);
        self.close_by(&admin, id, to)
    }

    /// A sweep by a fresh wallet (the instruction is permissionless) to `to`.
    fn sweep_to(&mut self, id: u64, to: Pubkey) -> Res {
        let (anyone, _) = self.env.venue_caller(0);
        let r = self.env.send(&[sweep_ix(&anyone.pubkey(), id, to)], &[&anyone]);
        self.books();
        r
    }

    fn sweep(&mut self, id: u64) -> Res {
        self.sweep_to(id, TREASURY_ADDRESS)
    }

    fn pot(&self, id: u64) -> EvidencePot {
        self.env.evidence_pot(id)
    }

    fn item(&self, key: &Pubkey) -> EvidenceItem {
        self.env.evidence_item(key)
    }
}

// ------------------------------------------------------------------ accounts

/// The SDK's decoder vectors (`packages/sdk/test/vectors/evidence-accounts.json`): the raw account bytes and every
/// field as this program's Anchor deserializer reads it (u64/i64 as decimal strings, keys base58, bytes hex).
fn pot_json(key: &Pubkey, raw: &[u8], p: &EvidencePot) -> serde_json::Value {
    serde_json::json!({
        "address": key.to_string(), "dataHex": hex::encode(raw),
        "marketId": p.market_id.to_string(), "bump": p.bump, "n": p.n, "judge": p.judge.to_string(),
        "funder": p.funder.to_string(), "stake": p.stake.to_string(), "subsidy": p.subsidy.to_string(),
        "balance": p.balance.to_string(), "cutoff": p.cutoff.to_string(), "items": p.items, "judged": p.judged,
        "forecast": p.forecast, "pos": p.pos.map(|x| x.to_string()), "neg": p.neg.map(|x| x.to_string()),
        "claimed": p.claimed, "closed": p.closed,
    })
}

fn item_json(key: &Pubkey, raw: &[u8], it: &EvidenceItem) -> serde_json::Value {
    serde_json::json!({
        "address": key.to_string(), "dataHex": hex::encode(raw),
        "itemId": it.item_id.to_string(), "marketId": it.market_id.to_string(), "index": it.index,
        "contentHash": hex::encode(it.content_hash), "committedSlot": it.committed_slot.to_string(),
        "committedAt": it.committed_at.to_string(), "stake": it.stake.to_string(), "verdict": it.verdict,
        "judged": it.judged, "delta": it.delta.map(|x| x.to_string()), "pRefresh": it.p_refresh, "pAfter": it.p_after,
        "receiptHash": hex::encode(it.receipt_hash), "claimed": it.claimed, "bump": it.bump,
        "prepaid": it.prepaid.to_string(),
    })
}

#[test]
fn account_layouts_are_the_design() {
    // item_id sits where Market.id sits (byte 8), so `veiled`'s `market_id_of` reads an item's note asset unchanged.
    let mut w = EW::new();
    let id = w.market(3, 7 * DAY);
    let close = w.close_ts(id);
    ok(w.open(id, close - DAY, [5_000, 3_000, 2_000, 0]));
    let a = w.item_ok(id);
    let b = w.item_ok(id);
    ok(w.judge(id, a, 0, [5_000, 3_000, 2_000, 0], [6_000, 2_500, 1_500, 0], VERDICT_NEW));
    let it = w.item(&a);
    assert_eq!(it.delta, math::deltas(&[5_000, 3_000, 2_000, 0], &[6_000, 2_500, 1_500, 0], 3));
    assert!(it.delta[0] > 0 && it.delta[1] < 0 && it.delta[2] < 0 && it.delta[3] == 0);
    let raw = w.env.svm.get_account(&a).unwrap();
    assert_eq!(u64::from_le_bytes(raw.data[8..16].try_into().unwrap()), it.item_id);
    assert_eq!(u64::from_le_bytes(raw.data[16..24].try_into().unwrap()), id);
    assert_eq!(raw.data.len(), 8 + EvidenceItem::INIT_SPACE);
    assert_eq!(raw.data[167], it.bump, "the bump ends the legacy layout");
    assert_eq!(raw.data[168..176], [0u8; 8], "prepaid (the last field) is 0 until an advance");
    let pot_raw = w.env.svm.get_account(&evidence_pot_pda(id)).unwrap();
    assert_eq!(u64::from_le_bytes(pot_raw.data[8..16].try_into().unwrap()), id);
    assert_eq!(pot_raw.data.len(), 8 + EvidencePot::INIT_SPACE);
    assert_eq!((8 + EvidencePot::INIT_SPACE, 8 + EvidenceItem::INIT_SPACE, EVIDENCE_ITEM_LEGACY_LEN), (199, 176, 168));

    if let Ok(out) = std::env::var("EVIDENCE_VECTORS_OUT") {
        let items: Vec<serde_json::Value> = [a, b]
            .iter()
            .map(|k| item_json(k, &w.env.svm.get_account(k).unwrap().data, &w.item(k)))
            .collect();
        let v = serde_json::json!({
            "comment": "Written by solana/tests/tests/evidence.rs account_layouts_are_the_design (EVIDENCE_VECTORS_OUT=<this file>)",
            "pot": pot_json(&evidence_pot_pda(id), &pot_raw.data, &w.pot(id)),
            "items": items,
        });
        std::fs::write(&out, serde_json::to_string_pretty(&v).unwrap() + "\n").unwrap();
        println!("wrote {out}");
    }
}

// ------------------------------------------------------------------ open_evidence_pot

#[test]
fn open_is_the_admins_and_moves_the_subsidy_into_the_vault() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    let now = w.env.now();
    let judge = w.judge.pubkey();
    // Not the admin.
    let (stranger, stranger_usdc) = w.env.venue_caller(100 * USDC);
    venue_err(w.open_full(&stranger, stranger_usdc, id, STAKE, SUBSIDY, close, judge, EVEN), VenueError::NotAdmin);
    // The cutoff is after now and no later than the market's close time.
    venue_err(w.open(id, close + 1, EVEN), VenueError::EvidenceBadCutoff);
    venue_err(w.open(id, now, EVEN), VenueError::EvidenceBadCutoff);
    // p0: n values summing to 10,000, the rest zero.
    venue_err(w.open(id, close, [5_000, 4_999, 0, 0]), VenueError::EvidenceBadForecast);
    venue_err(w.open(id, close, [5_000, 4_000, 1_000, 0]), VenueError::EvidenceBadForecast);
    // A stake, a subsidy and a judge.
    venue_err(w.open_with(id, 0, SUBSIDY, close, EVEN), VenueError::EvidenceBadParams);
    venue_err(w.open_with(id, STAKE, 0, close, EVEN), VenueError::EvidenceBadParams);
    let admin = w.env.admin.insecure_clone();
    let from = admin_usdc(&mut w.env);
    venue_err(w.open_full(&admin, from, id, STAKE, SUBSIDY, close, Pubkey::default(), EVEN), VenueError::EvidenceBadParams);

    let vault0 = w.env.vault();
    let admin0 = w.env.balance(&from);
    let s = ok(w.open(id, close, f2(6_000)));
    assert_eq!(w.env.vault() - vault0, SUBSIDY);
    assert_eq!(admin0 - w.env.balance(&from), SUBSIDY);
    let p = w.pot(id);
    assert_eq!((p.market_id, p.n, p.judge, p.funder), (id, 2, judge, w.env.admin.pubkey()));
    assert_eq!((p.stake, p.subsidy, p.balance, p.cutoff), (STAKE, SUBSIDY, SUBSIDY, close));
    assert_eq!((p.items, p.judged, p.claimed, p.closed), (0, 0, 0, false));
    assert_eq!((p.forecast, p.pos, p.neg), (f2(6_000), [0; 4], [0; 4]));
    assert_eq!(p.bump, Pubkey::find_program_address(&[b"evidence_pot", &id.to_le_bytes()], &VENUE).1);
    let ev = decode_events::<EvidencePotOpened>(&s.meta.logs);
    assert_eq!(ev.len(), 1);
    assert_eq!((ev[0].pot, ev[0].market_id, ev[0].stake, ev[0].subsidy, ev[0].cutoff, ev[0].forecast), (evidence_pot_pda(id), id, STAKE, SUBSIDY, close, f2(6_000)));
    // One pot per market.
    assert_failed(w.open(id, close, EVEN));
    // A market whose trading is over takes no pot.
    let id2 = w.market(3, 2 * DAY);
    let close2 = w.close_ts(id2);
    w.env.set_time(close2);
    venue_err(w.open(id2, close2, [4_000, 3_000, 3_000, 0]), VenueError::EvidenceBadCutoff);
}

// ------------------------------------------------------------------ refresh_forecast

#[test]
fn refresh_is_the_judges_and_only_with_no_item_pending() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    ok(w.open(id, close - DAY, EVEN));
    let (stranger, _) = w.env.venue_caller(0);
    venue_err(w.refresh_by(&stranger, id, f2(5_500)), VenueError::EvidenceNotJudge);
    venue_err(w.refresh(id, [5_000, 4_999, 0, 0]), VenueError::EvidenceBadForecast);
    let s = ok(w.refresh(id, f2(5_500)));
    assert_eq!(w.pot(id).forecast, f2(5_500));
    let ev = decode_events::<ForecastRefreshed>(&s.meta.logs);
    assert_eq!((ev.len(), ev[0].forecast, ev[0].receipt_hash, ev[0].judged), (1, f2(5_500), receipt("refresh"), 0));

    // An item waits: the house move must come with its judgement, not before it.
    let a = w.item_ok(id);
    venue_err(w.refresh(id, f2(5_600)), VenueError::EvidenceItemPending);
    ok(w.judge(id, a, 0, f2(5_600), f2(5_800), VERDICT_NEW));
    ok(w.refresh(id, f2(5_900)));
    // Judging ends at the close time.
    w.env.set_time(close);
    venue_err(w.refresh(id, f2(6_000)), VenueError::EvidenceJudgingOver);
}

// ------------------------------------------------------------------ judge_evidence

#[test]
fn items_are_judged_in_commit_order_with_honest_verdicts() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    ok(w.open(id, close - DAY, EVEN));
    let a = w.item_ok(id);
    let b = w.item_ok(id);
    let c = w.item_ok(id);
    assert_eq!((w.item(&a).index, w.item(&b).index, w.item(&c).index, w.pot(id).items), (0, 1, 2, 3));
    let (stranger, _) = w.env.venue_caller(0);

    // Strictly in commit order, and the account must be the item at that index.
    venue_err(w.judge(id, b, 1, EVEN, f2(7_000), VERDICT_NEW), VenueError::EvidenceOutOfOrder);
    venue_err(w.judge(id, b, 0, EVEN, f2(7_000), VERDICT_NEW), VenueError::EvidenceBadItem);
    venue_err(w.judge_by(&stranger, id, a, 0, EVEN, f2(7_000), VERDICT_NEW), VenueError::EvidenceNotJudge);
    // Verdicts 1-4; any verdict but NEW leaves the forecast where the refresh put it.
    venue_err(w.judge(id, a, 0, EVEN, f2(7_000), 0), VenueError::EvidenceBadVerdict);
    venue_err(w.judge(id, a, 0, EVEN, f2(7_000), 5), VenueError::EvidenceBadVerdict);
    for v in [VERDICT_DUPLICATE, VERDICT_UNVERIFIABLE, VERDICT_IRRELEVANT] {
        venue_err(w.judge(id, a, 0, EVEN, f2(7_000), v), VenueError::EvidenceBadVerdict);
    }
    venue_err(w.judge(id, a, 0, [5_000, 4_000, 1_000, 0], f2(7_000), VERDICT_NEW), VenueError::EvidenceBadForecast);
    venue_err(w.judge(id, a, 0, EVEN, [7_000, 3_001, 0, 0], VERDICT_NEW), VenueError::EvidenceBadForecast);

    let s = ok(w.judge(id, a, 0, EVEN, f2(7_000), VERDICT_NEW));
    let ia = w.item(&a);
    assert_eq!((ia.judged, ia.verdict, ia.delta, ia.p_refresh, ia.p_after), (true, VERDICT_NEW, [16_000_000, -24_000_000, 0, 0], EVEN, f2(7_000)));
    assert_eq!(ia.receipt_hash, receipt(&format!("{id}-0")));
    let p = w.pot(id);
    assert_eq!((p.judged, p.forecast, p.pos, p.neg), (1, f2(7_000), [16_000_000, 0, 0, 0], [0, 24_000_000, 0, 0]));
    let ev = decode_events::<EvidenceJudged>(&s.meta.logs);
    assert_eq!((ev.len(), ev[0].item, ev[0].index, ev[0].verdict, ev[0].delta), (1, a, 0, VERDICT_NEW, ia.delta));
    // Never twice.
    venue_err(w.judge(id, a, 0, f2(7_000), f2(7_000), VERDICT_DUPLICATE), VenueError::EvidenceOutOfOrder);

    // A duplicate: the refresh may move the forecast (the house move, paid to nobody), the item does not.
    ok(w.judge(id, b, 1, f2(6_500), f2(6_500), VERDICT_DUPLICATE));
    let ib = w.item(&b);
    assert_eq!((ib.judged, ib.verdict, ib.delta, ib.p_refresh), (true, VERDICT_DUPLICATE, [0; 4], f2(6_500)));
    // The house move between items never shows in pos/neg.
    ok(w.judge(id, c, 2, f2(6_000), f2(4_000), VERDICT_NEW));
    let ic = w.item(&c);
    let d = math::deltas(&f2(6_000), &f2(4_000), 2);
    assert_eq!(ic.delta, d);
    let p = w.pot(id);
    assert_eq!(p.pos, [16_000_000, d[1] as u64, 0, 0]);
    assert_eq!(p.neg, [(-d[0]) as u64, 24_000_000, 0, 0]);
    assert_eq!(d[..2], [-20_000_000, 20_000_000]);
    assert_eq!((p.judged, p.forecast), (3, f2(4_000)));

    // An item of another market's pot is not this pot's.
    let id2 = w.market(2, 7 * DAY);
    ok(w.open(id2, close - DAY, EVEN));
    let other = w.item_ok(id2);
    let d1 = w.item_ok(id);
    venue_err(w.judge(id, other, 3, f2(4_000), f2(4_000), VERDICT_IRRELEVANT), VenueError::EvidenceBadItem);
    // Judging ends at the close time: the item left is refunded.
    w.env.set_time(close);
    venue_err(w.judge(id, d1, 3, f2(4_000), f2(4_000), VERDICT_IRRELEVANT), VenueError::EvidenceJudgingOver);
}

// ------------------------------------------------------------------ EVIDENCE_COMMIT through `execute`

#[test]
fn commit_creates_the_item_of_market_and_nf1() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    let cutoff = close - DAY;
    let nf1 = random_field();
    let hash = meta("content-a");
    // No pot yet.
    let (item, call, rem) = EW::commit_call(id, &nf1, hash, STAKE);
    venue_err(w.send_commit(item, call, rem), VenueError::EvidenceBadPot);
    ok(w.open(id, cutoff, EVEN));

    // The stake is exactly the pot's; the content hash is not zero; side and min_output are 0.
    let (item, call, rem) = EW::commit_call(id, &nf1, hash, STAKE - 1);
    venue_err(w.send_commit(item, call, rem), VenueError::EvidenceWrongStake);
    let (item, call, rem) = EW::commit_call(id, &nf1, [0; 32], STAKE);
    venue_err(w.send_commit(item, call, rem), VenueError::EvidenceBadContentHash);
    let (item, mut call, rem) = EW::commit_call(id, &nf1, hash, STAKE);
    call.side = 1;
    venue_err(w.send_commit(item, call, rem), VenueError::BadExtra);
    let (item, mut call, rem) = EW::commit_call(id, &nf1, hash, STAKE);
    call.min_output = 1;
    venue_err(w.send_commit(item, call, rem), VenueError::BadExtra);
    let (item, mut call, rem) = EW::commit_call(id, &nf1, hash, STAKE);
    call.extra.pop();
    venue_err(w.send_commit(item, call, rem), VenueError::BadExtra);
    // The item account is the PDA of (market id, nf1).
    let (_, call, rem) = EW::commit_call(id, &nf1, hash, STAKE);
    let wrong = evidence_item_pda(evidence_item_id(id ^ 1, &nf1));
    venue_err(w.send_commit(wrong, call, rem), VenueError::EvidenceBadItem);
    // The remaining accounts: this market's pot, then this market.
    let id2 = w.market(2, 7 * DAY);
    ok(w.open(id2, cutoff, EVEN));
    let (item, call, _) = EW::commit_call(id, &nf1, hash, STAKE);
    venue_err(w.send_commit(item, call.clone(), evidence_remaining(id2, false)), VenueError::EvidenceBadItem);
    let mut rem = evidence_remaining(id, false);
    rem[1] = AccountMeta::new_readonly(venue_market_pda(id2), false);
    venue_err(w.send_commit(item, call.clone(), rem), VenueError::EvidenceBadPot);
    let mut rem = evidence_remaining(id, false);
    rem[0] = AccountMeta::new(evidence_pot_pda(id2), false);
    venue_err(w.send_commit(item, call.clone(), rem), VenueError::EvidenceBadPot);
    venue_err(w.send_commit(item, call.clone(), vec![]), VenueError::EvidenceBadPot);

    // The item address is predictable once nf1 is public: a transfer to it must not block the commit.
    let griefer = Keypair::new();
    w.env.svm.airdrop(&griefer.pubkey(), 10_000_000_000).unwrap();
    ok(w.env.send(&[lamports_ix(&griefer.pubkey(), &item, 1_000_000)], &[&griefer]));
    let vault0 = w.env.vault();
    let relayer0 = w.env.lamports(&w.env.relayer.pubkey());
    let s = ok(w.send_commit(item, call.clone(), evidence_remaining(id, false)));
    assert_eq!(result_of(&s), (STAKE, 0), "minted = the stake, nothing paid out");
    assert_eq!(w.env.vault() - vault0, STAKE);
    assert!(relayer0 > w.env.lamports(&w.env.relayer.pubkey()), "the relayer pays the item's rent");
    let it = w.item(&item);
    assert_eq!((it.item_id, it.market_id, it.index, it.content_hash, it.stake), (evidence_item_id(id, &nf1), id, 0, hash, STAKE));
    assert_eq!((it.verdict, it.judged, it.claimed, it.delta), (0, false, false, [0; 4]));
    assert_eq!((it.committed_at, it.committed_slot), (w.env.now(), w.env.svm.get_sysvar::<Clock>().slot));
    assert_eq!(it.bump, Pubkey::find_program_address(&[b"evidence_item", &it.item_id.to_le_bytes()], &VENUE).1);
    let p = w.pot(id);
    assert_eq!((p.items, p.balance), (1, SUBSIDY + STAKE));
    let ev = decode_events::<EvidenceCommitted>(&s.meta.logs);
    assert_eq!((ev.len(), ev[0].item, ev[0].item_id, ev[0].index, ev[0].content_hash, ev[0].stake), (1, item, it.item_id, 0, hash, STAKE));
    // Once per nf1.
    assert_failed(w.send_commit(item, call, evidence_remaining(id, false)));
    // The next one is index 1.
    let b = w.item_ok(id);
    assert_eq!(w.item(&b).index, 1);

    // Commits stop at the cutoff (before the close time).
    w.env.set_time(cutoff);
    let (r, _) = w.commit(id);
    venue_err(r, VenueError::EvidenceCutoffPassed);
    // An early close stops them too.
    let id3 = w.market(2, 7 * DAY);
    ok(w.open(id3, w.close_ts(id3), EVEN));
    let admin = w.env.admin.insecure_clone();
    let ix = admin_ix(
        venue::accounts::CloseMarket { signer: admin.pubkey(), config: VENUE_CONFIG, market: venue_market_pda(id3) },
        venue::instruction::CloseTrading { evidence: String::new() },
    );
    ok(w.env.send(&[ix], &[&admin]));
    let (r, _) = w.commit(id3);
    venue_err(r, VenueError::EvidenceCutoffPassed);
}

// ------------------------------------------------------------------ EVIDENCE_CLAIM through `execute`, close_evidence_pot

#[test]
fn claims_pay_the_score_and_close_returns_only_the_unearned_subsidy() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    ok(w.open(id, close - DAY, EVEN));
    let a = w.item_ok(id); // toward Yes
    let b = w.item_ok(id); // back toward No
    let c = w.item_ok(id); // a duplicate
    let u = w.item_ok(id); // never judged
    ok(w.judge(id, a, 0, EVEN, f2(7_000), VERDICT_NEW));
    ok(w.judge(id, b, 1, f2(7_000), f2(5_000), VERDICT_NEW));
    ok(w.judge(id, c, 2, f2(5_000), f2(5_000), VERDICT_DUPLICATE));
    let p = w.pot(id);
    assert_eq!((p.pos[0], p.neg[0]), (16_000_000, 16_000_000));

    // Not final: no claim, no close.
    venue_err(w.claim(a, id), VenueError::NotFinal);
    venue_err(w.close(id), VenueError::NotFinal);
    resolve(&mut w.env, id, 1);
    w.books();

    // The whole note: amount = the stake.
    venue_err(w.claim_with(a, STAKE - 1, evidence_remaining(id, true)), VenueError::EvidenceWrongStake);
    // The pot and market of the item.
    let id2 = w.market(2, 7 * DAY);
    ok(w.open(id2, w.close_ts(id2) - DAY, EVEN));
    venue_err(w.claim_with(a, STAKE, evidence_remaining(id2, true)), VenueError::EvidenceBadItem);
    let mut rem = evidence_remaining(id, true);
    rem[1] = AccountMeta::new(venue_market_pda(id2), false);
    venue_err(w.claim_with(a, STAKE, rem), VenueError::EvidenceBadPot);
    let mut call_rem = evidence_remaining(id, true);
    call_rem.pop();
    venue_err(w.claim_with(a, STAKE, call_rem), VenueError::EvidenceBadPot);

    // a: +16e6 on the winner, the subsidy covers it (r = 1): 5 + 0.8 USDC.
    let vault0 = w.env.vault();
    let s = ok(w.claim(a, id));
    let pay_a = math::payout(STAKE, 16_000_000, SUBSIDY, 16_000_000, 16_000_000);
    assert_eq!(pay_a, 5_800_000);
    assert_eq!(result_of(&s), (pay_a, pay_a));
    assert_eq!(vault0 - w.env.vault(), pay_a);
    let ev = decode_events::<EvidenceClaimed>(&s.meta.logs);
    assert_eq!((ev.len(), ev[0].item, ev[0].winner, ev[0].delta, ev[0].paid, ev[0].judged), (1, a, 1, 16_000_000, pay_a, true));
    venue_err(w.claim(a, id), VenueError::EvidenceAlreadyClaimed);

    // The funder closes: the subsidy back less the gains the items can still claim.
    let g = math::gains_owed(STAKE, SUBSIDY, 16_000_000);
    assert_eq!(g, 800_000);
    let (stranger, stranger_usdc) = w.env.venue_caller(0);
    venue_err(w.close_by(&stranger, id, stranger_usdc), VenueError::NotAdmin);
    let admin = w.env.admin.insecure_clone();
    venue_err(w.close_by(&admin, id, stranger_usdc), VenueError::BadTokenAccount);
    let to = admin_usdc(&mut w.env);
    let funder0 = w.env.balance(&to);
    let balance0 = w.pot(id).balance;
    let s = ok(w.close(id));
    assert_eq!(w.env.balance(&to) - funder0, SUBSIDY - g);
    let p = w.pot(id);
    assert_eq!((p.closed, p.balance), (true, balance0 - (SUBSIDY - g)));
    let ev = decode_events::<EvidencePotClosed>(&s.meta.logs);
    assert_eq!((ev.len(), ev[0].winner, ev[0].gains_owed, ev[0].refunded), (1, 1, g, SUBSIDY - g));
    venue_err(w.close(id), VenueError::EvidencePotClosed);

    // Claims keep working after the close. b moved the forecast away from the winner: it loses 0.8 USDC.
    let s = ok(w.claim(b, id));
    assert_eq!(result_of(&s).0, STAKE - 800_000);
    // The duplicate and the unjudged item get their stake back.
    assert_eq!(result_of(&ok(w.claim(c, id))).0, STAKE);
    let s = ok(w.claim(u, id));
    assert_eq!(result_of(&s).0, STAKE);
    assert!(!decode_events::<EvidenceClaimed>(&s.meta.logs)[0].judged);
    // The forfeited part stays in the pot (here exactly b's loss, the gains rounding to nothing) until a sweep.
    let p = w.pot(id);
    assert_eq!((p.claimed, p.balance), (4, 800_000));
    w.books();
}

#[test]
fn gains_are_scaled_to_the_subsidy_and_hedging_nets_at_most_zero() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    // A small subsidy: 1 USDC for gains worth 5 × 0.5 = 2.5 USDC at r = 1, so r = 0.4.
    ok(w.open_with(id, STAKE, USDC, close - DAY, f2(1_000)));
    let a = w.item_ok(id);
    let b = w.item_ok(id);
    let h1 = w.item_ok(id);
    let h2 = w.item_ok(id);
    // a: 10 % → 60 % on Yes; b: no move (new but the forecast stays).
    ok(w.judge(id, a, 0, f2(1_000), f2(6_000), VERDICT_NEW));
    ok(w.judge(id, b, 1, f2(6_000), f2(6_000), VERDICT_NEW));
    // A hedge pair from one sender: up, then all the way back.
    ok(w.judge(id, h1, 2, f2(6_000), f2(9_000), VERDICT_NEW));
    ok(w.judge(id, h2, 3, f2(9_000), f2(6_000), VERDICT_NEW));
    resolve(&mut w.env, id, 1);
    let p = w.pot(id);
    let da = w.item(&a).delta[0];
    let d1 = w.item(&h1).delta[0];
    assert_eq!(w.item(&h2).delta[0], -d1);
    assert_eq!(p.pos[0], (da + d1) as u64);
    let paid: Vec<u64> = [a, b, h1, h2].iter().map(|&it| result_of(&ok(w.claim(it, id))).0).collect();
    for (it, &got) in [a, b, h1, h2].iter().zip(paid.iter()) {
        let d = w.item(it).delta[0];
        assert_eq!(got, math::payout(STAKE, d, USDC, p.pos[0], p.neg[0]));
    }
    // Gains never exceed the subsidy; the hedge pair gets back at most its two stakes.
    let gains: u64 = paid.iter().map(|&x| x.saturating_sub(STAKE)).sum();
    assert!(gains <= USDC, "gains {gains} > subsidy");
    assert!(paid[2] + paid[3] <= 2 * STAKE, "hedge pair {} + {} > 2 stakes", paid[2], paid[3]);
    assert!(paid[2] + paid[3] < 2 * STAKE, "r < 1 here, so the pair loses");
    assert_eq!(paid[1], STAKE);
    // The funder's close leaves exactly the gains owed (here the whole subsidy is owed), the claims already took it.
    let g = math::gains_owed(STAKE, USDC, p.pos[0]);
    assert_eq!(g, USDC);
    let to = admin_usdc(&mut w.env);
    let funder0 = w.env.balance(&to);
    ok(w.close(id));
    assert_eq!(w.env.balance(&to), funder0, "nothing unearned to return");
    w.books();
}

#[test]
fn a_cancelled_market_refunds_every_stake_and_the_subsidy() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    ok(w.open(id, close - DAY, EVEN));
    let a = w.item_ok(id);
    let b = w.item_ok(id);
    ok(w.judge(id, a, 0, EVEN, f2(10_000), VERDICT_NEW));
    ok(w.judge(id, b, 1, f2(10_000), f2(0), VERDICT_NEW));
    cancel(&mut w.env, id);
    let to = admin_usdc(&mut w.env);
    let funder0 = w.env.balance(&to);
    let s = ok(w.close(id));
    assert_eq!(w.env.balance(&to) - funder0, SUBSIDY);
    assert_eq!(decode_events::<EvidencePotClosed>(&s.meta.logs)[0].winner, 0);
    for it in [a, b] {
        let s = ok(w.claim(it, id));
        assert_eq!(result_of(&s).0, STAKE);
        assert_eq!(decode_events::<EvidenceClaimed>(&s.meta.logs)[0].winner, 0);
    }
    assert_eq!(w.pot(id).balance, 0);
    w.books();
}

#[test]
fn a_claim_settles_the_market_on_use_and_a_lost_item_pays_nothing() {
    let mut w = EW::new();
    let id = w.market(2, 2 * DAY);
    let close = w.close_ts(id);
    ok(w.open(id, close, EVEN));
    let a = w.item_ok(id);
    ok(w.judge(id, a, 0, EVEN, f2(0), VERDICT_NEW));
    // Past the resolution deadline with no vote: the claim's settle-on-use cancels the market, so the stake comes
    // back even though the item moved the forecast all the way to No.
    w.env.set_time(w.env.venue_market(id).resolution_deadline + 1);
    assert!(!w.env.venue_market(id).is_final());
    let s = ok(w.claim(a, id));
    assert!(w.env.venue_market(id).is_cancelled());
    assert_eq!(result_of(&s).0, STAKE);

    // On a resolved market an item that moved the forecast from certain Yes to certain No (Δ(Yes) = −1) pays 0
    // (`veiled` then refuses the claim: AmountTooSmall). 50 % → 0 % would cost only 0.75 of the stake.
    let id2 = w.market(2, 2 * DAY);
    ok(w.open(id2, w.close_ts(id2), f2(10_000)));
    let l = w.item_ok(id2);
    ok(w.judge(id2, l, 0, f2(10_000), f2(0), VERDICT_NEW));
    assert_eq!(w.item(&l).delta[0], -100_000_000);
    resolve(&mut w.env, id2, 1);
    assert_eq!(result_of(&ok(w.claim(l, id2))), (0, 0));
    assert_eq!(w.pot(id2).balance, SUBSIDY + STAKE, "the lost stake stays in the pot");
    w.books();
}

// ------------------------------------------------------------------ the sweep (economics stage)

/// Every item claimed: a sweep moves exactly what is left, the forfeited parts of stakes plus the rounding dust
/// (`G − Σ gains`), to Treasury, and nothing before the pot is closed. With a 1 USDC subsidy the gains are scaled
/// (r < 1), so they floor.
#[test]
fn a_sweep_after_every_claim_moves_exactly_the_forfeits_and_dust_to_treasury() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    ok(w.open_with(id, STAKE, USDC, close - DAY, f2(1_000)));
    let items: Vec<Pubkey> = (0..4).map(|_| w.item_ok(id)).collect();
    ok(w.judge(id, items[0], 0, f2(1_000), f2(6_133), VERDICT_NEW));
    ok(w.judge(id, items[1], 1, f2(6_133), f2(4_000), VERDICT_NEW));
    ok(w.judge(id, items[2], 2, f2(4_000), f2(8_777), VERDICT_NEW));
    ok(w.judge(id, items[3], 3, f2(8_777), f2(8_777), VERDICT_DUPLICATE));
    // Not final, not closed: no sweep.
    venue_err(w.sweep(id), VenueError::EvidencePotOpen);
    resolve(&mut w.env, id, 1);
    venue_err(w.sweep(id), VenueError::EvidencePotOpen);
    let p = w.pot(id);
    let g = math::gains_owed(STAKE, USDC, p.pos[0]);
    ok(w.close(id));
    // Closed, items still to claim, the market final only now: too early.
    venue_err(w.sweep(id), VenueError::EvidenceSweepTooEarly);
    let paid: Vec<u64> = items.iter().map(|&it| result_of(&ok(w.claim(it, id))).0).collect();
    let forfeits: u64 = paid.iter().map(|&x| STAKE.saturating_sub(x)).sum();
    let gains: u64 = paid.iter().map(|&x| x.saturating_sub(STAKE)).sum();
    assert!(forfeits > 0 && gains <= g);
    let p = w.pot(id);
    assert_eq!((p.claimed, p.balance), (4, forfeits + (g - gains)));
    // Only to Treasury USDC.
    let elsewhere = admin_usdc(&mut w.env);
    venue_err(w.sweep_to(id, elsewhere), VenueError::BadTokenAccount);
    let (t0, v0) = (w.env.balance(&TREASURY_ADDRESS), w.env.vault());
    let s = ok(w.sweep(id));
    let amount = forfeits + (g - gains);
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - t0, amount);
    assert_eq!(v0 - w.env.vault(), amount);
    let e = decode_events::<EvidencePotSwept>(&s.meta.logs);
    assert_eq!((e.len(), e[0].pot, e[0].market_id, e[0].amount, e[0].unclaimed_items), (1, evidence_pot_pda(id), id, amount, 0));
    let p = w.pot(id);
    assert_eq!((p.balance, p.claimed, p.items, p.closed), (0, 4, 4, true));
    // Nothing left: a second sweep moves nothing and is refused.
    venue_err(w.sweep(id), VenueError::NothingToWithdraw);
    // The account keeps its size: the sweep is recorded in fields it already has.
    assert_eq!(w.env.svm.get_account(&evidence_pot_pda(id)).unwrap().data.len(), 8 + EvidencePot::INIT_SPACE);
    w.books();
}

/// Items that never claim: 30 days after the market became final (`resolved_at`) anyone sweeps their share to
/// Treasury, and their claim is then refused with `EvidencePotSwept`, never an arithmetic error.
#[test]
fn after_the_delay_unclaimed_items_are_swept_and_their_claim_is_refused() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    ok(w.open(id, close - DAY, EVEN));
    let a = w.item_ok(id);
    let u = w.item_ok(id);
    let v = w.item_ok(id);
    ok(w.judge(id, a, 0, EVEN, f2(7_000), VERDICT_NEW));
    ok(w.judge(id, u, 1, f2(7_000), f2(6_000), VERDICT_NEW));
    resolve(&mut w.env, id, 1);
    let resolved_at = w.env.venue_market(id).resolved_at;
    ok(w.claim(a, id));
    ok(w.close(id));
    let p = w.pot(id);
    assert_eq!((p.claimed, p.items), (1, 3));
    w.env.set_time(resolved_at + venue::EVIDENCE_SWEEP_DELAY - 1);
    venue_err(w.sweep(id), VenueError::EvidenceSweepTooEarly);
    w.env.set_time(resolved_at + venue::EVIDENCE_SWEEP_DELAY);
    let held = w.pot(id).balance;
    let t0 = w.env.balance(&TREASURY_ADDRESS);
    let s = ok(w.sweep(id));
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - t0, held);
    let e = decode_events::<EvidencePotSwept>(&s.meta.logs);
    assert_eq!((e[0].amount, e[0].unclaimed_items), (held, 2));
    let p = w.pot(id);
    assert_eq!((p.balance, p.claimed), (0, 3));
    // The swept items' claims: refused, explicitly; a claimed one is still "already claimed".
    venue_err(w.claim(u, id), VenueError::EvidencePotSwept);
    venue_err(w.claim(v, id), VenueError::EvidencePotSwept);
    venue_err(w.claim(a, id), VenueError::EvidenceAlreadyClaimed);
    assert!(!w.item(&u).claimed && !w.item(&v).claimed);
    assert_eq!(w.env.svm.get_account(&evidence_pot_pda(id)).unwrap().data.len(), 8 + EvidencePot::INIT_SPACE);
    w.books();
}

/// A cancelled market records no time: the delay runs from the latest time the clock cancels it, one second past its
/// resolution deadline (an admin cancel is earlier, so its claim window only gets longer).
#[test]
fn a_cancelled_markets_pot_is_swept_from_its_resolution_deadline() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    ok(w.open(id, close - DAY, EVEN));
    let a = w.item_ok(id);
    let u = w.item_ok(id);
    cancel(&mut w.env, id);
    ok(w.claim(a, id));
    ok(w.close(id));
    assert_eq!(w.pot(id).balance, STAKE, "the unclaimed stake is all that is left");
    let deadline = w.env.venue_market(id).resolution_deadline;
    w.env.set_time(deadline + venue::EVIDENCE_SWEEP_DELAY);
    venue_err(w.sweep(id), VenueError::EvidenceSweepTooEarly);
    w.env.set_time(deadline + 1 + venue::EVIDENCE_SWEEP_DELAY);
    let t0 = w.env.balance(&TREASURY_ADDRESS);
    ok(w.sweep(id));
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - t0, STAKE);
    venue_err(w.claim(u, id), VenueError::EvidencePotSwept);
    w.books();
}

// ------------------------------------------------------------------ the advance (design §3.5) through `execute`

#[test]
fn an_advance_pays_part_of_the_payout_now_and_the_claim_pays_the_rest() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    let close = w.close_ts(id);
    ok(w.open(id, close - DAY, EVEN));
    let a = w.item_ok(id); // toward Yes: +0.16 if Yes wins, −0.24 if No
    let b = w.item_ok(id); // already known
    let u = w.item_ok(id); // not judged yet
    ok(w.judge(id, a, 0, EVEN, f2(7_000), VERDICT_NEW));
    ok(w.judge(id, b, 1, f2(7_000), f2(7_000), VERDICT_DUPLICATE));
    let adv = math::advance(STAKE, &w.item(&a).delta);
    assert_eq!(adv, 500_000, "a tenth of the stake: No would still pay 3.8");

    // Only an item judged NEW, and only the exact amount.
    venue_err(w.advance(u, id, adv), VenueError::EvidenceNoAdvance);
    venue_err(w.advance(b, id, adv), VenueError::EvidenceNoAdvance);
    venue_err(w.advance(a, id, adv - 1), VenueError::EvidenceWrongAdvance);
    venue_err(w.advance(a, id, adv + 1), VenueError::EvidenceWrongAdvance);
    // The whole note before the result is the claim, which waits for it.
    venue_err(w.advance(a, id, STAKE), VenueError::NotFinal);

    let (vault0, balance0) = (w.env.vault(), w.pot(id).balance);
    let s = ok(w.advance(a, id, adv));
    assert_eq!(result_of(&s), (adv, adv));
    assert_eq!(vault0 - w.env.vault(), adv);
    assert_eq!(balance0 - w.pot(id).balance, adv);
    let it = w.item(&a);
    assert_eq!((it.prepaid, it.claimed, w.pot(id).claimed), (adv, false, 0), "an advance is not the claim");
    let ev = decode_events::<EvidenceAdvanced>(&s.meta.logs);
    assert_eq!(
        (ev.len(), ev[0].pot, ev[0].item, ev[0].item_id, ev[0].market_id, ev[0].amount, ev[0].balance),
        (1, evidence_pot_pda(id), a, it.item_id, id, adv, balance0 - adv)
    );
    // Once per item; the rest of the note waits for the result.
    venue_err(w.advance(a, id, adv), VenueError::EvidenceAdvanceTaken);
    venue_err(w.claim_rest(a, id, adv), VenueError::NotFinal);

    // No wins: a moved the forecast the wrong way, and still pays more than its advance.
    resolve(&mut w.env, id, 2);
    w.books();
    // On a final market there is no advance: any amount but the rest of the note is a wrong claim.
    venue_err(w.claim(a, id), VenueError::EvidenceWrongStake);
    let pot = w.pot(id);
    let pay = math::payout(STAKE, w.item(&a).delta[1], SUBSIDY, pot.pos[1], pot.neg[1]);
    assert_eq!(pay, 3_800_000);
    let s = ok(w.claim_rest(a, id, adv));
    assert_eq!(result_of(&s), (pay - adv, pay - adv), "the payout less the advance: 3.3");
    assert_eq!(decode_events::<EvidenceClaimed>(&s.meta.logs)[0].paid, pay - adv);
    assert!(w.item(&a).claimed);
    venue_err(w.claim_rest(a, id, adv), VenueError::EvidenceAlreadyClaimed);
    // The others are untouched: the stake back.
    assert_eq!(result_of(&ok(w.claim(b, id))).0, STAKE);
    assert_eq!(result_of(&ok(w.claim(u, id))).0, STAKE);
    // The funder's close is unchanged: no gain for No, so the whole subsidy; the 1.2 a forfeited stays.
    ok(w.close(id));
    assert_eq!(w.pot(id).balance, STAKE - pay);
    w.books();
}

#[test]
fn an_advance_is_covered_whatever_wins_and_a_hedge_pair_still_nets_at_most_zero() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    ok(w.open(id, w.close_ts(id) - DAY, EVEN));
    let up = w.item_ok(id);
    let down = w.item_ok(id);
    ok(w.judge(id, up, 0, EVEN, f2(9_000), VERDICT_NEW));
    ok(w.judge(id, down, 1, f2(9_000), EVEN, VERDICT_NEW));
    // Both sides of the pair take their advance at once.
    let a_up = math::advance(STAKE, &w.item(&up).delta);
    let a_down = math::advance(STAKE, &w.item(&down).delta);
    assert_eq!((a_up, a_down), (500_000, 500_000));
    ok(w.advance(up, id, a_up));
    ok(w.advance(down, id, a_down));
    resolve(&mut w.env, id, 1);
    let r_up = result_of(&ok(w.claim_rest(up, id, a_up))).0;
    let r_down = result_of(&ok(w.claim_rest(down, id, a_down))).0;
    assert!(a_up + r_up + a_down + r_down <= 2 * STAKE, "hedge pair with advances {} > its stakes", a_up + r_up + a_down + r_down);
    w.books();

    // A bold item: the advance is what its worst outcome pays, so even that outcome leaves a claim of 0, not less.
    let id2 = w.market(2, 7 * DAY);
    ok(w.open(id2, w.close_ts(id2) - DAY, f2(10_000)));
    let bold = w.item_ok(id2);
    ok(w.judge(id2, bold, 0, f2(10_000), f2(500), VERDICT_NEW));
    let a_bold = math::advance(STAKE, &w.item(&bold).delta);
    assert_eq!(a_bold, 487_500);
    ok(w.advance(bold, id2, a_bold));
    resolve(&mut w.env, id2, 1);
    assert_eq!(result_of(&ok(w.claim_rest(bold, id2, a_bold))), (0, 0), "Yes pays exactly the advance");
    w.books();

    // A cancelled market refunds the stake, less the advance.
    let id3 = w.market(2, 7 * DAY);
    ok(w.open(id3, w.close_ts(id3) - DAY, EVEN));
    let c = w.item_ok(id3);
    ok(w.judge(id3, c, 0, EVEN, f2(0), VERDICT_NEW));
    let a_c = math::advance(STAKE, &w.item(&c).delta);
    ok(w.advance(c, id3, a_c));
    cancel(&mut w.env, id3);
    assert_eq!(result_of(&ok(w.claim_rest(c, id3, a_c))).0, STAKE - a_c);
    w.books();
}

/// An item as committed before `prepaid` existed: `EVIDENCE_ITEM_LEGACY_LEN` bytes and that length's rent.
fn shrink_to_legacy(env: &mut Env, key: &Pubkey) {
    let mut acc = env.svm.get_account(key).unwrap();
    assert_eq!(acc.data[EVIDENCE_ITEM_LEGACY_LEN..], [0u8; 8]);
    acc.data.truncate(EVIDENCE_ITEM_LEGACY_LEN);
    acc.lamports = env.svm.minimum_balance_for_rent_exemption(EVIDENCE_ITEM_LEGACY_LEN);
    env.svm.set_account(*key, acc).unwrap();
}

#[test]
fn a_legacy_item_is_judged_and_claimed_as_before_and_grows_to_take_an_advance() {
    let mut w = EW::new();
    let id = w.market(2, 7 * DAY);
    ok(w.open(id, w.close_ts(id) - DAY, EVEN));
    let a = w.item_ok(id);
    let b = w.item_ok(id);
    shrink_to_legacy(&mut w.env, &a);
    shrink_to_legacy(&mut w.env, &b);
    ok(w.judge(id, a, 0, EVEN, f2(7_000), VERDICT_NEW));
    ok(w.judge(id, b, 1, f2(7_000), f2(6_000), VERDICT_NEW));
    let len = |w: &EW, k: &Pubkey| w.env.svm.get_account(k).unwrap().data.len();
    assert_eq!((len(&w, &a), len(&w, &b)), (EVIDENCE_ITEM_LEGACY_LEN, EVIDENCE_ITEM_LEGACY_LEN), "judging keeps the length");
    assert_eq!((w.item(&a).delta, w.item(&a).judged), (math::deltas(&EVEN, &f2(7_000), 2), true));

    // The advance grows a to the full length; the relayer tops up the rent.
    let adv = math::advance(STAKE, &w.item(&a).delta);
    ok(w.advance(a, id, adv));
    let acc = w.env.svm.get_account(&a).unwrap();
    assert_eq!(acc.data.len(), 8 + EvidenceItem::INIT_SPACE);
    assert_eq!(acc.lamports, w.env.svm.minimum_balance_for_rent_exemption(8 + EvidenceItem::INIT_SPACE));
    assert_eq!(w.item(&a).prepaid, adv);

    resolve(&mut w.env, id, 1);
    let pot = w.pot(id);
    // b took no advance: a legacy item claims the whole note, as before, and keeps its length.
    let pay_b = math::payout(STAKE, w.item(&b).delta[0], SUBSIDY, pot.pos[0], pot.neg[0]);
    assert_eq!(result_of(&ok(w.claim(b, id))).0, pay_b);
    assert_eq!((len(&w, &b), w.item(&b).claimed), (EVIDENCE_ITEM_LEGACY_LEN, true));
    let pay_a = math::payout(STAKE, w.item(&a).delta[0], SUBSIDY, pot.pos[0], pot.neg[0]);
    assert_eq!(result_of(&ok(w.claim_rest(a, id, adv))).0, pay_a - adv);
    w.books();
}

// ------------------------------------------------------------------ actions 16-17 through `veiled`

struct World {
    env: Env,
    alice: usize,
    bob: usize,
    creator: usize,
    judge: Keypair,
    markets: Vec<u64>,
}

/// `veiled` plus the venue (caller authority = `veiled`'s Authority PDA), two funded senders and a market creator.
fn world() -> World {
    let mut env = Env::new();
    ok(env.venue_initialize(AUTHORITY_ADDRESS));
    let alice = env.new_wallet(10_000 * USDC);
    env.deposit(alice, 1_000 * USDC).unwrap();
    let bob = env.new_wallet(10_000 * USDC);
    env.deposit(bob, 1_000 * USDC).unwrap();
    let creator = env.new_wallet(10_000 * USDC);
    env.deposit(creator, 10_000 * USDC).unwrap();
    let judge = Keypair::new();
    env.svm.airdrop(&judge.pubkey(), 10_000_000_000).unwrap();
    admin_usdc(&mut env);
    World { env, alice, bob, creator, judge, markets: vec![] }
}

impl World {
    fn largest_usdc(&self, wallet: usize) -> usize {
        self.env
            .unspent(wallet, (KIND_BALANCE, USDC_ASSET, 0))
            .into_iter()
            .max_by_key(|&i| self.env.notes[i].amount)
            .expect("an unspent USDC note")
    }

    /// A private MKT_CREATE of a 2-outcome market (100 USDC) with a pot (devnet defaults, cutoff a day before close).
    fn market_with_pot(&mut self, label: &str) -> u64 {
        let hash = meta(label);
        let id = venue_id(&hash);
        let m = venue_market_pda(id);
        let note = self.largest_usdc(self.creator);
        let p = self.env.prepare_venue_create(note, 2, 100 * USDC, hash, m, Some(m), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
        let ixs = self.env.transact_ixs(&p);
        let r = self.env.relayer.insecure_clone();
        let sent = ok(self.env.send(&ixs, &[&r]));
        self.env.book(&p, &sent);
        let close = self.env.venue_market(id).close_ts;
        let admin = self.env.admin.insecure_clone();
        let from = admin_usdc(&mut self.env);
        ok(self.env.send(&[open_ix(&admin.pubkey(), from, id, STAKE, SUBSIDY, close - DAY, self.judge.pubkey(), EVEN)], &[&admin]));
        self.markets.push(id);
        self.check();
        id
    }

    fn check(&self) {
        check_books(&self.env, &self.markets);
        self.env.check_invariants();
    }

    /// EVIDENCE_COMMIT of the stake (the note pays stake + the relayer fee) from `wallet`'s largest USDC note.
    fn prep_commit(&self, wallet: usize, id: u64, label: &str) -> Prepared {
        let n = self.largest_usdc(wallet);
        self.env.prepare_evidence_commit(n, id, meta(label), STAKE + MIN_FEE)
    }

    /// Submits a prepared commit: (item, the minted kind-7 note).
    fn commit(&mut self, p: &Prepared) -> (Pubkey, usize) {
        ok(self.env.submit(p));
        self.check();
        (p.venue_market.unwrap(), self.env.notes.len() - 1)
    }

    fn judge(&mut self, id: u64, item: Pubkey, index: u32, p_refresh: [u16; 4], p_after: [u16; 4], verdict: u8) {
        let j = self.judge.insecure_clone();
        ok(self.env.send(&[judge_ix(&j.pubkey(), id, item, index, p_refresh, p_after, verdict)], &[&j]));
    }

    /// EVIDENCE_CLAIM of note `n`: Ok(the minted USDC amount).
    fn claim(&mut self, n: usize, item: Pubkey, id: u64) -> Result<u64, Failed> {
        let q = self.env.prepare_evidence_claim(n, item, id);
        self.env.try_submit(&q)?;
        self.check();
        Ok(self.env.notes.last().unwrap().amount)
    }
}

#[test]
fn evidence_commit_judge_resolve_claim_through_veiled() {
    let mut w = world();
    let id = w.market_with_pot("ev-flow");
    let p = w.prep_commit(w.alice, id, "alice-fact");
    // The item is the PDA of (market id, nf1), nf1 = P(sk, commitment) of the note (as the SDK derives it); the proof
    // binds it (ext.market) and the content hash (recipient).
    let item_id = evidence_item_id(id, &p.nf1);
    assert_eq!(p.venue_market, Some(evidence_item_pda(item_id)));
    assert_eq!((p.args.action, p.args.side, p.args.min_output, p.args.recipient), (ACTION_EVIDENCE_COMMIT, 0, 0, Pubkey::new_from_array(meta("alice-fact"))));
    let pool0 = w.env.balance(&POOL_USDC_ADDRESS);
    let treasury0 = w.env.balance(&TREASURY_ADDRESS);
    let vault0 = w.env.vault();
    let (a, a_note) = w.commit(&p);
    let n = &w.env.notes[a_note];
    assert_eq!((n.kind, n.asset, n.sub, n.amount), (KIND_EVIDENCE, item_id, 0, STAKE));
    // USDC: the stake to the vault (the pot), the relayer fee to Treasury.
    assert_eq!(pool0 - w.env.balance(&POOL_USDC_ADDRESS), STAKE + MIN_FEE);
    assert_eq!(w.env.balance(&TREASURY_ADDRESS) - treasury0, MIN_FEE);
    assert_eq!(w.env.vault() - vault0, STAKE);
    assert_eq!(w.env.evidence_item(&a).content_hash, meta("alice-fact"));

    let q = w.prep_commit(w.bob, id, "bob-fact");
    let (b, b_note) = w.commit(&q);
    assert_eq!(w.env.evidence_item(&b).index, 1);
    // A hedge pair from one sender (two of Bob's notes): up, then all the way back.
    let (h1, h1_note) = { let p = w.prep_commit(w.bob, id, "hedge-up"); w.commit(&p) };
    let (h2, h2_note) = { let p = w.prep_commit(w.bob, id, "hedge-down"); w.commit(&p) };
    w.judge(id, a, 0, EVEN, f2(7_000), VERDICT_NEW);
    w.judge(id, b, 1, f2(7_000), f2(6_000), VERDICT_NEW);
    w.judge(id, h1, 2, f2(6_000), f2(9_500), VERDICT_NEW);
    w.judge(id, h2, 3, f2(9_500), f2(6_000), VERDICT_NEW);

    // Not final: the venue refuses the claim and the note stays unspent.
    let c = w.env.prepare_evidence_claim(a_note, a, id);
    assert_code(w.env.try_submit(&c), venue_code_of(VenueError::NotFinal));
    assert!(!w.env.notes[a_note].spent);

    resolve(&mut w.env, id, 1);
    w.check();
    let pot = w.env.evidence_pot(id);
    let pay_a = math::payout(STAKE, w.env.evidence_item(&a).delta[0], SUBSIDY, pot.pos[0], pot.neg[0]);
    let pay_b = math::payout(STAKE, w.env.evidence_item(&b).delta[0], SUBSIDY, pot.pos[0], pot.neg[0]);
    assert!(pay_a > STAKE && pay_b < STAKE);
    let pool0 = w.env.balance(&POOL_USDC_ADDRESS);
    assert_eq!(w.claim(a_note, a, id).unwrap(), pay_a - MIN_FEE);
    assert_eq!(w.claim(b_note, b, id).unwrap(), pay_b - MIN_FEE);
    assert_eq!(w.env.balance(&POOL_USDC_ADDRESS) - pool0, pay_a + pay_b - 2 * MIN_FEE);
    // Once: the evidence note's nullifier is spent.
    assert_failed(w.env.try_submit(&c));
    // The hedge pair nets at most its stakes (here less: two fees, and the floors).
    let pay_h1 = w.claim(h1_note, h1, id).unwrap();
    let pay_h2 = w.claim(h2_note, h2, id).unwrap();
    assert!(pay_h1 + pay_h2 + 2 * MIN_FEE <= 2 * STAKE, "hedge pair {pay_h1} + {pay_h2} > its stakes");
    let pot = w.env.evidence_pot(id);
    let paid = pay_a + pay_b + pay_h1 + pay_h2 + 2 * MIN_FEE;
    assert_eq!((pot.claimed, pot.balance), (4, SUBSIDY + 4 * STAKE - paid));
    w.check();
}

#[test]
fn evidence_advance_through_veiled_then_the_rest_at_the_claim() {
    let mut w = world();
    let id = w.market_with_pot("ev-advance");
    let (a, a_note) = { let p = w.prep_commit(w.alice, id, "alice-advance"); w.commit(&p) };
    w.judge(id, a, 0, EVEN, f2(7_000), VERDICT_NEW);
    let item_id = w.env.evidence_item(&a).item_id;
    let adv = math::advance(STAKE, &w.env.evidence_item(&a).delta);
    // The advance spends `adv` units of the kind-7 note: a USDC note of `adv − fee`, and the proof's change note keeps
    // the rest of the stake as units of the same item.
    let pool0 = w.env.balance(&POOL_USDC_ADDRESS);
    let p = w.env.prepare_evidence_advance(a_note, a, id, adv);
    ok(w.env.submit(&p));
    w.check();
    let k = w.env.notes.len();
    let rest_note = k - 2;
    let (rest, usdc) = (&w.env.notes[rest_note], &w.env.notes[k - 1]);
    assert_eq!((rest.kind, rest.asset, rest.sub, rest.amount, rest.spent), (KIND_EVIDENCE, item_id, 0, STAKE - adv, false));
    assert_eq!((usdc.kind, usdc.amount), (KIND_BALANCE, adv - MIN_FEE));
    assert_eq!(w.env.balance(&POOL_USDC_ADDRESS) - pool0, adv - MIN_FEE);
    assert_eq!(w.env.evidence_item(&a).prepaid, adv);
    // A second advance from the change note: refused by the venue, the note stays.
    let again = w.env.prepare_evidence_advance(rest_note, a, id, adv);
    assert_code(w.env.try_submit(&again), venue_code_of(VenueError::EvidenceAdvanceTaken));
    assert!(!w.env.notes[rest_note].spent);

    resolve(&mut w.env, id, 1);
    w.check();
    let pot = w.env.evidence_pot(id);
    let pay = math::payout(STAKE, w.env.evidence_item(&a).delta[0], SUBSIDY, pot.pos[0], pot.neg[0]);
    // The final claim spends the change note: the payout less the advance, less the fee.
    assert_eq!(w.claim(rest_note, a, id).unwrap(), pay - adv - MIN_FEE);
    assert!(w.env.evidence_item(&a).claimed);
    let pot = w.env.evidence_pot(id);
    assert_eq!((pot.claimed, pot.balance), (1, SUBSIDY + STAKE - pay));
    w.check();
}

#[test]
fn evidence_refunds_and_refusals_through_veiled() {
    let mut w = world();
    let id = w.market_with_pot("ev-refunds");
    let close = w.env.venue_market(id).close_ts;
    // A commit of another amount than the stake: refused by the venue, the note stays.
    let n = w.largest_usdc(w.alice);
    let p = w.env.prepare_evidence_commit(n, id, meta("short"), STAKE + MIN_FEE - 1);
    assert_code(w.env.try_submit(&p), venue_code_of(VenueError::EvidenceWrongStake));
    assert!(!w.env.notes[n].spent);
    let (lost, lost_note) = { let p = w.prep_commit(w.alice, id, "to-no"); w.commit(&p) };
    let (unjudged, unjudged_note) = { let p = w.prep_commit(w.bob, id, "late"); w.commit(&p) };
    // Certain Yes to certain No: Δ(Yes) = −1, the whole stake (the refresh to 100 % is the house move).
    w.judge(id, lost, 0, f2(10_000), f2(0), VERDICT_NEW);
    // Past the cutoff: refused.
    w.env.set_time(close - DAY);
    let p = w.prep_commit(w.alice, id, "too-late");
    assert_code(w.env.try_submit(&p), venue_code_of(VenueError::EvidenceCutoffPassed));
    resolve(&mut w.env, id, 1);
    // The item moved the forecast all the way to the loser: it pays 0, which `veiled` refuses (≤ the fee).
    let q = w.env.prepare_evidence_claim(lost_note, lost, id);
    assert_veiled_err(w.env.try_submit(&q), VeiledError::AmountTooSmall);
    assert!(!w.env.notes[lost_note].spent);
    assert!(!w.env.evidence_item(&lost).claimed);
    // The unjudged item: the stake back, less the relayer fee.
    assert_eq!(w.claim(unjudged_note, unjudged, id).unwrap(), STAKE - MIN_FEE);

    // A cancelled market refunds every stake.
    let id2 = w.market_with_pot("ev-cancelled");
    let (x, x_note) = { let p = w.prep_commit(w.alice, id2, "x"); w.commit(&p) };
    w.judge(id2, x, 0, EVEN, f2(0), VERDICT_NEW);
    cancel(&mut w.env, id2);
    assert_eq!(w.claim(x_note, x, id2).unwrap(), STAKE - MIN_FEE);
    w.check();
}

#[test]
fn evidence_item_binding_cannot_be_swapped() {
    let mut w = world();
    let id = w.market_with_pot("ev-bind-a");
    let id2 = w.market_with_pot("ev-bind-b");
    let p = w.prep_commit(w.alice, id, "bind");
    let note = p.spent[0];
    let refuse = |w: &mut World, q: &Prepared, e: VeiledError| {
        assert_veiled_err(w.env.try_submit(q), e);
        assert!(!w.env.notes[note].spent);
    };
    // Another market in the remaining accounts: not the proven item (veiled re-derives it before the proof).
    let mut q = p.clone();
    q.remaining = evidence_remaining(id2, false);
    refuse(&mut w, &q, VeiledError::EvidenceItemMismatch);
    // The other market's item for this nf1: the proof binds the item account.
    q.venue_market = Some(evidence_item_pda(evidence_item_id(id2, &p.nf1)));
    refuse(&mut w, &q, VeiledError::InvalidProof);
    // The content hash is bound by the proof, and must not be zero.
    let mut q = p.clone();
    q.args.recipient = Pubkey::new_from_array(meta("other"));
    refuse(&mut w, &q, VeiledError::InvalidProof);
    q.args.recipient = Pubkey::default();
    refuse(&mut w, &q, VeiledError::BadRecipient);
    // side 0 only.
    let mut q = p.clone();
    q.args.side = 1;
    refuse(&mut w, &q, VeiledError::BadSide);
    // The remaining accounts: exactly [pot, market], both the venue's (V1).
    let mut q = p.clone();
    q.remaining = vec![];
    refuse(&mut w, &q, VeiledError::MissingMarketAccounts);
    q.remaining = evidence_remaining(id, false);
    q.remaining.push(AccountMeta::new_readonly(venue_market_pda(id2), false));
    refuse(&mut w, &q, VeiledError::MissingMarketAccounts);
    let fake = Pubkey::new_unique();
    let data = w.env.svm.get_account(&venue_market_pda(id)).unwrap().data;
    w.env.put(fake, data, SYSTEM);
    q.remaining = evidence_remaining(id, false);
    q.remaining[1] = AccountMeta::new_readonly(fake, false);
    refuse(&mut w, &q, VeiledError::BadVenueAccount);
    // V1: the item address held by an account that is not empty and not the venue's.
    let item = p.venue_market.unwrap();
    w.env.put(item, vec![1, 2, 3], SYSTEM);
    refuse(&mut w, &p, VeiledError::BadVenueAccount);
    w.env.svm.set_account(item, solana_account::Account::default()).unwrap();

    let (item, inote) = w.commit(&p);
    // V2: a claim of this item's note against another item fails the proof (its class is the other asset).
    let (other, _) = { let p = w.prep_commit(w.bob, id, "other"); w.commit(&p) };
    resolve(&mut w.env, id, 1);
    let mut q = w.env.prepare_evidence_claim(inote, item, id);
    q.venue_market = Some(other);
    assert_veiled_err(w.env.try_submit(&q), VeiledError::InvalidProof);
    // A claim's accounts are the venue's too, and exactly two.
    let mut q = w.env.prepare_evidence_claim(inote, item, id);
    q.remaining[1] = AccountMeta::new(fake, false);
    assert_veiled_err(w.env.try_submit(&q), VeiledError::BadVenueAccount);
    q.remaining = vec![];
    assert_veiled_err(w.env.try_submit(&q), VeiledError::MissingMarketAccounts);
    // The venue checks the pot and market are the item's.
    q.remaining = evidence_remaining(id2, true);
    assert_code(w.env.try_submit(&q), venue_code_of(VenueError::EvidenceBadItem));
    let q = w.env.prepare_evidence_claim(inote, item, id);
    assert_eq!(w.claim(inote, item, id).unwrap(), STAKE - MIN_FEE);
    let _ = q;
    w.check();
}

#[test]
fn evidence_actions_fit_one_packet_with_alts() {
    // The relayer's tables: the global one plus the venue entries (program, config, vault: the SDK's
    // `venueLookupTableAddresses`). The item, pot and market stay static keys (the worst case); a per-market table with
    // the pot and the market saves 62 B more (measured below, not sent).
    let mut w = world();
    let id = w.market_with_pot("ev-perf");
    let global = global_alt_addresses(&w.env);
    let tables = vec![w.env.create_alt(&global), w.env.create_alt(&[VENUE, VENUE_CONFIG, VENUE_VAULT])];
    let send = |w: &mut World, p: &Prepared, tables: &[solana_message::AddressLookupTableAccount]| -> Sent {
        let ixs = w.env.transact_ixs(p);
        let relayer = w.env.relayer.insecure_clone();
        let s = ok(w.env.send_v0(&ixs, &[&relayer], tables));
        w.env.book(p, &s);
        s
    };
    let mut rows = vec![];
    let p = w.prep_commit(w.alice, id, "perf");
    let with_market_table = {
        let t = vec![
            w.env.create_alt(&global),
            w.env.create_alt(&[VENUE, VENUE_CONFIG, VENUE_VAULT, evidence_pot_pda(id), venue_market_pda(id)]),
        ];
        let relayer = w.env.relayer.insecure_clone();
        v0_size(&w.env.build_v0(&w.env.transact_ixs(&p), &[&relayer], &t))
    };
    let s = send(&mut w, &p, &tables);
    rows.push(("EVIDENCE_COMMIT", s.cu[0], s.size));
    let item = p.venue_market.unwrap();
    let note = w.env.notes.len() - 1;
    w.judge(id, item, 0, EVEN, f2(8_000), VERDICT_NEW);
    resolve(&mut w.env, id, 1);
    let q = w.env.prepare_evidence_claim(note, item, id);
    let s = send(&mut w, &q, &tables);
    rows.push(("EVIDENCE_CLAIM (settled market)", s.cu[0], s.size));
    // A claim that settles the market on use (past the resolution deadline: cancelled, refund).
    let id2 = w.market_with_pot("ev-perf-2");
    let p = w.prep_commit(w.bob, id2, "perf-2");
    ok(w.env.submit(&p));
    let item2 = p.venue_market.unwrap();
    let note2 = w.env.notes.len() - 1;
    w.env.set_time(w.env.venue_market(id2).resolution_deadline + 1);
    let tables2 = vec![w.env.create_alt(&global), w.env.create_alt(&[VENUE, VENUE_CONFIG, VENUE_VAULT])];
    let q = w.env.prepare_evidence_claim(note2, item2, id2);
    let s = send(&mut w, &q, &tables2);
    rows.push(("EVIDENCE_CLAIM (settles on use)", s.cu[0], s.size));
    w.check();
    println!("| evidence action | CU (veiled, incl. CPIs) | v0 + 2 ALT size (B) |");
    for (a, cu, size) in &rows {
        println!("| {a} | {cu} | {size} |");
        assert!(*size <= PACKET, "{a}: {size} B > {PACKET}");
        assert!(*cu <= CU_LIMIT as u64, "{a}: {cu} CU > relayer limit {CU_LIMIT}");
    }
    println!("EVIDENCE_COMMIT with the pot and market in a table too: {with_market_table} B");
    assert!(with_market_table < rows[0].2);
}
