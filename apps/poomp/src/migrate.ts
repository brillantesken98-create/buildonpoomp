// Tiny migration runner: schema.sql is version 0000_schema, then
// migrations/NNNN_name.sql in name order. Each is applied once, in a
// transaction, and recorded with a checksum in poomp_schema_migrations.
// Editing an applied file is an error; add a new file instead.
//
//   node src/migrate.ts            apply
//   node src/migrate.ts --dry-run  say what would be applied

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Queryable } from "./store.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCK_KEY = 4_207_190_013;

export interface Migration {
  version: string;
  sql: string;
  checksum: string;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export function loadMigrations(root: string = ROOT): Migration[] {
  const schema = fs.readFileSync(path.join(root, "schema.sql"), "utf8");
  const out: Migration[] = [{ version: "0000_schema", sql: schema, checksum: sha(schema) }];
  const dir = path.join(root, "migrations");
  if (fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(file)) throw new Error(`migration file name must look like 0001_add_thing.sql: ${file}`);
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      out.push({ version: file.replace(/\.sql$/, ""), sql, checksum: sha(sql) });
    }
  }
  return out;
}

/** `db` must be one dedicated connection. */
export async function migrate(db: Queryable, migrations: Migration[] = loadMigrations(), opts: { dryRun?: boolean } = {}): Promise<{ applied: string[]; alreadyApplied: string[] }> {
  await db.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
  try {
    await db.query("CREATE TABLE IF NOT EXISTS poomp_schema_migrations (version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
    const done = new Map<string, string>();
    for (const r of (await db.query("SELECT version, checksum FROM poomp_schema_migrations")).rows) done.set(String(r.version), String(r.checksum));
    const result = { applied: [] as string[], alreadyApplied: [] as string[] };
    for (const m of migrations) {
      const had = done.get(m.version);
      if (had !== undefined) {
        if (had !== m.checksum) throw new Error(`migration ${m.version} was applied with different contents: add a new migration instead of editing it`);
        result.alreadyApplied.push(m.version);
        continue;
      }
      result.applied.push(m.version);
      if (opts.dryRun) continue;
      await db.query("BEGIN");
      try {
        await db.query(m.sql);
        await db.query("INSERT INTO poomp_schema_migrations (version, checksum) VALUES ($1, $2)", [m.version, m.checksum]);
        await db.query("COMMIT");
      } catch (e) {
        await db.query("ROLLBACK");
        throw new Error(`migration ${m.version} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return result;
  } finally {
    await db.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const dryRun = process.argv.includes("--dry-run");
    const r = await migrate(client, loadMigrations(), { dryRun });
    console.log(`${dryRun ? "would apply" : "applied"}: ${r.applied.join(", ") || "nothing"}; already applied: ${r.alreadyApplied.join(", ") || "nothing"}`);
  } finally {
    await client.end();
  }
}
