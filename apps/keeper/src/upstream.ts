// P0.12b, keeper side: is the pump.fun build on the cluster we crank still the
// one this code was written against?
//
// Once an hour (and once at start) the `upstream` task reads pump.fun's three
// programs and config accounts through `checkPumpCompat` in @bop/sdk, stores
// what it read in `upstream_programs`, and compares it with what an operator
// last acknowledged (`ack-upstream`, after the compatibility tests passed
// against a refreshed snapshot).
//
// Two separate signals, and neither ever stops a crank:
//   * `changed`       a program was redeployed since the acknowledged build, an
//                     account grew past the vendored layout, or the check found
//                     a problem. A note on /healthz and a chip on the site.
//   * `configChanged` only the settings pump.fun can change without a deploy
//                     moved (the first-slot fee rate, the create flag,
//                     PumpSwap's disable flags, the fee config account). A note,
//                     never more: those values are read fresh for every quote.
//
// Nothing here signs, sends or simulates anything: the whole task is account
// reads plus one UPSERT per program. Every crank simulates first, so a real
// break shows up as a failed simulation, not as lost money, and this task's job
// is only to say "look at pump.fun" before somebody has to guess.
import { PUMP_AMM_ERRORS, PUMP_AMM_PROGRAM_ID, PUMP_IDL_SOURCE, checkPumpCompat, pumpCompatSummary, type PumpCaps, type PumpCompatReport } from "@bop/sdk";
import type { PublicKey } from "@solana/web3.js";
import { errorMessage, type Logger } from "./log.js";

/** Exactly what `checkPumpCompat` needs: account reads and the genesis hash. Nothing that can send. */
export type CompatConnection = Parameters<typeof checkPumpCompat>[0];

/** One `upstream_programs` row as the keeper reads it back. */
export interface StoredUpstreamRow {
  programId: string;
  lastDeploySlot: bigint | null;
  dataHash: string | null;
  ackedDeploySlot: bigint | null;
  ackedDataHash: string | null;
  configFingerprint: string | null;
  ackedConfigFingerprint: string | null;
}

/** What one check read about one program, as it is written back. */
export interface UpstreamReading {
  programId: string;
  /** Null when this cluster's program is not upgradeable (or was not found): the stored value is kept. */
  lastDeploySlot: bigint | null;
  /** Null when the program was not read: the stored value is kept. */
  dataHash: string | null;
  /** The cluster's settings fingerprint; the same value on every row. Null when a config account was missing. */
  configFingerprint: string | null;
  /** True when this reading differs from the one stored before it (a redeploy, not an acknowledgement). */
  moved: boolean;
}

export interface UpstreamProgramStatus {
  programId: string;
  executable: boolean;
  /** Strings: this object is turned into JSON for /healthz. */
  lastDeploySlot: string | null;
  dataHash: string | null;
  /** An operator has recorded that the tests pass against this program's build. */
  acknowledged: boolean;
  /** The build differs from the acknowledged one. */
  changed: boolean;
}

/** What the keeper holds and /healthz prints after a check. */
export interface UpstreamStatus {
  checkedAt: string;
  /** `checkPumpCompat`'s verdict for this cluster. False means: a person should look before trusting a quote. */
  ok: boolean;
  /** A program moved since the acknowledged build, an account grew, or the check found a problem. */
  changed: boolean;
  /** Only pump.fun's own settings moved since they were acknowledged. A note, not a pause. */
  configChanged: boolean;
  /** False until `ack-upstream` has recorded a build (a fresh database has nothing to compare with). */
  acknowledged: boolean;
  cluster: PumpCompatReport["cluster"];
  caps: PumpCaps;
  /** Sentences that made `ok` false. */
  problems: string[];
  /** Worth a recheck, never a reason to stop. */
  warnings: string[];
  /** Plain sentences about this keeper's own comparison (drift, nothing acknowledged yet). */
  notes: string[];
  programs: UpstreamProgramStatus[];
  /** Where the IDLs this check compares against came from. */
  idlSource: { repo: string; commit: string; fetchedAt: string };
}

const slot = (b: bigint | null): string | null => (b === null ? null : b.toString());

/**
 * PumpSwap's error names, as the vendored IDL lists them (`code name`, lowest
 * first). The IDL does not scope errors per instruction, so this whole table is
 * what a numeric code from `transfer_creator_fees_to_pump_v2` -- the CPI
 * `collect_amm` makes, and the one the documented single-creator fallback
 * replaces -- has to be read against. Printed when something upstream changed,
 * so an operator reading "custom program error: 0x1794" in a failed sweep does
 * not have to go and find the table first.
 */
export function pumpSwapErrorNames(): string[] {
  return Object.entries(PUMP_AMM_ERRORS)
    .map(([code, name]) => [Number(code), name] as const)
    .sort((a, b) => a[0] - b[0])
    .map(([code, name]) => `${code} ${name}`);
}

/** The PumpSwap program whose error table the line above belongs to. */
export const PUMP_SWEEP_PROGRAM = PUMP_AMM_PROGRAM_ID.toBase58();

/**
 * Pure: turns one compatibility report plus the stored rows into the rows to
 * write and the status to publish. No clock, no connection, no database.
 *
 * The comparison is against `acked_*` only. A program nobody has acknowledged
 * yet is NOT reported as changed -- there is nothing it changed from -- it is
 * reported as unacknowledged, which is a different and truthful sentence.
 */
export function diffUpstream(report: PumpCompatReport, stored: readonly StoredUpstreamRow[], checkedAt = new Date()): { status: UpstreamStatus; rows: UpstreamReading[] } {
  const byId = new Map(stored.map((r) => [r.programId, r]));
  const notes: string[] = [];
  const rows: UpstreamReading[] = [];
  const programs: UpstreamProgramStatus[] = [];
  let anyAcked = false;

  for (const p of report.programs) {
    const row = byId.get(p.id) ?? null;
    const acknowledged = !!row && (row.ackedDeploySlot !== null || row.ackedDataHash !== null);
    if (acknowledged) anyAcked = true;
    // a reading we do not have (program missing, or not upgradeable) never erases the stored one
    const deployDrift = acknowledged && row!.ackedDeploySlot !== null && p.lastDeploySlot !== null && p.lastDeploySlot !== row!.ackedDeploySlot;
    const hashDrift = acknowledged && row!.ackedDataHash !== null && p.dataHash !== null && p.dataHash !== row!.ackedDataHash;
    const changed = deployDrift || hashDrift;
    if (deployDrift) notes.push(`${p.id} was deployed in slot ${p.lastDeploySlot} on this cluster; the acknowledged build was slot ${row!.ackedDeploySlot}`);
    else if (hashDrift) notes.push(`${p.id} has different program bytes on this cluster than the acknowledged build`);
    if (!acknowledged) notes.push(`${p.id} has no acknowledged build on record: run ack-upstream once the compatibility tests pass against this cluster`);
    const moved = !!row && ((p.lastDeploySlot !== null && row.lastDeploySlot !== null && p.lastDeploySlot !== row.lastDeploySlot) || (p.dataHash !== null && row.dataHash !== null && p.dataHash !== row.dataHash));
    rows.push({ programId: p.id, lastDeploySlot: p.lastDeploySlot, dataHash: p.dataHash, configFingerprint: report.configFingerprint, moved });
    programs.push({ programId: p.id, executable: p.executable, lastDeploySlot: slot(p.lastDeploySlot), dataHash: p.dataHash, acknowledged, changed });
  }

  // the settings that move without a deploy: a note of their own, never a pause
  const ackedConfigs = stored.map((r) => r.ackedConfigFingerprint).filter((f): f is string => f !== null);
  const configChanged = report.configFingerprint !== null && ackedConfigs.some((f) => f !== report.configFingerprint);
  if (configChanged) notes.push("pump.fun's settings (the first-slot fee rate, the create flag, PumpSwap's disable flags or the fee config) differ from the acknowledged ones. Quotes read them fresh, so this is a note, not a pause.");
  if (report.configFingerprint === null) notes.push("pump.fun's settings could not be fingerprinted on this cluster: one of the config accounts was missing");

  const changed = programs.some((p) => p.changed) || report.upstreamChanged || !report.ok;
  if (report.upstreamChanged) notes.push("an account pump.fun owns is longer than the vendored IDL describes: the layout wants a recheck");

  return {
    status: {
      checkedAt: checkedAt.toISOString(),
      ok: report.ok,
      changed,
      configChanged,
      acknowledged: anyAcked,
      cluster: report.cluster,
      caps: report.caps,
      problems: report.problems,
      warnings: report.warnings,
      notes,
      programs,
      idlSource: { repo: PUMP_IDL_SOURCE.repo, commit: PUMP_IDL_SOURCE.commit, fetchedAt: PUMP_IDL_SOURCE.fetchedAt },
    },
    rows,
  };
}

/** The part of the repository this task uses. */
export interface UpstreamRepo {
  readonly writable: boolean;
  listUpstream(): Promise<StoredUpstreamRow[]>;
  saveUpstream(rows: readonly UpstreamReading[]): Promise<void>;
}

export interface CheckUpstreamOptions {
  connection: CompatConnection;
  repo: UpstreamRepo;
  log: Logger;
  /** A coin of this cluster: the only way to tell whether its bonding curves carry `created_at_slot`. */
  mint?: PublicKey;
  /** Read and hash each program's whole executable (about a megabyte each). On by default: it is the only signal where a program has no deploy slot. */
  hashPrograms?: boolean;
}

/**
 * One run of the `upstream` task: read, compare, store, log. Returns the status
 * even when the database is read-only (DRY_RUN) or has no rows yet.
 */
export async function checkUpstream(o: CheckUpstreamOptions): Promise<UpstreamStatus> {
  const report = await checkPumpCompat(o.connection, { mint: o.mint, hashPrograms: o.hashPrograms ?? true });
  const stored = await o.repo.listUpstream().catch((e) => {
    o.log.warn("could not read upstream_programs; comparing against nothing", { error: errorMessage(e) });
    return [] as StoredUpstreamRow[];
  });
  const { status, rows } = diffUpstream(report, stored);
  // a database hiccup must not fail the task: what was read is still worth saying
  if (o.repo.writable) await o.repo.saveUpstream(rows).catch((e) => o.log.warn("could not store what pump.fun's programs read as", { error: errorMessage(e) }));

  const base = {
    cluster: status.cluster.label ?? status.cluster.genesisHash,
    ok: status.ok,
    changed: status.changed,
    configChanged: status.configChanged,
    acknowledged: status.acknowledged,
    globalSize: status.cluster.globalSize,
    caps: status.caps,
    idl: status.idlSource,
  };
  if (status.changed) {
    // the diff output: what moved, what this build compares against, and the
    // error table a failing creator-fee sweep returns its numbers from
    o.log.warn("pump.fun program changed, compat recheck needed", {
      ...base,
      summary: pumpCompatSummary(report),
      problems: status.problems,
      notes: status.notes,
      programs: status.programs,
      sweepErrorProgram: PUMP_SWEEP_PROGRAM,
      sweepErrorNames: pumpSwapErrorNames(),
    });
  } else if (status.configChanged || status.warnings.length > 0 || !status.acknowledged) {
    o.log.info("pump.fun checked, with notes", { ...base, warnings: status.warnings, notes: status.notes });
  } else {
    o.log.info("pump.fun checked", base);
  }
  return status;
}
