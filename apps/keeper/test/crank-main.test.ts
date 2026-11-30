// WP22: `bop-crank`, the public crank loop. No chain here: the loop's hands
// (`CrankDeps`) are stood in for, so every test below can count exactly what
// would have been sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, PublicKey, type VersionedTransaction } from "@solana/web3.js";
import { CRANK_KINDS, type CrankAction, type CrankKind } from "@bop/sdk";
import {
  MAX_STEPS_PER_COIN,
  NOTICE,
  PREVIEW,
  type CrankDeps,
  type CrankOptions,
  type CrankWorld,
  clusterLine,
  epochFileMirror,
  helpLines,
  main,
  parseArgs,
  readKeypairFile,
  runLoop,
  runRound,
} from "../src/crank-main.js";

const PROGRAM = Keypair.generate().publicKey;
const MINT_A = Keypair.generate().publicKey;
const MINT_B = Keypair.generate().publicKey;
const BASE = ["--rpc", "http://127.0.0.1:1", "--program", PROGRAM.toBase58(), "--keypair", "/nowhere/key.json"];
const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/crank-main.ts"), "utf8");

const run = (argv: string[]): CrankOptions => {
  const p = parseArgs(argv);
  assert.equal(p.kind, "run", p.kind === "error" ? p.message : "");
  return (p as { options: CrankOptions }).options;
};
const refusal = (argv: string[]): string => {
  const p = parseArgs(argv);
  assert.equal(p.kind, "error", `expected a refusal for ${argv.join(" ")}`);
  return (p as { message: string }).message;
};

const action = (kind: CrankKind, extra: Partial<CrankAction> = {}): CrankAction => ({ kind, instructions: [], computeUnits: 100_000, alone: false, lends: 0n, amount: null, detail: {}, ...extra });
const tx = (a: CrankAction) => ({ action: a }) as unknown as VersionedTransaction;

/** A stand-in chain: `plans` are handed out in order, then empty plans for ever. */
function fake(plans: CrankAction[][], o: { balance?: bigint; mints?: PublicKey[]; fails?: CrankKind[]; sendThrows?: CrankKind[] } = {}) {
  const calls = { plan: [] as { mint: string; kinds: readonly CrankKind[] }[], build: [] as CrankKind[], simulate: [] as CrankKind[], send: [] as CrankKind[] };
  const deps: CrankDeps = {
    balance: async () => o.balance ?? 1_000_000_000n,
    mints: async () => o.mints ?? [MINT_A],
    plan: async (mint, kinds) => {
      calls.plan.push({ mint: mint.toBase58(), kinds });
      return (plans.shift() ?? []).filter((a) => kinds.includes(a.kind));
    },
    build: async (a) => {
      calls.build.push(a.kind);
      return tx(a);
    },
    simulate: async (t) => {
      const kind = (t as unknown as { action: CrankAction }).action.kind;
      calls.simulate.push(kind);
      return o.fails?.includes(kind) ? { ok: false, payerDelta: 0n, events: [], error: "custom program error: 0x1" } : { ok: true, payerDelta: -5_000n, events: [], error: null };
    },
    send: async (t) => {
      const kind = (t as unknown as { action: CrankAction }).action.kind;
      calls.send.push(kind);
      if (o.sendThrows?.includes(kind)) throw new Error("blockhash not found\nlong tail");
      return `sig-${calls.send.length}`;
    },
  };
  return { deps, calls };
}

// ---- the command line ---------------------------------------------------------------------

test("arg parsing: the design's command line, with defaults", () => {
  const o = run(BASE);
  assert.equal(o.rpc, "http://127.0.0.1:1");
  assert.ok(o.programId.equals(PROGRAM));
  assert.equal(o.keypairPath, "/nowhere/key.json");
  assert.deepEqual(o.mints, [], "no --mint means every vault of the program");
  assert.deepEqual([o.once, o.dryRun, o.intervalSecs, o.epochFilesUrl, o.saveEpochFilesDir, o.priorityFeeMicroLamports], [false, false, 60, null, null, 0]);
  assert.deepEqual([o.thresholds, o.timelocks], [{}, {}], "nothing passed means the planner's own defaults");
});

test("arg parsing: repeated --mint, switches, --flag=value, numbers", () => {
  const o = run([
    ...BASE,
    "--mint", MINT_A.toBase58(), "--mint", MINT_B.toBase58(), "--mint", MINT_A.toBase58(),
    "--once", "--dry-run", "--interval=5", "--epoch-files", "https://files.example/base", "--save-epoch-files", "/tmp/x",
    "--priority-fee", "1000", "--min-collect", "1", "--min-payout=2", "--latch-fallback-secs", "4", "--rearm-cooldown-secs", "2", "--trial-commit-window-secs", "8",
  ]);
  assert.deepEqual(o.mints.map((m) => m.toBase58()), [MINT_A.toBase58(), MINT_B.toBase58()], "a coin named twice is cranked once");
  assert.deepEqual([o.once, o.dryRun, o.intervalSecs, o.epochFilesUrl, o.saveEpochFilesDir, o.priorityFeeMicroLamports], [true, true, 5, "https://files.example/base", "/tmp/x", 1000]);
  assert.deepEqual(o.thresholds, { minCollect: 1n, minPayout: 2n });
  assert.deepEqual(o.timelocks, { latchFallbackSecs: 4, rearmCooldownSecs: 2, trialCommitWindowSecs: 8 });
});

test("arg parsing: what it refuses, each with one plain sentence", () => {
  assert.match(refusal(["--rpc", "http://127.0.0.1:1", "--keypair", "k.json"]), /needs --program/);
  assert.match(refusal(["--program", PROGRAM.toBase58(), "--keypair", "k.json"]), /needs --rpc.*does not read the Solana CLI config/);
  assert.match(refusal([...BASE, "--rpc", "ftp://x"]), /--rpc must be an http or https address/);
  assert.match(refusal([...BASE, "--program", "not-a-key"]), /--program is not an address/);
  assert.match(refusal([...BASE, "--mint", "0OIl"]), /--mint is not an address/);
  assert.match(refusal([...BASE, "--interval", "0"]), /--interval must be from 1/);
  assert.match(refusal([...BASE, "--interval", "soon"]), /--interval must be a whole number/);
  assert.match(refusal([...BASE, "--priority-fee", "-1"]), /whole number/);
  assert.match(refusal([...BASE, "--mint"]), /--mint needs a value/);
  assert.match(refusal([...BASE, "--mint", "--once"]), /--mint needs a value/);
  assert.match(refusal([...BASE, "--epoch-files", "file:///etc"]), /--epoch-files must be an http or https address/);
  assert.match(refusal([...BASE, "--save-epoch-files", "/tmp/x"]), /--save-epoch-files needs --epoch-files/);
  assert.match(refusal([...BASE, "--rewards-keypair", "x"]), /does not know the option --rewards-keypair/);
  assert.match(refusal([...BASE, "stray"]), /does not know the option "stray"/);
  // nothing here can name a rewards key, a database or a wallet by any other route
  for (const flag of ["--database", "--database-url", "--rewards-key", "--secret", "--private-key", "--config"]) assert.match(refusal([...BASE, flag, "x"]), /does not know the option/);
});

test("it refuses to start without --keypair, at once, and says it sends nothing", () => {
  assert.match(refusal(["--rpc", "http://127.0.0.1:1", "--program", PROGRAM.toBase58()]), /needs --keypair <file>/);
  const out: string[] = [];
  let asked = 0;
  const world: CrankWorld = { cluster: async () => (asked++, "devnet"), deps: () => (asked++, fake([]).deps) };
  const code = main(["--rpc", "http://127.0.0.1:1", "--program", PROGRAM.toBase58(), "--mint", MINT_A.toBase58()], (l) => out.push(l), world);
  assert.equal(code, 1, "a number, not a promise: it never got as far as a node");
  assert.equal(asked, 0, "no node was asked and no loop was made");
  assert.match(out[0]!, /needs --keypair <file>/);
  assert.match(out.join("\n"), /sends nothing/);
  assert.ok(out.includes(NOTICE));
});

test("the keypair comes from the --keypair file only; a bad file is refused without repeating it", () => {
  const kp = Keypair.generate();
  const good = JSON.stringify([...kp.secretKey]);
  assert.equal(readKeypairFile("k.json", () => good).publicKey.toBase58(), kp.publicKey.toBase58());
  for (const bad of ["hunter2-not-a-key", "[1,2,3]", JSON.stringify([...kp.secretKey, 1]), JSON.stringify({ secret: "SECRETSECRET" }), JSON.stringify([...kp.secretKey].map((x, i) => (i === 0 ? 256 : x)))]) {
    assert.throws(
      () => readKeypairFile("k.json", () => bad),
      (e: Error) => /--keypair: that file is not a keypair/.test(e.message) && !e.message.includes("hunter2") && !e.message.includes("SECRET") && !e.message.includes("1,2,3"),
    );
  }
  assert.throws(() => readKeypairFile("/no/such/file.json"), /--keypair: that file cannot be read/);

  // through main: an unreadable file is a refusal before any node is asked
  const out: string[] = [];
  let asked = 0;
  const world: CrankWorld = { cluster: async () => (asked++, "devnet"), deps: () => (asked++, fake([]).deps), readFile: () => "nope" };
  assert.equal(main(BASE, (l) => out.push(l), world), 1);
  assert.equal(asked, 0);
  assert.match(out.join("\n"), /not a keypair/);
  assert.match(out.join("\n"), /sends nothing/);
});

test("the source: no database, no rewards key, no Solana CLI config, no environment, no default wallet path", () => {
  const code = src
    .split("\n")
    .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/*"))
    .join("\n");
  const imports = [...code.matchAll(/from "([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ["./chain.js", "@bop/sdk", "@solana/web3.js", "node:fs", "node:path", "node:url"], "no repo, no pg, no config, no keeper");
  for (const banned of ["process.env", "homedir", "id.json", ".config", "REWARDS_KEYPAIR", "DATABASE_URL", "solana config"]) assert.ok(!code.includes(banned), `the code never mentions ${banned}`);
  // the one file it reads is the one the caller named
  assert.equal([...code.matchAll(/readFileSync\(/g)].length, 1);
  // what chain.ts brings along must not open a database either
  const chain = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/chain.ts"), "utf8");
  assert.ok(!/from "(pg|\.\/repo\.js|\.\/config\.js|\.\/keeper\.js)"/.test(chain));
});

// ---- --help ---------------------------------------------------------------------------------

test("--help shows both notices, whatever it is pointed at, and sends nothing", async () => {
  const out: string[] = [];
  let deps = 0;
  const world = (cluster: string): CrankWorld => ({ cluster: async () => cluster, deps: () => (deps++, fake([]).deps) });
  assert.equal(main(["--help"], (l) => out.push(l), world("devnet")), 0, "no node named: answered at once");
  assert.equal(main(["-h"], () => {}, world("devnet")), 0);
  assert.ok(out.includes(NOTICE));
  assert.equal(NOTICE, "Not affiliated with pump.fun");
  assert.equal(PREVIEW, "devnet preview");
  assert.ok(out.some((l) => l.includes("devnet preview")));
  assert.ok(out.some((l) => l.startsWith("cluster: not asked yet")));

  // with a node, the cluster line comes from the cluster it is pointed at
  for (const [cluster, expected] of [
    ["devnet", "cluster: devnet (devnet preview)"],
    ["local", "cluster: local (a local or private test cluster)"],
    ["mainnet-beta", "cluster: mainnet-beta. This build is a devnet preview and sends nothing there"],
    ["unknown", "cluster: unknown (the node did not answer)"],
  ] as const) {
    const lines: string[] = [];
    // --help wins over everything else on the line, a missing keypair included
    const code = await main(["--rpc", "http://127.0.0.1:1", "--mint", MINT_A.toBase58(), "--help"], (l) => lines.push(l), world(cluster));
    assert.equal(code, 0);
    assert.ok(lines.includes(expected), `${cluster}: ${lines[3]}`);
    assert.equal(clusterLine(cluster), expected);
    assert.ok(lines.includes(NOTICE), `${cluster}: the notice`);
    assert.ok(lines.join("\n").includes("devnet preview"), `${cluster}: the preview label`);
  }
  assert.equal(deps, 0, "--help never builds the loop");

  // every option the parser takes is in the help, and the help names no option the parser refuses
  const help = helpLines(null).join("\n");
  for (const flag of ["--rpc", "--program", "--keypair", "--mint", "--once", "--dry-run", "--interval", "--epoch-files", "--save-epoch-files", "--priority-fee", "--min-collect", "--min-payout", "--latch-fallback-secs", "--rearm-cooldown-secs", "--trial-commit-window-secs"]) assert.ok(help.includes(flag), `help lists ${flag}`);
  for (const flag of new Set(help.match(/--[a-z][a-z-]+/g))) {
    const unknown = (argv: string[]) => {
      const p = parseArgs(argv);
      return p.kind === "error" && /does not know/.test(p.message);
    };
    // a switch takes no value, every other option takes one
    assert.ok(!unknown([...BASE, flag]) || !unknown([...BASE, flag, "7"]), `help names ${flag}, which the parser knows`);
  }
});

test("every line it can print keeps the copy rules: no long dashes, no price talk, no banned word", () => {
  const strings = [...src.matchAll(/(["`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2]!).join("\n") + "\n" + helpLines("devnet").join("\n");
  assert.ok(!/[–—]/.test(src), "no en or em dash anywhere in the file");
  assert.ok(!/retard/i.test(src));
  for (const w of [/\bprofit/i, /\bmoon/i, /\bpump it/i, /\bcheap/i, /\bguarantee/i, /\bearn\b/i, /\breward(s)? you\b/i, /\btip\b/i, /\bpoints?\b/i]) assert.ok(!w.test(strings), `no ${w}`);
});

// ---- the loop -------------------------------------------------------------------------------

test("dry run: plans once, simulates everything, sends nothing", async () => {
  const out: string[] = [];
  const f = fake([[action("collect", { amount: 7n, detail: { why: "fees wait" } }), action("buyback", { lends: 10_000_000n }), action("pay_platform")], [action("collect")]], { fails: ["pay_platform"] });
  const r = await runRound(f.deps, { dryRun: true }, (l) => out.push(l));
  assert.deepEqual(f.calls.send, [], "nothing was sent");
  assert.equal(f.calls.plan.length, 1, "nothing changed, so there is nothing to plan again");
  assert.deepEqual(f.calls.simulate, ["collect", "buyback", "pay_platform"]);
  assert.deepEqual(r, { coins: 1, planned: 3, sent: 0, failed: 1 });
  assert.match(out[0]!, new RegExp(`^${MINT_A.toBase58()} collect: would send \\(amount 7; why fees wait\\); the wallet's balance would change by -5000 lamports\\. Dry run, nothing sent$`));
  assert.match(out[1]!, /buyback: would send \(lends 10000000 lamports and gets them back\)/);
  assert.match(out[2]!, /pay_platform: fails simulation, not sent \(custom program error: 0x1\)/);

  // a dry run of an empty wallet still sends nothing and says why nothing can be planned
  const empty = fake([[action("collect")]], { balance: 0n });
  const lines: string[] = [];
  await runRound(empty.deps, { dryRun: true }, (l) => lines.push(l));
  assert.deepEqual(empty.calls.send, []);
  assert.match(lines[0]!, /holds no SOL/);
});

test("dry run through main: --dry-run --once reaches the loop and still sends nothing", async () => {
  const kp = Keypair.generate();
  const out: string[] = [];
  const f = fake([[action("collect")], [action("collect")]], { mints: [MINT_A, MINT_B] });
  let got: CrankOptions | null = null;
  const world: CrankWorld = {
    cluster: async () => "local",
    deps: (o, signer) => {
      got = o;
      assert.equal(signer.publicKey.toBase58(), kp.publicKey.toBase58(), "the loop signs with the --keypair wallet");
      return f.deps;
    },
    readFile: (p) => (assert.equal(p, "/nowhere/key.json"), JSON.stringify([...kp.secretKey])),
  };
  assert.equal(await main([...BASE, "--dry-run", "--once"], (l) => out.push(l), world), 0);
  assert.ok(got!.dryRun && got!.once);
  assert.deepEqual(f.calls.send, []);
  assert.deepEqual(f.calls.simulate, ["collect", "collect"]);
  assert.equal(out[0], `bop-crank, devnet preview. ${NOTICE}`, "a run opens with both notices too");
  assert.equal(out[1], "cluster: local (a local or private test cluster)");
  assert.match(out[2]!, new RegExp(`^wallet ${kp.publicKey.toBase58()} signs and pays\\..*every vault of the program\\. Dry run: nothing is sent\\.$`));
  assert.equal(out.at(-1), "round done: 2 coins, 2 planned, nothing sent");
  assert.ok(!out.join("\n").includes(String(kp.secretKey[0]) + "," + String(kp.secretKey[1]) + ","), "the key is never printed");
});

test("main stops before the loop on mainnet-beta and when the node does not answer", async () => {
  const kp = Keypair.generate();
  for (const [cluster, line] of [["mainnet-beta", /does not run on mainnet-beta/], ["unknown", /did not answer, so nothing was sent/]] as const) {
    let made = 0;
    const out: string[] = [];
    const world: CrankWorld = { cluster: async () => cluster, deps: () => (made++, fake([[action("collect")]]).deps), readFile: () => JSON.stringify([...kp.secretKey]) };
    assert.equal(await main([...BASE, "--once"], (l) => out.push(l), world), 1);
    assert.equal(made, 0, `${cluster}: the loop was never made`);
    assert.match(out.join("\n"), line);
  }
});

test("live: sends the first action, plans again, and stops when the plan is empty", async () => {
  const out: string[] = [];
  const f = fake([[action("collect"), action("buyback")], [action("buyback"), action("pay_platform")], [action("pay_platform")], []]);
  const r = await runRound(f.deps, { dryRun: false }, (l) => out.push(l));
  assert.deepEqual(f.calls.send, ["collect", "buyback", "pay_platform"], "one action per plan, in the plan's order");
  assert.equal(f.calls.plan.length, 4);
  assert.deepEqual(r, { coins: 1, planned: 2, sent: 3, failed: 0 });
  assert.match(out[0]!, /collect: sent sig-1$/);
  for (const p of f.calls.plan) assert.deepEqual(p.kinds, [...CRANK_KINDS], "nothing failed, so every kind stays asked for");
});

test("live: an action that fails is left alone for the rest of the round, and the rest still goes out", async () => {
  const out: string[] = [];
  const plans = [[action("collect"), action("buyback")], [action("collect"), action("buyback")], [action("collect"), action("buyback"), action("observe_market")], [action("collect"), action("buyback")]];
  const f = fake(plans, { fails: ["collect"], sendThrows: ["buyback"] });
  const r = await runRound(f.deps, { dryRun: false }, (l) => out.push(l));
  assert.deepEqual(f.calls.simulate, ["collect", "buyback", "observe_market"]);
  assert.deepEqual(f.calls.send, ["buyback", "observe_market"], "the failing collect never went out; the buyback was tried once");
  assert.ok(!f.calls.plan[1]!.kinds.includes("collect") && f.calls.plan[1]!.kinds.includes("buyback"));
  assert.ok(!f.calls.plan[2]!.kinds.includes("buyback"));
  assert.deepEqual(r, { coins: 1, planned: 2, sent: 1, failed: 2 });
  assert.match(out[1]!, /buyback: failed \(blockhash not found\)$/, "one line of the error, no tail");
});

test("live: never more than the step cap for one coin, a short wallet does not send, and one coin's trouble does not stop the next", async () => {
  // a plan that never empties
  const endless = fake(Array.from({ length: 100 }, () => [action("observe_market")]));
  const r = await runRound(endless.deps, { dryRun: false }, () => {});
  assert.equal(endless.calls.send.length, MAX_STEPS_PER_COIN);
  assert.equal(r.sent, MAX_STEPS_PER_COIN);

  // 0.005 SOL cannot lend 0.01
  const out: string[] = [];
  const short = fake([[action("buyback", { lends: 10_000_000n }), action("collect")], [action("collect")], []], { balance: 5_000_000n });
  await runRound(short.deps, { dryRun: false }, (l) => out.push(l));
  assert.deepEqual(short.calls.send, ["collect"]);
  assert.match(out[0]!, /buyback: not sent, the wallet holds 5000000 lamports and this needs 10100000/);

  // the first coin's plan throws; the second is still cranked
  const two = fake([], { mints: [MINT_A, MINT_B] });
  let n = 0;
  two.deps.plan = async (mint) => {
    if (mint.equals(MINT_A)) throw new Error("this coin has no vault under that program id");
    return n++ === 0 ? [action("collect")] : [];
  };
  const lines: string[] = [];
  const rr = await runRound(two.deps, { dryRun: false }, (l) => lines.push(l));
  assert.deepEqual(two.calls.send, ["collect"]);
  assert.deepEqual(rr, { coins: 2, planned: 1, sent: 1, failed: 1 });
  assert.match(lines[0]!, new RegExp(`^${MINT_A.toBase58()}: no plan \\(this coin has no vault`));

  // the node is down: the round is skipped, not thrown
  const down = fake([[action("collect")]]);
  down.deps.balance = async () => {
    throw new Error("fetch failed");
  };
  const skipped: string[] = [];
  assert.deepEqual(await runRound(down.deps, { dryRun: false }, (l) => skipped.push(l)), { coins: 0, planned: 0, sent: 0, failed: 0 });
  assert.match(skipped[0]!, /round skipped: the node could not be read \(fetch failed\)/);
});

test("the loop: --once is one round; without it rounds repeat until it is told to stop", async () => {
  const once = fake([[action("collect")], [], [action("collect")]]);
  const out: string[] = [];
  await runLoop(once.deps, { dryRun: false, once: true, intervalSecs: 1 }, (l) => out.push(l));
  assert.deepEqual(once.calls.send, ["collect"]);
  assert.equal(out.at(-1), "round done: 1 coin, 1 sent");

  const stop = new AbortController();
  const many = fake([]);
  let rounds = 0;
  many.deps.mints = async () => {
    if (++rounds === 3) stop.abort();
    return [MINT_A];
  };
  const t0 = Date.now();
  await runLoop(many.deps, { dryRun: false, once: false, intervalSecs: 0.02, signal: stop.signal }, () => {});
  assert.equal(rounds, 3);
  // a stop during the wait ends it at once, not after the interval
  const stop2 = new AbortController();
  const waiting = runLoop(fake([]).deps, { dryRun: true, once: false, intervalSecs: 3600, signal: stop2.signal }, () => {});
  setTimeout(() => stop2.abort(), 20);
  await waiting;
  assert.ok(Date.now() - t0 < 5_000);
});

// ---- the round-file mirror -------------------------------------------------------------------

test("--save-epoch-files keeps only files that pass the chain check, byte for byte, in the layout the keeper serves", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bop-crank-test-"));
  try {
    const texts: Record<string, string | null> = { "0/1": '{"version":1,  "leaves":[]}\n', "0/2": '{"forged":true}', "1/1": null };
    let fetched = 0;
    let verified = 0;
    const out: string[] = [];
    const m = epochFileMirror(
      async (_mint, asset, id) => (fetched++, texts[`${asset}/${id}`] ?? null),
      dir,
      async (_mint, _asset, _id, text) => (verified++, !text.includes("forged")),
      (l) => out.push(l),
    );
    assert.equal(await m.source(MINT_A, 0, 1n), texts["0/1"], "the planner gets exactly what the source gave");
    assert.equal(await m.source(MINT_A, 0, 2n), texts["0/2"]);
    assert.equal(await m.source(MINT_A, 1, 1n), null);
    assert.equal(await m.source(MINT_B, 0, 1n), texts["0/1"]);
    const file = (mint: PublicKey, rest: string) => path.join(dir, "epoch-files", mint.toBase58(), rest);
    assert.ok(!fs.existsSync(file(MINT_A, "0/1.json")), "nothing is written before the check");
    await m.flush(MINT_A);
    assert.equal(fs.readFileSync(file(MINT_A, "0/1.json"), "utf8"), texts["0/1"], "the bytes the commitment was taken over");
    assert.ok(!fs.existsSync(file(MINT_A, "0/2.json")), "a file that fails the check is never saved");
    assert.ok(!fs.existsSync(file(MINT_B, "0/1.json")), "another coin's file waits for that coin's turn");
    assert.equal(verified, 2);
    assert.match(out.join("\n"), /0\/2: round file does not match the chain, not saved/);
    // seen again: not checked or written twice
    await m.source(MINT_A, 0, 1n);
    await m.flush(MINT_A);
    assert.equal(verified, 2);
    await m.flush(MINT_B);
    assert.ok(fs.existsSync(file(MINT_B, "0/1.json")));
    assert.equal(fetched, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
