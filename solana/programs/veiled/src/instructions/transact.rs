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
    if x.action == ACTION_SELL {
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

    let out = execute(ctx.accounts, x)?;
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
fn execute<'info>(a: &mut Transact<'info>, x: &TransactArgs) -> Result<Outcome> {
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
