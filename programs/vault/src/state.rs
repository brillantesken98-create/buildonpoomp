use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::VaultError;

/// Singleton platform configuration. PDA: ["platform"].
#[account]
#[derive(InitSpace)]
pub struct Platform {
    pub admin: Pubkey,
    /// Receives the platform fee bucket of every vault (pay_platform).
    pub treasury: Pubkey,
    /// The only key allowed to post merkle roots (fee rewards and dev-token
    /// releases) and to run sampling periods. TRUSTED: the program cannot
    /// check that a root matches real token holdings.
    pub rewards_authority: Pubkey,
    /// Fee for vaults created from now on. Existing vaults keep their snapshot.
    pub platform_fee_bps: u16,
    /// Shortest claim window a rewards epoch may have.
    pub min_claim_window_secs: i64,
    pub bump: u8,
    /// Set by update_platform; becomes admin only when it signs accept_admin.
    pub pending_admin: Pubkey,
    /// Independent veto key. Only the guardian itself can replace it.
    pub guardian: Pubkey,
    pub pending_rewards_authority: Pubkey,
    pub rewards_authority_effective_at: i64,
    /// Bit 0 SOL (always on), bit 1 USDC, bit 2 quote-control SPL mint,
    /// bit 3 pump.fun coin. Checked in init_vault only.
    pub allowed_quote_kinds: u8,
    pub _reserved: [u8; 63],
}

/// One fee split. Sums to 10_000 of what is left after the platform fee.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, InitSpace, PartialEq, Eq)]
pub struct Split {
    pub buyback_bps: u16,
    pub holders_bps: u16,
    pub creator_bps: u16,
    pub reserve_bps: u16,
}

impl Split {
    pub fn sum(&self) -> u64 {
        self.buyback_bps as u64 + self.holders_bps as u64 + self.creator_bps as u64 + self.reserve_bps as u64
    }
}

/// One team wallet and its share of the creator share. Shares sum to 10_000.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, InitSpace, PartialEq, Eq)]
pub struct TeamMember {
    pub wallet: Pubkey,
    pub bps: u16,
}

/// Per-coin rules and accounting. PDA: ["vault", mint].
///
/// Every amount is in quote units (lamports for a SOL coin). SOL sits on the
/// inbox PDA ["inbox", mint]; a token quote sits in the inbox's associated
/// token account for `quote_mint`.
#[account]
#[derive(InitSpace)]
pub struct Vault {
    // ---- identity ----
    pub mint: Pubkey,
    /// The launcher. May change rules until `locked`, runs the dev buy.
    pub authority: Pubkey,
    /// Receives vested dev tokens only (fees go to `team`).
    pub creator_wallet: Pubkey,
    pub bump: u8,
    pub inbox_bump: u8,
    pub created_at: i64,
    /// True once the program has checked the coin pump.fun created.
    pub active: bool,
    /// Once true the rules can never change again.
    pub locked: bool,

    // ---- quote (immutable) ----
    pub quote_mint: Pubkey,
    pub quote_token_program: Pubkey,
    pub quote_kind: u8,
    pub quote_decimals: u8,
    /// Curve's initial_virtual_quote_reserves, read at binding.
    pub seed: u64,
    /// Milestone reading at which the curve completes, computed at binding.
    pub grad_cap: u64,
    /// Curve's own creator rate at binding (0 = schedule). A record only.
    pub pump_creator_fee_bps_at_launch: u16,
    /// Kinds 2 and 3: what is left of the launcher's rent prepayment.
    pub rent_prepaid_lamports: u64,

    // ---- rules ----
    pub platform_fee_bps: u16,
    /// [0] while on the bonding curve, [1] after the graduation latch.
    pub splits: [Split; 2],
    pub team: [TeamMember; 8],
    pub team_len: u8,
    pub buyback_max_spend: u64,
    pub buyback_min_interval_secs: i64,
    pub buyback_max_slippage_bps: u16,
    pub loyalty_mode: u8,
    pub loyalty_boost_bps: u16,
    pub loyalty_lookback_secs: i64,
    pub min_eligible_balance: u64,
    pub reserve_deadline_ts: i64,

    // ---- graduation / binding ----
    pub graduated: bool,
    pub graduated_at: i64,
    pub graduated_slot: u64,
    pub completion_noted_at: i64,
    /// 0 = attached. Latch: pump.fun redirected the coin's creator fees.
    pub detached_at: i64,

    // ---- buckets ----
    pub buyback_amount: u64,
    pub rewards_amount: u64,
    pub rewards_reserved_amount: u64,
    pub platform_amount: u64,
    pub dev_buy_pending_amount: u64,
    pub reserve_amount: u64,
    pub reserve_cum_bps: u16,
    pub team_owed: [u64; 8],

    // ---- counters ----
    pub total_collected: u64,
    pub total_buyback_spent: u64,
    /// Burns the vault made (buybacks and expired dev epochs).
    pub total_tokens_burned: u64,
    pub total_rewards_claimed: u64,
    pub total_team_paid: u64,
    pub total_platform_paid: u64,
    pub total_reserve_booked: u64,
    pub total_reserve_released: u64,
    pub last_buyback_ts: i64,
    pub next_epoch: u64,
    pub last_epoch_posted_at: i64,

    // ---- dev lock ----
    pub dev_cliff_secs: i64,
    pub dev_vesting_secs: i64,
    pub dev_buy_done: bool,
    pub dev_lock_start_ts: i64,
    pub dev_locked_tokens: u64,
    /// What went to the creator.
    pub dev_released_tokens: u64,
    pub dev_has_shares: bool,
    pub dev_holder_alloc_tokens: u64,
    pub dev_dist_pending_tokens: u64,
    pub dev_dist_reserved_tokens: u64,
    pub dev_dist_claimed_tokens: u64,
    pub dev_dist_burned_tokens: u64,
    pub next_dev_epoch: u64,
    pub last_dev_epoch_posted_at: i64,

    // ---- sampling ----
    pub sample_commitment: [u8; 32],
    pub sample_period_index: u64,
    pub sample_period_start_slot: u64,
    pub sample_period_slots: u64,
    pub sample_periods_revealed: u64,
    pub last_revealed_end_slot: u64,

    // ---- milestone table summary (immutable, copied at init so binding
    //      does not need the milestones account) ----
    pub has_milestones: bool,
    pub ms_first_threshold: u64,
    /// Lowest threshold among milestones with a dev share (0 = none).
    pub ms_min_dev_threshold: u64,

    // ---- version 3. Carved out of the 64 reserved bytes of version 2, in
    //      this order and no other. Every one of them is 0 on a vault made by
    //      version 2 code, and 0 means "feature off", so the account size,
    //      every older offset and every older code path are unchanged.
    //      Body offsets are pinned by a Rust unit test. ----
    /// 958. F1. 0 = no stall fallback. Else MIN..=MAX_REWARDS_STALL_SECS.
    pub rewards_stall_secs: u32,
    /// 962. F1. When the holder bucket became due. 0 = not due.
    pub rewards_due_since: i64,
    /// 970. F3. 0 = no rule. Else 1..=MAX_SNIPER_WINDOW_SLOTS. Immutable.
    /// Recorded for everyone to read; no on-chain code acts on it.
    pub sniper_window_slots: u8,
    /// 971. F6. 0 = clock at the dev buy. 1 = at the graduation latch. Immutable.
    pub dev_vest_start: u8,
    /// 972. F5. 0 = off. Else MIN..=MAX_TRIAL_SECS. Immutable.
    pub trial_secs: u32,
    /// 976. F5. 0 off or not started, 1 running, 2 collected, 3 walked away,
    /// 4 lapsed.
    pub trial_state: u8,
    /// 977. F5. Set at binding, not at init: a vault made early cannot shorten
    /// its own hold.
    pub trial_end_ts: i64,
    /// 985. F5. A bucket, in quote units. Part of accounted().
    pub trial_escrow_amount: u64,
    /// 993. F7. Bit i: slot i's claim link expired, so its share books to the
    /// buyback bucket from then on.
    pub held_expired: u8,
    /// 994. F1. Notice anchor: the last time the stall period changed or a dev
    /// round was cancelled. A returned tranche cannot be burned at once.
    pub stall_anchor_ts: i64,
    /// 1002. Held back: F4 18 bytes, F8 1, 1 spare. Append in that order.
    pub _reserved: [u8; 20],
}

impl Vault {
    pub fn is_sol(&self) -> bool {
        self.quote_kind == QUOTE_SOL
    }

    pub fn is_custom_pair(&self) -> bool {
        self.quote_kind == QUOTE_CONTROL || self.quote_kind == QUOTE_PUMP_COIN
    }

    pub fn phase(&self) -> usize {
        if self.graduated {
            1
        } else {
            0
        }
    }

    pub fn team_owed_sum(&self) -> Result<u64> {
        let mut s: u64 = 0;
        for v in self.team_owed.iter() {
            s = s.checked_add(*v).ok_or(VaultError::MathOverflow)?;
        }
        Ok(s)
    }

    /// Quote units that already belong to a bucket.
    pub fn accounted(&self) -> Result<u64> {
        self.buyback_amount
            .checked_add(self.rewards_amount)
            .and_then(|v| v.checked_add(self.rewards_reserved_amount))
            .and_then(|v| v.checked_add(self.platform_amount))
            .and_then(|v| v.checked_add(self.dev_buy_pending_amount))
            .and_then(|v| v.checked_add(self.reserve_amount))
            .and_then(|v| v.checked_add(self.trial_escrow_amount))
            .and_then(|v| v.checked_add(self.team_owed_sum().ok()?))
            .ok_or_else(|| error!(VaultError::MathOverflow))
    }

    // ---- F5: the creator holds its share first ----

    /// The hold is over and the share will never come back to the team.
    pub fn trial_forfeited(&self) -> bool {
        self.trial_state == TRIAL_WALKED || self.trial_state == TRIAL_LAPSED
    }

    /// Last moment the creator can still collect the held share.
    pub fn trial_commit_by(&self) -> i64 {
        self.trial_end_ts.saturating_add(TRIAL_COMMIT_WINDOW_SECS)
    }

    // ---- F6: when the dev lock's clock starts ----

    /// When the creator portion's clock starts. None = not started yet.
    /// Mode 0 (and every version 2 vault) is the dev buy, as before.
    pub fn dev_clock_start(&self) -> Option<i64> {
        if !self.dev_buy_done {
            return None;
        }
        if self.dev_vest_start == DEV_VEST_FROM_GRADUATION {
            if self.graduated {
                Some(self.graduated_at.max(self.dev_lock_start_ts))
            } else {
                None
            }
        } else {
            Some(self.dev_lock_start_ts)
        }
    }

    /// The part of the dev lock that vests to the creator.
    pub fn dev_creator_portion(&self) -> Result<u64> {
        self.dev_locked_tokens
            .checked_sub(self.dev_holder_alloc_tokens)
            .ok_or_else(|| error!(VaultError::MathOverflow))
    }

    /// Creator-portion dev tokens vested at `now`: nothing before the cliff
    /// ends, then linear over `dev_vesting_secs` (everything at once if 0).
    /// The clock starts at `dev_clock_start()`, which in mode 1 is the
    /// graduation latch; nothing vests while that has not happened.
    pub fn dev_vested(&self, now: i64) -> Result<u64> {
        let portion = self.dev_creator_portion()?;
        let Some(start) = self.dev_clock_start() else {
            return Ok(0);
        };
        if portion == 0 {
            return Ok(0);
        }
        let cliff_end = start
            .checked_add(self.dev_cliff_secs)
            .ok_or(VaultError::MathOverflow)?;
        if now < cliff_end {
            return Ok(0);
        }
        let elapsed = now.checked_sub(cliff_end).ok_or(VaultError::MathOverflow)?;
        if self.dev_vesting_secs == 0 || elapsed >= self.dev_vesting_secs {
            return Ok(portion);
        }
        let v = (portion as u128)
            .checked_mul(elapsed as u128)
            .ok_or(VaultError::MathOverflow)?
            / (self.dev_vesting_secs as u128);
        u64::try_from(v).map_err(|_| error!(VaultError::MathOverflow))
    }

    /// What the dev lock account must hold at least.
    pub fn dev_lock_owed(&self) -> Result<u64> {
        let creator = self
            .dev_creator_portion()?
            .checked_sub(self.dev_released_tokens)
            .ok_or(VaultError::MathOverflow)?;
        let holders = self
            .dev_holder_alloc_tokens
            .checked_sub(self.dev_dist_claimed_tokens)
            .and_then(|v| v.checked_sub(self.dev_dist_burned_tokens))
            .ok_or(VaultError::MathOverflow)?;
        creator.checked_add(holders).ok_or_else(|| error!(VaultError::MathOverflow))
    }
}

/// F7: a team share waiting for a claim link. PDA: ["held", mint, [slot u8]].
///
/// The account's own address is what sits in `Vault.team[slot].wallet` until
/// the claim key points the slot at a real wallet, so no money ever leaves the
/// vault for a second escrow. Registered before the vault exists (the mint
/// keypair is the only proof of "this is the launcher" at that point), which
/// is also why it can never be made for a coin that already trades.
#[account]
#[derive(InitSpace)]
pub struct HeldShare {
    /// ["vault", mint]. Stored for the checks and for indexing.
    pub vault: Pubkey,
    pub mint: Pubkey,
    /// Paid the rent; the only key that can close an unused share.
    pub payer: Pubkey,
    /// The random one-off key inside the claim link. Never derived from a
    /// wallet signature, so one leaked signature cannot open another slot.
    pub claim_key: Pubkey,
    /// Default until claimed.
    pub wallet: Pubkey,
    pub slot: u8,
    pub bump: u8,
    /// 1 = claim link (HELD_KIND_LINK).
    pub kind: u8,
    /// 0 open, 2 claimed, 3 expired.
    pub status: u8,
    pub deadline_ts: i64,
    pub created_at: i64,
    pub claimed_at: i64,
    pub _reserved: [u8; 64],
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, InitSpace)]
pub struct Milestone {
    /// Market cap in quote units (price x fixed 1e15 supply).
    pub threshold: u64,
    /// F4: share of ALL reserve fees, cumulative.
    pub reserve_release_bps: u16,
    /// F5: share of dev_locked_tokens, at most 2_500.
    pub dev_release_bps: u16,
    /// 0 = not fired.
    pub fired_at: i64,
    pub fired_slot: u64,
    pub window_start_slot_at_fire: u64,
    pub good_at_fire: u16,
    pub bad_at_fire: u16,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, InitSpace)]
pub struct Observation {
    pub slot: u64,
    pub ts: i64,
    pub market_cap: u64,
    pub depth: u64,
    pub on_pool: bool,
}

/// Milestone table (immutable) and trigger state. PDA: ["milestones", mint].
#[account]
#[derive(InitSpace)]
pub struct Milestones {
    pub vault: Pubkey,
    pub bump: u8,
    pub count: u8,
    /// Index of the first milestone not fired.
    pub next: u8,
    pub confirm_secs: i64,
    /// N = confirm_secs / INTERVAL_SECS.
    pub intervals: u16,
    pub window_open: bool,
    /// Window confirmed, waiting for fire_milestone.
    pub ready: bool,
    pub window_start_ts: i64,
    pub window_start_slot: u64,
    pub good: u16,
    pub bad: u16,
    pub cur_idx: u16,
    pub cur_bad: bool,
    /// 0 = no reading at or above the threshold yet in this interval.
    pub cur_first_ok_slot: u64,
    pub cur_last_ok_slot: u64,
    pub cur_min: u64,
    pub last_reading_ts: i64,
    pub last_disarm_ts: i64,
    pub items: [Milestone; 8],
    /// Last 16 readings, for interfaces and audits; not used by the rules.
    pub ring: [Observation; 16],
    pub ring_head: u8,
    /// F5: dev tokens each fired milestone released that no epoch has taken
    /// yet. A dev epoch names one milestone and can take at most this much.
    /// Sums to Vault.dev_dist_pending_tokens.
    pub dev_pending: [u64; 8],
}

/// One merkle distribution. Fee rewards: PDA ["epoch", vault, id u64 LE],
/// asset 0 (quote). Dev tokens: PDA ["dev_epoch", vault, id u64 LE], asset 1
/// (the coin). The two never share an address, so a leaf of one can never be
/// claimed in the other.
#[account]
pub struct RewardEpoch {
    pub vault: Pubkey,
    pub epoch_id: u64,
    pub merkle_root: [u8; 32],
    pub total_amount: u64,
    pub claimed_amount: u64,
    pub num_leaves: u32,
    pub claimed_count: u32,
    pub posted_at: i64,
    /// Claims are rejected before this time (challenge delay after posting).
    pub claim_start: i64,
    pub expires_at: i64,
    pub min_leaf_amount: u64,
    /// Paid the account's rent; gets it back when the epoch is closed.
    pub payer: Pubkey,
    pub bump: u8,
    /// 0 quote (fee rewards), 1 coin (dev tokens).
    pub asset: u8,
    /// keccak of the published epoch file.
    pub commitment: [u8; 32],
    /// The vault's loyalty_mode when posted.
    pub weighting: u8,
    /// Dev epochs: the fired milestone this epoch pays.
    pub milestone_index: u8,
    /// One bit per leaf index.
    pub claimed_bitmap: Vec<u8>,
}

pub const ASSET_QUOTE: u8 = 0;
pub const ASSET_COIN: u8 = 1;

impl RewardEpoch {
    pub const FIXED: usize = 32 + 8 + 32 + 8 + 8 + 4 + 4 + 8 + 8 + 8 + 8 + 32 + 1 + 1 + 32 + 1 + 1;

    pub fn space(num_leaves: u32) -> usize {
        8 + Self::FIXED + 4 + (num_leaves as usize).div_ceil(8)
    }

    pub fn is_claimed(&self, index: u32) -> bool {
        let byte = (index / 8) as usize;
        self.claimed_bitmap
            .get(byte)
            .map(|b| b & (1u8 << (index % 8)) != 0)
            .unwrap_or(true)
    }

    pub fn set_claimed(&mut self, index: u32) {
        let byte = (index / 8) as usize;
        if let Some(b) = self.claimed_bitmap.get_mut(byte) {
            *b |= 1u8 << (index % 8);
        }
    }
}

/// A Vault whose every byte is zero, which is what a version 2 vault's
/// `_reserved` looks like and what `init_vault` writes. Version 3 reads such a
/// vault exactly as version 2 code did, because 0 means off for each of its
/// fields. Tests only.
#[cfg(test)]
pub fn blank_vault() -> Vault {
    let mut data = vec![0u8; 8 + Vault::INIT_SPACE];
    data[..8].copy_from_slice(Vault::DISCRIMINATOR);
    Vault::try_deserialize(&mut &data[..]).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(v: &Vault) -> Vec<u8> {
        let mut out = Vec::new();
        v.serialize(&mut out).unwrap();
        out
    }

    /// The account size may not change: every version 2 vault must stay a
    /// valid version 3 vault, and Anchor refuses to read a longer struct out
    /// of a shorter account.
    #[test]
    fn vault_size_is_unchanged() {
        assert_eq!(Vault::INIT_SPACE, 1022);
        assert_eq!(8 + Vault::INIT_SPACE, 1030);
        assert_eq!(body(&blank_vault()).len(), 1022);
    }

    /// Each version 3 field sits at the body offset the plan pins it to, and
    /// the 20 bytes held back for later features are the last 20.
    #[test]
    fn version_3_field_offsets() {
        let mut v = blank_vault();
        v.rewards_stall_secs = 0x1111_1111;
        v.rewards_due_since = 0x2222_2222_2222_2222;
        v.sniper_window_slots = 0x33;
        v.dev_vest_start = 0x44;
        v.trial_secs = 0x5555_5555;
        v.trial_state = 0x66;
        v.trial_end_ts = 0x7777_7777_7777_7777;
        v.trial_escrow_amount = 0x8888_8888_8888_8888;
        v.held_expired = 0x99;
        v.stall_anchor_ts = 0x0aaa_aaaa_aaaa_aaaa;
        let b = body(&v);
        assert_eq!(&b[958..962], &0x1111_1111u32.to_le_bytes());
        assert_eq!(&b[962..970], &0x2222_2222_2222_2222i64.to_le_bytes());
        assert_eq!(b[970], 0x33);
        assert_eq!(b[971], 0x44);
        assert_eq!(&b[972..976], &0x5555_5555u32.to_le_bytes());
        assert_eq!(b[976], 0x66);
        assert_eq!(&b[977..985], &0x7777_7777_7777_7777i64.to_le_bytes());
        assert_eq!(&b[985..993], &0x8888_8888_8888_8888u64.to_le_bytes());
        assert_eq!(b[993], 0x99);
        assert_eq!(&b[994..1002], &0x0aaa_aaaa_aaaa_aaaai64.to_le_bytes());
        // 44 bytes carved out of the 64 version 2 reserved, 20 left.
        assert_eq!(1002 - 958, 44);
        assert_eq!(&b[1002..1022], &[0u8; 20]);
        // Nothing before 958 moved: a zeroed body has the mint at 0.
        assert_eq!(&b[0..32], Pubkey::default().as_ref());
    }

    /// 252 bytes of data, 260 with the discriminator.
    #[test]
    fn held_share_size() {
        assert_eq!(HeldShare::INIT_SPACE, 252);
        assert_eq!(8 + HeldShare::INIT_SPACE, 260);
    }

    /// The hold's escrow is a bucket, so the solvency check has to count it.
    #[test]
    fn accounted_counts_the_trial_escrow() {
        let mut v = blank_vault();
        v.buyback_amount = 10;
        v.rewards_amount = 20;
        v.team_owed[0] = 5;
        let without = v.accounted().unwrap();
        assert_eq!(without, 35);
        v.trial_escrow_amount = 7;
        assert_eq!(v.accounted().unwrap(), 42);
    }

    #[test]
    fn trial_helpers() {
        let mut v = blank_vault();
        // off
        assert!(!v.trial_forfeited());
        v.trial_state = TRIAL_RUNNING;
        assert!(!v.trial_forfeited());
        v.trial_state = TRIAL_COLLECTED;
        assert!(!v.trial_forfeited());
        v.trial_state = TRIAL_WALKED;
        assert!(v.trial_forfeited());
        v.trial_state = TRIAL_LAPSED;
        assert!(v.trial_forfeited());
        v.trial_end_ts = 1_000;
        assert_eq!(v.trial_commit_by(), 1_000 + TRIAL_COMMIT_WINDOW_SECS);
        // no overflow panic at the end of time
        v.trial_end_ts = i64::MAX;
        assert_eq!(v.trial_commit_by(), i64::MAX);
    }

    /// F6: mode 0 is version 2's clock; mode 1 does not start until the
    /// graduation latch, and then runs from the latch.
    #[test]
    fn dev_vested_in_both_modes() {
        let mut v = blank_vault();
        v.dev_locked_tokens = 1_000;
        v.dev_holder_alloc_tokens = 0;
        v.dev_cliff_secs = 100;
        v.dev_vesting_secs = 400;
        v.dev_lock_start_ts = 1_000;

        // nothing is locked yet: no clock in either mode
        assert_eq!(v.dev_clock_start(), None);
        assert_eq!(v.dev_vested(9_999_999).unwrap(), 0);

        v.dev_buy_done = true;
        // mode 0: the clock is the dev buy
        assert_eq!(v.dev_clock_start(), Some(1_000));
        assert_eq!(v.dev_vested(1_099).unwrap(), 0); // inside the cliff
        assert_eq!(v.dev_vested(1_100).unwrap(), 0); // cliff just over
        assert_eq!(v.dev_vested(1_200).unwrap(), 250); // a quarter through
        assert_eq!(v.dev_vested(1_500).unwrap(), 1_000); // all of it
        assert_eq!(v.dev_vested(9_999).unwrap(), 1_000);

        // mode 1: nothing at all until the latch, however long we wait
        v.dev_vest_start = DEV_VEST_FROM_GRADUATION;
        assert_eq!(v.dev_clock_start(), None);
        assert_eq!(v.dev_vested(9_999_999).unwrap(), 0);
        v.graduated = true;
        v.graduated_at = 5_000;
        assert_eq!(v.dev_clock_start(), Some(5_000));
        assert_eq!(v.dev_vested(5_099).unwrap(), 0);
        assert_eq!(v.dev_vested(5_200).unwrap(), 250);
        assert_eq!(v.dev_vested(5_500).unwrap(), 1_000);
        // a latch earlier than the dev buy (it cannot happen on chain, since a
        // complete curve refuses a dev buy) never moves the clock backwards
        v.graduated_at = 10;
        assert_eq!(v.dev_clock_start(), Some(1_000));

        // the holder allocation never vests to the creator, in either mode
        v.dev_vest_start = DEV_VEST_FROM_BUY;
        v.dev_holder_alloc_tokens = 400;
        assert_eq!(v.dev_vested(9_999).unwrap(), 600);
    }

    /// Zero cliff and zero vesting still release everything at once in mode 0
    /// (version 2's behaviour); `init_vault` is what keeps mode 1 off that.
    #[test]
    fn dev_vested_with_no_schedule() {
        let mut v = blank_vault();
        v.dev_locked_tokens = 7;
        v.dev_buy_done = true;
        v.dev_lock_start_ts = 50;
        assert_eq!(v.dev_vested(50).unwrap(), 7);
        assert_eq!(v.dev_vested(49).unwrap(), 0);
    }
}
