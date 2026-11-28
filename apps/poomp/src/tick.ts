// Cron entry point: run one tick and exit.  node src/tick.ts
import { describeConfig, loadConfig } from "./config.ts";
import { buildBrain, buildCollectors, buildXClient, openStore } from "./runtime.ts";
import { safeError } from "./sanitize.ts";
import { tick } from "./scheduler.ts";

// Nothing here may reach Node's default uncaught-exception printer: it dumps an
// error's properties, and a malformed DATABASE_URL error carries the whole
// string, password included. Only safeError() output is ever printed.
try {
  const cfg = loadConfig();
  console.log(`poomp tick ${JSON.stringify(describeConfig(cfg))}`);
  if (cfg.killSwitch) {
    console.log("kill switch is on: doing nothing");
  } else {
    const { store, close } = await openStore(cfg);
    try {
      const summary = await tick({ cfg, store, brain: buildBrain(cfg), x: buildXClient(cfg), collectors: buildCollectors(cfg), log: (l) => console.log(l) });
      console.log(`tick done ${JSON.stringify({ ...summary, notes: undefined })}`);
    } finally {
      await close().catch(() => {});
    }
  }
} catch (e) {
  console.error(`poomp tick failed: ${safeError(e)}`);
  process.exitCode = 1;
}
