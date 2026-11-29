use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Platform fee is above the hard-coded maximum")]
    PlatformFeeTooHigh,
    #[msg("Signer is not the platform admin")]
    NotPlatformAdmin,
    #[msg("Signer is not the program upgrade authority")]
    NotUpgradeAuthority,
    #[msg("Signer is not the platform rewards authority")]
    NotRewardsAuthority,
    #[msg("Signer is not the vault authority")]
    NotVaultAuthority,
    #[msg("Split must sum to exactly 10000 bps")]
    InvalidSplit,
    #[msg("Address must not be the default public key")]
    InvalidAddress,
    #[msg("Vault rules are locked forever")]
    RulesLocked,
    #[msg("Buyback parameters are outside the allowed range")]
    InvalidBuybackParams,
    #[msg("Dev lock cliff or duration is outside the allowed range")]
    InvalidDevLockParams,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Inbox holds fewer lamports than the vault has accounted for")]
    InboxUnderfunded,
    #[msg("Nothing to pay out")]
    NothingToPay,
    #[msg("Recipient does not match the wallet stored on chain")]
    WrongRecipient,
    #[msg("Account does not belong to this vault's mint")]
    WrongMint,
    #[msg("Bonding curve account is invalid")]
    InvalidBondingCurve,
    #[msg("PumpSwap pool account is invalid or not the coin's canonical pool")]
    InvalidPool,
    #[msg("Bonding curve is complete: buyback on the curve is no longer possible")]
    CurveComplete,
    #[msg("Only SOL-paired coins are supported")]
    UnsupportedQuoteMint,
    #[msg("Spend must be greater than zero")]
    ZeroSpend,
    #[msg("Spend is above the vault's per-call maximum")]
    SpendAboveMax,
    #[msg("Spend is above the buyback bucket")]
    SpendAboveBucket,
    #[msg("Spend is too large relative to the curve's reserves")]
    SpendAboveImpactCap,
    #[msg("Buyback called before the minimum interval elapsed")]
    BuybackTooSoon,
    #[msg("min_tokens_out is below the on-chain slippage floor")]
    SlippageTooLoose,
    #[msg("Fewer tokens were received than min_tokens_out")]
    SlippageExceeded,
    #[msg("Buy cost more lamports than the bucket holds")]
    BucketExceeded,
    #[msg("Dev buy was already executed or cancelled")]
    DevBuyAlreadyDone,
    #[msg("No dev buy was funded for this vault")]
    NoDevBuyPending,
    #[msg("No dev tokens are releasable yet")]
    NothingVested,
    #[msg("Rewards epoch parameters are invalid")]
    InvalidEpochParams,
    #[msg("Epoch total is above the holder rewards bucket")]
    EpochAboveBucket,
    #[msg("Claim window is shorter than the platform minimum")]
    ClaimWindowTooShort,
    #[msg("Rewards epoch has expired")]
    EpochExpired,
    #[msg("Rewards epoch has not expired yet")]
    EpochNotExpired,
    #[msg("Reward was already claimed")]
    AlreadyClaimed,
    #[msg("Merkle proof is invalid")]
    InvalidProof,
    #[msg("Leaf index is out of range")]
    InvalidLeafIndex,
    #[msg("Claims would exceed the epoch total")]
    EpochOverdrawn,
    #[msg("Platform fee in force is above the maximum the launcher accepted")]
    PlatformFeeAboveExpected,
    #[msg("Vault is not active: the coin has not been verified on pump.fun yet")]
    VaultNotActive,
    #[msg("The coin's pump.fun creator is not this vault's inbox")]
    CreatorNotInbox,
    #[msg("Coin type is not supported (mayhem, cashback, holder-reward or not Token-2022)")]
    UnsupportedCoinType,
    #[msg("Vault is already active")]
    VaultAlreadyActive,
    #[msg("The coin passes the binding check: activate the vault instead of closing it")]
    VaultBindable,
    #[msg("Buyback bucket is below the minimum spend")]
    BucketBelowMinimum,
    #[msg("Spend is below the minimum share of what the limits allow")]
    SpendBelowMinimum,
    #[msg("The venue allows less than the minimum spend right now")]
    BuybackUnavailable,
    #[msg("Spend would complete the bonding curve")]
    SpendWouldCompleteCurve,
    #[msg("pump.fun charged more rent than the cushion covers")]
    RentAboveCushion,
    #[msg("pump.fun fee program returned no usable fee data")]
    InvalidFeeData,
    #[msg("Slippage tolerance can only be raised")]
    SlippageNotRaised,
    #[msg("Signer is not the pending admin")]
    NotPendingAdmin,
    #[msg("Signer is not the platform guardian")]
    NotGuardian,
    #[msg("No rewards authority change is pending")]
    NoPendingRewardsAuthority,
    #[msg("Rewards authority time lock has not elapsed")]
    TimelockNotElapsed,
    #[msg("Epoch total is above the per-epoch share of the holder bucket")]
    EpochAboveCap,
    #[msg("Previous rewards epoch of this vault was posted too recently")]
    EpochTooSoon,
    #[msg("Claims for this epoch have not opened yet")]
    ClaimNotOpen,
    #[msg("Leaf is below the epoch's minimum payable amount")]
    LeafBelowMinimum,
    #[msg("This quote kind is switched off for new vaults")]
    QuoteKindDisabled,
    #[msg("The coin's quote differs from the one declared at init")]
    QuoteMintMismatch,
    #[msg("Only for SOL-quoted vaults")]
    QuoteNotSol,
    #[msg("Milestones and a reserve share are not available on a custom pair")]
    MilestonesNotAllowedForQuote,
    #[msg("The curve's seed is outside the range the launcher signed")]
    SeedOutOfRange,
    #[msg("The curve is complete: send collect (or latch_graduation) first")]
    GraduationNotLatched,
    #[msg("The vault has not latched graduation")]
    NotGraduated,
    #[msg("Completion was not noted or the curve is not complete")]
    CompletionNotNoted,
    #[msg("The fallback latch must wait after note_completion")]
    LatchTooEarly,
    #[msg("Invalid team list")]
    InvalidTeam,
    #[msg("A team slot with money owed cannot change wallet")]
    TeamSlotOwed,
    #[msg("The recipient's token account does not exist")]
    RecipientAccountMissing,
    #[msg("Invalid milestone table")]
    InvalidMilestones,
    #[msg("First milestone is below twice the seed")]
    MilestoneBelowFloor,
    #[msg("A dev-token milestone is below 1.5x the graduation market cap")]
    DevMilestoneBelowGraduation,
    #[msg("No market to read (curve complete, pool missing)")]
    MarketUnavailable,
    #[msg("observe_market must be top level and alone in its transaction")]
    ObserveNotAlone,
    #[msg("No confirmed milestone window")]
    MilestoneNotReady,
    #[msg("The reserve can be released only after the deadline or on a detached vault")]
    ReserveNotReleasable,
    #[msg("Invalid reserve deadline")]
    InvalidReserveDeadline,
    #[msg("A sampling period is already open")]
    SampleCommitmentOpen,
    #[msg("No sampling period is open")]
    NoSampleCommitment,
    #[msg("The sampling period is not over")]
    SamplePeriodNotOver,
    #[msg("The seed does not match the commitment")]
    InvalidSampleSeed,
    #[msg("The rewards authority must wait before abandoning")]
    AbandonTooEarly,
    #[msg("Invalid minimum eligible balance")]
    InvalidMinEligibleBalance,
    #[msg("A vault with dev-token milestones binds only through dev_buy")]
    DevBuyRequired,
    #[msg("The dev buy must be the first trade on the curve")]
    DevBuyNotFirst,
    #[msg("The dev buy bought more than max_tokens_out")]
    DevBuyAboveMax,
    #[msg("More than the fired milestones released")]
    DevEpochAbovePending,
    #[msg("Leaf below the epoch's minimum")]
    DevLeafBelowMinimum,
    #[msg("The dev lock account holds less than it owes")]
    DevLockUnderfunded,
    #[msg("Invalid loyalty settings")]
    InvalidLoyaltyParams,
    #[msg("Not the vault's quote account")]
    WrongQuoteAccount,
    #[msg("The epoch is for a different asset")]
    WrongEpochAsset,
    #[msg("The vault already latched graduation")]
    AlreadyGraduated,
    #[msg("Nothing to sweep")]
    NothingToSweep,
    #[msg("pump.fun already created this coin: a vault is made before the coin, never after")]
    CoinAlreadyCreated,
    #[msg("The quote coin's bonding curve account is required for this vault")]
    QuoteCurveRequired,
    #[msg("A loyalty-weighted epoch needs at least one revealed sampling period")]
    SamplesNotRevealed,
    #[msg("The epoch names a milestone that released no dev tokens, or more than its tranche")]
    DevEpochAboveTranche,
    // ---- appended in version 3 (P0): every code above keeps its number ----
    #[msg("the dev buy would complete the bonding curve")]
    DevBuyCompletesCurve,
    #[msg("Creator fees are still parked on the bonding curve: run collect first")]
    CurveFeesNotSwept,
    // ---- appended in version 3 (F1) ----
    #[msg("The rewards stall period is outside the allowed range")]
    InvalidRewardsStall,
    #[msg("This coin has no rewards stall rule")]
    RewardsStallOff,
    #[msg("The holder bucket is not stalled")]
    RewardsNotStalled,
    #[msg("This dev tranche is not stalled")]
    DevNotStalled,
    // ---- F3 ----
    #[msg("The early window is longer than the allowed maximum")]
    SniperWindowTooLong,
    // ---- F5 ----
    #[msg("The hold settings are invalid for this coin")]
    InvalidTrial,
    #[msg("No hold is running on this coin")]
    TrialNotRunning,
    #[msg("The hold is not over yet")]
    TrialNotOver,
    #[msg("The window to collect the held share has passed")]
    TrialLapsed,
    #[msg("The window to collect the held share has not passed yet")]
    TrialNotLapsed,
    // ---- F6 ----
    #[msg("Dev vesting from graduation needs a dev buy and a long enough schedule")]
    InvalidDevVesting,
    // ---- F7 ----
    #[msg("A team wallet may not be one of this coin's own program addresses")]
    InvalidTeamWallet,
    #[msg("The held share for this slot was not registered, is not open or has passed its deadline")]
    InvalidHeldShare,
    #[msg("The claim link deadline is outside the allowed range")]
    InvalidHeldDeadline,
    #[msg("The held share is not open")]
    HeldShareNotOpen,
    #[msg("The claim link deadline has passed")]
    HeldDeadlinePassed,
    #[msg("This team slot is held for a claim link that has not been claimed")]
    HeldShareNotClaimed,
    #[msg("A held team slot cannot be moved or dropped")]
    HeldSlotFixed,
    #[msg("Signer is not this share's claim key")]
    WrongClaimKey,
    #[msg("The claim link deadline has not passed yet")]
    HeldShareNotExpired,
    #[msg("A vault already exists for this coin")]
    VaultAlreadyExists,
}
