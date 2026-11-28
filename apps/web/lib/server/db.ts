// The site's one connection pool to the keeper's PostgreSQL. Server only. Every query in the site goes
// through query() with parameters; no SQL is ever built from a value.
import "server-only";
import { Pool, type PoolClient, type QueryResultRow } from "pg";

declare global {
  // one pool per server process, kept across hot reloads in development
  var __bopPool: Pool | undefined;
}

export const databaseConfigured = () => Boolean(process.env.DATABASE_URL?.trim());

function pool(): Pool {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!globalThis.__bopPool) {
    const ssl = process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" } : undefined;
    const made = new Pool({ connectionString: url, ssl, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 3_000, statement_timeout: 5_000, application_name: "bop-web" });
    // an idle client that errors (the database restarted) must not take the server down with it
    made.on("error", () => {});
    globalThis.__bopPool = made;
  }
  return globalThis.__bopPool;
}

export async function query<R extends QueryResultRow = QueryResultRow>(text: string, params: readonly unknown[] = []): Promise<R[]> {
  return (await pool().query<R>(text, params as unknown[])).rows;
}

export type Tx = <R extends QueryResultRow = QueryResultRow>(text: string, params?: readonly unknown[]) => Promise<R[]>;

/** Runs `work` in one transaction on one connection. Anything thrown rolls it back. */
export async function transaction<T>(work: (q: Tx) => Promise<T>): Promise<T> {
  const client: PoolClient = await pool().connect();
  try {
    await client.query("BEGIN");
    const out = await work(async (text, params = []) => (await client.query(text, params as unknown[])).rows);
    await client.query("COMMIT");
    return out;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
