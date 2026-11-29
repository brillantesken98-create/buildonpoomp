import http from "node:http";

export interface HealthSnapshot {
  ok: boolean;
  body: Record<string, unknown>;
}

export interface PublishedFile {
  contentType: string;
  body: string | Uint8Array;
  /** Default: immutable for a year. A list that grows (the epoch file index) or a file that is still to come sets its own. */
  cacheControl?: string;
}
/** Looks up a published file by URL path; null when there is none. */
export type FileLookup = (path: string) => Promise<PublishedFile | null>;

/**
 * GET /healthz: 200 while the loop is alive and its dependencies answer, 503 otherwise.
 * With `files`, also serves the published epoch inputs (read-only, public):
 *   /epoch-files/<mint>/<asset>/<epoch id>.json   the canonical epoch file
 *   /samples/<mint>/<sample id>.bin               one balance sample (40-byte records)
 *   /epoch-files/<mint>/index.json                every epoch file of a coin, for a mirror
 *   /early/<mint>.json                            the coin's early-window file
 * Everything else is 404.
 */
export function startHealthServer(port: number, snapshot: () => HealthSnapshot, files?: FileLookup): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (files && (req.method === "GET" || req.method === "HEAD") && (path.startsWith("/epoch-files/") || path.startsWith("/samples/") || path.startsWith("/early/"))) {
      files(path)
        .then((f) => {
          if (!f) {
            res.writeHead(404, { "content-type": "application/json" });
            res.end('{"error":"not found"}');
            return;
          }
          const body = typeof f.body === "string" ? Buffer.from(f.body, "utf8") : Buffer.from(f.body);
          // published files never change: an epoch's commitment and a sample's root are on record
          res.writeHead(200, { "content-type": f.contentType, "cache-control": f.cacheControl ?? "public, max-age=31536000, immutable", "access-control-allow-origin": "*", "content-length": body.length });
          res.end(req.method === "HEAD" ? undefined : body);
        })
        .catch(() => {
          res.writeHead(503, { "content-type": "application/json" });
          res.end('{"error":"unavailable"}');
        });
      return;
    }
    if ((req.method === "GET" || req.method === "HEAD") && (path === "/healthz" || path === "/")) {
      let snap: HealthSnapshot;
      try {
        snap = snapshot();
      } catch {
        snap = { ok: false, body: { status: "error" } };
      }
      const body = JSON.stringify(snap.body);
      res.writeHead(snap.ok ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store", "content-length": Buffer.byteLength(body) });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end('{"error":"not found"}');
  });
  server.requestTimeout = 5_000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, () => resolve(server));
  });
}
