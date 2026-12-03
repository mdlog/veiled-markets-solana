//! The venue CPI (NEAR-PORT §2.2, I-1): `transact` calls `veiled_venue::execute` for actions 5–17 with the
//! Authority PDA signing. The invariants this file enforces:
//!
//! - **V1** the spent `(kind, asset, sub)` comes from the action and the venue account passed (whose owner must be
//!   the venue program), never from args;
//! - **V2** `out_kind` comes from the action, `out_asset` from the venue account; the venue's return data supplies
//!   only the minted amount;
//! - **V3** a USDC note is minted only for the measured pool increase minus the fee;
//! - **V4** an action that spends USDC decreases Pool USDC by exactly `out_amount − fee`, which goes to the vault;
//! - **V5** the CPI target is the constant `VENUE_PROGRAM_ID`;
//! - **V6** return data is read only if it came from the venue;
//! - **V7** the venue requires the Authority PDA's signature (checked in the venue, tested here).
//!
//! The venue account is identified by its owner alone: the venue program validates every account it is handed
//! (seeds, PDA, state), so `veiled` only needs to know that the CPI target owns it.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::{get_return_data, invoke_signed};

use crate::constants::*;
use crate::errors::VeiledError;

/// The I-1 call, as `veiled_venue` deserializes it (`VenueCall`).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, Default)]
pub struct VenueCall {
    pub action: u8,
    /// USDC in (spent by the pool before the CPI, so already in the vault), shares or LP units otherwise.
    pub amount_in: u64,
    pub side: u8,
    pub min_output: u64,
    pub extra: Vec<u8>,
}

/// The I-1 result (`VenueResult`): Borsh, two little-endian u64s.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct VenueResult {
    pub minted: u64,
    pub usdc_out: u64,
}

impl VenueResult {
    pub const LEN: usize = 16;

    pub fn decode(bytes: &[u8]) -> Option<VenueResult> {
        if bytes.len() != Self::LEN {
            return None;
        }
        let w = |i: usize| u64::from_le_bytes(bytes[i..i + 8].try_into().unwrap_or([0; 8]));
        Some(VenueResult { minted: w(0), usdc_out: w(8) })
    }
}

/// The accounts of one venue CPI, in the fixed order `veiled_venue::execute` expects:
/// `[caller, payer, config (the venue PDA), vault, market, caller_usdc, fee_to, token_program, system_program]`.
pub struct VenueAccs<'a, 'info> {
    pub authority: &'a AccountInfo<'info>,
    /// Pays the rent of a new market (MKT_CREATE): the relayer.
    pub payer: &'a AccountInfo<'info>,
    pub venue_account: &'a AccountInfo<'info>,
    pub venue_program: &'a AccountInfo<'info>,
    pub venue_config: &'a AccountInfo<'info>,
    pub venue_vault: &'a AccountInfo<'info>,
    pub market: &'a AccountInfo<'info>,
    pub pool_usdc: &'a AccountInfo<'info>,
    /// Where the relayer fee goes (Treasury USDC).
    pub fee_to: &'a AccountInfo<'info>,
    pub token_program: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    /// Parlays (14–15): `[ParlayGlobals, leg market 1 … n]`; evidence (16–17): `[EvidencePot, Market]`. Forwarded
    /// after the fixed nine with their own writable flag and never as signers. Empty for every other action.
    pub extra_accounts: &'a [AccountInfo<'info>],
}

/// Runs the venue for `call`, returning its (V6-checked) result. Writes into `pool_usdc`.
pub fn cpi_execute(a: &VenueAccs<'_, '_>, call: &VenueCall) -> Result<VenueResult> {
    // V1 / V5: the account the caller passed is a market of the venue program, and that program is the constant.
    // MKT_CREATE's market does not exist yet (empty and system-owned; the venue creates it and checks the PDA).
    let owner = *a.venue_account.owner;
    // A parlay ticket does not exist before PARLAY_BUY either, nor an evidence item before EVIDENCE_COMMIT (the
    // venue creates each at the PDA `veiled` checked).
    let fresh = creates_venue_account(call.action)
        && owner == anchor_lang::system_program::ID
        && a.venue_account.data_is_empty();
    require!(owner == VENUE_PROGRAM_ID || fresh, VeiledError::BadVenueAccount);
    require_keys_eq!(a.venue_program.key(), VENUE_PROGRAM_ID, VeiledError::BadVenueProgram);

    let mut data = vec![];
    // The instruction's own name, so a rename of the venue's `execute` fails loudly here instead of silently
    // encoding a wrong tag.
    let tag = &veiled_venue::instruction::Execute::DISCRIMINATOR;
    data.extend_from_slice(tag);
    call.serialize(&mut data).map_err(|_| error!(VeiledError::BadVenueAccount))?;
    let mut accounts = vec![
        AccountMeta::new_readonly(a.authority.key(), true),
        AccountMeta::new(a.payer.key(), true),
        AccountMeta::new(a.venue_config.key(), false),
        AccountMeta::new(a.venue_vault.key(), false),
        AccountMeta::new(a.market.key(), false),
        AccountMeta::new(a.pool_usdc.key(), false),
        AccountMeta::new(a.fee_to.key(), false),
        AccountMeta::new_readonly(a.token_program.key(), false),
        AccountMeta::new_readonly(a.system_program.key(), false),
    ];
    let mut infos = vec![
        a.authority.clone(),
        a.payer.clone(),
        a.venue_config.clone(),
        a.venue_vault.clone(),
        a.market.clone(),
        a.pool_usdc.clone(),
        a.fee_to.clone(),
        a.token_program.clone(),
        a.system_program.clone(),
        a.venue_program.clone(),
    ];
    for acc in a.extra_accounts {
        accounts.push(AccountMeta { pubkey: acc.key(), is_signer: false, is_writable: acc.is_writable });
        infos.push(acc.clone());
    }
    let ix = Instruction { program_id: VENUE_PROGRAM_ID, accounts, data };
    invoke_signed(&ix, &infos, &[AUTHORITY_SIGNER])?;
    // V6: only return data that the venue itself set.
    let (program, bytes) = get_return_data().ok_or(error!(VeiledError::BadVenueReturn))?;
    require_keys_eq!(program, VENUE_PROGRAM_ID, VeiledError::BadVenueReturn);
    VenueResult::decode(&bytes).ok_or(error!(VeiledError::BadVenueReturn))
}

/// The actions whose venue account does not exist yet (the venue creates it): MKT_CREATE's market, PARLAY_BUY's
/// ticket, EVIDENCE_COMMIT's item.
pub fn creates_venue_account(action: u8) -> bool {
    matches!(action, ACTION_MKT_CREATE | ACTION_PARLAY_BUY | ACTION_EVIDENCE_COMMIT)
}

/// The venue market id a market account stands for, from its own bytes: `Market` is `[id u64 LE, ...]` after the
/// 8-byte discriminator (the venue re-derives the PDA from it, so this is not a trust boundary, only bookkeeping).
/// A `TurboRound` starts the same way with its `asset_id` (actions 12–13), and the venue checks its discriminator
/// and PDA likewise.
pub fn market_id_of(acc: &AccountInfo) -> Result<u64> {
    let d = acc.try_borrow_data()?;
    if d.len() < 16 {
        return err!(VeiledError::BadVenueAccount);
    }
    Ok(u64::from_le_bytes(d[8..16].try_into().map_err(|_| error!(VeiledError::BadVenueAccount))?))
}

/// The venue program's own PDA (`["venue"]` of `VENUE_PROGRAM_ID`), owner of the vault. Derived here from the
/// constant, so no account can stand in for it.
pub fn venue_address() -> Pubkey {
    Pubkey::find_program_address(&[b"venue"], &VENUE_PROGRAM_ID).0
}

/// A venue market's address: `["market", id u64 LE]` of the venue program.
pub fn venue_market_address(id: u64) -> Pubkey {
    Pubkey::find_program_address(&[b"market", &id.to_le_bytes()], &VENUE_PROGRAM_ID).0
}

/// A kind-5 note's asset from its ticket id: the low 63 bits of the big-endian id (the SDK's `assetIdFromHash`, the
/// market-id rule).
pub fn ticket_asset_id(ticket_id: &[u8; 32]) -> u64 {
    u64::from_be_bytes(ticket_id[24..32].try_into().unwrap_or([0; 8])) & ((1u64 << 63) - 1)
}

/// The parlay accounts after `transact`'s own (remaining accounts): `[ParlayGlobals, leg market 1 … n]`, every one
/// owned by the venue program (V1). The venue checks the globals PDA and each leg's PDA and order itself.
pub fn parlay_accounts<'a, 'info>(rem: &'a [AccountInfo<'info>]) -> Result<&'a [AccountInfo<'info>]> {
    require!(!rem.is_empty() && rem.len() <= 1 + PARLAY_MAX_LEGS, VeiledError::MissingMarketAccounts);
    for acc in rem {
        require_keys_eq!(*acc.owner, VENUE_PROGRAM_ID, VeiledError::BadVenueAccount);
    }
    Ok(rem)
}

/// PARLAY_BUY's leg binding (NEAR-PORT §2.2), checked before the proof: `side` = n (2–4), `recipient` byte i = the
/// outcome (1–4) of leg i and the rest zero, the remaining accounts are `[globals, leg 1 … n]`, and the ticket
/// account must be `["ticket", sha256(id_1 LE ‖ outcome_1 ‖ … ‖ id_n LE ‖ outcome_n ‖ nf1)]` of the venue program,
/// with each id read from its leg account. The proof binds the ticket account (`ext.market`), `recipient` and `side`
/// and `nf1`, so a relayer can swap no leg, outcome or order. Returns the ticket's note asset.
pub fn parlay_binding(ticket: &AccountInfo, recipient: &Pubkey, side: u8, nf1: &[u8; 32], rem: &[AccountInfo]) -> Result<u64> {
    let n = side as usize;
    require!((PARLAY_MIN_LEGS..=PARLAY_MAX_LEGS).contains(&n), VeiledError::BadOutcomeCount);
    let r = recipient.to_bytes();
    require!(
        r[..n].iter().all(|o| (1..=4).contains(o)) && r[n..].iter().all(|&b| b == 0),
        VeiledError::BadRecipient
    );
    let rem = parlay_accounts(rem)?;
    require!(rem.len() == 1 + n, VeiledError::MissingMarketAccounts);
    let mut pre = [0u8; PARLAY_MAX_LEGS * 9 + 32];
    for (i, leg) in rem[1..].iter().enumerate() {
        let id = market_id_of(leg)?;
        pre[i * 9..i * 9 + 8].copy_from_slice(&id.to_le_bytes());
        pre[i * 9 + 8] = r[i];
    }
    pre[n * 9..n * 9 + 32].copy_from_slice(nf1);
    let tid = solana_sha256_hasher::hashv(&[&pre[..n * 9 + 32]]).to_bytes();
    let key = Pubkey::find_program_address(&[b"ticket", &tid], &VENUE_PROGRAM_ID).0;
    require_keys_eq!(ticket.key(), key, VeiledError::ParlayTicketMismatch);
    Ok(ticket_asset_id(&tid))
}

/// The evidence accounts after `transact`'s own (remaining accounts): exactly `[EvidencePot, Market]`, both owned by
/// the venue program (V1). The venue checks the pot's PDA, that the market is the pot's, and the item's binding.
pub fn evidence_accounts<'a, 'info>(rem: &'a [AccountInfo<'info>]) -> Result<&'a [AccountInfo<'info>]> {
    require!(rem.len() == 2, VeiledError::MissingMarketAccounts);
    for acc in rem {
        require_keys_eq!(*acc.owner, VENUE_PROGRAM_ID, VeiledError::BadVenueAccount);
    }
    Ok(rem)
}

/// An evidence item's id (the kind-7 note's asset): the low 63 bits of the big-endian bytes 24..32 of
/// `sha256("veiled-evidence" ‖ market_id u64 LE ‖ nf1)` (the venue's `evidence::math::item_id`, the SDK's
/// `evidenceItemId`).
pub fn evidence_item_id(market_id: u64, nf1: &[u8; 32]) -> u64 {
    let h = solana_sha256_hasher::hashv(&[b"veiled-evidence", &market_id.to_le_bytes(), nf1]).to_bytes();
    u64::from_be_bytes(h[24..32].try_into().unwrap_or([0; 8])) & ((1u64 << 63) - 1)
}

/// EVIDENCE_COMMIT's item binding, checked before the proof: the remaining accounts are `[pot, market]`, and the item
/// account must be `["evidence_item", item_id LE]` of the venue program for the market account's id and `nf1`. The
/// proof binds the item account (`ext.market`) and `nf1`, so a relayer can swap neither the market nor the item (the
/// venue checks the pot is that market's). Returns the item id (the minted note's asset).
pub fn evidence_binding(item: &AccountInfo, nf1: &[u8; 32], rem: &[AccountInfo]) -> Result<u64> {
    let rem = evidence_accounts(rem)?;
    let id = evidence_item_id(market_id_of(&rem[1])?, nf1);
    let key = Pubkey::find_program_address(&[b"evidence_item", &id.to_le_bytes()], &VENUE_PROGRAM_ID).0;
    require_keys_eq!(item.key(), key, VeiledError::EvidenceItemMismatch);
    Ok(id)
}
