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
    #[msg("Amount is below min_liquidity (a new market: below creation_fee + min_liquidity)")]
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
    // --- turbo rounds (src/turbo; appended, so the codes above never move) ---
    #[msg("Turbo: the symbol must be 1-16 printable ASCII bytes")]
    TurboBadSymbol,
    #[msg("Turbo: the feed settings are out of bounds")]
    TurboBadFeed,
    #[msg("Turbo: the feed is disabled")]
    TurboFeedDisabled,
    #[msg("Turbo: the price account is not the feed's Pyth PriceUpdateV2 account, owned by the Pyth receiver")]
    TurboBadPriceAccount,
    #[msg("Turbo: the price account does not parse as a PriceUpdateV2")]
    TurboBadPriceUpdate,
    #[msg("Turbo: the price update is for another feed")]
    TurboWrongFeedId,
    #[msg("Turbo: the price update is only partially verified")]
    TurboPartialPrice,
    #[msg("Turbo: the baseline price is older than 60 s")]
    TurboStalePrice,
    #[msg("Turbo: the price is not positive or its confidence is wider than price/200")]
    TurboBadPrice,
    #[msg("Turbo: the price moved by more than half the baseline")]
    TurboPriceMove,
    #[msg("Turbo: the close price has another exponent than the baseline")]
    TurboExpoMismatch,
    #[msg("Turbo: open_ts must be aligned to the feed's duration and within 60 s of now")]
    TurboBadOpenTime,
    #[msg("Turbo: the round already exists")]
    TurboRoundExists,
    #[msg("Turbo: the account is not the round named")]
    TurboRoundMismatch,
    #[msg("Turbo: the round is not active")]
    TurboRoundNotActive,
    #[msg("Turbo: betting on this round has closed")]
    TurboBettingClosed,
    #[msg("Turbo: the round has not reached its close time")]
    TurboRoundNotEnded,
    #[msg("Turbo: the price was published before the round's close time")]
    TurboPriceTooEarly,
    #[msg("Turbo: the price was published after the round's close window")]
    TurboPriceTooLate,
    #[msg("Turbo: the round's close window has passed; it can only be cancelled")]
    TurboWindowClosed,
    #[msg("Turbo: the close window is still open; only the admin may cancel now")]
    TurboWindowOpen,
    #[msg("Turbo: the round is not settled or cancelled")]
    TurboNotSettled,
    #[msg("Turbo: only the winning side is paid")]
    TurboNotWinner,
    #[msg("Turbo: the claim exceeds the stake still owed on this side")]
    TurboOverclaim,
    #[msg("Turbo: stakes are still owed and the claim timeout has not passed")]
    TurboClaimsOutstanding,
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
    // --- parlays (src/parlay; appended after the resolution block, never reordered) ---
    #[msg("Parlay: the house pool is not enabled")]
    ParlayDisabled,
    #[msg("Parlay: the stake is below min_stake")]
    ParlayMinStake,
    #[msg("Parlay: a ticket has 2 to 4 legs")]
    ParlayLegCount,
    #[msg("Parlay: the leg accounts are not the ticket's (count, order or market), or a buy's legs are not writable")]
    ParlayLegAccounts,
    #[msg("Parlay: two legs on the same market")]
    ParlayDuplicateLeg,
    #[msg("Parlay: the market is not an approved parlay leg")]
    ParlayLegNotApproved,
    #[msg("Parlay: the leg market is not open for trading")]
    ParlayLegClosed,
    #[msg("Parlay: a leg's odds must be above 1x and at most 100x")]
    ParlayLegOdds,
    #[msg("Parlay: the combined odds exceed max_combined_odds_bps")]
    ParlayCombinedOdds,
    #[msg("Parlay: the payout exceeds max_payout")]
    ParlayMaxPayout,
    #[msg("Parlay: the pool would hold less than 110% of its exposure")]
    ParlayPoolCapacity,
    #[msg("Parlay: the payout exceeds the leg cap of a leg's depth")]
    ParlayLegLiquidity,
    #[msg("Parlay: the account is not the ticket of these legs and nullifier")]
    ParlayBadTicket,
    #[msg("Parlay: the ticket already exists")]
    ParlayTicketExists,
    #[msg("Parlay: the account is not the parlay globals")]
    ParlayBadGlobals,
    #[msg("Parlay: a leg is not final yet")]
    ParlayNotFinal,
    #[msg("Parlay: a leg lost; the ticket pays nothing")]
    TicketLost,
    #[msg("Parlay: the ticket was already claimed")]
    ParlayAlreadyClaimed,
    #[msg("Parlay: the ticket is already settled")]
    ParlayAlreadySettled,
    #[msg("Parlay: a claim spends the whole ticket note (amount = payout)")]
    ParlayWrongAmount,
    #[msg("Parlay: the withdrawal would leave the pool below 110% of its exposure")]
    ParlayPoolReserved,
    #[msg("Parlay: the ticket still owes a claim")]
    ParlayTicketOpen,
    // --- evidence pots (src/evidence; appended after the parlay block, never reordered) ---
    #[msg("Evidence: a forecast is n values in basis points summing to 10,000, the rest zero")]
    EvidenceBadForecast,
    #[msg("Evidence: a pot needs a stake, a subsidy and a judge")]
    EvidenceBadParams,
    #[msg("Evidence: the cutoff must be after now and no later than the market's close time, on an open market")]
    EvidenceBadCutoff,
    #[msg("Evidence: not this market's evidence pot (accounts: [pot, market])")]
    EvidenceBadPot,
    #[msg("Evidence: not the item of this pot (or not the item at this index)")]
    EvidenceBadItem,
    #[msg("Evidence: the item already exists")]
    EvidenceItemExists,
    #[msg("Evidence: only the pot's judge may post forecasts")]
    EvidenceNotJudge,
    #[msg("Evidence: an item waits for its judgement")]
    EvidenceItemPending,
    #[msg("Evidence: items are judged once, strictly in commit order")]
    EvidenceOutOfOrder,
    #[msg("Evidence: a verdict is 1-4, and any verdict but NEW keeps p_after == p_refresh")]
    EvidenceBadVerdict,
    #[msg("Evidence: judging ended at the market's close time")]
    EvidenceJudgingOver,
    #[msg("Evidence: commits ended at the pot's cutoff")]
    EvidenceCutoffPassed,
    #[msg("Evidence: the amount must be the pot's stake (a claim spends the whole rest of the note: the stake less any advance)")]
    EvidenceWrongStake,
    #[msg("Evidence: the content hash must not be zero")]
    EvidenceBadContentHash,
    #[msg("Evidence: the item was already claimed")]
    EvidenceAlreadyClaimed,
    #[msg("Evidence: the pot is already closed")]
    EvidencePotClosed,
    #[msg("Evidence: an advance needs a NEW verdict and a market that is not final yet, and pays more than zero")]
    EvidenceNoAdvance,
    #[msg("Evidence: this item already took its advance")]
    EvidenceAdvanceTaken,
    #[msg("Evidence: an advance spends exactly the advance's amount of the note (evidence::math::advance)")]
    EvidenceWrongAdvance,
    // --- parlay risk (economics stage; appended, never reordered) ---
    #[msg("Parlay: a leg's odds after the house margin must be above 1x")]
    ParlayLegOddsTooLow,
    #[msg("Parlay: the open tickets on a leg market would pay more than its aggregate cap of depth")]
    ParlayLegExposure,
    // --- evidence sweep (economics stage; appended, never reordered) ---
    #[msg("Evidence: the pot was swept to Treasury; its unclaimed items can no longer claim")]
    EvidencePotSwept,
    #[msg("Evidence: only a closed pot is swept")]
    EvidencePotOpen,
    #[msg("Evidence: a sweep waits until every item has claimed or EVIDENCE_SWEEP_DELAY has passed since the market became final")]
    EvidenceSweepTooEarly,
    // --- launches (src/launch; appended after the evidence sweep, never reordered) ---
    #[msg("Launch: not the launch PDA of its market id")]
    LaunchMismatch,
    #[msg("Launch: the launch already exists")]
    LaunchExists,
    #[msg("Launch: the funding deadline must be 1 hour to 14 days from now")]
    LaunchBadFunding,
    #[msg("Launch: the threshold must be at least 100 USDC and 20 times the creation fee")]
    LaunchBadThreshold,
    #[msg("Launch: the launch is not funding (graduated or cancelled)")]
    LaunchNotFunding,
    #[msg("Launch: the funding deadline has passed")]
    LaunchExpired,
    #[msg("Launch: a pledge is at least 1 USDC")]
    LaunchMinPledge,
    #[msg("Launch: the pledges have not reached the threshold")]
    LaunchBelowThreshold,
    #[msg("Launch: each side needs at least 5 % of the pledges")]
    LaunchSideTooSmall,
    #[msg("Launch: graduated; a pledge exits through its market once that is final")]
    LaunchAlreadyGraduated,
    #[msg("Launch: the withdrawal exceeds the side's pledges")]
    LaunchOverWithdraw,
    #[msg("Launch: an exit waits for the winner-claim priority window")]
    LaunchExitTooEarly,
}
