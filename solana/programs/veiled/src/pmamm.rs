//! pm-AMM integration: reading its `Market` account and the CPIs the pool makes, all signed by the Authority PDA.
//! Layout and instructions from `idls/pm_amm.json` (@pm-amm/sdk 0.2.0 == sparkfun-labs/pm-amm d5b407b), checked
//! against the devnet binary in the tests.
use anchor_lang::prelude::*;

use crate::constants::{AUTHORITY_SIGNER, NO, YES};
use crate::errors::VeiledError;
use crate::pm_amm;
use crate::pm_amm::types::{Side, SwapDirection};

/// Anchor discriminator of pm-AMM `Market`.
pub const MARKET_DISC: [u8; 8] = [219, 190, 213, 55, 0, 227, 198, 154];
/// Borsh offsets in `Market` (8-byte discriminator first).
const M_AUTHORITY: usize = 8;
const M_MARKET_ID: usize = 40;
const M_COLLATERAL: usize = 48;
const M_YES_MINT: usize = 80;
const M_NO_MINT: usize = 112;
const M_VAULT: usize = 144;
const M_END_TS: usize = 184;
const M_RESOLVED: usize = 312;
const M_WINNING: usize = 313;
const M_BUMP: usize = 314;
/// End of the Borsh `Market` fields (8 + 421).
pub const MARKET_LEN: usize = 429;
/// Allocated size of a current-layout `Market` account. Older layouts still exist on devnet with other offsets;
/// only this size is accepted, so the offsets above are never applied to another layout.
pub const MARKET_ACCOUNT_SIZE: usize = 443;
/// pm-AMM seed of the market PDA: `["market", market_id LE]`.
pub const PMAMM_MARKET_SEED: &[u8] = b"market";

pub struct MarketView {
    pub authority: Pubkey,
    pub market_id: u64,
    pub collateral_mint: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub vault: Pubkey,
    pub end_ts: i64,
    pub resolved: bool,
    /// 0 unresolved, 1 YES, 2 NO (same encoding as the pool's sides).
    pub winning_side: u8,
    pub bump: u8,
}

fn key_at(d: &[u8], off: usize) -> Pubkey {
    Pubkey::new_from_array(d[off..off + 32].try_into().unwrap())
}

/// Reads a pm-AMM `Market` after checking its owner, discriminator and size.
pub fn read_market(acc: &AccountInfo) -> Result<MarketView> {
    require_keys_eq!(*acc.owner, pm_amm::ID, VeiledError::BadMarket);
    let d = acc.try_borrow_data()?;
    require!(d.len() == MARKET_ACCOUNT_SIZE && d[..8] == MARKET_DISC, VeiledError::BadMarket);
    Ok(MarketView {
        authority: key_at(&d, M_AUTHORITY),
        market_id: u64::from_le_bytes(d[M_MARKET_ID..M_MARKET_ID + 8].try_into().unwrap()),
        collateral_mint: key_at(&d, M_COLLATERAL),
        yes_mint: key_at(&d, M_YES_MINT),
        no_mint: key_at(&d, M_NO_MINT),
        vault: key_at(&d, M_VAULT),
        end_ts: i64::from_le_bytes(d[M_END_TS..M_END_TS + 8].try_into().unwrap()),
        resolved: d[M_RESOLVED] != 0,
        winning_side: d[M_WINNING],
        bump: d[M_BUMP],
    })
}

/// The accounts every market CPI uses.
pub struct MarketCpi<'a, 'info> {
    pub authority: &'a AccountInfo<'info>,
    pub market: &'a AccountInfo<'info>,
    pub collateral_mint: &'a AccountInfo<'info>,
    pub yes_mint: &'a AccountInfo<'info>,
    pub no_mint: &'a AccountInfo<'info>,
    pub vault: &'a AccountInfo<'info>,
    pub pool_usdc: &'a AccountInfo<'info>,
    pub pool_yes: &'a AccountInfo<'info>,
    pub pool_no: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
}

pub fn swap_direction(buy: bool, side: u8) -> SwapDirection {
    match (buy, side) {
        (true, YES) => SwapDirection::UsdcToYes,
        (true, _) => SwapDirection::UsdcToNo,
        (false, YES) => SwapDirection::YesToUsdc,
        (false, _) => SwapDirection::NoToUsdc,
    }
}

/// pm-AMM `swap` from the pool's accounts. `creator_usdc` receives the creator half of pm-AMM's fee (the market
/// creator's account, or Treasury USDC for curated markets).
pub fn swap<'info>(
    m: &MarketCpi<'_, 'info>,
    dao_usdc: &AccountInfo<'info>,
    creator_usdc: &AccountInfo<'info>,
    direction: SwapDirection,
    amount_in: u64,
    min_output: u64,
) -> Result<()> {
    pm_amm::cpi::swap(
        CpiContext::new_with_signer(
            pm_amm::ID,
            pm_amm::cpi::accounts::Swap {
                signer: m.authority.clone(),
                market: m.market.clone(),
                collateral_mint: m.collateral_mint.clone(),
                yes_mint: m.yes_mint.clone(),
                no_mint: m.no_mint.clone(),
                vault: m.vault.clone(),
                user_collateral: m.pool_usdc.clone(),
                user_yes: m.pool_yes.clone(),
                user_no: m.pool_no.clone(),
                dao_usdc: dao_usdc.clone(),
                creator_usdc: Some(creator_usdc.clone()),
                token_program: m.token_program.clone(),
            },
            &[AUTHORITY_SIGNER],
        ),
        direction,
        amount_in,
        min_output,
    )
}

/// pm-AMM `claim_winnings` for the pool's whole YES + NO balance: pays the winning balance 1:1 into Pool USDC,
/// burns everything, and closes both pool outcome accounts (rent to the Authority).
pub fn claim_winnings<'info>(m: &MarketCpi<'_, 'info>) -> Result<()> {
    pm_amm::cpi::claim_winnings(
        CpiContext::new_with_signer(
            pm_amm::ID,
            pm_amm::cpi::accounts::ClaimWinnings {
                signer: m.authority.clone(),
                market: m.market.clone(),
                collateral_mint: m.collateral_mint.clone(),
                yes_mint: m.yes_mint.clone(),
                no_mint: m.no_mint.clone(),
                vault: m.vault.clone(),
                user_yes: m.pool_yes.clone(),
                user_no: m.pool_no.clone(),
                user_collateral: m.pool_usdc.clone(),
                token_program: m.token_program.clone(),
            },
            &[AUTHORITY_SIGNER],
        ),
        0,
    )
}

/// pm-AMM `resolve_market` for a market whose authority is the Authority PDA.
pub fn resolve_market<'info>(authority: &AccountInfo<'info>, market: &AccountInfo<'info>, side: u8) -> Result<()> {
    let s = if side == YES {
        Side::Yes
    } else {
        require!(side == NO, VeiledError::BadSide);
        Side::No
    };
    pm_amm::cpi::resolve_market(
        CpiContext::new_with_signer(
            pm_amm::ID,
            pm_amm::cpi::accounts::ResolveMarket { signer: authority.clone(), market: market.clone() },
            &[AUTHORITY_SIGNER],
        ),
        s,
    )
}
