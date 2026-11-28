import http from "node:http";

export interface HealthSnapshot {
  ok: boolean;
  body: Record<string, unknown>;
}

/** GET /healthz: 200 while the loop is alive and its dependencies answer, 503 otherwise. Everything else is 404. */
export function startHealthServer(port: number, snapshot: () => HealthSnapshot): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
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
