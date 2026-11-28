// Probes the upload route of a LOCAL site (default http://localhost:3331) with good and bad uploads and prints what came back:
// EXIF stripping, resizing, a script dressed as a PNG, a wrong signer, changed contents, an old message, the per-wallet limit,
// the headers of the stored files, and the abuse cases: junk floods, parallel uploads against the per-wallet limit,
// replays, a wallet with no SOL, conditional requests and the pages' own security headers. Needs the dev stack and
// the site running (wallets are funded by airdrop on the local validator). Exits 1 if an abuse case is not held.
//   node test/e2e/upload-guards.mjs <a .jpg or .png to upload>
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import sharp from "sharp";
const SITE = process.env.SITE ?? "http://localhost:3331";
const RPC = process.env.NEXT_PUBLIC_RPC_URL ?? "http://127.0.0.1:8899";
if (!["localhost", "127.0.0.1"].includes(new URL(RPC).hostname)) throw new Error("this probe only airdrops on a validator on this machine");
const rpc = async (method, params) => (await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
async function fund(address) {
  await rpc("requestAirdrop", [address, 100_000_000]);
  for (let i = 0; i < 60; i++) { if (((await rpc("getBalance", [address, { commitment: "confirmed" }]))?.value ?? 0) > 0) return; await new Promise((r) => setTimeout(r, 250)); }
  throw new Error("the airdrop did not land");
}
if (!["localhost", "127.0.0.1"].includes(new URL(SITE).hostname)) throw new Error("this probe only runs against a site on this machine");
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const b58 = (bytes) => { let n = BigInt("0x" + Buffer.from(bytes).toString("hex")); let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const b of bytes) { if (b) break; s = "1" + s; } return s; };
const wallet = () => { const { publicKey, privateKey } = generateKeyPairSync("ed25519"); return { address: b58(publicKey.export({ format: "der", type: "spki" }).subarray(-32)), privateKey }; };
const CLUSTER = process.env.NEXT_PUBLIC_CLUSTER ?? "localnet";
const msg = (w, hash, t, site = SITE, cluster = CLUSTER) => `build on poomp: upload coin metadata\nsite: ${site}\ncluster: ${cluster}\nwallet: ${w}\ncontent: ${hash}\ntime: ${t}\nthis signature uploads a picture and a description. it moves no money and signs no transaction.`;
const content = (f, img) => createHash("sha256").update(Buffer.concat([Buffer.from(JSON.stringify([f.name, f.symbol, f.description])), Buffer.from([0]), img])).digest("hex");
async function post({ w = wallet(), fields = { name: "guard", symbol: "GRD", description: "d" }, image, signedImage = image, time = new Date().toISOString(), signer = w, type = "image/png", tamper, site, cluster, funded = true, headers }) {
  if (funded && !w.funded) { await fund(w.address); w.funded = true; }
  const m = msg(w.address, content(fields, signedImage), time, site, cluster);
  const form = new FormData();
  for (const [k, v] of Object.entries({ ...fields, ...(tamper ?? {}) })) form.set(k, v);
  form.set("message", m);
  form.set("signature", sign(null, Buffer.from(m), signer.privateKey).toString("base64"));
  form.set("image", new Blob([image], { type }), "x.png");
  const r = await fetch(`${SITE}/api/metadata`, { method: "POST", body: form, headers });
  return { status: r.status, body: await r.json(), retry: r.headers.get("retry-after") };
}
const png = await sharp({ create: { width: 2000, height: 1200, channels: 3, background: "#4ed290" } }).png().toBuffer();
const jpgExif = fs.readFileSync(process.argv[2]);
const out = {};
const ok = await post({ image: jpgExif });
out.exifUpload = ok.status;
const j = await fetch(ok.body.uri); const json = await j.json();
out.jsonHeaders = Object.fromEntries(["content-type", "cache-control", "x-content-type-options", "content-security-policy", "set-cookie", "access-control-allow-origin", "content-disposition"].map((h) => [h, j.headers.get(h)]));
out.json = json; out.uriLength = ok.body.uri.length;
const im = await fetch(json.image); const bytes = Buffer.from(await im.arrayBuffer());
out.imageHeaders = Object.fromEntries(["content-type", "cache-control", "x-content-type-options", "content-security-policy", "set-cookie", "cross-origin-resource-policy"].map((h) => [h, im.headers.get(h)]));
out.exifInUpload = jpgExif.includes("secret-exif-marker"); out.exifInStored = bytes.includes("secret-exif-marker");
out.wrongExt = (await fetch(json.image.replace(/\.jpg$/, ".png"))).status;
const big = await post({ image: png }); const bm = await sharp(Buffer.from(await (await fetch(big.body.image)).arrayBuffer())).metadata(); out.resized = `${bm.width}x${bm.height}`;
const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);
out.svgAsPng = await post({ image: svg });
const html = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("<html><script>alert(1)</script>")]);
out.fakePngWithHtml = await post({ image: html });
out.wrongSigner = await post({ image: png, signer: wallet() });
out.tamperedField = await post({ image: png, tamper: { name: "other name" } });
out.swappedImage = await post({ image: png, signedImage: jpgExif });
out.oldMessage = await post({ image: png, time: new Date(Date.now() - 10 * 60 * 1000).toISOString() });
out.longName = await post({ image: png, fields: { name: "x".repeat(33), symbol: "G", description: "" } });
const one = wallet(); const statuses = [];
for (let i = 0; i < 8; i++) { const img = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: i * 20, g: 9, b: 9 } } }).png().toBuffer(); const r = await post({ w: one, image: img }); statuses.push(r.status); if (r.status === 429) out.walletLimit = r; }
out.walletStatuses = statuses;
out.noForm = (await fetch(`${SITE}/api/metadata`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } })).status;
out.get = (await fetch(`${SITE}/api/metadata`)).status;

// ---- abuse cases: each one was a way to lock other people out, and each must hold ----
const fails = [];
const hold = (name, ok, got) => { out[name] = got; if (!ok) fails.push(`${name}: ${JSON.stringify(got)}`); };
const tiny = (n) => sharp({ create: { width: 8, height: 8, channels: 3, background: { r: n % 250, g: (n * 7) % 250, b: 99 } } }).png().toBuffer();

// 1. 40 junk requests (more than the old shared 30-a-minute bucket), then a real upload from another wallet and
//    another claimed address still goes through; so do 40 claim lookups followed by one more.
const junk = [];
for (let i = 0; i < 40; i++) junk.push((await fetch(`${SITE}/api/metadata`, { method: "POST", body: "x", headers: { "content-type": "text/plain" } })).status);
const afterJunk = await post({ image: await tiny(1), headers: { "x-forwarded-for": "198.51.100.77" } });
hold("uploadAfterJunkFlood", afterJunk.status === 201 && junk.every((s) => s === 415), { junk: [...new Set(junk)], upload: afterJunk.status, said: afterJunk.body.error });
const A = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const claims = [];
for (let i = 0; i < 41; i++) claims.push((await fetch(`${SITE}/api/claims?mint=${A}&holder=${A}`)).status);
hold("claimsAfterFlood", claims.every((s) => s === 200), [...new Set(claims)]);

// 2. twenty uploads from one wallet at the same moment: exactly the hourly limit get in, never more
const racer = wallet(); await fund(racer.address); racer.funded = true;
const images = await Promise.all(Array.from({ length: 20 }, (_, i) => tiny(100 + i)));
const raced = await Promise.all(images.map((image) => post({ w: racer, image })));
const accepted = raced.filter((r) => r.status === 201).length;
hold("parallelUploadsAccepted", accepted === 6 && raced.every((r) => r.status === 201 || r.status === 429), { accepted, statuses: raced.map((r) => r.status).sort().join(",") });

// 3. the same signed upload sent again: answered with the stored result, and not counted against the wallet
const victim = wallet(); await fund(victim.address); victim.funded = true;
const fixed = new Date().toISOString();
const once = await post({ w: victim, image: await tiny(200), time: fixed });
const replays = [];
for (let i = 0; i < 8; i++) replays.push(await post({ w: victim, image: await tiny(200), time: fixed }));
const fresh = await post({ w: victim, image: await tiny(201) });
hold("replay", once.status === 201 && replays.every((r) => r.status === 200 && r.body.uri === once.body.uri && r.body.repeat === true) && fresh.status === 201, { first: once.status, replays: [...new Set(replays.map((r) => r.status))], victimStillUploads: fresh.status });

// 4. a message signed for another site or another cluster is refused here
const otherSite = await post({ image: await tiny(210), site: "https://example.invalid" });
const otherCluster = await post({ image: await tiny(211), cluster: CLUSTER === "devnet" ? "localnet" : "devnet" });
hold("otherDeployment", otherSite.status === 401 && otherCluster.status === 401, { otherSite: otherSite.status, otherCluster: otherCluster.status, said: otherSite.body.error });

// 5. a wallet with no SOL cannot upload (when the server's minimum is on, which is the default)
const broke = await post({ image: await tiny(220), funded: false });
hold("emptyWallet", broke.status === 403, { status: broke.status, said: broke.body.error });

// 6. stored files answer conditional requests, the JSON does not carry the picture, and the thumbnail is small
const etag = j.headers.get("etag");
const again = await fetch(ok.body.uri, { headers: { "if-none-match": etag ?? "" } });
const thumb = await fetch(ok.body.uri.replace(/\.json$/, ".t.webp")); const thumbBytes = Buffer.from(await thumb.arrayBuffer()); const tm = thumb.ok ? await sharp(thumbBytes).metadata() : {};
hold("conditional", Boolean(etag) && again.status === 304 && (await again.arrayBuffer()).byteLength === 0, { etag, status: again.status });
hold("thumbnail", thumb.status === 200 && thumb.headers.get("content-type") === "image/webp" && tm.width === 96 && tm.height === 96 && thumbBytes.length < 20_000, { status: thumb.status, size: `${tm.width}x${tm.height}`, bytes: thumbBytes.length });

// 7. the site's own pages cannot be framed and carry a policy; the files and the API keep their own stricter ones
const page = await fetch(`${SITE}/launch`);
const csp = page.headers.get("content-security-policy") ?? "";
hold("pageHeaders", /frame-ancestors 'none'/.test(csp) && /object-src 'none'/.test(csp) && /base-uri 'self'/.test(csp) && page.headers.get("x-frame-options") === "DENY" && page.headers.get("x-content-type-options") === "nosniff" && page.headers.get("referrer-policy") === "strict-origin-when-cross-origin" && !page.headers.get("x-powered-by"),
  { csp, xfo: page.headers.get("x-frame-options"), nosniff: page.headers.get("x-content-type-options"), referrer: page.headers.get("referrer-policy"), poweredBy: page.headers.get("x-powered-by") });
hold("fileKeepsItsOwnPolicy", (j.headers.get("content-security-policy") ?? "").startsWith("default-src 'none'; sandbox") && !(j.headers.get("content-security-policy") ?? "").includes("script-src"), j.headers.get("content-security-policy"));

console.log(JSON.stringify(out, null, 1));
if (fails.length) { console.error(`\nNOT HELD (${fails.length}):\n${fails.join("\n")}`); process.exit(1); }
console.log("\nall abuse cases held");
