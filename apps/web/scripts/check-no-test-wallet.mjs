// Proves a build does not contain the dev-only test wallet.
//   node scripts/check-no-test-wallet.mjs <dist dir>          must NOT contain it (devnet, mainnet, unset)
//   node scripts/check-no-test-wallet.mjs <dist dir> --expect must contain it (a localnet build)
// With no folder given it searches NEXT_DIST_DIR (the folder next.config.ts builds into), or .next.
// It searches every file the browser can be sent (<dist>/static) for the marker string that
// lib/wallet/test-wallet.ts puts on window, and for the wallet's name.
import fs from "node:fs";
import path from "node:path";

const given = process.argv.slice(2).find((a) => !a.startsWith("--"));
const dir = given ?? (process.env.NEXT_DIST_DIR || ".next");
const expect = process.argv.includes("--expect");
const NEEDLES = ["bop-test-wallet-localnet-only-marker", "test wallet (localnet only)", "__bopTestWallet"];
const root = path.join(dir, "static");
if (!fs.existsSync(root)) {
  console.error(`no build at ${root}`);
  process.exit(2);
}
const hits = [];
let files = 0;
(function walk(d) {
  for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (/\.(js|mjs|css|json|html|map|txt)$/.test(entry.name)) {
      files++;
      const text = fs.readFileSync(p, "utf8");
      for (const n of NEEDLES) if (text.includes(n)) hits.push(`${p}: ${n}`);
    }
  }
})(root);
if (expect) {
  if (hits.length === 0) { console.error(`expected the test wallet in ${root} (${files} files) and did not find it`); process.exit(1); }
  console.log(`test wallet present in ${root}, as expected for a localnet build (${hits.length} matches in ${files} files)`);
} else {
  if (hits.length > 0) { console.error(`the test wallet is in this build:\n${hits.join("\n")}`); process.exit(1); }
  console.log(`no test wallet in ${root} (${files} files searched)`);
}
