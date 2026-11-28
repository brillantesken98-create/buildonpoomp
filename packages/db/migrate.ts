// Tiny migration runner. Node 24 runs this file directly (type stripping):
//   DATABASE_URL=postgres://... node migrate.ts            apply what is missing
//   DATABASE_URL=postgres://... node migrate.ts --status   list versions, change nothing
// Version "0000_schema" is schema.sql; every migrations/NNNN_name.sql after it is
// applied in file-name order, each in its own transaction, under an advisory
// lock so two deploys cannot race. A file that was already applied and has
// since changed is reported as an error instead of being re-run.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCK_KEY = 4_207_190_011; // arbitrary, fixed

export interface Migration {
  version: string;
  sql: string;
  checksum: string;
}
export interface MigrationClient {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}
export interface MigrateResult {
  applied: string[];
  alreadyApplied: string[];
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** schema.sql first, then migrations/*.sql in name order. */
export function loadMigrations(dir: string = HERE): Migration[] {
  const schema = fs.readFileSync(path.join(dir, "schema.sql"), "utf8");
  const out: Migration[] = [{ version: "0000_schema", sql: schema, checksum: sha(schema) }];
  const migrations = path.join(dir, "migrations");
  if (fs.existsSync(migrations)) {
    for (const file of fs.readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) {
      if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(file)) throw new Error(`migration file name must look like 0001_add_thing.sql: ${file}`);
      const sql = fs.readFileSync(path.join(migrations, file), "utf8");
      out.push({ version: file.replace(/\.sql$/, ""), sql, checksum: sha(sql) });
    }
  }
  const seen = new Set<string>();
  for (const m of out) {
    const n = m.version.slice(0, 4);
    if (seen.has(n)) throw new Error(`two migrations share the number ${n}`);
    seen.add(n);
  }
  return out;
}

/** Applies every migration that is not recorded yet. `client` must be one dedicated connection. */
export async function migrate(client: MigrationClient, migrations: Migration[] = loadMigrations(), opts: { dryRun?: boolean } = {}): Promise<MigrateResult> {
  await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
  try {
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    );
    const done = new Map<string, string>();
    for (const r of (await client.query("SELECT version, checksum FROM schema_migrations")).rows) done.set(String(r.version), String(r.checksum));
    const result: MigrateResult = { applied: [], alreadyApplied: [] };
    for (const m of migrations) {
      const had = done.get(m.version);
      if (had !== undefined) {
        if (had !== m.checksum) throw new Error(`migration ${m.version} was applied with different contents: add a new migration instead of editing it`);
        result.alreadyApplied.push(m.version);
        continue;
      }
      if (opts.dryRun) {
        result.applied.push(m.version);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(m.sql);
        await client.query("INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)", [m.version, m.checksum]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw new Error(`migration ${m.version} failed and was rolled back: ${e instanceof Error ? e.message : String(e)}`);
      }
      result.applied.push(m.version);
    }
    return result;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
  }
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const status = process.argv.includes("--status");
  const ssl = process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" } : undefined;
  const client = new pg.Client({ connectionString: url, ssl });
  await client.connect();
  try {
    const r = await migrate(client, loadMigrations(), { dryRun: status });
    for (const v of r.alreadyApplied) console.log(`applied   ${v}`);
    for (const v of r.applied) console.log(`${status ? "pending  " : "applied ->"} ${v}`);
    if (!status && r.applied.length === 0) console.log("database is up to date");
  } finally {
    await client.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
