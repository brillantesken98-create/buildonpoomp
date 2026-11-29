import { PublicKey } from "@solana/web3.js";

// pump.fun's own program ids, as published in its docs. The vault program has
// the same three compiled in, so they are not configurable here either. The
// vault program id and the RPC endpoint are always passed in by the caller.
export const PUMP_PROGRAM_ID = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
export const PUMP_AMM_PROGRAM_ID = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
export const PUMP_FEE_PROGRAM_ID = new PublicKey("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
export const WSOL_MINT = new PublicKey("So11111111111111111111111111111111111111112");
export const BPF_UPGRADEABLE_LOADER_ID = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

// Mirrors of programs/vault/src/constants.rs. test/constants.test.ts fails if
// they drift from the Rust source.
export const BPS_DENOMINATOR = 10_000n;
export const MAX_PLATFORM_FEE_BPS = 1_000;
export const MAX_BUYBACK_IMPACT_BPS = 50n;
export const MAX_AMM_BUYBACK_IMPACT_BPS = 25n;
export const IMPACT_CAP_FEE_DIVISOR = 2n;
export const MIN_BUYBACK_SLIPPAGE_BPS = 50;
export const MAX_BUYBACK_SLIPPAGE_BPS = 1_000;
export const MIN_BUYBACK_INTERVAL_SECS = 10;
export const MAX_BUYBACK_INTERVAL_SECS = 24 * 60 * 60;
export const MIN_BUYBACK_MAX_SPEND_LAMPORTS = 10_000_000n;
export const MIN_BUYBACK_SPEND_LAMPORTS = 1_000_000n;
export const MIN_BUYBACK_FILL_BPS = 9_000n;
export const MAX_DEV_LOCK_SECS = 10 * 365 * 24 * 60 * 60;
export const MAX_REWARD_LEAVES = 64_000;
export const MAX_PROOF_LEN = 16;
export const MAX_CLAIM_WINDOW_SECS = 365 * 24 * 60 * 60;
export const MAX_EPOCH_BUCKET_BPS = 5_000n;
export const RENT_CUSHION_LAMPORTS = 10_000_000n;
/** Production time locks. A test build (cargo feature `short-timelocks`) uses seconds instead. */
export const MIN_CLAIM_WINDOW_SECS = 3 * 24 * 60 * 60;
export const REWARDS_CLAIM_DELAY_SECS = 24 * 60 * 60;
export const REWARDS_AUTHORITY_TIMELOCK_SECS = 48 * 60 * 60;
/** Rent-exempt minimum of an account with no data: the inbox reserve and the smallest reward leaf. */
export const INBOX_RESERVE_LAMPORTS = 890_880n;
/** Market-cap scale pump.fun's fee tiers use for a bonding curve (1e9 tokens * 1e6 decimals). */
export const CURVE_MARKET_CAP_SUPPLY = 1_000_000_000_000_000n;
/**
 * Supply pump.fun keys a non-mayhem curve's fee tier on: a fixed 1e15, never
 * the mint's live supply, so burns cannot move the tier. pump.fun's own quote
 * code substitutes this (`ONE_BILLION_SUPPLY`), the vault program uses it too
 * (`programs/vault/src/pump.rs`), and we never trade mayhem coins.
 */
export const CURVE_FEE_SUPPLY = 1_000_000_000_000_000n;
export const LAMPORTS_PER_SOL = 1_000_000_000n;
/** Largest serialized transaction a Solana node accepts. */
export const MAX_TRANSACTION_BYTES = 1232;

// ---- pump.fun coin text limits ------------------------------------------------
// pump.fun's `create_v2` refuses longer values (its errors NameTooLong 6043,
// SymbolTooLong 6044, UriTooLong 6045). Whether it counts bytes or characters
// is settled by test E3; until then the SDK counts UTF-8 bytes, which is what
// the program's Borsh strings are measured in.
export const PUMP_NAME_MAX_BYTES = 32;
export const PUMP_SYMBOL_MAX_BYTES = 13;
export const PUMP_URI_MAX_BYTES = 200;

// ---- version 2 ---------------------------------------------------------------
/**
 * USDC on mainnet. On any other cluster a USDC launch only works if pump.fun's
 * Global there lists this same mint as a quote (`resolveLaunchQuote` refuses
 * otherwise, and `checkPumpCompat` reports it as the `usdc` capability).
 */
export const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
/** Vault.quote_kind. */
export const QUOTE_SOL = 0;
export const QUOTE_USDC = 1;
export const QUOTE_CONTROL = 2;
export const QUOTE_PUMP_COIN = 3;
/** Lamports a custom-pair launch leaves on the inbox for pump.fun's account rents. */
export const CUSTOM_PAIR_RENT_PREPAY_LAMPORTS = 12_000_000n;
/** Token quotes: the per-call buyback maximum is never below seed / 3000, the minimum spend is seed / 30000. */
export const SEED_MAX_SPEND_DIVISOR = 3_000n;
export const SEED_MIN_SPEND_DIVISOR = 30_000n;
export const MAX_TEAM = 8;
export const MAX_MILESTONES = 8;
export const MAX_DEV_RELEASE_BPS = 2_500;
/** Supply the milestone reading multiplies the price by: 1e9 coins of 6 decimals, whatever was burned. */
export const FIXED_SUPPLY = 1_000_000_000_000_000n;
export const MAX_BAD_DIVISOR = 10;
export const MIN_LOYALTY_LOOKBACK_SECS = 86_400;
export const MAX_LOYALTY_LOOKBACK_SECS = 2_592_000;
/** Coin base units (6 decimals): 10,000 and 1,000,000 coins. */
export const MIN_ELIGIBLE_BALANCE_FLOOR = 10_000_000_000n;
export const MIN_ELIGIBLE_BALANCE_CEIL = 1_000_000_000_000n;
export const DEV_MIN_LEAF_DIVISOR = 10_000n;
export const MAX_DEV_LEAVES = 10_000;
export const MAX_RESERVE_DEADLINE_SECS = 730 * 24 * 60 * 60;
export const MAX_SAMPLE_PERIOD_SLOTS = 432_000;
/** Production values. The test build (cargo feature `short-timelocks`) uses seconds and a few slots. */
export const LATCH_FALLBACK_SECS = 3_600;
export const MILESTONE_INTERVAL_SECS = 300;
export const MILESTONE_PAIR_MIN_SLOTS = 25;
export const MILESTONE_REARM_COOLDOWN_SECS = 900;
export const MIN_CONFIRM_SECS = 3_600;
export const MIN_CONFIRM_SECS_DEV = 21_600;
export const MAX_CONFIRM_SECS = 2_016 * 300;
export const MAX_SAMPLE_AGE_SLOTS = 864_000;
export const MIN_SAMPLE_PERIOD_SLOTS = 9_000;
export const MIN_RESERVE_DEADLINE_SECS = 7 * 24 * 60 * 60;
/** Samples per sampling period (keeper convention, part of every published epoch file). */
export const SAMPLES_PER_PERIOD = 8;
/** Rent-exempt minimum of an SPL Token account, and of a Token-2022 account with no extensions beyond the pump.fun coin's. */
export const TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;

// ---- trading helpers (F8) ---------------------------------------------------------
export const MIN_TRADE_SLIPPAGE_BPS = 10;
export const MAX_TRADE_SLIPPAGE_BPS = 2_500;
/** Above this the trade builders want `acknowledgeHighSlippage: true`. */
export const HIGH_TRADE_SLIPPAGE_BPS = 1_000;
export const DEFAULT_CURVE_SLIPPAGE_BPS = 300;
export const DEFAULT_POOL_SLIPPAGE_BPS = 100;

/** Defaults the launch builder uses when the caller does not choose buyback limits. */
export const DEFAULT_BUYBACK_MAX_SPEND_LAMPORTS = 250_000_000n;
export const DEFAULT_BUYBACK_MIN_INTERVAL_SECS = 60;
export const DEFAULT_BUYBACK_MAX_SLIPPAGE_BPS = 300;

/** Token owners that are never paid holder rewards. */
export const BURN_ADDRESSES: readonly string[] = [
  "1nc1nerator11111111111111111111111111111111",
  "11111111111111111111111111111111", // the all-zero key (also the System Program id)
];

// ---- version 3 ---------------------------------------------------------------
// Mirrors of the version 3 block of programs/vault/src/constants.rs. Every time
// limit below is the PRODUCTION value; a test build of the program (cargo
// feature `short-timelocks`) uses seconds instead, and `test/static.test.ts`
// compares each one against the right side of that `cfg`. The same test ties
// the four limits the site prints (14 days to collect, 30 to 730 days, 7 days,
// 14 to 365 days) to these values, so copy and chain can never drift.

// ---- F1: the rewards stall fallback ----------------------------------------
/** SOL coins: the holder bucket must hold at least this before the stall clock runs at all. */
export const REWARDS_STALL_FLOOR_LAMPORTS = 50_000_000n;
/** Token quotes: the floor is `max(seed / this, 1)`. */
export const REWARDS_STALL_FLOOR_SEED_DIVISOR = 600n;
/** Shortest and longest stall period a creator may set (0 = the rule is off, which is the default). */
export const MIN_REWARDS_STALL_SECS = 14 * 24 * 60 * 60;
export const MAX_REWARDS_STALL_SECS = 365 * 24 * 60 * 60;
/** A reward round restarts the stall clock only when it takes at least `1 / this` of the bucket. */
export const STALL_RESET_DIVISOR = 10n;

// ---- F3: the early-buy window ----------------------------------------------
/** Slots after the coin's creation a launch may bar from rewards; recorded on chain, applied by the operator. */
export const MAX_SNIPER_WINDOW_SLOTS = 150;
/** Slots a launch transaction and the create inside it occupy: the window is counted from the create's slot. */
export const LAUNCH_SLOT_SPAN = 1;
/** The fixed first-slots window the holders figures show on every coin, rule or no rule. */
export const SNIPER_DISPLAY_SLOTS = 10;

// ---- F5: the creator holds its fee share first -----------------------------
export const MIN_TRIAL_SECS = 3 * 24 * 60 * 60;
export const MAX_TRIAL_SECS = 90 * 24 * 60 * 60;
/** After the hold ends the creator has this long to collect it; then it lapses to buy and burn. */
export const TRIAL_COMMIT_WINDOW_SECS = 14 * 24 * 60 * 60;
/** `Vault.trial_state`. */
export const TRIAL_STATE = { off: 0, running: 1, collected: 2, walked: 3, lapsed: 4 } as const;
/** `TrialForfeited.reason`. */
export const FORFEIT_REASON = { walked: 0, lapsed: 1 } as const;

// ---- F6: when the dev lock's clock starts ----------------------------------
/** `Vault.dev_vest_start`: 0 the dev buy (version 2's behaviour), 1 the graduation latch. */
export const DEV_VEST_START = { buy: 0, graduation: 1 } as const;
/** Mode 1 needs a cliff plus vesting of at least this. */
export const MIN_GRAD_VEST_SECS = 7 * 24 * 60 * 60;

// ---- F7: a team share held for a claim link --------------------------------
/** Seed of the HeldShare PDA: ["held", mint, [slot]]. */
export const HELD_SEED = "held";
export const MIN_HELD_DEADLINE_SECS = 30 * 24 * 60 * 60;
export const MAX_HELD_DEADLINE_SECS = 730 * 24 * 60 * 60;
/** `HeldShare.kind`: the only kind there is. */
export const HELD_KIND_LINK = 1;
/** `HeldShare.status`. 1 is deliberately unused. */
export const HELD_STATUS = { open: 0, claimed: 2, expired: 3 } as const;
/** Bytes a HeldShare account takes (252 of data plus the 8-byte discriminator). */
export const HELD_SHARE_SIZE = 260;
