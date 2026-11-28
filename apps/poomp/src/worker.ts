// Long-running process.  node src/worker.ts
//
// Does up to two things, depending on env:
//   PORT set                          serve POST /webhooks/render (signed Render deploy webhooks) and GET /healthz
//   POOMP_TICK_INTERVAL_MINUTES > 0   run a tick on that interval (instead of, or as well as, a cron job;
//                                     the tick lock makes running both harmless)
//
// Note for Render: a "background worker" has no public URL, so it cannot
// receive webhooks. Run this as a web service if you want deploy events, or as
// a background worker with only the interval if you do not.

import http from "node:http";
import { describeConfig, loadConfig, type Config } from "./config.ts";
import { buildBrain, buildCollectors, buildXClient, openStore } from "./runtime.ts";
import { safeError } from "./sanitize.ts";
import { killSwitchOn, tick } from "./scheduler.ts";
import { renderEventFromPayload, verifyRenderSignature } from "./sources/render.ts";
import type { Store } from "./store.ts";
import { signEvent } from "./trust.ts";

const MAX_BODY = 64 * 1024;

export function createWebhookServer(cfg: Config, store: Pick<Store, "addEvents" | "getState">, now: () => Date = () => new Date()): http.Server {
  return http.createServer((req, res) => {
    const send = (status: number, body: string) => {
      res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(body);
    };
    if (req.method === "GET" && req.url === "/healthz") return send(200, "ok");
    if (req.method !== "POST" || req.url !== "/webhooks/render") return send(404, "not found");
    // Not configured means: no usable secret, or no list of services whose deploys count.
    if (!cfg.renderWebhookSecret || cfg.renderServices.length === 0) return send(503, "webhook receiver is not configured");

    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) tooBig = true;
      else chunks.push(c);
    });
    req.on("end", () => {
      if (tooBig) return send(413, "too large");
      const raw = Buffer.concat(chunks).toString("utf8");
      const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
      const id = one(req.headers["webhook-id"]);
      const verdict = verifyRenderSignature(cfg.renderWebhookSecret!, { id, timestamp: one(req.headers["webhook-timestamp"]), signature: one(req.headers["webhook-signature"]) }, raw, now());
      // The body is only parsed after the signature is verified.
      if (!verdict.ok) return send(401, "bad signature");
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        return send(400, "bad json");
      }
      const event = renderEventFromPayload(payload, id ?? "", cfg.renderServices);
      if (!event) return send(200, "ignored");
      // While either kill switch is on nothing is stored, so no backlog is drafted the moment it is released.
      killSwitchOn(cfg, store)
        .then((on) => (on ? send(503, "kill switch is on") : store.addEvents([signEvent(event, cfg.operatorSecret)]).then(() => send(200, "ok"))))
        .catch(() => send(500, "could not store"));
    });
    req.on("error", () => send(400, "bad request"));
  });
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  console.log(`poomp worker ${JSON.stringify(describeConfig(cfg))}`);
  const { store, close: closeMain } = await openStore(cfg);
  const closers = [closeMain];
  const close = async () => {
    for (const c of closers) await c().catch(() => {});
  };
  let server: http.Server | null = null;
  let timer: NodeJS.Timeout | null = null;

  if (cfg.port !== null) {
    // The receiver gets its own connection so a webhook can never land inside a tick's transaction.
    const hook = await openStore(cfg);
    closers.push(hook.close);
    server = createWebhookServer(cfg, hook.store);
    server.listen(cfg.port, () => console.log(`listening on ${cfg.port}`));
  }
  if (cfg.tickIntervalMinutes > 0) {
    // setInterval does not wait for the previous run: without this flag a slow
    // tick would overlap the next one on the same database connection.
    let running = false;
    const run = async () => {
      if (running) return console.log("previous tick is still running: skipped");
      running = true;
      try {
        const s = await tick({ cfg, store, brain: buildBrain(cfg), x: buildXClient(cfg), collectors: buildCollectors(cfg), log: (l) => console.log(l) });
        console.log(`tick done ${JSON.stringify({ ...s, notes: undefined })}`);
      } catch (e) {
        console.error(`tick failed: ${safeError(e)}`);
      } finally {
        running = false;
      }
    };
    timer = setInterval(run, cfg.tickIntervalMinutes * 60_000);
    void run();
  }
  if (server === null && timer === null) {
    console.error("nothing to do: set PORT (webhook receiver) and/or POOMP_TICK_INTERVAL_MINUTES (tick loop)");
    await close();
    process.exit(1);
  }
  const stop = async () => {
    if (timer) clearInterval(timer);
    server?.close();
    await close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
}

if (import.meta.main) {
  // Only safeError() output is printed: see the note in tick.ts.
  main().catch((e) => {
    console.error(`poomp worker failed: ${safeError(e)}`);
    process.exit(1);
  });
}
