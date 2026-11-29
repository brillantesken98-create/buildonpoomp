// P0.12b: does the pump.fun build on THIS cluster still match the interface
// this code was written for? Read-only: it reads accounts and nothing else, it
// never signs, sends or simulates.
//
// Three rules, so a cluster that is merely older than mainnet does not look
// broken:
//   * a field past the end of an account reads as 0 and turns its capability
//     off (`caps`), which is never a problem by itself;
//   * an account LONGER than the vendored IDL describes is a warning and sets
//     `upstreamChanged` (pump.fun added fields; our offsets may still hold and
//     want a recheck), never a problem;
//   * `ok` is false only when a program is missing or not executable, a config
//     account the vault needs is missing, an account is shorter than the last
//     offset a path in use reads, or a recorded capability says an instruction
//     the vault calls is ABSENT on this cluster.
//
// What cannot be read from accounts (which instructions a build has) comes
// from src/generated/pump-caps.ts, which is empty until the owner approves the
// read-only cluster survey; until then those capabilities are `null`, unknown.
import { Buffer } from "buffer";
import { sha256 } from "@noble/hashes/sha256";
import { type Connection, PublicKey } from "@solana/web3.js";
import { BPF_UPGRADEABLE_LOADER_ID, PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID, PUMP_PROGRAM_ID, USDC_MINT } from "./constants.js";
import { pumpCapsFor, type PumpClusterCaps } from "./generated/pump-caps.js";
import { PUMP_DISCRIMINATORS, PUMP_FIELDS, PUMP_LAYOUT } from "./generated/pump-layout.js";
import { ammGlobalConfigPda, bondingCurvePda, programDataPda, pumpFeeConfigPda, pumpGlobalPda } from "./pda.js";

/** true: this cluster has it. false: it does not. null: nobody has measured it. */
export type PumpCapState = boolean | null;

export interface PumpCaps {
  /** pump.fun's first-slot fee field exists, so a rate above 0 can be read and quoted. */
  block0Tax: PumpCapState;
  /** `BondingCurve.created_at_slot` exists (the early rule and the first-slot fee read it). Needs a sample coin, else the recorded value. */
  createdAtSlot: PumpCapState;
  /** The v3 curve trade instructions the vault and the trade pop-up use exist. Recorded only. */
  v3Trades: PumpCapState;
  /** The creator fee sweeps and the PumpSwap transfer the cranks use exist. Recorded only. */
  sweeps: PumpCapState;
  /** The USDC mint this SDK pins is listed as a quote in this cluster's Global. */
  usdc: PumpCapState;
}

export interface PumpProgramStatus {
  id: string;
  executable: boolean;
  /** From the ProgramData account of an upgradeable program; null when the program is not upgradeable here. */
  lastDeploySlot: bigint | null;
  /** sha256 of the executable bytes, hex. Only with `hashPrograms: true`; the fallback signal where there is no deploy slot. */
  dataHash: string | null;
}

export interface PumpCompatReport {
  /** False means: do not launch and do not trade on this cluster until it is looked at. */
  ok: boolean;
  cluster: {
    genesisHash: string | null;
    /** The label of the recorded row for this cluster, when there is one. */
    label: string | null;
    globalSize: number | null;
    feeConfigFound: boolean;
    ammGlobalConfigFound: boolean;
    /** Size of the sample coin's bonding curve, when a mint was passed. */
    curveSize: number | null;
  };
  /** Everything that makes `ok` false, one plain sentence each. */
  problems: string[];
  /** Worth a note and a recheck; never a reason to stop. */
  warnings: string[];
  caps: PumpCaps;
  /** An account is longer than the vendored IDL describes: pump.fun has changed something. */
  upstreamChanged: boolean;
  /**
   * Hash of the pump.fun settings that change behaviour without a deploy: the
   * first-slot fee rate, the create flag, PumpSwap's disable flags and the fee
   * config account. A change is a note, not a pause. Null when an account was missing.
   */
  configFingerprint: string | null;
  programs: PumpProgramStatus[];
}

export interface CheckPumpCompatOptions {
  /** A coin of this cluster: its bonding curve is measured, which is the only way to tell whether `created_at_slot` is there. */
  mint?: PublicKey;
  /** Skips the `getGenesisHash` round trip. */
  genesisHash?: string;
  /** Read every program's whole executable and hash it (a megabyte or so). Off by default; the hourly keeper check turns it on. */
  hashPrograms?: boolean;
}

type CompatConnection = Pick<Connection, "getMultipleAccountsInfo" | "getGenesisHash">;

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const u64 = (data: Uint8Array, offset: number): bigint | null =>
  data.length >= offset + 8 ? Buffer.from(data.buffer, data.byteOffset, data.byteLength).readBigUInt64LE(offset) : null;
const byteAt = (data: Uint8Array, offset: number): number | null => (data.length > offset ? data[offset]! : null);

/**
 * The last byte a path in use reads from pump's Global: everything past it is
 * optional and turns a capability off instead. It ends at `max_curve_depth`,
 * which is also where @pump-fun/pump-sdk 4.3.1 puts its own `GLOBAL_SIZE`, and
 * its decoder reads a shorter account without throwing (measured).
 */
const GLOBAL_REQUIRED_BYTES = PUMP_FIELDS.global.max_curve_depth.offset + PUMP_FIELDS.global.max_curve_depth.size;

/** The instructions the vault program calls itself, by IDL name, as the vendored IDLs list them. */
export const VAULT_CPI_INSTRUCTIONS: readonly string[] = [
  ...PUMP_DISCRIMINATORS.pump.cpi,
  ...PUMP_DISCRIMINATORS.pumpAmm.cpi,
  ...PUMP_DISCRIMINATORS.pumpFees.cpi,
];

const PROGRAMS: readonly { id: PublicKey; what: string }[] = [
  { id: PUMP_PROGRAM_ID, what: "pump.fun's bonding curve program" },
  { id: PUMP_AMM_PROGRAM_ID, what: "PumpSwap" },
  { id: PUMP_FEE_PROGRAM_ID, what: "pump.fun's fee program" },
];

/** Whether the USDC mint this SDK pins is the quote mint this cluster's Global whitelists. */
function usdcListed(globalData: Uint8Array): PumpCapState {
  const f = PUMP_FIELDS.global.whitelisted_quote_mints;
  if (globalData.length < f.offset + f.size) return false;
  for (let at = f.offset; at + 32 <= f.offset + f.size; at += 32) {
    if (new PublicKey(globalData.subarray(at, at + 32)).equals(USDC_MINT)) return true;
  }
  return false;
}

/**
 * Reads pump.fun's three programs and config accounts on whatever cluster
 * `connection` points at and reports whether this SDK's assumptions hold
 * there. Nothing is sent and nothing is signed.
 *
 * Pass `mint` (any coin of that cluster) to also measure a bonding curve,
 * which is the only way to tell whether `created_at_slot` exists there.
 */
export async function checkPumpCompat(connection: CompatConnection, opts: CheckPumpCompatOptions = {}): Promise<PumpCompatReport> {
  const problems: string[] = [];
  const warnings: string[] = [];
  let upstreamChanged = false;

  let genesisHash: string | null = opts.genesisHash ?? null;
  if (!genesisHash) {
    try {
      genesisHash = await connection.getGenesisHash();
    } catch {
      genesisHash = null;
    }
  }
  const recorded: PumpClusterCaps | null = pumpCapsFor(genesisHash);

  // 1. the config accounts (small) and, with a mint, one bonding curve
  const configKeys = [pumpGlobalPda(), pumpFeeConfigPda(PUMP_PROGRAM_ID), ammGlobalConfigPda()];
  if (opts.mint) configKeys.push(bondingCurvePda(opts.mint));
  const [globalInfo, feeConfigInfo, ammConfigInfo, curveInfo] = await connection.getMultipleAccountsInfo(configKeys, "confirmed");

  // 2. the program accounts, and the ProgramData of any that is upgradeable
  const programInfos = await connection.getMultipleAccountsInfo(
    PROGRAMS.map((p) => p.id),
    opts.hashPrograms ? "confirmed" : { commitment: "confirmed", dataSlice: { offset: 0, length: 36 } },
  );
  const dataKeys = PROGRAMS.filter((_p, i) => programInfos[i]?.owner.equals(BPF_UPGRADEABLE_LOADER_ID)).map((p) => programDataPda(p.id));
  const dataInfos = dataKeys.length
    ? await connection.getMultipleAccountsInfo(dataKeys, opts.hashPrograms ? "confirmed" : { commitment: "confirmed", dataSlice: { offset: 0, length: 45 } })
    : [];
  let dataAt = 0;
  const programs: PumpProgramStatus[] = PROGRAMS.map((p, i) => {
    const info = programInfos[i] ?? null;
    if (!info) {
      problems.push(`${p.what} is not deployed on this cluster`);
      return { id: p.id.toBase58(), executable: false, lastDeploySlot: null, dataHash: null };
    }
    if (!info.executable) problems.push(`${p.what} exists on this cluster but is not executable`);
    const upgradeable = info.owner.equals(BPF_UPGRADEABLE_LOADER_ID);
    const data = upgradeable ? (dataInfos[dataAt++] ?? null) : info;
    // ProgramData: 4 bytes of tag, the deploy slot, then the upgrade authority and the executable.
    const lastDeploySlot = upgradeable && data ? u64(data.data, 4) : null;
    const executable = upgradeable ? data?.data.subarray(45) : info.data;
    const dataHash = opts.hashPrograms && executable && executable.length > 0 ? hex(sha256(executable)) : null;
    return { id: p.id.toBase58(), executable: info.executable, lastDeploySlot, dataHash };
  });

  // 3. sizes and capabilities
  const globalSize = globalInfo?.data.length ?? null;
  const caps: PumpCaps = {
    block0Tax: null,
    createdAtSlot: recorded?.createdAtSlot ?? null,
    v3Trades: recorded?.v3Trades ?? null,
    sweeps: recorded?.sweeps ?? null,
    usdc: null,
  };
  if (!globalInfo) {
    problems.push("pump.fun's Global account was not found on this cluster");
  } else if (!globalInfo.owner.equals(PUMP_PROGRAM_ID)) {
    problems.push("the account at pump.fun's Global address is not owned by its program on this cluster");
  } else {
    const size = globalInfo.data.length;
    const f = PUMP_FIELDS.global.block0_tax_bps;
    caps.block0Tax = size >= f.offset + f.size;
    caps.usdc = usdcListed(globalInfo.data);
    if (size < GLOBAL_REQUIRED_BYTES) {
      problems.push(`pump.fun's Global account is ${size} bytes on this cluster and the launch path reads ${GLOBAL_REQUIRED_BYTES}`);
    } else if (size < PUMP_LAYOUT.global.size) {
      warnings.push(`pump.fun's Global account is ${size} bytes on this cluster, ${PUMP_LAYOUT.global.size} where this SDK was written: the fields past the end read as 0`);
    } else if (size > PUMP_LAYOUT.global.size) {
      warnings.push(`pump.fun's Global account is ${size} bytes, longer than the ${PUMP_LAYOUT.global.size} this SDK knows: pump.fun has added fields, recheck the layout`);
      upstreamChanged = true;
    }
  }
  if (!feeConfigInfo) problems.push("pump.fun's fee config for the bonding curve was not found on this cluster");
  if (!ammConfigInfo) problems.push("PumpSwap's global config was not found on this cluster");
  if (ammConfigInfo && ammConfigInfo.data.length > PUMP_LAYOUT.ammGlobalConfig.size) {
    warnings.push(`PumpSwap's global config is ${ammConfigInfo.data.length} bytes, longer than the ${PUMP_LAYOUT.ammGlobalConfig.size} this SDK knows: recheck the layout`);
    upstreamChanged = true;
  }

  const curveSize = curveInfo?.data.length ?? null;
  if (opts.mint && curveInfo && curveInfo.owner.equals(PUMP_PROGRAM_ID)) {
    const f = PUMP_FIELDS.bondingCurve.created_at_slot;
    caps.createdAtSlot = curveInfo.data.length >= f.offset + f.size;
    if (curveInfo.data.length > PUMP_LAYOUT.bondingCurve.size) {
      warnings.push(`a bonding curve is ${curveInfo.data.length} bytes, longer than the ${PUMP_LAYOUT.bondingCurve.size} this SDK knows: recheck the layout`);
      upstreamChanged = true;
    }
  }

  // 4. what only a recorded survey can say
  for (const missing of recorded?.missingInstructions ?? []) {
    if (VAULT_CPI_INSTRUCTIONS.includes(missing)) problems.push(`pump.fun's build on this cluster has no ${missing}, which the vault calls`);
    else warnings.push(`pump.fun's build on this cluster has no ${missing}`);
  }
  if (!recorded) warnings.push("no read-only survey of this cluster has been recorded, so which instructions its pump.fun build has is unknown");

  // 5. the settings that change without a deploy
  let configFingerprint: string | null = null;
  if (globalInfo && feeConfigInfo && ammConfigInfo) {
    const parts = [
      `block0_tax_bps=${u64(globalInfo.data, PUMP_FIELDS.global.block0_tax_bps.offset) ?? "absent"}`,
      `create_v2_enabled=${byteAt(globalInfo.data, PUMP_FIELDS.global.create_v2_enabled.offset) ?? "absent"}`,
      `amm_disable_flags=${byteAt(ammConfigInfo.data, PUMP_FIELDS.ammGlobalConfig.disable_flags.offset) ?? "absent"}`,
      `fee_config=${hex(sha256(feeConfigInfo.data))}`,
    ];
    configFingerprint = hex(sha256(new TextEncoder().encode(parts.join("|"))));
  }

  return {
    ok: problems.length === 0,
    cluster: { genesisHash, label: recorded?.label ?? null, globalSize, feeConfigFound: !!feeConfigInfo, ammGlobalConfigFound: !!ammConfigInfo, curveSize },
    problems,
    warnings,
    caps,
    upstreamChanged,
    configFingerprint,
    programs,
  };
}

/** A one-line summary for a log or a status row. Never says a cluster is fine when a problem was found. */
export function pumpCompatSummary(r: PumpCompatReport): string {
  if (!r.ok) return `pump.fun compatibility check failed: ${r.problems.join("; ")}`;
  const notes = [...r.warnings];
  return notes.length ? `pump.fun compatibility check passed with notes: ${notes.join("; ")}` : "pump.fun compatibility check passed";
}

/** The accounts `checkPumpCompat` reads, for a caller that wants to batch them itself. */
export const pumpCompatKeys = (mint?: PublicKey): PublicKey[] => {
  const keys = [pumpGlobalPda(), pumpFeeConfigPda(PUMP_PROGRAM_ID), ammGlobalConfigPda(), ...PROGRAMS.map((p) => p.id)];
  return mint ? [...keys, bondingCurvePda(mint)] : keys;
};
