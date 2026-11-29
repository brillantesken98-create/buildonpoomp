// F2: the per-coin disclosure panel ("fine print").
//
// This module returns CODES and VALUES, never sentences. The words live in the
// site's tested copy deck, so the JSON stays stable and nothing a visitor reads
// is typed here. Three rules hold everywhere below:
//
//   1. Locked or not locked is taken from `vault.locked` and from nothing else.
//   2. A fact is emitted only in the state where the program enforces it. An
//      unbound vault enforces nothing, so it says "not bound" and little more.
//   3. A sentence that says "permanent" must be true. While the creator's fee
//      share is on hold, or a team share waits for its claim link, the plain
//      `split_locked`, `team_locked` and `payout_recipients_fixed` codes are
//      NOT emitted; the state-aware variants are (growth plan 9.4, review R3).
//
// Browser-safe, read only: nothing here signs or sends.
import { PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import {
  BPF_UPGRADEABLE_LOADER_ID,
  FIXED_SUPPLY,
  MAX_EPOCH_BUCKET_BPS,
  MAX_PLATFORM_FEE_BPS,
  MAX_TEAM,
  QUOTE_CONTROL,
  REWARDS_AUTHORITY_TIMELOCK_SECS,
  REWARDS_CLAIM_DELAY_SECS,
  TRIAL_STATE,
} from "./constants.js";
import { rewardsStallAt, rewardsStallFloor, trialStatus } from "./math.js";
import { programDataPda } from "./pda.js";
import {
  getHeldShares,
  getMilestones,
  getPlatformState,
  getVaultState,
  type HeldShareState,
  type MilestonesState,
  type PlatformState,
  type VaultState,
} from "./state.js";

// ---- types ---------------------------------------------------------------------------

/** What kind of account sits behind an address. Never "multisig": the chain cannot tell us that. */
export type KeyKind = "wallet" | "program_account" | "program" | "missing" | "none";

/**
 * Every address the panel names. `keeper` is the fee wallet our keeper sends
 * with; it is not a role in the program, which is exactly why it is a row: the
 * panel must say whether that wallet is also the rewards key (review R2).
 */
export type KeyRole =
  | "upgrade_authority"
  | "admin"
  | "pending_admin"
  | "guardian"
  | "rewards_authority"
  | "pending_rewards_authority"
  | "treasury"
  | "launcher"
  | "creator_wallet"
  | "team"
  | "keeper";

/** The roles the PROGRAM gives a power to (the platform's own keys). */
export type PlatformRole = "upgrade_authority" | "admin" | "pending_admin" | "guardian" | "rewards_authority";

export interface KeyRow {
  role: KeyRole;
  /** Base58, or null when there is none (an immutable program has no upgrade key). */
  address: string | null;
  kind: KeyKind;
  /** Other roles held by the same address, in the order of `KeyRole`. */
  sameAs: KeyRole[];
  /** Pending rewards authority only: unix seconds from which it can take effect. */
  effectiveAt: number | null;
  teamIndex: number | null;
  teamBps: number | null;
  /** Team rows only: where a claim-link share stands, or null for a plain wallet. */
  held: "open" | "claimed" | "expired" | null;
}

/**
 * The panel's groups. `needs_operator` is the "depends on, and you are
 * trusting it" group: our keys, and everything else that rests on somebody
 * outside the program, which is where held shares sit (never under `enforced`).
 */
export type FactGroup = "enforced" | "creator_can" | "needs_crank" | "needs_operator" | "pumpfun" | "rights";

export type FactCode =
  | "fees_to_vault" | "not_bound" | "detached"
  | "split_locked" | "split_locked_except_hold" | "split_open" | "second_split"
  | "platform_fee_fixed" | "payout_recipients_fixed" | "buyback_limits"
  | "team_locked" | "team_locked_except_held" | "team_open"
  | "dev_lock" | "dev_lock_none" | "dev_buy_pending" | "dev_schedule_fixed" | "dev_holder_share" | "vest_from_graduation"
  | "milestones_fixed" | "reserve_deadline" | "reserve_deadline_open"
  | "stall_on" | "stall_dev_burn" | "stall_open" | "stall_off"
  | "trial_not_started" | "trial_running" | "trial_commit_window" | "trial_committed" | "trial_forfeited"
  | "held_share_open" | "held_share_claimed" | "held_share_expired"
  | "early_rule" | "early_rule_operator"
  | "cranks_open" | "keeper_seen" | "keeper_silent" | "keeper_unknown" | "keeper_signs_rewards" | "keeper_no_role"
  | "reward_lists_trusted" | "reward_limits" | "reward_files_public" | "reward_files_not_published" | "sampling_secret" | "readings_cranked"
  | "upgradeable" | "immutable" | "admin_powers" | "guardian_powers" | "rewards_key_pending"
  | "pump_sets_fee" | "pump_owns_market" | "pump_fee_rate_custom_pair" | "not_pump_holder_rewards"
  | "no_rights" | "rewards_not_promised" | "not_audited" | "preview_network";

/** Every code, so a copy deck can prove it has a sentence for each one. */
export const FACT_CODES: readonly FactCode[] = [
  "fees_to_vault", "not_bound", "detached",
  "split_locked", "split_locked_except_hold", "split_open", "second_split",
  "platform_fee_fixed", "payout_recipients_fixed", "buyback_limits",
  "team_locked", "team_locked_except_held", "team_open",
  "dev_lock", "dev_lock_none", "dev_buy_pending", "dev_schedule_fixed", "dev_holder_share", "vest_from_graduation",
  "milestones_fixed", "reserve_deadline", "reserve_deadline_open",
  "stall_on", "stall_dev_burn", "stall_open", "stall_off",
  "trial_not_started", "trial_running", "trial_commit_window", "trial_committed", "trial_forfeited",
  "held_share_open", "held_share_claimed", "held_share_expired",
  "early_rule", "early_rule_operator",
  "cranks_open", "keeper_seen", "keeper_silent", "keeper_unknown", "keeper_signs_rewards", "keeper_no_role",
  "reward_lists_trusted", "reward_limits", "reward_files_public", "reward_files_not_published", "sampling_secret", "readings_cranked",
  "upgradeable", "immutable", "admin_powers", "guardian_powers", "rewards_key_pending",
  "pump_sets_fee", "pump_owns_market", "pump_fee_rate_custom_pair", "not_pump_holder_rewards",
  "no_rights", "rewards_not_promised", "not_audited", "preview_network",
];
export const KEY_ROLES: readonly KeyRole[] = [
  "upgrade_authority", "admin", "pending_admin", "guardian", "rewards_authority", "pending_rewards_authority",
  "treasury", "launcher", "creator_wallet", "team", "keeper",
];
export const FACT_GROUPS: readonly FactGroup[] = ["enforced", "creator_can", "needs_crank", "needs_operator", "pumpfun", "rights"];

/**
 * Codes that say "this cannot change". None of them may be emitted while the
 * vault is unlocked, while a hold has not ended one way or the other, or while
 * a held share is open.
 */
export const PERMANENT_CODES: readonly FactCode[] = ["split_locked", "team_locked", "payout_recipients_fixed"];
/**
 * Facts that do not come from the chain (the keeper's heartbeat, whether the
 * round files are published). A chain-only read cannot know them, so
 * `diffDisclosure` leaves them out.
 */
export const OFFCHAIN_CODES: readonly FactCode[] = [
  "keeper_seen", "keeper_silent", "keeper_unknown", "keeper_signs_rewards", "keeper_no_role",
  "reward_files_public", "reward_files_not_published",
];

/** Amounts are decimal strings (base units), times are unix seconds, shares are basis points. */
export type FactValue = string | number | boolean | null;
export interface Fact {
  group: FactGroup;
  code: FactCode;
  values: Record<string, FactValue>;
}

export interface Disclosure {
  schema: 1;
  cluster: string;
  programId: string;
  mint: string;
  /** Slot the chain was read at; null when the caller did not know it. */
  slot: number | null;
  /** Unix seconds. */
  readAt: number;
  state: "unbound" | "active" | "detached";
  /** `vault.locked`, as read. The only source for every locked / not locked decision. */
  locked: boolean;
  facts: Fact[];
  keys: KeyRow[];
}

/** The vault fields the panel reads. A whole `VaultState` fits. */
export type DisclosureVault = Pick<
  VaultState,
  | "mint" | "inbox" | "authority" | "creatorWallet" | "locked" | "active" | "detachedAt" | "graduated" | "graduatedAt"
  | "quote" | "quoteDecimals" | "seed" | "pumpCreatorFeeBpsAtLaunch"
  | "platformFeeBps" | "splits" | "team"
  | "buybackMaxSpend" | "buybackMinIntervalSecs" | "buybackMaxSlippageBps"
  | "loyaltyMode" | "reserveDeadlineTs" | "rewardsAmount"
  | "devBuyPendingAmount" | "devBuyDone" | "devCliffSecs" | "devVestingSecs" | "devLockStartTs"
  | "devLockedTokens" | "devReleasedTokens" | "devHasShares" | "devHolderAllocTokens"
  | "hasMilestones"
  | "rewardsStallSecs" | "rewardsDueSince" | "sniperWindowSlots" | "devVestStart"
  | "trialSecs" | "trialState" | "trialEndTs" | "trialEscrowAmount" | "heldExpired"
>;
export type DisclosurePlatform = Pick<
  PlatformState,
  | "admin" | "pendingAdmin" | "guardian" | "treasury" | "rewardsAuthority" | "pendingRewardsAuthority"
  | "rewardsAuthorityEffectiveAt" | "platformFeeBps" | "minClaimWindowSecs" | "allowedQuoteKinds"
>;
export type DisclosureHeldShare = Pick<HeldShareState, "address" | "slot" | "status" | "deadlineTs" | "wallet" | "open" | "claimed" | "expired">;

/** How long our keeper may be quiet before the panel says so. */
export const KEEPER_SILENT_SECS = 15 * 60;

export interface DisclosureInput {
  programId: PublicKey | string;
  vault: DisclosureVault;
  platform: DisclosurePlatform;
  /** Only its size is read. Null when the launch set no milestones. */
  milestones: Pick<MilestonesState, "count"> | null;
  /** Every HeldShare of the coin (`getHeldShares`); empty when it has none. */
  heldShares: readonly DisclosureHeldShare[];
  /** null = the program is immutable, undefined = could not be read. */
  upgradeAuthority: string | null | undefined;
  /** Address (base58) to kind, from `classifyKeys`. An address left out reads as "missing". */
  keyKinds: Readonly<Record<string, KeyKind>>;
  /**
   * Our keeper as the database last saw it: the fee wallet it sends with
   * (`keeper_heartbeat.keeper`) and when a task last finished well. Null = not
   * known, which is what a chain-only read passes.
   */
  keeper: { address: string | null; lastOkAt: number | null } | null;
  /**
   * Is the latest reward round's file published (a row in `epoch_files`)?
   * true only then; false or null (not known) both read as "not published",
   * so the panel never claims a file nobody can fetch (review R10).
   */
  rewardFilesPublished?: boolean | null;
  /** Seconds of keeper silence before `keeper_silent`; default `KEEPER_SILENT_SECS`. */
  keeperSilentSecs?: number;
  /** True only when the owner has supplied an audit. Default false: the panel says none was done. */
  audited?: boolean;
  /** The hold's collect window on the program build being read; default the production 14 days (see `trialStatus`). */
  trialCommitWindowSecs?: number;
  /** The caller's name for the cluster; printed, never interpreted. */
  cluster: string;
  /** True when the money on this cluster is test money. The caller knows; a cluster name proves nothing. */
  preview: boolean;
  slot: number | null;
  /** Unix seconds. */
  now: number;
}

// ---- who may sign what ---------------------------------------------------------------

/**
 * One thing a platform key can do. The site's key text has one sentence per
 * clause; nothing a platform role can sign may be missing from it.
 */
export type RoleClause =
  // upgrade authority
  | "replace_program" | "initialize_platform"
  // admin (`update_platform`, one clause per field it can set)
  | "set_platform_fee" | "set_treasury" | "set_min_claim_window" | "set_allowed_quote_kinds" | "propose_admin" | "propose_rewards_authority"
  // pending admin
  | "accept_admin"
  // guardian
  | "veto_rewards_authority" | "replace_guardian" | "cancel_reward_round" | "cancel_dev_round" | "abandon_samples_any_time"
  // rewards authority
  | "post_reward_round" | "post_dev_round" | "commit_samples" | "reveal_samples" | "roll_samples" | "abandon_samples_late";

export interface RoleInstruction {
  role: PlatformRole;
  clause: RoleClause;
}

/**
 * Every bop_vault instruction that needs the signature of a platform role,
 * mapped to the clause that tells a visitor about it. `test/disclosure.test.ts`
 * walks the IDL and fails when an instruction with such a signer is missing
 * here, so a new power cannot ship without a sentence.
 *
 * Version 3 adds nothing to this table: its nine instructions are signed by
 * the launcher, by a claim key, by whoever pays, or by nobody.
 *
 * Limits that belong in the sentences:
 * - `cancel_rewards_epoch` and `cancel_dev_epoch` work only until the round expires.
 * - `abandon_samples`: the guardian at any time, the rewards key only after one extra period.
 * - `set_guardian` needs the old and the new guardian to sign.
 * - `update_platform`: the fee applies to coins launched from then on and is capped;
 *   a new rewards key waits out a time lock the guardian can veto.
 */
export const ROLE_INSTRUCTIONS: Readonly<Record<string, readonly RoleInstruction[]>> = {
  initialize_platform: [{ role: "upgrade_authority", clause: "initialize_platform" }],
  update_platform: [
    { role: "admin", clause: "set_platform_fee" },
    { role: "admin", clause: "set_treasury" },
    { role: "admin", clause: "set_min_claim_window" },
    { role: "admin", clause: "set_allowed_quote_kinds" },
    { role: "admin", clause: "propose_admin" },
    { role: "admin", clause: "propose_rewards_authority" },
  ],
  accept_admin: [{ role: "pending_admin", clause: "accept_admin" }],
  veto_rewards_authority: [{ role: "guardian", clause: "veto_rewards_authority" }],
  set_guardian: [{ role: "guardian", clause: "replace_guardian" }],
  cancel_rewards_epoch: [{ role: "guardian", clause: "cancel_reward_round" }],
  cancel_dev_epoch: [{ role: "guardian", clause: "cancel_dev_round" }],
  abandon_samples: [
    { role: "guardian", clause: "abandon_samples_any_time" },
    { role: "rewards_authority", clause: "abandon_samples_late" },
  ],
  post_rewards_epoch: [{ role: "rewards_authority", clause: "post_reward_round" }],
  post_dev_epoch: [{ role: "rewards_authority", clause: "post_dev_round" }],
  commit_samples: [{ role: "rewards_authority", clause: "commit_samples" }],
  reveal_samples: [{ role: "rewards_authority", clause: "reveal_samples" }],
  roll_samples: [{ role: "rewards_authority", clause: "roll_samples" }],
};

/**
 * Clauses that are not an instruction of ours. Replacing the program is done
 * through the loader, not through bop_vault, and it is the largest power there is.
 */
const EXTRA_CLAUSES: readonly RoleInstruction[] = [{ role: "upgrade_authority", clause: "replace_program" }];

/** Every clause of one platform role, in table order, the loader's one first. */
export function roleClauses(role: PlatformRole): RoleClause[] {
  const out: RoleClause[] = [];
  for (const c of [...EXTRA_CLAUSES, ...Object.values(ROLE_INSTRUCTIONS).flat()]) if (c.role === role && !out.includes(c.clause)) out.push(c.clause);
  return out;
}
export const PLATFORM_ROLES: readonly PlatformRole[] = ["upgrade_authority", "admin", "pending_admin", "guardian", "rewards_authority"];

/**
 * What the launcher (`vault.authority`) can sign for its own coin. The same
 * test keeps this list equal to the IDL. `update_rules` works only while the
 * vault is unlocked; the rest is bounded by the program as the README says.
 */
export const LAUNCHER_INSTRUCTIONS: readonly string[] = [
  "update_rules", "raise_buyback_slippage", "dev_buy", "cancel_dev_buy", "close_unbound_vault", "commit_trial", "walk_away",
];

// ---- building the panel --------------------------------------------------------------

const DEFAULT_KEY = PublicKey.default.toBase58();
const b58 = (k: PublicKey | string) => (typeof k === "string" ? k : k.toBase58());
const num = (n: bigint) => Number(n);
/** null for the all-zero key, which the program uses for "none". */
const optional = (k: PublicKey) => (b58(k) === DEFAULT_KEY ? null : b58(k));

/** Builds the panel from accounts already read. Pure: no clock, no network. */
export function buildDisclosure(i: DisclosureInput): Disclosure {
  const v = i.vault;
  const p = i.platform;
  const now = BigInt(Math.floor(i.now));
  const facts: Fact[] = [];
  const say = (group: FactGroup, code: FactCode, values: Record<string, FactValue> = {}) => facts.push({ group, code, values });

  const state: Disclosure["state"] = !v.active ? "unbound" : v.detachedAt !== 0n ? "detached" : "active";
  const bound = v.active;
  const locked = v.locked;
  const [curve, pool] = v.splits;
  const splitValues = {
    curveBuybackBps: curve.buybackBps, curveHoldersBps: curve.holdersBps, curveCreatorBps: curve.creatorBps, curveReserveBps: curve.reserveBps,
    poolBuybackBps: pool.buybackBps, poolHoldersBps: pool.holdersBps, poolCreatorBps: pool.creatorBps, poolReserveBps: pool.reserveBps,
  };
  const hasHolderShare = v.splits.some((s) => s.holdersBps > 0);
  const hasReserve = v.splits.some((s) => s.reserveBps > 0) || v.reserveDeadlineTs !== 0n;
  const hasRewards = hasHolderShare || v.devHasShares;

  // ---- F5: where the hold stands ----
  const trial = trialStatus(v, now, i.trialCommitWindowSecs);
  // "Pending" follows the chain's own byte: a hold that has lapsed but was not
  // settled yet still reads as running there, and can still only end one way.
  const holdPending = v.trialSecs > 0 && (v.trialState === TRIAL_STATE.off || v.trialState === TRIAL_STATE.running);
  const holdForfeited = v.trialState === TRIAL_STATE.walked || v.trialState === TRIAL_STATE.lapsed;

  // ---- F7: where each held share stands ----
  const heldBySlot = new Map<number, DisclosureHeldShare>();
  for (const h of i.heldShares) if (h.slot >= 0 && h.slot < MAX_TEAM) heldBySlot.set(h.slot, h);
  const heldOf = (slot: number): KeyRow["held"] => {
    const member = v.team[slot];
    if (!member) return null;
    if ((v.heldExpired & (1 << slot)) !== 0) return "expired";
    const h = heldBySlot.get(slot);
    if (!h) return null;
    // An open share IS the slot's wallet. A HeldShare the vault does not name
    // (registered and then left off the team) says nothing about this slot.
    if (h.open) return b58(member.wallet) === b58(h.address) ? "open" : null;
    if (h.expired) return b58(member.wallet) === b58(h.address) ? "expired" : null;
    if (h.claimed) return b58(member.wallet) === b58(h.wallet) ? "claimed" : null;
    return null;
  };
  const teamHeld = v.team.map((_, slot) => heldOf(slot));
  const openSlots = teamHeld.flatMap((s, slot) => (s === "open" ? [slot] : []));
  const expiredSlots = teamHeld.flatMap((s, slot) => (s === "expired" ? [slot] : []));
  const heldOpen = openSlots.length > 0;
  const list = (slots: number[]) => (slots.length ? slots.join(",") : null);

  // ---- group 1: enforced by the vault program ----
  if (!bound) {
    say("enforced", "not_bound");
    if (v.trialSecs > 0) say("enforced", "trial_not_started", { secs: v.trialSecs });
  } else {
    if (state === "active") say("enforced", "fees_to_vault", { inbox: b58(v.inbox) });

    const unsettled = holdPending || heldOpen;
    if (locked) {
      if (!unsettled) {
        say("enforced", "split_locked", { ...splitValues, holdForfeited, heldExpiredSlots: list(expiredSlots) });
        say("enforced", "team_locked", { members: v.team.length, heldExpiredSlots: list(expiredSlots) });
      } else {
        if (holdPending) {
          say("enforced", "split_locked_except_hold", {
            ...splitValues,
            endTs: trial.endTs === null ? null : num(trial.endTs),
            commitByTs: trial.commitByTs === null ? null : num(trial.commitByTs),
          });
        }
        for (const slot of openSlots) {
          const h = heldBySlot.get(slot)!;
          say("enforced", "team_locked_except_held", { slot, bps: v.team[slot]!.bps, deadlineTs: num(h.deadlineTs), members: v.team.length });
        }
      }
    }
    if (!unsettled) say("enforced", "payout_recipients_fixed");
    if (curve.buybackBps !== pool.buybackBps || curve.holdersBps !== pool.holdersBps || curve.creatorBps !== pool.creatorBps || curve.reserveBps !== pool.reserveBps)
      say("enforced", "second_split", { graduated: v.graduated });
    say("enforced", "platform_fee_fixed", { bps: v.platformFeeBps });
    say("enforced", "buyback_limits", {
      maxSpend: v.buybackMaxSpend.toString(),
      minIntervalSecs: num(v.buybackMinIntervalSecs),
      maxSlippageBps: v.buybackMaxSlippageBps,
      quoteKind: v.quote.kind,
      quoteDecimals: v.quoteDecimals,
    });

    // the hold
    if (v.trialSecs > 0) {
      const times = { endTs: trial.endTs === null ? null : num(trial.endTs), commitByTs: trial.commitByTs === null ? null : num(trial.commitByTs), held: trial.held.toString() };
      switch (trial.phase) {
        case "not-started": say("enforced", "trial_not_started", { secs: v.trialSecs }); break;
        case "running": say("enforced", "trial_running", { secs: v.trialSecs, ...times }); break;
        case "commit-window": say("enforced", "trial_commit_window", { secs: v.trialSecs, ...times }); break;
        // past the collect window and not settled yet: anyone can settle it, and it can only end as a forfeit
        case "lapsed-unsettled": say("enforced", "trial_forfeited", { reason: "lapsed", settled: false, ...times }); break;
        case "committed": say("enforced", "trial_committed", { secs: v.trialSecs }); break;
        case "walked": say("enforced", "trial_forfeited", { reason: "walked", settled: true, ...times }); break;
        case "lapsed": say("enforced", "trial_forfeited", { reason: "lapsed", settled: true, ...times }); break;
        case "off": break;
      }
    }

    // the dev lock
    const hasLock = v.devBuyDone && v.devLockedTokens > 0n;
    const depositWaiting = !v.devBuyDone && v.devBuyPendingAmount > 0n;
    if (depositWaiting) say("enforced", "dev_buy_pending", { amount: v.devBuyPendingAmount.toString(), quoteKind: v.quote.kind, quoteDecimals: v.quoteDecimals });
    if (hasLock) {
      say("enforced", "dev_lock", {
        tokens: v.devLockedTokens.toString(),
        supplyBps: num((v.devLockedTokens * 10_000n) / FIXED_SUPPLY),
        released: v.devReleasedTokens.toString(),
      });
      if (v.devHasShares) {
        say("enforced", "dev_holder_share", {
          tokens: v.devHolderAllocTokens.toString(),
          // to the nearest basis point: the allocation is a sum of rounded-down
          // shares, so rounding down again would print 9.99% for a 10% table
          bps: num((v.devHolderAllocTokens * 10_000n + v.devLockedTokens / 2n) / v.devLockedTokens),
        });
      }
    }
    if (hasLock || depositWaiting) {
      say("enforced", "dev_schedule_fixed", { cliffSecs: num(v.devCliffSecs), vestingSecs: num(v.devVestingSecs) });
      if (v.devVestStart === 1) say("enforced", "vest_from_graduation", { graduated: v.graduated, startedAt: v.graduated ? num(v.graduatedAt) : null });
    } else {
      say("enforced", "dev_lock_none");
    }

    if (v.hasMilestones) say("enforced", "milestones_fixed", { count: i.milestones?.count ?? null });
    if (v.reserveDeadlineTs !== 0n) say("enforced", "reserve_deadline", { ts: num(v.reserveDeadlineTs) });

    // the stall rule, with its limits
    if (v.rewardsStallSecs > 0) {
      const at = rewardsStallAt(v);
      say("enforced", "stall_on", {
        secs: v.rewardsStallSecs,
        floor: rewardsStallFloor(v).toString(),
        quoteKind: v.quote.kind,
        quoteDecimals: v.quoteDecimals,
        dueSince: v.rewardsDueSince === 0n ? null : num(v.rewardsDueSince),
        releaseAt: at === null ? null : num(at),
      });
      if (v.devHasShares) say("enforced", "stall_dev_burn", { secs: v.rewardsStallSecs });
    } else if (hasRewards) {
      say("enforced", "stall_off");
    }

    // the early rule: the program stores the number and does nothing else with it
    if (v.sniperWindowSlots > 0) say("enforced", "early_rule", { slots: v.sniperWindowSlots });
  }

  // ---- group 2: what the creator can still change ----
  if (bound && !locked) {
    say("creator_can", "split_open", splitValues);
    // a slot that is held, or was, cannot be pointed anywhere else by the creator
    say("creator_can", "team_open", { members: v.team.length, fixedSlots: list([...openSlots, ...expiredSlots].sort((a, b) => a - b)) });
    if (hasReserve) say("creator_can", "reserve_deadline_open", { ts: v.reserveDeadlineTs === 0n ? null : num(v.reserveDeadlineTs) });
    if (v.rewardsStallSecs > 0) say("creator_can", "stall_open", { secs: v.rewardsStallSecs });
  }

  // ---- group 3: needs someone to press the button ----
  if (bound) say("needs_crank", "cranks_open");
  if (!i.keeper || i.keeper.lastOkAt === null) say("needs_crank", "keeper_unknown");
  else if (i.now - i.keeper.lastOkAt > (i.keeperSilentSecs ?? KEEPER_SILENT_SECS)) say("needs_crank", "keeper_silent", { lastOkAt: i.keeper.lastOkAt });
  else say("needs_crank", "keeper_seen", { lastOkAt: i.keeper.lastOkAt });
  if (bound && v.hasMilestones) say("needs_crank", "readings_cranked");

  // ---- group 4: depends on somebody, and you are trusting it ----
  if (bound && hasRewards) {
    say("needs_operator", "reward_lists_trusted", { rewardsAuthority: b58(p.rewardsAuthority) });
    say("needs_operator", "reward_limits", {
      claimDelaySecs: REWARDS_CLAIM_DELAY_SECS,
      maxBucketBps: num(MAX_EPOCH_BUCKET_BPS),
      minClaimWindowSecs: num(p.minClaimWindowSecs),
    });
    say("needs_operator", i.rewardFilesPublished === true ? "reward_files_public" : "reward_files_not_published");
    if (v.loyaltyMode === 1) say("needs_operator", "sampling_secret");
  }
  if (bound && v.sniperWindowSlots > 0) say("needs_operator", "early_rule_operator", { slots: v.sniperWindowSlots });
  if (bound) {
    for (const [slot, status] of teamHeld.entries()) {
      if (!status) continue;
      const h = heldBySlot.get(slot);
      const values = { slot, bps: v.team[slot]!.bps, deadlineTs: h ? num(h.deadlineTs) : null };
      if (status === "open") say("needs_operator", "held_share_open", values);
      else if (status === "claimed") say("needs_operator", "held_share_claimed", { ...values, wallet: b58(v.team[slot]!.wallet) });
      else say("needs_operator", "held_share_expired", values);
    }
  }

  // our keeper: is the wallet it sends with also the rewards key?
  const keeperAddress = i.keeper?.address ?? null;
  const platformKeys: [KeyRole, string | null][] = [
    ["upgrade_authority", i.upgradeAuthority ?? null],
    ["admin", b58(p.admin)],
    ["pending_admin", optional(p.pendingAdmin)],
    ["guardian", b58(p.guardian)],
    ["rewards_authority", b58(p.rewardsAuthority)],
    ["pending_rewards_authority", optional(p.pendingRewardsAuthority)],
  ];
  if (keeperAddress) {
    if (keeperAddress === b58(p.rewardsAuthority)) say("needs_operator", "keeper_signs_rewards", { address: keeperAddress });
    // "holds no role" is only said when it is true of every platform key; a
    // keeper wallet that is the admin, say, gets neither sentence and its key
    // row prints `sameAs` instead.
    else if (!platformKeys.some(([, a]) => a === keeperAddress)) say("needs_operator", "keeper_no_role", { address: keeperAddress });
  }

  if (i.upgradeAuthority === null) say("needs_operator", "immutable");
  // Unreadable is treated as replaceable: the panel never claims a program is
  // immutable without having seen that it is.
  else say("needs_operator", "upgradeable", { authority: i.upgradeAuthority ?? null, authorityKnown: i.upgradeAuthority !== undefined });
  say("needs_operator", "admin_powers", {
    maxPlatformFeeBps: MAX_PLATFORM_FEE_BPS,
    platformFeeBps: p.platformFeeBps,
    minClaimWindowSecs: num(p.minClaimWindowSecs),
    allowedQuoteKinds: p.allowedQuoteKinds,
  });
  say("needs_operator", "guardian_powers", { rewardsKeyTimelockSecs: REWARDS_AUTHORITY_TIMELOCK_SECS });
  const pendingRewards = optional(p.pendingRewardsAuthority);
  if (pendingRewards) say("needs_operator", "rewards_key_pending", { address: pendingRewards, effectiveAt: num(p.rewardsAuthorityEffectiveAt) });
  if (!i.audited) say("needs_operator", "not_audited");
  if (i.preview) say("needs_operator", "preview_network", { cluster: i.cluster });

  // ---- group 5: pump.fun's part ----
  if (state === "active") say("pumpfun", "pump_sets_fee");
  if (state === "detached") say("pumpfun", "detached", { at: num(v.detachedAt) });
  say("pumpfun", "pump_owns_market");
  if (bound && v.quote.kind >= QUOTE_CONTROL) say("pumpfun", "pump_fee_rate_custom_pair", { bpsAtLaunch: v.pumpCreatorFeeBpsAtLaunch });
  if (hasHolderShare) say("pumpfun", "not_pump_holder_rewards");

  // ---- group 6: what this coin is not ----
  say("rights", "no_rights");
  if (hasRewards) say("rights", "rewards_not_promised");

  // ---- keys ----
  const kindOf = (address: string | null): KeyKind => (address === null ? "none" : (i.keyKinds[address] ?? "missing"));
  const row = (role: KeyRole, address: string | null, extra: Partial<KeyRow> = {}): KeyRow => ({
    role, address, kind: kindOf(address), sameAs: [], effectiveAt: null, teamIndex: null, teamBps: null, held: null, ...extra,
  });
  const keys: KeyRow[] = [];
  // unreadable: no row at all, rather than a row that looks like "no upgrade key"
  if (i.upgradeAuthority !== undefined) keys.push(row("upgrade_authority", i.upgradeAuthority));
  keys.push(row("admin", b58(p.admin)));
  if (optional(p.pendingAdmin)) keys.push(row("pending_admin", optional(p.pendingAdmin)));
  keys.push(row("guardian", b58(p.guardian)));
  keys.push(row("rewards_authority", b58(p.rewardsAuthority)));
  if (pendingRewards) keys.push(row("pending_rewards_authority", pendingRewards, { effectiveAt: num(p.rewardsAuthorityEffectiveAt) }));
  keys.push(row("treasury", b58(p.treasury)));
  keys.push(row("launcher", b58(v.authority)));
  keys.push(row("creator_wallet", b58(v.creatorWallet)));
  for (const [slot, member] of v.team.entries()) keys.push(row("team", b58(member.wallet), { teamIndex: slot, teamBps: member.bps, held: teamHeld[slot] ?? null }));
  if (keeperAddress) keys.push(row("keeper", keeperAddress));
  for (const k of keys) {
    if (k.address === null) continue;
    const others = new Set(keys.filter((o) => o !== k && o.address === k.address && o.role !== k.role).map((o) => o.role));
    k.sameAs = KEY_ROLES.filter((r) => others.has(r));
  }

  return {
    schema: 1,
    cluster: i.cluster,
    programId: b58(i.programId),
    mint: b58(v.mint),
    slot: i.slot,
    readAt: Math.floor(i.now),
    state,
    locked,
    facts,
    keys,
  };
}

// ---- reading the chain ---------------------------------------------------------------

/**
 * Reads an upgradeable program's ProgramData account: bytes 0..4 are the
 * variant (3 = ProgramData), 4..12 the slot it was last deployed in, 12 the
 * option tag and 13..45 the upgrade authority. Returns undefined when the
 * bytes are not a ProgramData account.
 */
export function decodeProgramData(data: Uint8Array): { authority: PublicKey | null; lastDeployedSlot: bigint } | undefined {
  if (data.length < 13) return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(0, true) !== 3) return undefined;
  const lastDeployedSlot = view.getBigUint64(4, true);
  const tag = data[12];
  if (tag === 0) return { authority: null, lastDeployedSlot };
  if (tag !== 1 || data.length < 45) return undefined;
  return { authority: new PublicKey(data.slice(13, 45)), lastDeployedSlot };
}

/**
 * Who can replace the program. `authority: null` means nobody (immutable).
 * Undefined means it could not be read: the account is missing, is not owned
 * by the upgradeable loader, or does not decode. Never treat that as immutable.
 */
export async function getProgramUpgradeAuthority(connection: Connection, programId: PublicKey): Promise<{ authority: PublicKey | null; lastDeployedSlot: bigint } | undefined> {
  const info = await connection.getAccountInfo(programDataPda(programId), "confirmed");
  if (!info || b58(info.owner) !== b58(BPF_UPGRADEABLE_LOADER_ID)) return undefined;
  return decodeProgramData(info.data);
}

/**
 * What sits behind each address. `wallet`: owned by the System Program and
 * not executable. `program`: executable. `program_account`: owned by any
 * other program, which is all that can be known about a multisig or any other
 * program-controlled account. `missing`: no account on chain (a wallet that
 * was never funded reads like this).
 */
export async function classifyKeys(connection: Connection, keys: readonly PublicKey[]): Promise<Record<string, KeyKind>> {
  const unique = [...new Map(keys.map((k) => [b58(k), k])).values()];
  const out: Record<string, KeyKind> = {};
  const system = b58(SystemProgram.programId);
  for (let at = 0; at < unique.length; at += 100) {
    const chunk = unique.slice(at, at + 100);
    const infos = await connection.getMultipleAccountsInfo(chunk, "confirmed");
    for (const [n, info] of infos.entries()) {
      const address = b58(chunk[n]!);
      out[address] = !info ? "missing" : info.executable ? "program" : b58(info.owner) === system ? "wallet" : "program_account";
    }
  }
  return out;
}

export interface GetDisclosureOptions {
  programId: PublicKey;
  mint: PublicKey;
  cluster: string;
  /** True when the money on this cluster is test money (see `DisclosureInput.preview`). */
  preview: boolean;
  /** Unix seconds; default the caller's clock. */
  now?: number;
  /** Off-chain inputs, when the caller has them. A plain chain read leaves them out. */
  keeper?: DisclosureInput["keeper"];
  rewardFilesPublished?: boolean | null;
  audited?: boolean;
  trialCommitWindowSecs?: number;
}

/**
 * The panel for one coin, read from the chain alone: the vault, the platform,
 * the milestones, every held share, the program's upgrade key and the kind of
 * account behind each address. Null when the mint has no vault of this
 * program. Throws when the platform account is missing or the RPC fails, so a
 * caller prints "could not be read" and never a guess.
 */
export async function getDisclosure(connection: Connection, o: GetDisclosureOptions): Promise<Disclosure | null> {
  const ref = { programId: o.programId };
  const [vault, platform, slot] = await Promise.all([
    getVaultState(connection, o.mint, ref),
    getPlatformState(connection, ref),
    connection.getSlot("confirmed"),
  ]);
  if (!vault) return null;
  if (!platform) throw new Error("the platform account of this program does not exist on this cluster");
  const [milestones, heldShares, upgrade] = await Promise.all([
    vault.hasMilestones ? getMilestones(connection, o.mint, ref) : Promise.resolve(null),
    getHeldShares(connection, o.mint, ref),
    getProgramUpgradeAuthority(connection, o.programId),
  ]);
  const upgradeAuthority = upgrade === undefined ? undefined : upgrade.authority === null ? null : b58(upgrade.authority);
  const addresses: PublicKey[] = [platform.admin, platform.guardian, platform.rewardsAuthority, platform.treasury, vault.authority, vault.creatorWallet, ...vault.team.map((t) => t.wallet)];
  for (const k of [platform.pendingAdmin, platform.pendingRewardsAuthority]) if (optional(k)) addresses.push(k);
  if (upgrade?.authority) addresses.push(upgrade.authority);
  if (o.keeper?.address) addresses.push(new PublicKey(o.keeper.address));
  const keyKinds = await classifyKeys(connection, addresses);
  return buildDisclosure({
    programId: o.programId,
    vault,
    platform,
    milestones,
    heldShares,
    upgradeAuthority,
    keyKinds,
    keeper: o.keeper ?? null,
    rewardFilesPublished: o.rewardFilesPublished ?? null,
    audited: o.audited,
    trialCommitWindowSecs: o.trialCommitWindowSecs,
    cluster: o.cluster,
    preview: o.preview,
    slot,
    now: o.now ?? Math.floor(Date.now() / 1000),
  });
}

// ---- comparing two reads -------------------------------------------------------------

export interface DisclosureDifference {
  /** `state`, `locked`, `fact:<code>` (with `#<slot>` for a per-slot fact) or `key:<role>` (with `#<index>` for a team row). */
  code: string;
  /** Undefined on the side that does not have the line at all. */
  a: unknown;
  b: unknown;
}

const stable = (o: unknown): string =>
  JSON.stringify(o, (_k, val) => (val && typeof val === "object" && !Array.isArray(val) ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) : val));

/**
 * Every line on which two reads of the same coin disagree. Left out on
 * purpose: `readAt` and `slot` (two reads are never at the same moment), the
 * facts in `OFFCHAIN_CODES` and the keeper's key row (a chain read cannot know
 * them), and `keeper` inside `sameAs`.
 */
export function diffDisclosure(a: Disclosure, b: Disclosure): DisclosureDifference[] {
  const out: DisclosureDifference[] = [];
  for (const field of ["cluster", "programId", "mint", "state", "locked"] as const) if (a[field] !== b[field]) out.push({ code: field, a: a[field], b: b[field] });

  const factMap = (d: Disclosure) => {
    const m = new Map<string, Fact>();
    for (const f of d.facts) {
      if (OFFCHAIN_CODES.includes(f.code)) continue;
      const slot = f.values.slot;
      m.set(`fact:${f.code}${typeof slot === "number" ? `#${slot}` : ""}`, f);
    }
    return m;
  };
  const keyMap = (d: Disclosure) => {
    const m = new Map<string, unknown>();
    for (const k of d.keys) {
      if (k.role === "keeper") continue;
      m.set(`key:${k.role}${k.teamIndex === null ? "" : `#${k.teamIndex}`}`, { ...k, sameAs: k.sameAs.filter((r) => r !== "keeper") });
    }
    return m;
  };
  const compare = (ma: Map<string, unknown>, mb: Map<string, unknown>) => {
    for (const code of new Set([...ma.keys(), ...mb.keys()])) {
      const x = ma.get(code);
      const y = mb.get(code);
      if (x === undefined || y === undefined || stable(x) !== stable(y)) out.push({ code, a: x, b: y });
    }
  };
  compare(factMap(a), factMap(b));
  compare(keyMap(a), keyMap(b));
  return out;
}
