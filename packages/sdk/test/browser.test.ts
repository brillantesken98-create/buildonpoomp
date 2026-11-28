import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("dist/index.js bundles for the browser with no Node built-ins left in it", async (t) => {
  const entry = path.join(root, "dist/index.js");
  if (!fs.existsSync(entry)) return t.skip("dist/ not built (npm run build)");
  const r = await build({ entryPoints: [entry], bundle: true, platform: "browser", format: "esm", write: false, logLevel: "silent", metafile: true });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  const inputs = Object.keys(r.metafile.inputs);
  assert.ok(inputs.some((i) => i.includes("node_modules/buffer/")), "Buffer comes from the `buffer` package, not from Node");
  const out = r.outputFiles[0]!.text;
  assert.doesNotMatch(out, /from\s*"node:|require\("(node:)?(fs|path|os|child_process|net|tls|http|https|worker_threads)"\)/);
  const externals = Object.values(r.metafile.outputs).flatMap((o) => o.imports.filter((i) => i.external).map((i) => i.path));
  assert.deepEqual(externals, [], "nothing is left for the page to resolve");
  console.log(`      browser bundle: ${(out.length / 1024).toFixed(0)} KiB unminified`);
});
