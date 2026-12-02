//! Spike: one `transact` instruction that verifies a Groth16 proof from the existing `spend.circom`, records two
//! nullifier PDAs, executes a pm-AMM action by CPI from a pool-owned PDA, and inserts the (change, minted) note pair
//! into a depth-20 Poseidon tree. Actions: buy (USDC note -> YES/NO note), sell (YES/NO note -> USDC note),
//! redeem (YES/NO note of the winning side -> USDC note, settling the pool's whole position by CPI
//! `claim_winnings` on first use). Local testing only (Mollusk); never deployed.
use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    system_instruction,
};
use groth16_solana::groth16::Groth16Verifier;
use solana_poseidon::{hashv as poseidon, Endianness, Parameters};

mod vk;

declare_id!("Bieir5AXzdCHd2fbJpXdTrx2ZrrpJr3fqzJW2NDLZH6i");
declare_program!(pm_amm);

use pm_amm::program::PmAmm;
use pm_amm::types::SwapDirection;

pub const TOKEN_PROGRAM_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const DEPTH: usize = 20;
pub const ROOTS: usize = 128;
pub const USDC_ASSET: u64 = 1;
pub const KIND_BALANCE: u64 = 1;
pub const KIND_SHARES: u64 = 2;
pub const YES: u8 = 1;
pub const NO: u8 = 2;
pub const ACTION_BUY: u8 = 1;
pub const ACTION_SELL: u8 = 2;
pub const ACTION_REDEEM: u8 = 3;
pub const EXT_DOMAIN: &[u8] = b"veiled-pmamm-v1";

/// pm-AMM `Market` (Borsh layout, IDL of @pm-amm/sdk 0.2.0 == repo main d5b407b).
pub const MARKET_DISC: [u8; 8] = [219, 190, 213, 55, 0, 227, 198, 154];
const M_MARKET_ID: usize = 40;
const M_COLLATERAL: usize = 48;
const M_YES_MINT: usize = 80;
const M_NO_MINT: usize = 112;
const M_RESOLVED: usize = 312;
const M_WINNING: usize = 313;

#[program]
pub mod veiled_pmamm_spike {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, min_fee: u64) -> Result<()> {
        let a = &ctx.accounts;
        create_token_account(
            &a.admin.to_account_info(),
            &a.pool_usdc.to_account_info(),
            &[b"usdc", &[ctx.bumps.pool_usdc]],
            &a.usdc_mint.to_account_info(),
            &a.pool_authority.key(),
            &a.system_program.to_account_info(),
            &a.token_program.to_account_info(),
        )?;
        let cfg = &mut ctx.accounts.config;
        cfg.admin = ctx.accounts.admin.key();
        cfg.usdc_mint = ctx.accounts.usdc_mint.key();
        cfg.pool_usdc = ctx.accounts.pool_usdc.key();
        cfg.pool_authority = ctx.accounts.pool_authority.key();
        cfg.tree = ctx.accounts.tree.key();
        cfg.authority_bump = ctx.bumps.pool_authority;
        cfg.paused = false;
        cfg.min_fee = min_fee;
        let mut t = ctx.accounts.tree.load_init()?;
        t.init()
    }

    /// Creates the pool's YES/NO token accounts for one pm-AMM market (pm-AMM `swap` needs both to exist).
    pub fn register_market(ctx: Context<RegisterMarket>) -> Result<()> {
        let (market_id, yes_mint, no_mint) = {
            let m = ctx.accounts.market.try_borrow_data()?;
            require_keys_eq!(*ctx.accounts.market.owner, pm_amm::ID, SpikeError::BadMarket);
            require!(m.len() > M_WINNING && m[..8] == MARKET_DISC, SpikeError::BadMarket);
            require!(key_at(&m, M_COLLATERAL) == ctx.accounts.config.usdc_mint, SpikeError::BadMarket);
            (u64::from_le_bytes(m[M_MARKET_ID..M_MARKET_ID + 8].try_into().unwrap()), key_at(&m, M_YES_MINT), key_at(&m, M_NO_MINT))
        };
        require_keys_eq!(yes_mint, ctx.accounts.yes_mint.key(), SpikeError::BadMarket);
        require_keys_eq!(no_mint, ctx.accounts.no_mint.key(), SpikeError::BadMarket);
        let a = &ctx.accounts;
        let mk = a.market.key();
        for (acc, mint, side, bump) in [
            (&a.pool_yes, &a.yes_mint, YES, ctx.bumps.pool_yes),
            (&a.pool_no, &a.no_mint, NO, ctx.bumps.pool_no),
        ] {
            create_token_account(
                &a.payer.to_account_info(),
                &acc.to_account_info(),
                &[b"pos", mk.as_ref(), &[side], &[bump]],
                &mint.to_account_info(),
                &a.pool_authority.key(),
                &a.system_program.to_account_info(),
                &a.token_program.to_account_info(),
            )?;
        }
        let r = &mut ctx.accounts.record;
        r.market = mk;
        r.market_id = market_id;
        r.pool_yes = ctx.accounts.pool_yes.key();
        r.pool_no = ctx.accounts.pool_no.key();
        r.settled = false;
        r.winning_side = 0;
        r.paused = false;
        Ok(())
    }

    /// Public USDC deposit: mints a balance note (kind 1, asset USDC, sub 0) and inserts (note, 0).
    pub fn deposit(ctx: Context<Deposit>, amount: u64, owner_blind: [u8; 32], memo: Vec<u8>) -> Result<()> {
        require!(amount > 0 && !ctx.accounts.config.paused, SpikeError::BadAmount);
        token_transfer(
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.depositor_usdc.to_account_info(),
            &ctx.accounts.pool_usdc.to_account_info(),
            &ctx.accounts.depositor.to_account_info(),
            amount,
            &[],
        )?;
        let c = commitment(KIND_BALANCE, USDC_ASSET, 0, amount, &owner_blind)?;
        let (index, root) = ctx.accounts.tree.load_mut()?.insert_pair(&c, &[0u8; 32])?;
        emit!(Leaves { index, left: c, right: [0u8; 32], minted_amount: amount, root, memo_a: memo, memo_b: vec![] });
        Ok(())
    }

    /// Permissionless: after pm-AMM resolution, CPI `claim_winnings` for the pool's whole position in one market.
    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let a = &ctx.accounts;
        let side = settle_market(
            a.config.authority_bump,
            &a.record,
            &a.pool_authority,
            &a.pool_usdc,
            &a.pool_yes,
            &a.pool_no,
            &a.pm_amm_program,
            &a.market,
            &a.collateral_mint,
            &a.yes_mint,
            &a.no_mint,
            &a.market_vault,
            &a.token_program,
        )?;
        let r = &mut ctx.accounts.record;
        r.settled = true;
        r.winning_side = side;
        Ok(())
    }

    /// One private action. `nf1`/`nf2` come first so the nullifier PDA seeds deserialize cheaply.
    pub fn transact(ctx: Context<Transact>, nf1: [u8; 32], nf2: [u8; 32], args: Box<TransactArgs>) -> Result<()> {
        let a = &ctx.accounts;
        require!(!a.config.paused && !a.record.paused, SpikeError::Paused);
        require!(nf1 != nf2, SpikeError::DuplicateNullifier);
        require!(args.fee >= a.config.min_fee, SpikeError::FeeTooLow);
        require!(args.side == YES || args.side == NO, SpikeError::BadSide);
        require!(a.tree.load()?.knows_root(&args.root), SpikeError::UnknownRoot);

        // Public inputs of spend.circom: root, nf1, nf2, change, kind, asset, sub, outAmount, extDataHash.
        let (kind, asset, sub) = match args.action {
            ACTION_BUY => (KIND_BALANCE, USDC_ASSET, 0u64),
            ACTION_SELL | ACTION_REDEEM => (KIND_SHARES, a.record.market_id, args.side as u64),
            _ => return err!(SpikeError::BadAction),
        };
        let ext = ext_data_hash(&a.market.key(), &a.relayer_usdc.key(), &args);
        let inputs = [args.root, nf1, nf2, args.change_commitment, fe(kind), fe(asset), fe(sub), fe(args.out_amount), ext];
        verify_proof(&args.proof, &inputs)?;

        let seeds: &[&[u8]] = &[b"authority", &[a.config.authority_bump]];
        let minted: (u64, u64, u64, u64) = match args.action {
            ACTION_BUY => {
                require!(args.out_amount > args.fee, SpikeError::BadAmount);
                let (dir, out_acc) = if args.side == YES {
                    (SwapDirection::UsdcToYes, &a.pool_yes)
                } else {
                    (SwapDirection::UsdcToNo, &a.pool_no)
                };
                let before = token_amount(out_acc)?;
                swap_cpi(a, dir, args.out_amount - args.fee, args.min_output, seeds)?;
                let got = token_amount(out_acc)?.checked_sub(before).ok_or(SpikeError::BadAmount)?;
                pay_fee(a, args.fee, seeds)?;
                (KIND_SHARES, a.record.market_id, args.side as u64, got)
            }
            ACTION_SELL => {
                let dir = if args.side == YES { SwapDirection::YesToUsdc } else { SwapDirection::NoToUsdc };
                let before = token_amount(&a.pool_usdc)?;
                swap_cpi(a, dir, args.out_amount, args.min_output, seeds)?;
                let got = token_amount(&a.pool_usdc)?.checked_sub(before).ok_or(SpikeError::BadAmount)?;
                require!(got > args.fee, SpikeError::BadAmount);
                pay_fee(a, args.fee, seeds)?;
                (KIND_BALANCE, USDC_ASSET, 0, got - args.fee)
            }
            _ => {
                // ACTION_REDEEM: the first redeemer of a market settles the pool's whole position by CPI.
                let (settled, mut winner) = (a.record.settled, a.record.winning_side);
                if !settled {
                    winner = settle_market(
                        a.config.authority_bump, &a.record, &a.pool_authority, &a.pool_usdc, &a.pool_yes, &a.pool_no,
                        &a.pm_amm_program, &a.market, &a.collateral_mint, &a.yes_mint, &a.no_mint, &a.market_vault,
                        &a.token_program,
                    )?;
                }
                require!(args.side == winner, SpikeError::LosingSide);
                require!(args.out_amount > args.fee, SpikeError::BadAmount);
                pay_fee(a, args.fee, seeds)?;
                if !settled {
                    let r = &mut ctx.accounts.record;
                    r.settled = true;
                    r.winning_side = winner;
                }
                (KIND_BALANCE, USDC_ASSET, 0, args.out_amount - args.fee)
            }
        };
        let minted_c = commitment(minted.0, minted.1, minted.2, minted.3, &args.new_owner_blind)?;
        let (index, root) = ctx.accounts.tree.load_mut()?.insert_pair(&args.change_commitment, &minted_c)?;
        let args = *args;
        emit!(Leaves {
            index,
            left: args.change_commitment,
            right: minted_c,
            minted_amount: minted.3,
            root,
            memo_a: args.change_memo,
            memo_b: args.new_memo,
        });
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct TransactArgs {
    /// Groth16 proof: A (negated, 64) || B (128, c1||c0) || C (64), big-endian.
    pub proof: [u8; 256],
    pub root: [u8; 32],
    pub change_commitment: [u8; 32],
    pub out_amount: u64,
    pub action: u8,
    pub side: u8,
    pub min_output: u64,
    pub fee: u64,
    pub new_owner_blind: [u8; 32],
    pub new_memo: Vec<u8>,
    pub change_memo: Vec<u8>,
}

#[event]
pub struct Leaves {
    pub index: u64,
    pub left: [u8; 32],
    pub right: [u8; 32],
    pub minted_amount: u64,
    pub root: [u8; 32],
    pub memo_a: Vec<u8>,
    pub memo_b: Vec<u8>,
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub usdc_mint: Pubkey,
    pub pool_usdc: Pubkey,
    pub pool_authority: Pubkey,
    pub tree: Pubkey,
    pub authority_bump: u8,
    pub paused: bool,
    pub min_fee: u64,
}

#[account]
#[derive(InitSpace)]
pub struct MarketRecord {
    pub market: Pubkey,
    pub market_id: u64,
    pub pool_yes: Pubkey,
    pub pool_no: Pubkey,
    pub settled: bool,
    pub winning_side: u8,
    pub paused: bool,
}

#[account]
pub struct Nullifier {}

#[account(zero_copy)]
#[repr(C)]
pub struct Tree {
    pub next_index: u64,
    pub root_index: u64,
    pub filled: [[u8; 32]; DEPTH],
    pub zeros: [[u8; 32]; DEPTH + 1],
    pub roots: [[u8; 32]; ROOTS],
}

impl Tree {
    fn init(&mut self) -> Result<()> {
        self.zeros[0] = [0u8; 32];
        for i in 0..DEPTH {
            let z = self.zeros[i];
            self.zeros[i + 1] = h2(&z, &z)?;
        }
        self.roots[0] = self.zeros[DEPTH];
        self.root_index = 0;
        self.next_index = 0;
        Ok(())
    }

    fn knows_root(&self, r: &[u8; 32]) -> bool {
        if *r == [0u8; 32] {
            return false;
        }
        // newest first
        (0..ROOTS).any(|k| self.roots[(self.root_index as usize + ROOTS - k) % ROOTS] == *r)
    }

    /// Append (a, b) at the next even index; 20 Poseidon(2) hashes. Same algorithm as near/.../tree.rs.
    fn insert_pair(&mut self, a: &[u8; 32], b: &[u8; 32]) -> Result<(u64, [u8; 32])> {
        let index = self.next_index;
        require!(index + 2 <= 1u64 << DEPTH, SpikeError::TreeFull);
        let mut idx = index >> 1;
        let mut cur = h2(a, b)?;
        for level in 1..DEPTH {
            if idx & 1 == 0 {
                self.filled[level] = cur;
                cur = h2(&cur, &self.zeros[level])?;
            } else {
                cur = h2(&self.filled[level], &cur)?;
            }
            idx >>= 1;
        }
        self.root_index = (self.root_index + 1) % ROOTS as u64;
        self.roots[self.root_index as usize] = cur;
        self.next_index = index + 2;
        Ok((index, cur))
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [b"config"], bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = admin, space = 8 + core::mem::size_of::<Tree>(), seeds = [b"tree"], bump)]
    pub tree: AccountLoader<'info, Tree>,
    /// CHECK: data-less PDA that owns the pool's token accounts and signs pm-AMM CPIs.
    #[account(seeds = [b"authority"], bump)]
    pub pool_authority: UncheckedAccount<'info>,
    /// CHECK: created here as a token account at PDA ["usdc"].
    #[account(mut, seeds = [b"usdc"], bump)]
    pub pool_usdc: UncheckedAccount<'info>,
    /// CHECK: classic SPL mint.
    #[account(owner = TOKEN_PROGRAM_ID)]
    pub usdc_mint: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RegisterMarket<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub config: Box<Account<'info, Config>>,
    /// CHECK: owner and discriminator checked in the handler.
    pub market: UncheckedAccount<'info>,
    #[account(init, payer = payer, space = 8 + MarketRecord::INIT_SPACE, seeds = [b"mkt", market.key().as_ref()], bump)]
    pub record: Box<Account<'info, MarketRecord>>,
    /// CHECK: pinned in config.
    #[account(address = config.pool_authority)]
    pub pool_authority: UncheckedAccount<'info>,
    /// CHECK: created here.
    #[account(mut, seeds = [b"pos", market.key().as_ref(), &[YES]], bump)]
    pub pool_yes: UncheckedAccount<'info>,
    /// CHECK: created here.
    #[account(mut, seeds = [b"pos", market.key().as_ref(), &[NO]], bump)]
    pub pool_no: UncheckedAccount<'info>,
    /// CHECK: compared with the market data.
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: compared with the market data.
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub depositor: Signer<'info>,
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = config.tree)]
    pub tree: AccountLoader<'info, Tree>,
    /// CHECK: the token program checks it.
    #[account(mut)]
    pub depositor_usdc: UncheckedAccount<'info>,
    /// CHECK: pinned in config.
    #[account(mut, address = config.pool_usdc)]
    pub pool_usdc: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    pub config: Box<Account<'info, Config>>,
    #[account(mut, constraint = record.market == market.key() @ SpikeError::BadMarket)]
    pub record: Box<Account<'info, MarketRecord>>,
    /// CHECK: pinned in config; writable because pm-AMM marks its signer `mut` (receives closed-account rent).
    #[account(mut, address = config.pool_authority)]
    pub pool_authority: UncheckedAccount<'info>,
    /// CHECK: pinned in config.
    #[account(mut, address = config.pool_usdc)]
    pub pool_usdc: UncheckedAccount<'info>,
    /// CHECK: pinned in record.
    #[account(mut, address = record.pool_yes)]
    pub pool_yes: UncheckedAccount<'info>,
    /// CHECK: pinned in record.
    #[account(mut, address = record.pool_no)]
    pub pool_no: UncheckedAccount<'info>,
    pub pm_amm_program: Program<'info, PmAmm>,
    /// CHECK: pm-AMM validates it.
    pub market: UncheckedAccount<'info>,
    /// CHECK: pm-AMM validates it.
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: pm-AMM validates it.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: pm-AMM validates it.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: pm-AMM validates it.
    #[account(mut)]
    pub market_vault: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(nf1: [u8; 32], nf2: [u8; 32])]
pub struct Transact<'info> {
    /// Relayer: the only signer and fee payer; pays the two nullifier PDAs' rent.
    #[account(mut)]
    pub relayer: Signer<'info>,
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = config.tree)]
    pub tree: AccountLoader<'info, Tree>,
    #[account(init, payer = relayer, space = 8, seeds = [b"nf", nf1.as_ref()], bump)]
    pub nullifier1: Account<'info, Nullifier>,
    #[account(init, payer = relayer, space = 8, seeds = [b"nf", nf2.as_ref()], bump)]
    pub nullifier2: Account<'info, Nullifier>,
    #[account(mut, constraint = record.market == market.key() @ SpikeError::BadMarket)]
    pub record: Box<Account<'info, MarketRecord>>,
    /// CHECK: pinned in config; writable because pm-AMM marks its signer `mut`.
    #[account(mut, address = config.pool_authority)]
    pub pool_authority: UncheckedAccount<'info>,
    /// CHECK: pinned in config.
    #[account(mut, address = config.pool_usdc)]
    pub pool_usdc: UncheckedAccount<'info>,
    /// CHECK: pinned in record.
    #[account(mut, address = record.pool_yes)]
    pub pool_yes: UncheckedAccount<'info>,
    /// CHECK: pinned in record.
    #[account(mut, address = record.pool_no)]
    pub pool_no: UncheckedAccount<'info>,
    /// CHECK: bound by extDataHash; the token program checks mint/state.
    #[account(mut)]
    pub relayer_usdc: UncheckedAccount<'info>,
    pub pm_amm_program: Program<'info, PmAmm>,
    /// CHECK: pm-AMM validates it; pinned by the record.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: pm-AMM validates it.
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: pm-AMM validates it.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: pm-AMM validates it.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: pm-AMM validates it.
    #[account(mut)]
    pub market_vault: UncheckedAccount<'info>,
    /// CHECK: pm-AMM checks owner == PROTOCOL_DAO.
    #[account(mut)]
    pub dao_usdc: UncheckedAccount<'info>,
    /// CHECK: pm-AMM checks owner == market.authority.
    #[account(mut)]
    pub creator_usdc: UncheckedAccount<'info>,
    /// CHECK: SPL Token.
    #[account(address = TOKEN_PROGRAM_ID)]
    pub token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[error_code]
pub enum SpikeError {
    Proof,
    Hash,
    UnknownRoot,
    DuplicateNullifier,
    FeeTooLow,
    BadAmount,
    BadAction,
    BadSide,
    BadMarket,
    Paused,
    TreeFull,
    LosingSide,
    NotResolved,
}

fn swap_cpi<'info>(a: &Transact<'info>, dir: SwapDirection, amount_in: u64, min_output: u64, seeds: &[&[u8]]) -> Result<()> {
    let signer = &[seeds];
    pm_amm::cpi::swap(
        CpiContext::new_with_signer(
            pm_amm::ID,
            pm_amm::cpi::accounts::Swap {
                signer: a.pool_authority.to_account_info(),
                market: a.market.to_account_info(),
                collateral_mint: a.collateral_mint.to_account_info(),
                yes_mint: a.yes_mint.to_account_info(),
                no_mint: a.no_mint.to_account_info(),
                vault: a.market_vault.to_account_info(),
                user_collateral: a.pool_usdc.to_account_info(),
                user_yes: a.pool_yes.to_account_info(),
                user_no: a.pool_no.to_account_info(),
                dao_usdc: a.dao_usdc.to_account_info(),
                creator_usdc: Some(a.creator_usdc.to_account_info()),
                token_program: a.token_program.to_account_info(),
            },
            signer,
        ),
        dir,
        amount_in,
        min_output,
    )
}

fn pay_fee<'info>(a: &Transact<'info>, fee: u64, seeds: &[&[u8]]) -> Result<()> {
    if fee == 0 {
        return Ok(());
    }
    token_transfer(
        &a.token_program.to_account_info(),
        &a.pool_usdc.to_account_info(),
        &a.relayer_usdc.to_account_info(),
        &a.pool_authority.to_account_info(),
        fee,
        &[seeds],
    )
}

/// CPI `claim_winnings` for the pool's whole YES+NO balance in `market`; returns the winning side.
#[allow(clippy::too_many_arguments)]
fn settle_market<'info>(
    authority_bump: u8,
    record: &MarketRecord,
    pool_authority: &UncheckedAccount<'info>,
    pool_usdc: &UncheckedAccount<'info>,
    pool_yes: &UncheckedAccount<'info>,
    pool_no: &UncheckedAccount<'info>,
    _pm: &Program<'info, PmAmm>,
    market: &UncheckedAccount<'info>,
    collateral_mint: &UncheckedAccount<'info>,
    yes_mint: &UncheckedAccount<'info>,
    no_mint: &UncheckedAccount<'info>,
    market_vault: &UncheckedAccount<'info>,
    token_program: &UncheckedAccount<'info>,
) -> Result<u8> {
    require!(!record.settled, SpikeError::BadMarket);
    let winner = {
        let m = market.try_borrow_data()?;
        require_keys_eq!(*market.owner, pm_amm::ID, SpikeError::BadMarket);
        require!(m.len() > M_WINNING && m[..8] == MARKET_DISC, SpikeError::BadMarket);
        require!(m[M_RESOLVED] == 1, SpikeError::NotResolved);
        m[M_WINNING]
    };
    if token_amount(pool_yes)? == 0 && token_amount(pool_no)? == 0 {
        return Ok(winner); // nothing to claim (pm-AMM would fail with InsufficientBalance)
    }
    let seeds: &[&[u8]] = &[b"authority", &[authority_bump]];
    let signer = &[seeds];
    pm_amm::cpi::claim_winnings(
        CpiContext::new_with_signer(
            pm_amm::ID,
            pm_amm::cpi::accounts::ClaimWinnings {
                signer: pool_authority.to_account_info(),
                market: market.to_account_info(),
                collateral_mint: collateral_mint.to_account_info(),
                yes_mint: yes_mint.to_account_info(),
                no_mint: no_mint.to_account_info(),
                vault: market_vault.to_account_info(),
                user_yes: pool_yes.to_account_info(),
                user_no: pool_no.to_account_info(),
                user_collateral: pool_usdc.to_account_info(),
                token_program: token_program.to_account_info(),
            },
            signer,
        ),
        0,
    )?;
    Ok(winner)
}

fn key_at(d: &[u8], off: usize) -> Pubkey {
    Pubkey::new_from_array(d[off..off + 32].try_into().unwrap())
}

fn token_amount(acc: &AccountInfo) -> Result<u64> {
    require_keys_eq!(*acc.owner, TOKEN_PROGRAM_ID, SpikeError::BadAmount);
    let d = acc.try_borrow_data()?;
    require!(d.len() >= 72, SpikeError::BadAmount);
    Ok(u64::from_le_bytes(d[64..72].try_into().unwrap()))
}

fn token_transfer<'info>(
    token_program: &AccountInfo<'info>,
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    amount: u64,
    signer: &[&[&[u8]]],
) -> Result<()> {
    let mut data = [0u8; 9];
    data[0] = 3; // Transfer
    data[1..].copy_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(from.key(), false),
            AccountMeta::new(to.key(), false),
            AccountMeta::new_readonly(authority.key(), true),
        ],
        data: data.to_vec(),
    };
    invoke_signed(&ix, &[from.clone(), to.clone(), authority.clone(), token_program.clone()], signer)?;
    Ok(())
}

fn create_token_account<'info>(
    payer: &AccountInfo<'info>,
    acc: &AccountInfo<'info>,
    acc_seeds: &[&[u8]],
    mint: &AccountInfo<'info>,
    owner: &Pubkey,
    system_program: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
) -> Result<()> {
    let lamports = Rent::get()?.minimum_balance(165);
    invoke_signed(
        &system_instruction::create_account(&payer.key(), &acc.key(), lamports, 165, &TOKEN_PROGRAM_ID),
        &[payer.clone(), acc.clone(), system_program.clone()],
        &[acc_seeds],
    )?;
    let mut data = [0u8; 33];
    data[0] = 18; // InitializeAccount3
    data[1..].copy_from_slice(owner.as_ref());
    let ix = Instruction {
        program_id: TOKEN_PROGRAM_ID,
        accounts: vec![AccountMeta::new(acc.key(), false), AccountMeta::new_readonly(mint.key(), false)],
        data: data.to_vec(),
    };
    invoke_signed(&ix, &[acc.clone(), mint.clone(), token_program.clone()], &[])?;
    Ok(())
}

/// sha256 over the action as the program sees it, top 3 bits cleared (fits the BN254 scalar field).
/// Production binding: see README ("What extDataHash must bind").
pub fn ext_data_hash(market: &Pubkey, relayer_usdc: &Pubkey, a: &TransactArgs) -> [u8; 32] {
    let action = [a.action, a.side];
    let min_out = a.min_output.to_le_bytes();
    let fee = a.fee.to_le_bytes();
    let nm = (a.new_memo.len() as u16).to_le_bytes();
    let cm = (a.change_memo.len() as u16).to_le_bytes();
    let mut h = solana_sha256_hasher::hashv(&[
        EXT_DOMAIN,
        crate::ID.as_ref(),
        &action,
        market.as_ref(),
        &min_out,
        &fee,
        relayer_usdc.as_ref(),
        &a.new_owner_blind,
        &nm,
        &a.new_memo,
        &cm,
        &a.change_memo,
    ])
    .to_bytes();
    h[0] &= 0x1f;
    h
}

fn verify_proof(proof: &[u8; 256], inputs: &[[u8; 32]; 9]) -> Result<()> {
    let pa: &[u8; 64] = proof[..64].try_into().unwrap();
    let pb: &[u8; 128] = proof[64..192].try_into().unwrap();
    let pc: &[u8; 64] = proof[192..].try_into().unwrap();
    let mut v = Groth16Verifier::<9>::new(pa, pb, pc, inputs, &vk::VERIFYINGKEY).map_err(|_| error!(SpikeError::Proof))?;
    v.verify().map_err(|_| error!(SpikeError::Proof))
}

fn fe(x: u64) -> [u8; 32] {
    let mut o = [0u8; 32];
    o[24..].copy_from_slice(&x.to_be_bytes());
    o
}

fn h2(a: &[u8; 32], b: &[u8; 32]) -> Result<[u8; 32]> {
    poseidon(Parameters::Bn254X5, Endianness::BigEndian, &[a, b])
        .map(|x| x.to_bytes())
        .map_err(|_| error!(SpikeError::Hash))
}

fn commitment(kind: u64, asset: u64, sub: u64, amount: u64, owner_blind: &[u8; 32]) -> Result<[u8; 32]> {
    poseidon(Parameters::Bn254X5, Endianness::BigEndian, &[&fe(kind), &fe(asset), &fe(sub), &fe(amount), owner_blind])
        .map(|x| x.to_bytes())
        .map_err(|_| error!(SpikeError::Hash))
}
