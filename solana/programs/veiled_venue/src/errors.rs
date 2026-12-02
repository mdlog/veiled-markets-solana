use anchor_lang::prelude::*;

#[error_code]
pub enum VenueError {
    // --- configuration (6000..) ---
    #[msg("Invalid configuration value")]
    BadConfig,
    #[msg("Signer is not the admin")]
    NotAdmin,
    #[msg("Signer is not the guardian or the admin")]
    NotGuardian,
    #[msg("Signer is not the pending admin")]
    NotPendingAdmin,
    #[msg("Signer is not the program's upgrade authority")]
    NotUpgradeAuthority,
    #[msg("No configuration change is pending")]
    NoPendingConfig,
    #[msg("The configuration timelock has not expired")]
    TimelockNotExpired,
    #[msg("The caller is not the configured caller authority")]
    NotCallerAuthority,
    #[msg("The vault is not the venue's USDC vault")]
    BadVault,
    #[msg("The USDC mint is not the vault's mint")]
    BadMint,
    #[msg("Arithmetic overflow")]
    Overflow,
    // --- the CPI entry point ---
    #[msg("Unknown action")]
    BadAction,
    #[msg("This action needs the market account")]
    MissingMarket,
    #[msg("The market is not the one named")]
    MarketMismatch,
    #[msg("The caller authority must sign")]
    MissingCallerAuthority,
    #[msg("The action's extra bytes are malformed")]
    BadExtra,
    // --- market state ---
    #[msg("Market is not active")]
    MarketNotActive,
    #[msg("Market has ended")]
    MarketEnded,
    #[msg("Market is resolved")]
    MarketResolved,
    #[msg("Market is not resolved yet")]
    NotResolved,
    #[msg("Market is not cancelled")]
    NotCancelled,
    #[msg("Outcome is not valid for this market")]
    BadOutcome,
    #[msg("Outcomes must be between 2 and 4")]
    BadOutcomeCount,
    #[msg("Close time must be in the future")]
    BadCloseTime,
    #[msg("Resolution deadline must be after the close time")]
    BadResolutionDeadline,
    #[msg("Metadata hash must not be zero")]
    BadMetadataHash,
    #[msg("Market id does not match the metadata hash")]
    BadMarketId,
    #[msg("Market already exists")]
    MarketExists,
    #[msg("Amount is below min_trade")]
    BelowMinTrade,
    #[msg("Amount is below min_liquidity")]
    BelowMinLiquidity,
    #[msg("Slippage: output below min_output")]
    Slippage,
    #[msg("Buy exceeds max_buy_bps of the market's reserves")]
    BuyTooLarge,
    #[msg("The market maker math refused this trade")]
    MathError,
    #[msg("The market does not hold enough collateral")]
    InsufficientCollateral,
    #[msg("Nothing to withdraw")]
    NothingToWithdraw,
    #[msg("The token account is not a USDC account of the expected owner")]
    BadTokenAccount,
    // --- pausing (exits are never pausable, D-8) ---
    #[msg("The action is paused")]
    Paused,
    // --- resolution and closing ---
    #[msg("Trading is still open")]
    TradingOpen,
    #[msg("Only the trading closer may close early, and only with early close enabled")]
    NotTradingCloser,
    #[msg("The market is already closed")]
    AlreadyClosed,
    #[msg("The winner was already set")]
    AlreadyWon,
    #[msg("Markets can only be cancelled before they are resolved")]
    CannotCancel,
    // --- token ---
    #[msg("Token transfer failed")]
    Transfer,
    #[msg("Lamport transfer failed")]
    Lamports,
    // --- resolution stage (votes, disputes, committee, claims): appended, never reordered ---
    #[msg("Evidence is longer than 300 bytes")]
    EvidenceTooLong,
    #[msg("This account has already voted on this market")]
    AlreadyVoted,
    #[msg("The market is not at the stage this call needs")]
    WrongStage,
    #[msg("The resolution deadline has passed")]
    ResolutionExpired,
    #[msg("The vote window has closed")]
    VotingClosed,
    #[msg("The vote window is still open")]
    VotingOpen,
    #[msg("The vote has not reached its quorum")]
    NoQuorum,
    #[msg("A market holds at most 255 votes")]
    TooManyVoters,
    #[msg("The market is already disputed")]
    AlreadyDisputed,
    #[msg("The dispute must propose another outcome than the voted one")]
    SameOutcome,
    #[msg("The dispute window is still open")]
    DisputeWindowOpen,
    #[msg("Signer is not on the committee")]
    NotCommittee,
    #[msg("Committee must have 1 to 15 distinct members and a quorum above half of them")]
    BadCommittee,
    #[msg("The dispute is not with the committee")]
    NotEscalated,
    #[msg("The dispute is already with the committee")]
    AlreadyEscalated,
    #[msg("The committee has already decided")]
    CommitteeDecided,
    #[msg("No outcome has the committee quorum alone")]
    NoMajority,
    #[msg("A committee vote account is not valid for this market")]
    BadCommitteeVote,
    #[msg("The market is not resolved or cancelled yet")]
    NotFinal,
    #[msg("Already claimed")]
    AlreadyClaimed,
    #[msg("Signer is not the disputer")]
    NotDisputer,
    #[msg("The dispute lost: its bond was slashed")]
    LosingDispute,
    #[msg("A bonded vote has started: only the vote, a dispute or the committee decides now")]
    VoteInProgress,
}
