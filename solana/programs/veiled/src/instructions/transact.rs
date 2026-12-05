//! `transact`: one private action per instruction (ARCHITECTURE §5.3). The relayer is the only signer; the proof
//! is the authorization. Every public input is rebuilt here from on-chain data and the action:
//! kind/asset/sub come from the action and the market record, never from the caller.
use anchor_lang::prelude::*;

use crate::attestation::require_screened;
use crate::constants::*;
use crate::crypto::{commitment, ext_data_hash, fe, is_field, origin, verify_proof, Ext, N_PUBLIC, PROOF_BYTES};
use crate::errors::VeiledError;
use crate::events::{Leaves, Settled, Withdrawn};
use crate::instructions::market::settle_pool;
use crate::pm_amm::program::PmAmm;
use crate::pmamm::{read_market, swap, swap_direction, MarketCpi};
use crate::state::{Config, MarketRecord, Nullifier, Tree};
use crate::venue;
use crate::token::create_pda_account;
use crate::token::{read_token_account, transfer};
use anchor_lang::Discriminator;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct TransactArgs {
    /// Compressed Groth16 proof: A (negated, G1 32) || B (G2 64: x.c1 || x.c0) || C (G1 32), big-endian, flags in the
    /// top two bits of each point's first byte (0x80 = larger y, 0x40 = infinity, never accepted).
    pub proof: [u8; PROOF_BYTES],
    pub root: [u8; 32],
    /// Tree the proof's `root` belongs to (the input tree; the new leaves go into the active tree).
    pub tree_id: u32,
    pub change_commitment: [u8; 32],
    /// Amount released from the spent notes (USDC for BUY/WITHDRAW, shares for SELL/REDEEM).
    pub out_amount: u64,
    pub action: u8,
    /// 1 YES, 2 NO; 0 for WITHDRAW.
    pub side: u8,
    /// Slippage bound passed to pm-AMM (BUY: shares out; SELL: USDC out before the relayer fee).
    pub min_output: u64,
    /// Relayer fee in micro-USDC, paid to Treasury USDC (`min_fee ≤ fee ≤ max_fee`; F-01).
    pub fee: u64,
    /// Owner field of the note the program mints: `P(P(pk, mintBlinding), origin)`.
    pub mint_owner_blind: [u8; 32],
    pub reveal_origin: u8,
    pub origin_out: [u8; 32],
    /// Unix time after which the proof can no longer be submitted (at most `MAX_VALID_FOR` ahead; I-07).
    pub valid_until: i64,
    /// WITHDRAW: wallet that receives the USDC; must be the notes' origin. Zero otherwise.
    pub recipient: Pubkey,
    pub new_memo: Vec<u8>,
    pub change_memo: Vec<u8>,
}

#[event_cpi]
#[derive(Accounts)]
#[instruction(nf1: [u8; 32], nf2: [u8; 32])]
pub struct Transact<'info> {
    /// Relayer: the only signer and fee payer; pays the two nullifier PDAs' rent.
    #[account(mut)]
    pub relayer: Signer<'info>,
    #[account(address = CONFIG_ADDRESS)]
    pub config: Box<Account<'info, Config>>,
    /// The active tree (`id == config.active_tree`): receives the new leaves.
    #[account(mut)]
    pub tree: AccountLoader<'info, Tree>,
    /// The tree `args.root` belongs to (`id == args.tree_id`); the same account as `tree` when that is the active one.
    pub input_tree: AccountLoader<'info, Tree>,
    /// CHECK: `["nf", nf1]` at the canonical bump (Anchor's `bump` search). Created by the handler; its existence
    /// means spent, so creation fails with `NullifierSpent` if it already exists.
    #[account(mut, seeds = [NULLIFIER_SEED, nf1.as_ref()], bump)]
    pub nullifier1: UncheckedAccount<'info>,
    /// CHECK: `["nf", nf2]`, as above.
    #[account(mut, seeds = [NULLIFIER_SEED, nf2.as_ref()], bump)]
    pub nullifier2: UncheckedAccount<'info>,
    /// CHECK: Authority PDA; writable because pm-AMM marks its signer `mut`.
    #[account(mut, address = AUTHORITY_ADDRESS)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: fixed PDA.
    #[account(mut, address = POOL_USDC_ADDRESS)]
    pub pool_usdc: UncheckedAccount<'info>,
    /// CHECK: fixed PDA: every relayer fee goes to Treasury USDC (F-01); bound by extDataHash as the fee recipient.
    #[account(mut, address = TREASURY_ADDRESS @ VeiledError::BadFeeRecipient)]
    pub treasury_usdc: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,

    // ---- BUY / SELL / REDEEM ----
    #[account(mut)]
    pub record: Option<Box<Account<'info, MarketRecord>>>,
    /// CHECK: pinned by the record.
    #[account(mut)]
    pub pool_yes: Option<UncheckedAccount<'info>>,
    /// CHECK: pinned by the record.
    #[account(mut)]
    pub pool_no: Option<UncheckedAccount<'info>>,
    pub pm_amm_program: Option<Program<'info, PmAmm>>,
    /// CHECK: pinned by the record; pm-AMM validates it.
    #[account(mut)]
    pub market: Option<UncheckedAccount<'info>>,
    /// CHECK: must be the configured collateral.
    pub collateral_mint: Option<UncheckedAccount<'info>>,
    /// CHECK: pinned by the record.
    #[account(mut)]
    pub yes_mint: Option<UncheckedAccount<'info>>,
    /// CHECK: pinned by the record.
    #[account(mut)]
    pub no_mint: Option<UncheckedAccount<'info>>,
    /// CHECK: must be the market's vault (checked here: its balance bounds BUY size; pm-AMM also checks it).
    #[account(mut)]
    pub market_vault: Option<UncheckedAccount<'info>>,
    /// CHECK: pm-AMM checks owner == its protocol DAO and the mint.
    #[account(mut)]
    pub dao_usdc: Option<UncheckedAccount<'info>>,
    /// CHECK: curated markets: Treasury USDC (checked here); others: pm-AMM checks owner == market.authority.
    #[account(mut)]
    pub creator_usdc: Option<UncheckedAccount<'info>>,

    // ---- WITHDRAW ----
    /// CHECK: WITHDRAW: the canonical USDC ATA of `args.recipient` (checked in the handler).
    #[account(mut)]
    pub recipient_usdc: Option<UncheckedAccount<'info>>,
    /// CHECK: the instructions sysvar (screening attestation for the recipient).
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: Option<UncheckedAccount<'info>>,

    // ---- venue actions 5-17 (veiled_venue::execute; parlays and evidence add remaining accounts) ----
    /// CHECK: the venue market the action is about (or the new market for MKT_CREATE). V1: its owner must be the
    /// venue program. Writable because the program marks it `mut` in the CPI (create writes it).
    #[account(mut)]
    pub venue_market: Option<UncheckedAccount<'info>>,
    pub venue_program: Option<UncheckedAccount<'info>>,
    /// CHECK: VenueConfig, owned by the venue. Writable: the venue PDA is the CPI's signer and pays a new
    /// market's rent.
    #[account(mut)]
    pub venue_config: Option<UncheckedAccount<'info>>,
    /// CHECK: the venue's USDC vault, owned by the venue.
    #[account(mut)]
    pub venue_vault: Option<UncheckedAccount<'info>>,
}

/// The market accounts of a BUY/SELL/REDEEM, validated against the record and the config.
struct MarketAccs<'info> {
    pool_yes: AccountInfo<'info>,
    pool_no: AccountInfo<'info>,
    market: AccountInfo<'info>,
    collateral_mint: AccountInfo<'info>,
    yes_mint: AccountInfo<'info>,
    no_mint: AccountInfo<'info>,
    vault: AccountInfo<'info>,
    dao_usdc: AccountInfo<'info>,
    creator_usdc: AccountInfo<'info>,
}

fn req<'info, T: ToAccountInfo<'info>>(o: &Option<T>) -> Result<AccountInfo<'info>> {
    o.as_ref().map(|a| a.to_account_info()).ok_or(error!(VeiledError::MissingMarketAccounts))
}

fn market_accounts<'info>(a: &Transact<'info>, record: &MarketRecord) -> Result<MarketAccs<'info>> {
    require!(a.pm_amm_program.is_some(), VeiledError::MissingMarketAccounts);
    let m = MarketAccs {
        pool_yes: req(&a.pool_yes)?,
        pool_no: req(&a.pool_no)?,
        market: req(&a.market)?,
        collateral_mint: req(&a.collateral_mint)?,
        yes_mint: req(&a.yes_mint)?,
        no_mint: req(&a.no_mint)?,
        vault: req(&a.market_vault)?,
        dao_usdc: req(&a.dao_usdc)?,
        creator_usdc: req(&a.creator_usdc)?,
    };
    require_keys_eq!(m.market.key(), record.market, VeiledError::MarketMismatch);
    require_keys_eq!(m.pool_yes.key(), record.pool_yes, VeiledError::MarketMismatch);
    require_keys_eq!(m.pool_no.key(), record.pool_no, VeiledError::MarketMismatch);
    require_keys_eq!(m.yes_mint.key(), record.yes_mint, VeiledError::MarketMismatch);
    require_keys_eq!(m.no_mint.key(), record.no_mint, VeiledError::MarketMismatch);
    require_keys_eq!(m.collateral_mint.key(), a.config.usdc_mint, VeiledError::MarketMismatch);
    Ok(m)
}

impl<'info> MarketAccs<'info> {
    fn cpi<'a>(
        &'a self,
        authority: &'a AccountInfo<'info>,
        pool_usdc: &'a AccountInfo<'info>,
        tp: &'a AccountInfo<'info>,
    ) -> MarketCpi<'a, 'info> {
        MarketCpi {
            authority,
            market: &self.market,
            collateral_mint: &self.collateral_mint,
            yes_mint: &self.yes_mint,
            no_mint: &self.no_mint,
            vault: &self.vault,
            pool_usdc,
            pool_yes: &self.pool_yes,
            pool_no: &self.pool_no,
            token_program: tp,
        }
    }
}

/// Checks that need no proof: run first so a doomed transaction fails cheaply.
fn precheck(a: &Transact, nf1: &[u8; 32], nf2: &[u8; 32], x: &TransactArgs, now: i64) -> Result<()> {
    let cfg = &a.config;
    require!(nf1 != nf2, VeiledError::DuplicateNullifier);
    for n in [&a.nullifier1, &a.nullifier2] {
        require!(n.data_is_empty() && *n.owner != crate::ID, VeiledError::NullifierSpent);
    }
    require!(now <= x.valid_until, VeiledError::Expired);
    require!(x.valid_until <= now.saturating_add(MAX_VALID_FOR), VeiledError::ValidityTooLong);
    require!(x.fee >= cfg.min_fee, VeiledError::FeeTooLow);
    require!(x.fee <= cfg.max_fee, VeiledError::FeeTooHigh);
    // Amount rule (§12): BUY / REDEEM / WITHDRAW pay the fee out of out_amount (USDC or 1:1 winning shares), so
    // out_amount > fee. SELL's out_amount is shares, not USDC: it must be > 0 here and the USDC proceeds must exceed
    // the fee after the swap. Either way a real input note is spent (two dummy inputs have amount 0).
    if x.action == ACTION_SELL || (is_venue_action(x.action) && !venue_spends_usdc(x.action)) {
        require!(x.out_amount > 0, VeiledError::AmountTooSmall);
    } else {
        require!(x.out_amount > x.fee, VeiledError::AmountTooSmall);
    }
    require!(x.new_memo.len() <= MAX_MEMO && x.change_memo.len() <= MAX_MEMO, VeiledError::MemoTooLong);
    for v in [nf1, nf2, &x.root, &x.change_commitment, &x.mint_owner_blind, &x.origin_out] {
        require!(is_field(v), VeiledError::NotAFieldElement);
    }
    match x.action {
        ACTION_BUY | ACTION_SELL | ACTION_REDEEM => {
            require!(x.side == YES || x.side == NO, VeiledError::BadSide);
            // Positions are never revealed: B1 reveals the origin on WITHDRAW only.
            require!(x.reveal_origin == 0 && x.origin_out == [0u8; 32], VeiledError::BadReveal);
            require!(x.recipient == Pubkey::default(), VeiledError::BadRecipient);
        }
        ACTION_WITHDRAW => {
            require!(x.side == 0, VeiledError::BadSide);
            require!(x.reveal_origin == 1, VeiledError::BadReveal);
            require!(x.recipient != Pubkey::default(), VeiledError::BadRecipient);
        }
        act if is_venue_action(act) => {
            // The minted note stays origin-bound (B1) and its owner field must be a real blinding (R-1/R-2).
            require!(x.reveal_origin == 0 && x.origin_out == [0u8; 32], VeiledError::BadReveal);
            // `ext_data_hash` binds `recipient`, `side` and `min_output`, so MKT_CREATE carries its parameters in
            // them (F2): `recipient` is the non-zero metadata hash, `side` is n and `min_output` packs the close
            // time and resolution deadline. PARLAY_BUY carries its outcomes in `recipient` (byte i = leg i) and
            // its leg count in `side`; EVIDENCE_COMMIT its content hash. Only these three may have a non-default
            // recipient among 5-17.
            if act == ACTION_MKT_CREATE || act == ACTION_PARLAY_BUY || act == ACTION_EVIDENCE_COMMIT {
                require!(x.recipient != Pubkey::default(), VeiledError::BadRecipient);
            } else {
                require!(x.recipient == Pubkey::default(), VeiledError::BadRecipient);
            }
            require!(x.mint_owner_blind != [0u8; 32], VeiledError::ZeroMintBlind);
            // The side is an outcome (1-4) for the market actions, and the outcome count for MKT_CREATE (the venue
            // checks it is 2-4); LP_WITHDRAW carries the LP class it spends (0 regular, 1 founder), LP_ADD 0.
            match act {
                ACTION_MKT_BUY | ACTION_MKT_SELL | ACTION_MKT_REDEEM | ACTION_MKT_REFUND => {
                    require!((1..=4).contains(&x.side), VeiledError::BadSide)
                }
                ACTION_MKT_CREATE => require!((2..=4).contains(&x.side), VeiledError::BadOutcomeCount),
                ACTION_LP_WITHDRAW => require!(x.side == LP_REGULAR || x.side == LP_FOUNDER, VeiledError::BadSide),
                // PARLAY_BUY: the leg count (the outcomes are checked with the leg accounts in the handler).
                ACTION_PARLAY_BUY => require!(
                    (PARLAY_MIN_LEGS..=PARLAY_MAX_LEGS).contains(&(x.side as usize)),
                    VeiledError::BadOutcomeCount
                ),
                // Turbo: the side is UP or DOWN (the venue also checks it, and that `min_output` is 0).
                ACTION_TURBO_BET | ACTION_TURBO_CLAIM => {
                    require!(x.side == TURBO_UP || x.side == TURBO_DOWN, VeiledError::BadSide)
                }
                _ => require!(x.side == 0, VeiledError::BadSide),
            }
            // V1: the venue account is a market of the venue program, and the program account is the venue.
            let vm = &a.venue_market.as_ref().ok_or(error!(VeiledError::MissingMarketAccounts))?;
            let vp = &a.venue_program.as_ref().ok_or(error!(VeiledError::MissingMarketAccounts))?;
            // MKT_CREATE's market, PARLAY_BUY's ticket and EVIDENCE_COMMIT's item do not exist yet (an empty,
            // system-owned account the venue creates); every other action's must be a venue account.
            let owner = *vm.to_account_info().owner;
            let fresh = venue::creates_venue_account(act)
                && owner == anchor_lang::system_program::ID
                && vm.to_account_info().data_is_empty();
            require!(owner == VENUE_PROGRAM_ID || fresh, VeiledError::BadVenueAccount);
            require_keys_eq!(vp.key(), VENUE_PROGRAM_ID, VeiledError::BadVenueProgram);
            require!(a.venue_config.is_some() && a.venue_vault.is_some(), VeiledError::MissingMarketAccounts);
        }
        _ => return err!(VeiledError::BadAction),
    }
    // Read-only borrows, released before the insert (input_tree and tree may be the same account).
    require!(a.tree.load()?.id == cfg.active_tree, VeiledError::TreeMismatch);
    let input = a.input_tree.load()?;
    require!(input.id == x.tree_id, VeiledError::TreeMismatch);
    require!(input.knows_root(&x.root), VeiledError::UnknownRoot);
    Ok(())
}

pub fn handle_transact<'info>(
    ctx: Context<'info, Transact<'info>>,
    nf1: [u8; 32],
    nf2: [u8; 32],
    args: Box<TransactArgs>,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let x = &*args;
    precheck(&ctx.accounts, &nf1, &nf2, x, now)?;

    let a = &ctx.accounts;
    let cfg = &a.config;
    let market_key;
    // The venue account's id (a parlay ticket's note asset for 14-15, an evidence item's for 16-17); 0 for the
    // non-venue actions.
    let mut parlay_asset = 0u64;
    let (kind, asset, sub) = if x.action == ACTION_WITHDRAW {
        // B1 + A3: exits only to the notes' origin wallet, and only to a screened one.
        require!(x.origin_out == origin(&x.recipient)?, VeiledError::WrongOrigin);
        let ixs = a.instructions.as_ref().ok_or(error!(VeiledError::MissingAttestation))?;
        require_screened(&ixs.to_account_info(), cfg, &x.recipient, now)?;
        // Paid only to the recipient's canonical USDC ATA (it must exist; the relayer creates it if needed).
        let to = a.recipient_usdc.as_ref().ok_or(error!(VeiledError::BadTokenAccount))?;
        let (ata, _) = Pubkey::find_program_address(
            &[x.recipient.as_ref(), TOKEN_PROGRAM_ID.as_ref(), cfg.usdc_mint.as_ref()],
            &ATA_PROGRAM_ID,
        );
        require_keys_eq!(to.key(), ata, VeiledError::BadTokenAccount);
        let t = read_token_account(&to.to_account_info())?;
        require!(t.owner == x.recipient && t.mint == cfg.usdc_mint, VeiledError::BadTokenAccount);
        market_key = Pubkey::default();
        (KIND_BALANCE, USDC_ASSET, 0u64)
    } else if is_venue_action(x.action) {
        // V1: from the action plus the venue account, never from args. V2: the asset is the market's id (for
        // MKT_CREATE, the id its metadata hash derives: the market does not exist yet, and the venue checks the
        // account is that id's PDA and binds the hash).
        let vm = a.venue_market.as_ref().ok_or(error!(VeiledError::MissingMarketAccounts))?;
        let market_id = if x.action == ACTION_MKT_CREATE {
            // The account does not exist yet: its id comes from the metadata hash in `recipient` (bound by
            // `ext_data_hash`); the venue re-derives it, checks the PDA and binds the hash.
            let metadata_hash = x.recipient.to_bytes();
            let id = market_id_from_hash(&metadata_hash);
            require_keys_eq!(vm.key(), venue::venue_market_address(id), VeiledError::BadVenueAccount);
            id
        } else if x.action == ACTION_PARLAY_BUY {
            // The ticket does not exist yet: it must be the PDA of the leg accounts' ids, the outcomes in
            // `recipient` and `nf1`, all bound by the proof (the venue re-derives and checks it too).
            venue::parlay_binding(&vm.to_account_info(), &x.recipient, x.side, &nf1, ctx.remaining_accounts)?
        } else if x.action == ACTION_EVIDENCE_COMMIT {
            // The item does not exist yet: it must be the PDA of the market account's id and `nf1`, both bound by
            // the proof (the venue re-derives and checks it too, with the pot).
            venue::evidence_binding(&vm.to_account_info(), &nf1, ctx.remaining_accounts)?
        } else {
            if x.action == ACTION_PARLAY_CLAIM {
                venue::parlay_accounts(ctx.remaining_accounts)?;
            }
            if x.action == ACTION_EVIDENCE_CLAIM {
                venue::evidence_accounts(ctx.remaining_accounts)?;
            }
            venue::market_id_of(&vm.to_account_info())?
        };
        market_key = vm.key();
        // The spent note's class: a USDC note (kind 1, asset 1) for the actions that put USDC in, else the
        // venue share, LP or turbo stake note of this market or round. For turbo the venue account is the
        // TurboRound, whose `asset_id` sits where `Market.id` does, so `market_id_of` reads it unchanged; the
        // same holds for a parlay Ticket (its kind-5 note's asset, sub 0) and an EvidenceItem (kind 7, sub 0).
        // LP_WITHDRAW spends the LP class its side names (checked 0 or 1 above): the venue pays a founder unit the
        // creator fee on top, so the class is proven like any other.
        parlay_asset = market_id;
        match x.action {
            ACTION_MKT_BUY | ACTION_LP_ADD | ACTION_MKT_CREATE | ACTION_TURBO_BET | ACTION_PARLAY_BUY
            | ACTION_EVIDENCE_COMMIT => (KIND_BALANCE, USDC_ASSET, 0u64),
            ACTION_MKT_SELL | ACTION_MKT_REDEEM | ACTION_MKT_REFUND => (KIND_VENUE_SHARES, market_id, x.side as u64),
            ACTION_TURBO_CLAIM => (KIND_TURBO, market_id, x.side as u64),
            ACTION_PARLAY_CLAIM => (KIND_PARLAY, market_id, 0u64),
            ACTION_EVIDENCE_CLAIM => (KIND_EVIDENCE, market_id, 0u64),
            _ => (KIND_VENUE_LP, market_id, x.side as u64),
        }
    } else {
        let record = a.record.as_ref().ok_or(error!(VeiledError::MissingMarketAccounts))?;
        let m = market_accounts(a, record)?;
        if x.action == ACTION_BUY || x.action == ACTION_SELL {
            require!(!record.settled, VeiledError::MarketResolved);
            let view = read_market(&m.market)?;
            require!(!view.resolved, VeiledError::MarketResolved);
            require!(now < view.end_ts, VeiledError::MarketEnded);
            if record.curated {
                require_keys_eq!(m.creator_usdc.key(), TREASURY_ADDRESS, VeiledError::BadCreatorAccount);
            }
        }
        if x.action == ACTION_BUY {
            require!(record.listed, VeiledError::NotListed);
            // F-05: one BUY may move at most max_buy_bps of the market's liquidity (its vault's USDC), so a thin
            // market cannot absorb a large private order that its creator then extracts.
            require_keys_eq!(m.vault.key(), read_market(&m.market)?.vault, VeiledError::MarketMismatch);
            let liquidity = read_token_account(&m.vault)?.amount as u128;
            let amount_in = (x.out_amount - x.fee) as u128;
            require!(amount_in * BPS as u128 <= cfg.max_buy_bps as u128 * liquidity, VeiledError::BuyTooLarge);
        }
        market_key = record.market;
        if x.action == ACTION_BUY {
            (KIND_BALANCE, USDC_ASSET, 0u64)
        } else {
            (KIND_SHARES, record.market_id, x.side as u64)
        }
    };

    let ext = ext_data_hash(&Ext {
        cluster: cfg.cluster,
        action: x.action,
        side: x.side,
        market: &market_key,
        min_output: x.min_output,
        fee: x.fee,
        fee_recipient: &TREASURY_ADDRESS,
        recipient: &x.recipient,
        valid_until: x.valid_until,
        new_memo: &x.new_memo,
        change_memo: &x.change_memo,
    });
    let inputs: [[u8; 32]; N_PUBLIC] = [
        x.root,
        nf1,
        nf2,
        x.change_commitment,
        fe(kind),
        fe(asset),
        fe(sub),
        fe(x.out_amount),
        ext,
        x.mint_owner_blind,
        fe(x.reveal_origin as u64),
        x.origin_out,
    ];
    verify_proof(&x.proof, &inputs)?;
    record_nullifiers(&ctx.accounts, &nf1, &nf2, ctx.bumps.nullifier1, ctx.bumps.nullifier2)?;

    let out = execute(ctx.accounts, x, &nf1, parlay_asset, ctx.remaining_accounts)?;
    let right = out.right;

    let (index, root) = ctx.accounts.tree.load_mut()?.insert_pair(&x.change_commitment, &right)?;
    let tree = ctx.accounts.config.active_tree;
    if let Some(ev) = out.settled {
        emit_cpi!(ev);
    }
    if let Some((recipient, amount)) = out.withdrawn {
        emit_cpi!(Withdrawn { nf1, nf2, recipient, amount, fee: x.fee });
    }
    let args = *args;
    emit_cpi!(Leaves {
        tree,
        index,
        nf1,
        nf2,
        left: args.change_commitment,
        right,
        action: args.action,
        market: market_key,
        side: args.side,
        minted_amount: out.minted,
        root,
        memo_a: args.change_memo,
        memo_b: args.new_memo,
    });
    Ok(())
}

/// Creates both nullifier PDAs (relayer pays rent). Data = the `Nullifier` discriminator.
fn record_nullifiers(a: &Transact, nf1: &[u8; 32], nf2: &[u8; 32], b1: u8, b2: u8) -> Result<()> {
    let payer = a.relayer.to_account_info();
    let system = a.system_program.to_account_info();
    for (acc, nf, bump) in [(&a.nullifier1, nf1, b1), (&a.nullifier2, nf2, b2)] {
        let info = acc.to_account_info();
        create_pda_account(&payer, &info, &[NULLIFIER_SEED, nf.as_ref(), &[bump]], 8 + Nullifier::INIT_SPACE, &crate::ID, &system)?;
        info.try_borrow_mut_data()?[..8].copy_from_slice(Nullifier::DISCRIMINATOR);
    }
    Ok(())
}

/// What `execute` did: the minted note (0 for WITHDRAW) and the events the handler emits.
struct Outcome {
    right: [u8; 32],
    minted: u64,
    settled: Option<Settled>,
    /// (recipient, amount paid to it).
    withdrawn: Option<(Pubkey, u64)>,
}

/// The action's token movements.
#[inline(never)]
fn execute<'info>(
    a: &mut Transact<'info>,
    x: &TransactArgs,
    nf1: &[u8; 32],
    venue_asset: u64,
    rem: &[AccountInfo<'info>],
) -> Result<Outcome> {
    let authority = a.authority.to_account_info();
    let pool_usdc = a.pool_usdc.to_account_info();
    let tp = a.token_program.to_account_info();
    let fee_to = a.treasury_usdc.to_account_info();

    if x.action == ACTION_WITHDRAW {
        let to = a.recipient_usdc.as_ref().ok_or(error!(VeiledError::BadTokenAccount))?.to_account_info();
        let amount = x.out_amount - x.fee;
        transfer(&tp, &pool_usdc, &to, &authority, amount, &[AUTHORITY_SIGNER])?;
        transfer(&tp, &pool_usdc, &fee_to, &authority, x.fee, &[AUTHORITY_SIGNER])?;
        return Ok(Outcome { right: [0u8; 32], minted: 0, settled: None, withdrawn: Some((x.recipient, amount)) });
    }
    if is_venue_action(x.action) {
        let relayer = a.relayer.to_account_info();
        return venue_action(a, x, &authority, &relayer, &pool_usdc, &tp, &fee_to, nf1, venue_asset, rem);
    }

    let mut record = a.record.take().ok_or(error!(VeiledError::MissingMarketAccounts))?;
    let m = market_accounts(a, &record)?;
    let cpi = m.cpi(&authority, &pool_usdc, &tp);
    let mut settled = None;
    let (out_kind, out_asset, out_sub, minted) = match x.action {
        ACTION_BUY => {
            // Swap out_amount − fee USDC into the side; the fee goes to Treasury.
            let amount_in = x.out_amount - x.fee;
            let (side_acc, other_acc) = if x.side == YES { (&m.pool_yes, &m.pool_no) } else { (&m.pool_no, &m.pool_yes) };
            let usdc0 = read_token_account(&pool_usdc)?.amount;
            let side0 = read_token_account(side_acc)?.amount;
            let other0 = read_token_account(other_acc)?.amount;
            swap(&cpi, &m.dao_usdc, &m.creator_usdc, swap_direction(true, x.side), amount_in, x.min_output)?;
            let spent = usdc0.checked_sub(read_token_account(&pool_usdc)?.amount);
            require!(spent == Some(amount_in), VeiledError::AccountingMismatch);
            require!(read_token_account(other_acc)?.amount == other0, VeiledError::AccountingMismatch);
            let got = read_token_account(side_acc)?.amount.checked_sub(side0).ok_or(error!(VeiledError::AccountingMismatch))?;
            require!(got > 0 && got >= x.min_output, VeiledError::AccountingMismatch);
            transfer(&tp, &pool_usdc, &fee_to, &authority, x.fee, &[AUTHORITY_SIGNER])?;
            (KIND_SHARES, record.market_id, x.side as u64, got)
        }
        ACTION_SELL => {
            // Swap out_amount shares into USDC; the fee comes out of the proceeds.
            let (side_acc, other_acc) = if x.side == YES { (&m.pool_yes, &m.pool_no) } else { (&m.pool_no, &m.pool_yes) };
            let usdc0 = read_token_account(&pool_usdc)?.amount;
            let side0 = read_token_account(side_acc)?.amount;
            let other0 = read_token_account(other_acc)?.amount;
            swap(&cpi, &m.dao_usdc, &m.creator_usdc, swap_direction(false, x.side), x.out_amount, x.min_output)?;
            let burned = side0.checked_sub(read_token_account(side_acc)?.amount);
            require!(burned == Some(x.out_amount), VeiledError::AccountingMismatch);
            require!(read_token_account(other_acc)?.amount == other0, VeiledError::AccountingMismatch);
            let got = read_token_account(&pool_usdc)?.amount.checked_sub(usdc0).ok_or(error!(VeiledError::AccountingMismatch))?;
            require!(got >= x.min_output, VeiledError::AccountingMismatch);
            require!(got > x.fee, VeiledError::AmountTooSmall);
            transfer(&tp, &pool_usdc, &fee_to, &authority, x.fee, &[AUTHORITY_SIGNER])?;
            (KIND_BALANCE, USDC_ASSET, 0, got - x.fee)
        }
        _ => {
            // REDEEM: the first redeemer of a market claims the pool's whole position; then 1 share = 1 micro-USDC.
            if !record.settled {
                settled = Some(settle_pool(&mut record, &cpi)?);
            }
            require!(x.side == record.winning_side, VeiledError::LosingSide);
            transfer(&tp, &pool_usdc, &fee_to, &authority, x.fee, &[AUTHORITY_SIGNER])?;
            (KIND_BALANCE, USDC_ASSET, 0, x.out_amount - x.fee)
        }
    };
    a.record = Some(record);
    let c = commitment(out_kind, out_asset, out_sub, minted, &x.mint_owner_blind)?;
    Ok(Outcome { right: c, minted, settled, withdrawn: None })
}

/// Actions 5–17: CPI into `veiled_venue`, then book only what the pool's own measurement shows.
///
/// - V4: a USDC-spending action moves exactly `out_amount − fee` from Pool USDC to the venue vault (the fee goes
///   to Treasury); any other action leaves Pool USDC untouched before the venue pays.
/// - V3: a kind-1 note mints only the measured pool increase minus the fee.
/// - V2: any other minted note takes its amount from the venue's return data (checked, V6).
///
/// Parlays (14–15) forward `rem` (`[ParlayGlobals, legs …]`) to the venue; PARLAY_BUY's ticket must carry the
/// note asset `veiled` derived from the legs and `nf1` before the proof (`venue_asset`). Evidence (16–17) forwards
/// `[EvidencePot, Market]`; EVIDENCE_COMMIT's item must likewise carry the id derived from the market and `nf1`.
#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn venue_action<'info>(
    a: &mut Transact<'info>,
    x: &TransactArgs,
    authority: &AccountInfo<'info>,
    relayer: &AccountInfo<'info>,
    pool_usdc: &AccountInfo<'info>,
    tp: &AccountInfo<'info>,
    fee_to: &AccountInfo<'info>,
    nf1: &[u8; 32],
    venue_asset: u64,
    rem: &[AccountInfo<'info>],
) -> Result<Outcome> {
    let vm = a.venue_market.as_ref().ok_or(error!(VeiledError::MissingMarketAccounts))?.to_account_info();
    let vp = a.venue_program.as_ref().ok_or(error!(VeiledError::MissingMarketAccounts))?.to_account_info();
    let vc = a.venue_config.as_ref().ok_or(error!(VeiledError::MissingMarketAccounts))?.to_account_info();
    // V1: the vault is the venue's own token account (owner = venue PDA), for the pool's USDC mint.
    let vv = a.venue_vault.as_ref().ok_or(error!(VeiledError::MissingMarketAccounts))?.to_account_info();
    let vt = read_token_account(&vv)?;
    require!(vt.owner == venue::venue_address() && vt.mint == a.config.usdc_mint, VeiledError::BadVenueAccount);
    let system = a.system_program.to_account_info();

    let pool_before = read_token_account(pool_usdc)?.amount;
    let vault_before = read_token_account(&vv)?.amount;
    let spends = venue_spends_usdc(x.action);
    // F4: the relayer fee is taken from USDC only. For USDC-spending actions it comes off `out_amount` before
    // the venue; for share/LP actions the full `out_amount` of shares/units goes to the venue and the USDC fee
    // comes out of the measured proceeds below (as the pm-AMM SELL does).
    let amount_in = if spends {
        x.out_amount.checked_sub(x.fee).ok_or(error!(VeiledError::AmountTooSmall))?
    } else {
        x.out_amount
    };
    let to_venue = amount_in;
    if spends {
        // V4: the pool pays out_amount in all: the fee to Treasury (F-01) and the rest to the venue vault. The
        // venue then books the trade and pays the fee it kept on to Treasury (`fee` in its call).
        transfer(tp, pool_usdc, fee_to, authority, x.fee, &[AUTHORITY_SIGNER])?;
        transfer(tp, pool_usdc, &vv, authority, to_venue, &[AUTHORITY_SIGNER])?;
    }

    let accs = venue::VenueAccs {
        authority,
        payer: relayer,
        venue_account: &vm,
        venue_program: &vp,
        venue_config: &vc,
        venue_vault: &vv,
        market: &vm,
        pool_usdc,
        fee_to,
        token_program: tp,
        system_program: &system,
        extra_accounts: if matches!(
            x.action,
            ACTION_PARLAY_BUY | ACTION_PARLAY_CLAIM | ACTION_EVIDENCE_COMMIT | ACTION_EVIDENCE_CLAIM
        ) {
            rem
        } else {
            &[]
        },
    };
    let (extra, venue_min_output) = if x.action == ACTION_MKT_CREATE {
        // F2: the create parameters were bound by the proof through `ext_data_hash`: `recipient` is the
        // metadata hash, `side` is n, and `min_output` packs `(close_ts u32) << 32 | (resolution_deadline u32)`
        // (Unix seconds). Unpack them into the venue's `extra`; the venue validates the bounds and re-derives
        // the market id/PDA from the hash. The venue gets `min_output = 0`: LP units out are deterministic.
        let close_ts = (x.min_output >> 32) as u32 as i64;
        let resolution_deadline = (x.min_output & 0xffff_ffff) as u32 as i64;
        let mut e = vec![x.side];
        e.extend_from_slice(&close_ts.to_le_bytes());
        e.extend_from_slice(&resolution_deadline.to_le_bytes());
        e.extend_from_slice(&x.recipient.to_bytes());
        (e, 0)
    } else if x.action == ACTION_PARLAY_BUY {
        // The venue re-derives the ticket id from the leg accounts, these outcomes and `nf1`; `min_output` is
        // the proven minimum payout (slippage).
        let mut e = nf1.to_vec();
        e.extend_from_slice(&x.recipient.to_bytes()[..x.side as usize]);
        (e, x.min_output)
    } else if x.action == ACTION_EVIDENCE_COMMIT {
        // The venue re-derives the item id from the pot's market and `nf1`, and stores the proven content hash.
        let mut e = nf1.to_vec();
        e.extend_from_slice(&x.recipient.to_bytes());
        (e, x.min_output)
    } else {
        (vec![], x.min_output)
    };
    let call = venue::VenueCall { action: x.action, amount_in, side: x.side, min_output: venue_min_output, extra };
    let res = venue::cpi_execute(&accs, &call)?;

    let pool_after = read_token_account(pool_usdc)?.amount;
    let vault_after = read_token_account(&vv)?.amount;
    if spends {
        // V4: the pool paid out_amount in all: the fee to Treasury (sent above) and to_venue to the vault.
        require_eqs(pool_before.checked_sub(pool_after), Some(x.out_amount), VeiledError::VenueMismatch)?;
        require_eqs(vault_after.checked_sub(vault_before), Some(to_venue), VeiledError::VenueMismatch)?;
    } else {
        // V4: the pool received exactly what the venue says it paid, and the vault lost the same.
        require_eqs(pool_after.checked_sub(pool_before), Some(res.usdc_out), VeiledError::VenueMismatch)?;
        require_eqs(vault_before.checked_sub(vault_after), Some(res.usdc_out), VeiledError::VenueMismatch)?;
        transfer(tp, pool_usdc, fee_to, authority, x.fee, &[AUTHORITY_SIGNER])?;
    }

    let (out_kind, out_sub) = match x.action {
        ACTION_MKT_BUY => (KIND_VENUE_SHARES, x.side as u64),
        ACTION_TURBO_BET => (KIND_TURBO, x.side as u64),
        ACTION_PARLAY_BUY => (KIND_PARLAY, 0),
        ACTION_EVIDENCE_COMMIT => (KIND_EVIDENCE, 0),
        // The creator's LP is the founder class (MKT_CREATE's side is the outcome count, not a class).
        ACTION_LP_ADD => (KIND_VENUE_LP, LP_REGULAR as u64),
        ACTION_MKT_CREATE => (KIND_VENUE_LP, LP_FOUNDER as u64),
        _ => (KIND_BALANCE, 0),
    };
    let minted = if out_kind == KIND_BALANCE {
        // V3: the measured increase of Pool USDC, minus the fee — and the proceeds must exceed the fee, so a
        // payout never mints a zero (or fee-short) USDC note.
        let increase = pool_after.checked_sub(pool_before).ok_or(error!(VeiledError::VenueMismatch))?;
        require!(increase > x.fee, VeiledError::AmountTooSmall);
        increase.checked_sub(x.fee).ok_or(error!(VeiledError::AmountTooSmall))?
    } else {
        res.minted
    };
    let asset = if out_kind == KIND_BALANCE { USDC_ASSET } else { venue::market_id_of(&vm)? };
    if x.action == ACTION_PARLAY_BUY {
        // V2: the ticket the venue created is the one the legs and `nf1` derive (its asset is that id's).
        require_keys_eq!(*vm.owner, VENUE_PROGRAM_ID, VeiledError::BadVenueAccount);
        require!(asset == venue_asset, VeiledError::ParlayTicketMismatch);
    }
    if x.action == ACTION_EVIDENCE_COMMIT {
        // V2: the item the venue created is the one the market and `nf1` derive (its id is the note's asset).
        require_keys_eq!(*vm.owner, VENUE_PROGRAM_ID, VeiledError::BadVenueAccount);
        require!(asset == venue_asset, VeiledError::EvidenceItemMismatch);
    }
    let c = commitment(out_kind, asset, out_sub, minted, &x.mint_owner_blind)?;
    Ok(Outcome { right: c, minted, settled: None, withdrawn: None })
}

fn require_eqs<T: PartialEq + core::fmt::Debug>(got: Option<T>, want: Option<T>, e: VeiledError) -> Result<()> {
    if got != want {
        return Err(error!(e));
    }
    Ok(())
}

/// A market id from its metadata hash: the low 63 bits of the 256-bit big-endian integer `metadata_hash`,
/// i.e. `u64::from_be_bytes(metadata_hash[24..32]) & (2^63 - 1)` — the SDK rule, with no second hash. The id
/// must be known before the market exists, for MKT_CREATE.
fn market_id_from_hash(metadata_hash: &[u8; 32]) -> u64 {
    u64::from_be_bytes(metadata_hash[24..32].try_into().unwrap_or([0; 8])) & ((1u64 << 63) - 1)
}
