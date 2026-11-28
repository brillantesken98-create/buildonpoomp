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
}
