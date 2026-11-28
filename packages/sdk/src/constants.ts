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
export const MAX_PROOF_LEN = 24;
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
export const LAMPORTS_PER_SOL = 1_000_000_000n;
/** Largest serialized transaction a Solana node accepts. */
export const MAX_TRANSACTION_BYTES = 1232;

/** Defaults the launch builder uses when the caller does not choose buyback limits. */
export const DEFAULT_BUYBACK_MAX_SPEND_LAMPORTS = 250_000_000n;
export const DEFAULT_BUYBACK_MIN_INTERVAL_SECS = 60;
export const DEFAULT_BUYBACK_MAX_SLIPPAGE_BPS = 300;

/** Token owners that are never paid holder rewards. */
export const BURN_ADDRESSES: readonly string[] = [
  "1nc1nerator11111111111111111111111111111111",
  "11111111111111111111111111111111", // the all-zero key (also the System Program id)
];
