import { Connection } from "@solana/web3.js";
import { Chain } from "./chain.js";
import { describeConfig, loadConfig } from "./config.js";
import { startHealthServer } from "./health.js";
import { Keeper } from "./keeper.js";
import { createLogger, errorMessage } from "./log.js";
import { DryRepo, PgRepo, type Repo } from "./repo.js";

async function main(): Promise<void> {
  const cfg = loadConfig();
  const log = createLogger(cfg.logLevel, { service: "bop-keeper" });
  log.info("starting", describeConfig(cfg));
  if (cfg.dryRun) log.warn("DRY_RUN is on: transactions are simulated, never sent, and nothing is written to the database");

  const connection = new Connection(cfg.rpcUrl, { commitment: "confirmed" });
  const pg = cfg.databaseUrl ? PgRepo.connect(cfg.databaseUrl, cfg.databaseSsl) : null;
  const repo: Repo = cfg.dryRun ? new DryRepo(pg) : (pg as PgRepo);
  await repo.ping();

  const chain = new Chain({ connection, programId: cfg.programId, payer: cfg.keeper, dryRun: cfg.dryRun, priorityFeeMicroLamports: cfg.priorityFeeMicroLamports, log, confirmPollMs: cfg.confirmPollMs });
  const balance = BigInt(await connection.getBalance(cfg.keeper.publicKey, "confirmed"));
  if (balance < cfg.minKeeperBalanceLamports) log.warn("keeper balance is low", { balance, wanted: cfg.minKeeperBalanceLamports });
  // The rewards key pays the rent of every reward round it posts. When it is a wallet of its own it needs SOL of its
  // own: a dry one posts nothing, and on a coin with the stall rule that ends with the holders' money going to the burn.
  if (!cfg.rewardsKey.publicKey.equals(cfg.keeper.publicKey)) {
    const rewardsBalance = BigInt(await connection.getBalance(cfg.rewardsKey.publicKey, "confirmed"));
    if (rewardsBalance < cfg.minKeeperBalanceLamports) log.warn("rewards key balance is low: it pays the rent of every reward round it posts", { rewardsKey: cfg.rewardsKey.publicKey.toBase58(), balance: rewardsBalance, wanted: cfg.minKeeperBalanceLamports });
  }

  const keeper = new Keeper(cfg, chain, repo, log);
  const startedAt = new Date().toISOString();
  const longest = Math.max(...Object.values(cfg.intervals)) * 1000;
  const server = await startHealthServer(cfg.port, () => {
    // the loop stamps lastLoopAt at least once a second while idle; a long task (a big snapshot) may hold it for a while
    const staleMs = Date.now() - keeper.lastLoopAt;
    const ok = !keeper.isStopping && staleMs < Math.max(10 * 60_000, 3 * longest);
    // P0.12b: the pump.fun watch is a note, never a reason to answer 503
    const u = keeper.upstreamStatus;
    return {
      ok,
      body: {
        status: keeper.isStopping ? "stopping" : ok ? "ok" : "stalled",
        dryRun: cfg.dryRun,
        startedAt,
        keeper: cfg.keeper.publicKey.toBase58(),
        programId: cfg.programId.toBase58(),
        coins: keeper.coinCount,
        msSinceLoop: staleMs,
        upstreamChanged: u?.changed ?? null,
        upstreamConfigChanged: u?.configChanged ?? null,
        upstream: u,
        tasks: keeper.status,
      },
    };
  }, keeper.files);
  const addr = server.address();
  log.info("health endpoint listening", { port: typeof addr === "object" && addr ? addr.port : cfg.port, path: "/healthz", files: ["/epoch-files/<mint>/<asset>/<epoch id>.json", "/epoch-files/<mint>/index.json", "/samples/<mint>/<sample id>.bin", "/early/<mint>.json"] });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("shutting down", { signal });
    const clean = await keeper.stop();
    if (!clean) log.warn("a task was still running after the shutdown timeout; exiting anyway (its transaction, if any, is re-checked on the next start)");
    await new Promise<void>((r) => server.close(() => r()));
    await repo.close().catch((e) => log.warn("database close failed", { error: errorMessage(e) }));
    log.info("stopped");
    process.exit(clean ? 0 : 1);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (e) => log.error("unhandled rejection", { error: errorMessage(e) }));

  keeper.start();
}

main().catch((e) => {
  process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level: "error", msg: "keeper failed to start", error: errorMessage(e) }) + "\n");
  process.exit(1);
});
