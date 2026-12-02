use anchor_lang::prelude::*;

#[error_code]
pub enum VeiledError {
    // --- proof and public inputs (6000..) ---
    #[msg("Groth16 proof does not verify for the rebuilt public inputs")]
    InvalidProof,
    #[msg("Poseidon hash failed")]
    Hash,
    #[msg("Root is not one of the last 128 tree roots")]
    UnknownRoot,
    #[msg("nf1 and nf2 are equal")]
    DuplicateNullifier,
    #[msg("Value is not a canonical BN254 field element")]
    NotAFieldElement,
    #[msg("The tree is full")]
    TreeFull,
    #[msg("valid_until has passed")]
    Expired,
    #[msg("Relayer fee is below Config.min_fee")]
    FeeTooLow,
    #[msg("Unknown action")]
    BadAction,
    #[msg("Side is not valid for this action")]
    BadSide,
    #[msg("reveal_origin / origin_out do not match the action")]
    BadReveal,
    #[msg("origin_out is not origin(recipient)")]
    WrongOrigin,
    #[msg("recipient must be zero unless the action is WITHDRAW")]
    BadRecipient,
    #[msg("Amount must be larger than the fee")]
    AmountTooSmall,
    #[msg("Memo is longer than 96 bytes")]
    MemoTooLong,
    #[msg("Fee recipient cannot be a pool account")]
    BadFeeRecipient,
    // --- markets ---
    #[msg("Account is not a pm-AMM market of the configured collateral")]
    BadMarket,
    #[msg("Market account set does not match the market record")]
    MarketMismatch,
    #[msg("Market accounts are required for this action")]
    MissingMarketAccounts,
    #[msg("Market is resolved")]
    MarketResolved,
    #[msg("Market has ended")]
    MarketEnded,
    #[msg("Market is not listed for new buys")]
    NotListed,
    #[msg("Market is not resolved yet")]
    NotResolved,
    #[msg("Market is already settled")]
    AlreadySettled,
    #[msg("Only the winning side can be redeemed")]
    LosingSide,
    #[msg("Market is not curated by Veiled")]
    NotCurated,
    #[msg("creator_usdc must be Treasury USDC for curated markets")]
    BadCreatorAccount,
    #[msg("Pool balances changed by an unexpected amount during the swap")]
    AccountingMismatch,
    // --- deposits and compliance ---
    #[msg("Deposits are paused")]
    DepositsPaused,
    #[msg("Amount is zero or above max_deposit")]
    BadDepositAmount,
    #[msg("Deposit would exceed the per-wallet 24 h cap")]
    WalletCapExceeded,
    #[msg("Deposit would exceed the TVL cap")]
    TvlCapExceeded,
    #[msg("A screening attestation (Ed25519 instruction) must immediately precede this instruction")]
    MissingAttestation,
    #[msg("Screening attestation is malformed or signed by the wrong key")]
    BadAttestation,
    #[msg("Screening attestation is for another address or cluster")]
    AttestationSubjectMismatch,
    #[msg("Screening attestation has expired")]
    AttestationExpired,
    #[msg("Screening attestation validity exceeds attestation_max_ttl")]
    AttestationTooLong,
    #[msg("Token account is not a USDC account of the expected owner")]
    BadTokenAccount,
    // --- admin ---
    #[msg("Signer is not the admin")]
    NotAdmin,
    #[msg("Signer is not the guardian or the admin")]
    NotGuardian,
    #[msg("Signer is not the pending admin")]
    NotPendingAdmin,
    #[msg("Invalid configuration value")]
    BadConfig,
    #[msg("This verifying key's setup level is not allowed on this cluster")]
    SetupLevelNotAllowed,
    #[msg("Signer is not the program's upgrade authority")]
    NotUpgradeAuthority,
    #[msg("Destination cannot be a pool account")]
    BadDestination,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Account address already in use")]
    AccountInUse,
    #[msg("Note already spent (nullifier exists)")]
    NullifierSpent,
}
