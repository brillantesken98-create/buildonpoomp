// ack-upstream: record that this build was checked against the pump.fun build
// the keeper is reading right now.
//
// It copies every `last_*` value in `upstream_programs` into its `acked_*`
// column, which is what turns the "pump.fun changed" note off, on /healthz and
// on the site. Run it only after the compatibility tests pass against a
// refreshed snapshot of the cluster:
//
//   (cd packages/sdk && npm test)        # U1 to U3, U11: the vendored IDLs and the layout
//   node scripts/pump-compat/check-upstream.mjs
//   npm --prefix apps/keeper run ack-upstream
//
// It reads no key, sends no transaction and talks to no cluster: one SELECT and
// one UPDATE on our own database. Nothing here is affiliated with pump.fun.
import { pathToFileURL } from "node:url";
import { loadDbConfig } from "./config.js";
import { createLogger, errorMessage } from "./log.js";
import { PgRepo } from "./repo.js";
import { pumpSwapErrorNames, PUMP_SWEEP_PROGRAM, type StoredUpstreamRow } from "./upstream.js";

const HELP = `ack-upstream: mark the pump.fun build the keeper last read as the one this build was tested against.

Usage: node dist/ack-upstream.js [--dry-run] [--errors] [--help]

  --dry-run   print the rows and what would change; write nothing
  --errors    also print PumpSwap's error names from the vendored IDL (what a
              failing creator-fee sweep returns its numbers from)
  --help      this text

Needs DATABASE_URL (and DATABASE_SSL / DATABASE_SSL_REJECT_UNAUTHORIZED when the
server wants TLS). No keypair, no RPC_URL: this tool never signs or sends
anything. The keeper's hourly 'upstream' task writes the rows it reads here.

Run it only after the compatibility tests pass against this cluster: it is the
record that a person looked, and the site stops saying "pump.fun changed"
because of it.

Not affiliated with pump.fun.
`;

const show = (r: StoredUpstreamRow) => ({
  programId: r.programId,
  lastDeploySlot: r.lastDeploySlot?.toString() ?? null,
  dataHash: r.dataHash,
  ackedDeploySlot: r.ackedDeploySlot?.toString() ?? null,
  ackedDataHash: r.ackedDataHash,
  configFingerprint: r.configFingerprint,
  ackedConfigFingerprint: r.ackedConfigFingerprint,
});

/** What acknowledging these rows would change. Pure, so the test can check the sentences. */
export function ackPlan(rows: readonly StoredUpstreamRow[]): { lines: string[]; changes: number } {
  const lines: string[] = [];
  let changes = 0;
  for (const r of rows) {
    const parts: string[] = [];
    if (r.lastDeploySlot !== r.ackedDeploySlot) parts.push(`deploy slot ${r.ackedDeploySlot ?? "none"} -> ${r.lastDeploySlot ?? "none"}`);
    if (r.dataHash !== r.ackedDataHash) parts.push(`program bytes ${r.ackedDataHash?.slice(0, 12) ?? "none"} -> ${r.dataHash?.slice(0, 12) ?? "none"}`);
    if (r.configFingerprint !== r.ackedConfigFingerprint) parts.push(`settings ${r.ackedConfigFingerprint?.slice(0, 12) ?? "none"} -> ${r.configFingerprint?.slice(0, 12) ?? "none"}`);
    if (parts.length === 0) lines.push(`${r.programId}: already acknowledged`);
    else {
      changes++;
      lines.push(`${r.programId}: ${parts.join(", ")}`);
    }
  }
  if (rows.length === 0) lines.push("upstream_programs is empty: start the keeper once so its 'upstream' task reads pump.fun's programs, then run this again.");
  return { lines, changes };
}

export async function main(args: string[] = process.argv.slice(2)): Promise<void> {
  const unknown = args.filter((a) => !["--dry-run", "--errors", "--help", "-h"].includes(a));
  if (unknown.length > 0) {
    process.stderr.write(`ack-upstream: unknown argument ${unknown[0]}\n\n${HELP}`);
    process.exit(2);
  }
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return;
  }
  const dryRun = args.includes("--dry-run");
  const log = createLogger("info", { service: "ack-upstream" });
  const cfg = loadDbConfig();
  const repo = PgRepo.connect(cfg.databaseUrl, cfg.databaseSsl);
  try {
    await repo.ping();
    const before = await repo.listUpstream();
    const plan = ackPlan(before);
    for (const line of plan.lines) process.stdout.write(`${line}\n`);
    if (args.includes("--errors")) {
      process.stdout.write(`\nPumpSwap (${PUMP_SWEEP_PROGRAM}) error names from the vendored IDL:\n`);
      for (const line of pumpSwapErrorNames()) process.stdout.write(`  ${line}\n`);
    }
    if (dryRun) {
      process.stdout.write(`\n--dry-run: nothing written (${plan.changes} row(s) would be acknowledged)\n`);
      return;
    }
    if (plan.changes === 0) {
      process.stdout.write("\nnothing to acknowledge\n");
      return;
    }
    const after = await repo.ackUpstream();
    log.info("acknowledged the pump.fun build the keeper last read", { rows: after.map(show) });
    process.stdout.write(`\nacknowledged ${plan.changes} row(s). The keeper clears its note on its next 'upstream' tick (hourly, or restart it).\n`);
  } finally {
    await repo.close().catch(() => {});
  }
}

// only when this file is the program being run: a test may import `ackPlan`
const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (entry && import.meta.url === entry) {
  main().catch((e) => {
    process.stderr.write(`ack-upstream failed: ${errorMessage(e)}\n`);
    process.exit(1);
  });
}
