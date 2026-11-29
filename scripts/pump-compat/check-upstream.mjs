#!/usr/bin/env node
// Upstream diff for pump.fun's IDLs.
//
// THE ONLY SOURCE IS THE PUBLIC DOCS REPOSITORY, github.com/pump-fun/pump-public-docs
// (branch main, folder idl/). The on-chain Anchor IDL accounts of pump.fun's
// programs are stale on both clusters. This script never reads them, and
// nothing else in this repository may either.
//
// What it does: takes a source archive of that repository, compares its three
// IDL files with the copies vendored in packages/sdk/idl/pump/, and prints what
// was added, removed and changed (instructions, account layouts, types, events,
// errors) and whether any of it touches something this code base uses.
//
// What it does not do: it sends no transaction, talks to no Solana RPC, reads no
// key, and never runs, imports or unpacks to disk anything from the archive. The
// archive is read as bytes in memory. It changes no file in the repository; to
// take a new version in, run
//   node packages/sdk/scripts/gen-idl.mjs --vendor-archive <archive>
// and review the diff. It is not part of `npm test`.
//
// Usage:
//   node scripts/pump-compat/check-upstream.mjs
//       Downloads the public archive (read-only, no account) into a fresh temp
//       directory, compares, deletes the directory.
//   node scripts/pump-compat/check-upstream.mjs --archive <pump-public-docs.tar.gz>
//       Offline: compares an archive you already have. No network.
//   --keep   with a download: leave the archive in the temp directory and print its path
//
// Exit code: 0 same as vendored, 1 changed but nothing we use is touched,
// 2 something we use is touched, 3 the check itself could not run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PUMP_IDL_DIR,
  PUMP_IDL_FILES,
  PUMP_SOURCE_BRANCH,
  PUMP_SOURCE_REPO,
  PUMP_USED,
  idlFilesFromArchive,
  sha256Hex,
  structLayout,
} from "../../packages/sdk/scripts/gen-idl.mjs";

const ARCHIVE_URL = `https://codeload.${PUMP_SOURCE_REPO}/tar.gz/refs/heads/${PUMP_SOURCE_BRANCH}`;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const byName = (list) => new Map((list ?? []).map((x) => [x.name, x]));

/** Flat account list of an instruction: name plus the flags that decide how it must be passed. */
function accountRows(accounts, prefix = "") {
  return (accounts ?? []).flatMap((a) =>
    a.accounts ? accountRows(a.accounts, `${prefix}${a.name}.`) : [`${prefix}${a.name}${a.writable ? " writable" : ""}${a.signer ? " signer" : ""}${a.optional ? " optional" : ""}${a.address ? ` =${a.address}` : ""}`],
  );
}

function describeInstructionChange(before, after) {
  const notes = [];
  if (!same(before.discriminator, after.discriminator)) notes.push("discriminator changed");
  const a = accountRows(before.accounts);
  const b = accountRows(after.accounts);
  if (!same(a, b)) {
    notes.push(`accounts ${a.length} -> ${b.length}`);
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) if (a[i] !== b[i]) notes.push(`  account ${i}: ${a[i] ?? "(none)"} -> ${b[i] ?? "(none)"}`);
  }
  if (!same(before.args, after.args)) notes.push(`args ${JSON.stringify(before.args.map((x) => x.name))} -> ${JSON.stringify(after.args.map((x) => x.name))} (types may differ)`);
  if (!same(before.returns ?? null, after.returns ?? null)) notes.push("return type changed");
  if (notes.length === 0) notes.push("docs or PDA seed text only");
  return notes;
}

function layoutOrNull(idl, name) {
  try {
    return structLayout(idl, name);
  } catch {
    return null;
  }
}

function describeTypeChange(beforeIdl, afterIdl, name) {
  const a = layoutOrNull(beforeIdl, name);
  const b = layoutOrNull(afterIdl, name);
  if (!a || !b) return ["shape changed (not a plain struct on one side)"];
  const notes = [];
  if (a.size !== b.size) notes.push(`size ${a.size ?? "variable"} -> ${b.size ?? "variable"} bytes (with the 8 discriminator bytes)`);
  const fa = new Map(a.fields.map((f) => [f.name, f]));
  const fb = new Map(b.fields.map((f) => [f.name, f]));
  for (const f of b.fields) if (!fa.has(f.name)) notes.push(`  + ${f.name} @${f.offset ?? "?"} (${f.size ?? "variable"} bytes)`);
  for (const f of a.fields) if (!fb.has(f.name)) notes.push(`  - ${f.name} (was @${f.offset ?? "?"})`);
  for (const f of a.fields) {
    const g = fb.get(f.name);
    if (g && (g.offset !== f.offset || g.size !== f.size)) notes.push(`  ~ ${f.name} @${f.offset ?? "?"} -> @${g.offset ?? "?"}, ${f.size ?? "variable"} -> ${g.size ?? "variable"} bytes`);
  }
  if (notes.length === 0) notes.push("field types or docs changed, offsets the same");
  return notes;
}

/** Names of the types a type refers to, followed all the way down. */
function reachableTypes(idl, roots) {
  const types = byName(idl.types);
  const seen = new Set();
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (node.defined?.name && !seen.has(node.defined.name)) {
      seen.add(node.defined.name);
      visit(types.get(node.defined.name)?.type);
    }
    for (const value of Object.values(node)) visit(value);
  };
  for (const root of roots) {
    if (!seen.has(root)) {
      seen.add(root);
      visit(types.get(root)?.type);
    }
  }
  return seen;
}

/** Compares one program's IDL. Returns printable lines and whether something we use is touched. */
export function diffIdl(name, before, after) {
  const used = PUMP_USED[name];
  const lines = [];
  let touched = false;
  const mark = (isUsed) => {
    if (isUsed) touched = true;
    return isUsed ? "  [WE USE THIS]" : "";
  };
  if (before.address !== after.address) {
    touched = true;
    lines.push(`program address ${before.address} -> ${after.address}  [WE USE THIS]`);
  }

  // instructions
  const ia = byName(before.instructions);
  const ib = byName(after.instructions);
  const usedIx = new Set(used.instructions);
  for (const n of ib.keys()) if (!ia.has(n)) lines.push(`+ instruction ${n}`);
  for (const n of ia.keys()) if (!ib.has(n)) lines.push(`- instruction ${n}${mark(usedIx.has(n))}`);
  for (const [n, x] of ia) {
    const y = ib.get(n);
    if (!y || same(x, y)) continue;
    const notes = describeInstructionChange(x, y);
    const real = !(notes.length === 1 && notes[0].startsWith("docs or PDA"));
    lines.push(`~ instruction ${n}${mark(usedIx.has(n) && real)}${used.cpi.includes(n) && real ? "  [THE VAULT PROGRAM CALLS THIS: programs/vault/src/pump.rs]" : ""}`);
    for (const note of notes) lines.push(`    ${note}`);
  }

  // types (account structs included): what we read by offset, and what our instructions and events carry
  const ta = byName(before.types);
  const tb = byName(after.types);
  const usedTypes = reachableTypes(before, [...used.types, ...used.events, ...used.accounts]);
  for (const ix of used.instructions) {
    const collect = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(collect);
      if (node.defined?.name) for (const t of reachableTypes(before, [node.defined.name])) usedTypes.add(t);
      for (const value of Object.values(node)) collect(value);
    };
    collect(ia.get(ix)?.args);
    collect(ia.get(ix)?.returns);
  }
  for (const n of tb.keys()) if (!ta.has(n)) lines.push(`+ type ${n}`);
  for (const n of ta.keys()) if (!tb.has(n)) lines.push(`- type ${n}${mark(usedTypes.has(n))}`);
  for (const [n, x] of ta) {
    const y = tb.get(n);
    if (!y || same(x, y)) continue;
    lines.push(`~ type ${n}${mark(usedTypes.has(n))}`);
    for (const note of describeTypeChange(before, after, n)) lines.push(`    ${note}`);
  }

  // account and event discriminators
  for (const [what, key, usedList] of [
    ["account", "accounts", used.accounts],
    ["event", "events", used.events],
  ]) {
    const a = byName(before[key]);
    const b = byName(after[key]);
    for (const n of b.keys()) if (!a.has(n)) lines.push(`+ ${what} ${n}`);
    for (const n of a.keys()) if (!b.has(n)) lines.push(`- ${what} ${n}${mark(usedList.includes(n))}`);
    for (const [n, x] of a) {
      const y = b.get(n);
      if (y && !same(x.discriminator, y.discriminator)) lines.push(`~ ${what} ${n}: discriminator changed${mark(usedList.includes(n))}`);
    }
  }

  // errors: every code feeds the error tables the site decodes with
  const ea = new Map((before.errors ?? []).map((e) => [e.code, e]));
  const eb = new Map((after.errors ?? []).map((e) => [e.code, e]));
  for (const [code, e] of eb) if (!ea.has(code)) lines.push(`+ error ${code} ${e.name}`);
  for (const [code, e] of ea) if (!eb.has(code)) lines.push(`- error ${code} ${e.name}${mark(true)}`);
  for (const [code, e] of ea) {
    const f = eb.get(code);
    if (f && f.name !== e.name) lines.push(`~ error ${code} ${e.name} -> ${f.name}${mark(true)}`);
    else if (f && f.msg !== e.msg) lines.push(`~ error ${code} ${e.name}: message text changed`);
  }

  if (lines.length === 0) lines.push("file bytes differ, but nothing in instructions, types, accounts, events or errors (formatting, docs or metadata only)");
  return { lines, touched };
}

async function download(dir) {
  const response = await fetch(ARCHIVE_URL, { redirect: "follow", headers: { "user-agent": "pump-compat-check" } });
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status} from ${ARCHIVE_URL}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_ARCHIVE_BYTES) throw new Error(`archive is ${bytes.length} bytes, more than this script accepts`);
  const file = path.join(dir, "pump-public-docs.tar.gz");
  fs.writeFileSync(file, bytes);
  return file;
}

async function main(argv) {
  let archivePath = null;
  let keep = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--archive") archivePath = argv[++i] ?? null;
    else if (argv[i] === "--keep") keep = true;
    else if (argv[i] === "--help" || argv[i] === "-h") {
      const text = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
      console.log(text.slice(text.indexOf("// Upstream diff"), text.indexOf("\nimport ")).replace(/^\/\/ ?/gm, ""));
      return 0;
    } else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (argv.includes("--archive") && !archivePath) throw new Error("--archive needs a path");

  console.log(`Source of truth: ${PUMP_SOURCE_REPO} (branch ${PUMP_SOURCE_BRANCH}), folder idl/. On-chain IDL accounts are never read.`);
  const source = JSON.parse(fs.readFileSync(path.join(PUMP_IDL_DIR, "SOURCE.json"), "utf8"));
  console.log(`Vendored: commit ${source.commit}, read ${source.fetchedAt}`);

  let tempDir = null;
  try {
    if (!archivePath) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pump-compat-"));
      console.log(`Downloading ${ARCHIVE_URL}`);
      archivePath = await download(tempDir);
    } else {
      console.log(`Offline: reading ${archivePath}`);
    }
    const upstream = idlFilesFromArchive(fs.readFileSync(archivePath));
    console.log(`Upstream: commit ${upstream.commit ?? "unknown (the archive carries no commit id)"}`);

    let changed = false;
    let touched = false;
    for (const file of PUMP_IDL_FILES) {
      const name = file.replace(/\.json$/, "");
      const vendoredBytes = fs.readFileSync(path.join(PUMP_IDL_DIR, file));
      const vendoredHash = sha256Hex(vendoredBytes);
      if (vendoredHash !== source.sha256[file]) throw new Error(`packages/sdk/idl/pump/${file} does not match SOURCE.json: the vendored copy was edited. Fix that first.`);
      const upstreamHash = sha256Hex(upstream.files[file]);
      console.log("");
      if (upstreamHash === vendoredHash) {
        console.log(`${file}: same as vendored (sha256 ${vendoredHash})`);
        continue;
      }
      changed = true;
      console.log(`${file}: CHANGED`);
      console.log(`  vendored sha256 ${vendoredHash}`);
      console.log(`  upstream sha256 ${upstreamHash}`);
      const result = diffIdl(name, JSON.parse(vendoredBytes.toString("utf8")), JSON.parse(upstream.files[file].toString("utf8")));
      for (const line of result.lines) console.log(`  ${line}`);
      if (result.touched) touched = true;
    }

    console.log("");
    if (!changed) {
      console.log("Result: upstream IDLs equal the vendored ones.");
      return 0;
    }
    if (touched) {
      console.log("Result: upstream changed and it touches something we use. Read the lines marked [WE USE THIS] before trading or launching against a cluster that runs the new build.");
      return 2;
    }
    console.log("Result: upstream changed, nothing we use is touched. Re-vendor when convenient.");
    return 1;
  } finally {
    if (tempDir) {
      if (keep) console.log(`Archive kept at ${archivePath}`);
      else fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`check-upstream: ${e instanceof Error ? e.message : e}`);
      process.exit(3);
    },
  );
}
