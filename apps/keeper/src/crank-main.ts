#!/usr/bin/env node
// `bop-crank`: the public crank loop. Anyone can run it.
//
// It is a loop over the SDK's `planCranks` and nothing else: ask the chain
// what a coin's vault needs done, send the first thing, ask again. It has
//   - no database (this file imports no repo and no pg),
//   - no rewards key and no role of any kind: every transaction it sends is
//     one any wallet may send, and the planner never returns an action that
//     needs a signer other than the sender,
//   - one keypair, from the file named by `--keypair` and from nowhere else.
//     It never reads the Solana CLI config, an environment variable or a
//     default path, so it cannot pick up a wallet nobody pointed it at.
//
// It cannot post reward rounds or take samples: those stay with the rewards
// key. It can pay out rounds that are already posted, from their published
// files, when `--epoch-files` names where to read them.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey, type VersionedTransaction } from "@solana/web3.js";
import {
  CRANK_KINDS,
  type CrankAction,
  type CrankKind,
  type CrankThresholds,
  type CrankTimelocks,
  type EpochAsset,
  type EpochFileSource,
  buildCrankTransaction,
  claimsFromEpochFile,
  getRewardEpoch,
  httpEpochFiles,
  listVaults,
  planCranks,
  simulateCrank,
} from "@bop/sdk";
import { NOTICE, clusterLabel } from "./chain.js";

export { NOTICE };
/** What this build is. Printed by `--help` and at the start of every run. */
export const PREVIEW = "devnet preview";

/** Most transactions one coin gets in one round, so a plan that never empties cannot spin. */
export const MAX_STEPS_PER_COIN = 16;
const DEFAULT_INTERVAL_SECS = 60;
/** Left in the wallet on top of what an action lends, for the fee. */
const FEE_ROOM_LAMPORTS = 100_000n;

export interface CrankOptions {
  rpc: string;
  programId: PublicKey;
  keypairPath: string;
  /** Empty: every vault of the program, listed again each round. */
  mints: PublicKey[];
  once: boolean;
  dryRun: boolean;
  intervalSecs: number;
  epochFilesUrl: string | null;
  saveEpochFilesDir: string | null;
  priorityFeeMicroLamports: number;
  thresholds: Partial<CrankThresholds>;
  timelocks: Partial<CrankTimelocks>;
}

export type ParsedArgs =
  | { kind: "help"; rpc: string | null }
  | { kind: "error"; message: string }
  | { kind: "run"; options: CrankOptions };

const VALUE_FLAGS = [
  "--rpc",
  "--program",
  "--keypair",
  "--mint",
  "--interval",
  "--epoch-files",
  "--save-epoch-files",
  "--priority-fee",
  "--min-collect",
  "--min-payout",
  "--latch-fallback-secs",
  "--rearm-cooldown-secs",
  "--trial-commit-window-secs",
] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];
const SWITCHES = ["--once", "--dry-run", "--help", "-h"] as const;

const isHttpUrl = (s: string): boolean => {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
};

/** Pure: what the command line asks for, or the one sentence that says why it cannot be done. */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const values = new Map<ValueFlag, string[]>();
  const switches = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if ((SWITCHES as readonly string[]).includes(a)) {
      switches.add(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = (eq > 0 ? a.slice(0, eq) : a) as ValueFlag;
    if (!VALUE_FLAGS.includes(name)) return { kind: "error", message: `bop-crank does not know the option ${a.startsWith("-") ? name : JSON.stringify(a)}` };
    const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
    if (value === undefined || value === "" || (eq <= 0 && value.startsWith("--"))) return { kind: "error", message: `${name} needs a value` };
    values.set(name, [...(values.get(name) ?? []), value]);
  }
  const one = (n: ValueFlag): string | null => values.get(n)?.at(-1) ?? null;
  if (switches.has("--help") || switches.has("-h")) {
    const rpc = one("--rpc");
    return { kind: "help", rpc: rpc && isHttpUrl(rpc) ? rpc : null };
  }

  // the keypair first: without one, nothing below matters
  const keypairPath = one("--keypair");
  if (!keypairPath) return { kind: "error", message: "bop-crank needs --keypair <file>: the wallet that signs and pays. It reads no other wallet, so without one it sends nothing" };
  const rpc = one("--rpc");
  if (!rpc) return { kind: "error", message: "bop-crank needs --rpc <url>. It has no default node and does not read the Solana CLI config" };
  if (!isHttpUrl(rpc)) return { kind: "error", message: "--rpc must be an http or https address" };
  const program = one("--program");
  if (!program) return { kind: "error", message: "bop-crank needs --program <id>: the vault program to crank" };
  const key = (text: string, flag: string): PublicKey | string => {
    try {
      return new PublicKey(text);
    } catch {
      return `${flag} is not an address: ${text.slice(0, 60)}`;
    }
  };
  const programId = key(program, "--program");
  if (typeof programId === "string") return { kind: "error", message: programId };
  const mints: PublicKey[] = [];
  for (const m of values.get("--mint") ?? []) {
    const k = key(m, "--mint");
    if (typeof k === "string") return { kind: "error", message: k };
    if (!mints.some((x) => x.equals(k))) mints.push(k);
  }

  const whole = (flag: ValueFlag, min: number, max: number): number | null | string => {
    const text = one(flag);
    if (text === null) return null;
    if (!/^\d{1,15}$/.test(text)) return `${flag} must be a whole number`;
    const n = Number(text);
    if (n < min || n > max) return `${flag} must be from ${min} to ${max}`;
    return n;
  };
  const numbers: Partial<Record<ValueFlag, number | null>> = {};
  const ranges: [ValueFlag, number, number][] = [
    ["--interval", 1, 86_400],
    ["--priority-fee", 0, 10_000_000],
    ["--min-collect", 0, 1e15],
    ["--min-payout", 0, 1e15],
    ["--latch-fallback-secs", 0, 31_536_000],
    ["--rearm-cooldown-secs", 0, 31_536_000],
    ["--trial-commit-window-secs", 0, 31_536_000],
  ];
  for (const [flag, min, max] of ranges) {
    const n = whole(flag, min, max);
    if (typeof n === "string") return { kind: "error", message: n };
    numbers[flag] = n;
  }

  const epochFilesUrl = one("--epoch-files");
  if (epochFilesUrl !== null && !isHttpUrl(epochFilesUrl)) return { kind: "error", message: "--epoch-files must be an http or https address" };
  const saveEpochFilesDir = one("--save-epoch-files");
  if (saveEpochFilesDir !== null && epochFilesUrl === null) return { kind: "error", message: "--save-epoch-files needs --epoch-files: it keeps a copy of the files read from there" };

  const thresholds: Partial<CrankThresholds> = {};
  if (numbers["--min-collect"] != null) thresholds.minCollect = BigInt(numbers["--min-collect"]);
  if (numbers["--min-payout"] != null) thresholds.minPayout = BigInt(numbers["--min-payout"]);
  const timelocks: Partial<CrankTimelocks> = {};
  if (numbers["--latch-fallback-secs"] != null) timelocks.latchFallbackSecs = numbers["--latch-fallback-secs"];
  if (numbers["--rearm-cooldown-secs"] != null) timelocks.rearmCooldownSecs = numbers["--rearm-cooldown-secs"];
  if (numbers["--trial-commit-window-secs"] != null) timelocks.trialCommitWindowSecs = numbers["--trial-commit-window-secs"];

  return {
    kind: "run",
    options: {
      rpc,
      programId,
      keypairPath,
      mints,
      once: switches.has("--once"),
      dryRun: switches.has("--dry-run"),
      intervalSecs: numbers["--interval"] ?? DEFAULT_INTERVAL_SECS,
      epochFilesUrl,
      saveEpochFilesDir,
      priorityFeeMicroLamports: numbers["--priority-fee"] ?? 0,
      thresholds,
      timelocks,
    },
  };
}

/** The line that says where the tool is pointed. `cluster` is a `clusterLabel`, or null when no node was asked. */
export function clusterLine(cluster: string | null): string {
  if (cluster === null) return "cluster: not asked yet (add --rpc <url> to --help and it names the cluster)";
  if (cluster === "devnet") return `cluster: devnet (${PREVIEW})`;
  if (cluster === "mainnet-beta") return `cluster: mainnet-beta. This build is a ${PREVIEW} and sends nothing there`;
  if (cluster === "unknown") return "cluster: unknown (the node did not answer)";
  return `cluster: ${cluster} (a local or private test cluster)`;
}

/** `--help`, line by line. Both notices are always in it, whatever the cluster. */
export function helpLines(cluster: string | null): string[] {
  return [
    "bop-crank: keeps a coin's vault moving. Any wallet can run it.",
    "",
    `This build is a ${PREVIEW}.`,
    clusterLine(cluster),
    NOTICE,
    "",
    "usage:",
    "  bop-crank --rpc <url> --program <id> --keypair <file> [--mint <mint>]... [--once] [--dry-run]",
    "            [--epoch-files <url>] [--save-epoch-files <dir>]",
    "",
    "  --rpc <url>               the node to read from and send to. No default.",
    "  --program <id>            the vault program.",
    "  --keypair <file>          the wallet that signs and pays every fee: a JSON file of 64 bytes.",
    "                            The only place a key is read from. Never the Solana CLI config.",
    "  --mint <mint>             a coin to crank. Repeat it for more. Without it: every vault of the program.",
    "  --once                    one round, then stop.",
    "  --dry-run                 plan and simulate only. Sends nothing.",
    `  --interval <seconds>      wait between rounds (default ${DEFAULT_INTERVAL_SECS}).`,
    "  --epoch-files <url>       where posted reward round files are published. With it, open claims get paid out.",
    "                            Every file is checked against the chain before it is used.",
    "  --save-epoch-files <dir>  keep a copy of every checked round file, so a mirror exists.",
    "  --priority-fee <n>        micro lamports per compute unit (default 0).",
    "  --min-collect <n>         collect once at least this many lamports wait (SOL coins).",
    "  --min-payout <n>          pay a team or platform share once it reaches this many lamports (SOL coins).",
    "  --latch-fallback-secs <n>, --rearm-cooldown-secs <n>, --trial-commit-window-secs <n>",
    "                            waiting periods of a test build of the program. Leave them out otherwise.",
    "",
    "What it sends: only transactions any wallet may send (collect, buy and burn, payouts, readings, claims",
    "from posted rounds, and the rest of the planner's list). The program decides every amount and every",
    "recipient. The wallet pays the network fee of each one and gets nothing for it.",
    "What it cannot do: post reward rounds or take samples. Those need the rewards key, which this tool never holds.",
    "It uses no database.",
  ];
}

/** The keypair in a file: a JSON array of 64 bytes. An error never repeats what the file held. */
export function readKeypairFile(file: string, readFile: (p: string) => string = (p) => fs.readFileSync(p, "utf8")): Keypair {
  let text: string;
  try {
    text = readFile(file);
  } catch {
    throw new Error("--keypair: that file cannot be read");
  }
  try {
    const arr: unknown = JSON.parse(text);
    if (!Array.isArray(arr) || arr.length !== 64 || !arr.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) throw new Error("shape");
    return Keypair.fromSecretKey(Uint8Array.from(arr as number[]));
  } catch {
    throw new Error("--keypair: that file is not a keypair (a JSON array of 64 bytes)");
  }
}

// ---- the loop --------------------------------------------------------------------------

/** Everything the loop touches outside itself, so a test can stand in for the chain. */
export interface CrankDeps {
  /** The wallet's lamports. */
  balance(): Promise<bigint>;
  /** The coins of this round. */
  mints(): Promise<PublicKey[]>;
  plan(mint: PublicKey, kinds: readonly CrankKind[], onSkip: (kind: CrankKind, reason: string) => void): Promise<CrankAction[]>;
  build(action: CrankAction): Promise<VersionedTransaction>;
  simulate(tx: VersionedTransaction): Promise<{ ok: boolean; payerDelta: bigint; events: string[]; error: string | null }>;
  /** Signs and sends, waits for it to land, returns the signature. The only thing here that spends. */
  send(tx: VersionedTransaction): Promise<string>;
  /** Called once a coin's round is over (the epoch-file mirror hangs here). */
  afterCoin?(mint: PublicKey): Promise<void>;
}

export interface RoundOptions {
  dryRun: boolean;
  maxSteps?: number;
}
export interface RoundResult {
  coins: number;
  planned: number;
  sent: number;
  failed: number;
}
type Write = (line: string) => void;

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
const describe = (a: CrankAction): string => {
  const parts: string[] = [];
  if (a.amount !== null) parts.push(`amount ${a.amount}`);
  if (a.lends > 0n) parts.push(`lends ${a.lends} lamports and gets them back`);
  for (const [k, v] of Object.entries(a.detail)) parts.push(`${k} ${v.length > 120 ? v.slice(0, 120) + "..." : v}`);
  return parts.length ? ` (${parts.join("; ")})` : "";
};

/**
 * One round over every coin. Live: plan, send the first action, plan again
 * (each plan is only good for the state it was read from), until the plan is
 * empty. An action that fails is left alone for the rest of the round. Dry
 * run: plan once, simulate every action, send nothing.
 */
export async function runRound(deps: CrankDeps, o: RoundOptions, write: Write): Promise<RoundResult> {
  const result: RoundResult = { coins: 0, planned: 0, sent: 0, failed: 0 };
  const maxSteps = o.maxSteps ?? MAX_STEPS_PER_COIN;
  let balance: bigint;
  let mints: PublicKey[];
  try {
    [balance, mints] = await Promise.all([deps.balance(), deps.mints()]);
  } catch (e) {
    write(`round skipped: the node could not be read (${why(e)})`);
    return result;
  }
  if (balance === 0n) write("the wallet holds no SOL. Every crank costs a network fee, so nothing can be planned or sent until it does");
  for (const mint of mints) {
    result.coins++;
    const coin = mint.toBase58();
    const out = new Set<CrankKind>();
    const onSkip = (kind: CrankKind, reason: string) => write(`${coin} ${kind}: left out of the plan (${reason.slice(0, 300)})`);
    for (let step = 0; step < maxSteps; step++) {
      const kinds = CRANK_KINDS.filter((k) => !out.has(k));
      let actions: CrankAction[];
      try {
        actions = await deps.plan(mint, kinds, onSkip);
      } catch (e) {
        write(`${coin}: no plan (${why(e)})`);
        result.failed++;
        break;
      }
      actions = actions.filter((a) => !out.has(a.kind));
      if (actions.length === 0) {
        if (step === 0) write(`${coin}: nothing to do`);
        break;
      }
      if (step === 0) result.planned += actions.length;
      // dry run: look at all of them once; live: only the first, then plan again
      for (const action of o.dryRun ? actions : actions.slice(0, 1)) {
        try {
          const tx = await deps.build(action);
          const sim = await deps.simulate(tx);
          if (!sim.ok) {
            write(`${coin} ${action.kind}: fails simulation, not sent (${sim.error ?? "no reason given"})`);
            out.add(action.kind);
            result.failed++;
            continue;
          }
          if (o.dryRun) {
            write(`${coin} ${action.kind}: would send${describe(action)}; the wallet's balance would change by ${sim.payerDelta} lamports. Dry run, nothing sent`);
            continue;
          }
          if (balance < action.lends + FEE_ROOM_LAMPORTS) {
            write(`${coin} ${action.kind}: not sent, the wallet holds ${balance} lamports and this needs ${action.lends + FEE_ROOM_LAMPORTS}`);
            out.add(action.kind);
            result.failed++;
            continue;
          }
          const signature = await deps.send(tx);
          result.sent++;
          balance += sim.payerDelta;
          write(`${coin} ${action.kind}: sent${describe(action)} ${signature}`);
        } catch (e) {
          write(`${coin} ${action.kind}: failed (${why(e)})`);
          out.add(action.kind);
          result.failed++;
        }
      }
      if (o.dryRun) break;
    }
    if (deps.afterCoin) await deps.afterCoin(mint).catch((e) => write(`${coin}: round files not saved (${why(e)})`));
  }
  return result;
}

/** Rounds until told to stop. `--once` is one round. */
export async function runLoop(deps: CrankDeps, o: RoundOptions & { once: boolean; intervalSecs: number; signal?: AbortSignal }, write: Write): Promise<RoundResult> {
  const total: RoundResult = { coins: 0, planned: 0, sent: 0, failed: 0 };
  for (;;) {
    const r = await runRound(deps, o, write);
    total.coins = r.coins;
    total.planned += r.planned;
    total.sent += r.sent;
    total.failed += r.failed;
    write(`round done: ${r.coins} coin${r.coins === 1 ? "" : "s"}, ${o.dryRun ? `${r.planned} planned, nothing sent` : `${r.sent} sent`}${r.failed ? `, ${r.failed} not done` : ""}`);
    if (o.once || o.signal?.aborted) return total;
    await new Promise<void>((resolve) => {
      const t = setTimeout(done, o.intervalSecs * 1000);
      function done() {
        clearTimeout(t);
        o.signal?.removeEventListener("abort", done);
        resolve();
      }
      o.signal?.addEventListener("abort", done, { once: true });
    });
    if (o.signal?.aborted) return total;
  }
}

// ---- reward round files ----------------------------------------------------------------

/**
 * Wraps an epoch-file source so every file it hands out can be kept. A file
 * is written only after `verify` has checked it against the chain (commitment
 * and merkle root), byte for byte as it was read, under
 * `<dir>/epoch-files/<mint>/<asset>/<epoch id>.json`: the layout the keeper
 * serves, so the folder can be put behind any web server and named with
 * `--epoch-files`.
 */
export function epochFileMirror(source: EpochFileSource, dir: string, verify: (mint: PublicKey, asset: EpochAsset, epochId: bigint, text: string) => Promise<boolean>, write: Write) {
  const seen = new Map<string, { mint: PublicKey; asset: EpochAsset; epochId: bigint; text: string }>();
  const done = new Set<string>();
  const fileOf = (mint: PublicKey, asset: EpochAsset, epochId: bigint) => path.join(dir, "epoch-files", mint.toBase58(), String(asset), `${epochId}.json`);
  const wrapped: EpochFileSource = async (mint, asset, epochId) => {
    const text = await source(mint, asset, epochId);
    const id = `${mint.toBase58()}/${asset}/${epochId}`;
    if (text !== null && !done.has(id)) seen.set(id, { mint, asset, epochId, text });
    return text;
  };
  const flush = async (mint: PublicKey): Promise<void> => {
    for (const [id, f] of [...seen]) {
      if (!f.mint.equals(mint)) continue;
      seen.delete(id);
      const file = fileOf(f.mint, f.asset, f.epochId);
      if (fs.existsSync(file)) {
        done.add(id);
        continue;
      }
      if (!(await verify(f.mint, f.asset, f.epochId, f.text))) {
        write(`${id}: round file does not match the chain, not saved`);
        continue;
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, f.text, { flag: "wx" });
      done.add(id);
      write(`${id}: round file checked against the chain and saved`);
    }
  };
  return { source: wrapped, flush };
}

// ---- the real thing ----------------------------------------------------------------------

/** The loop's hands on a real node. */
export function chainDeps(connection: Connection, signer: Keypair, o: CrankOptions, write: Write): CrankDeps {
  const cranker = signer.publicKey;
  let epochFiles: EpochFileSource | undefined = o.epochFilesUrl ? httpEpochFiles(o.epochFilesUrl) : undefined;
  let afterCoin: CrankDeps["afterCoin"];
  if (epochFiles && o.saveEpochFilesDir) {
    const mirror = epochFileMirror(
      epochFiles,
      o.saveEpochFilesDir,
      async (mint, asset, epochId, text) => {
        const epoch = await getRewardEpoch(connection, mint, epochId, { programId: o.programId, asset });
        if (!epoch) return false;
        try {
          claimsFromEpochFile(text, epoch);
          return true;
        } catch {
          return false;
        }
      },
      write,
    );
    epochFiles = mirror.source;
    afterCoin = mirror.flush;
  }
  return {
    balance: async () => BigInt(await connection.getBalance(cranker, "confirmed")),
    mints: async () => (o.mints.length ? o.mints : (await listVaults(connection, { programId: o.programId })).map((v) => v.mint)),
    plan: (mint, kinds, onSkip) => planCranks(connection, { programId: o.programId, mint, cranker, thresholds: o.thresholds, timelocks: o.timelocks, epochFiles, kinds, onSkip }),
    build: (action) => {
      // the planner promises it, and this is the one place a signature is made: check it
      for (const ix of action.instructions) for (const k of ix.keys) if (k.isSigner && !k.pubkey.equals(cranker)) throw new Error("the plan asks for a signer other than this wallet");
      return buildCrankTransaction(connection, { payer: cranker, action, priorityFeeMicroLamports: o.priorityFeeMicroLamports || undefined });
    },
    simulate: (tx) => simulateCrank(connection, tx, cranker, o.programId),
    send: async (tx) => {
      tx.sign([signer]);
      const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed" });
      const latest = await connection.getLatestBlockhash("confirmed");
      const r = await connection.confirmTransaction({ signature, ...latest }, "confirmed");
      if (r.value.err) throw new Error(`landed with an error: ${JSON.stringify(r.value.err)}`);
      return signature;
    },
    afterCoin,
  };
}

/** What `main` needs from outside: a node's cluster and the loop's hands. Tests pass their own. */
export interface CrankWorld {
  cluster(rpc: string): Promise<string>;
  deps(o: CrankOptions, signer: Keypair, write: Write): CrankDeps;
  readFile?(p: string): string;
  signal?: AbortSignal;
}
const realWorld: CrankWorld = {
  cluster: async (rpc) => clusterLabel(await new Connection(rpc, "confirmed").getGenesisHash().catch(() => null)),
  deps: (o, signer, write) => chainDeps(new Connection(o.rpc, "confirmed"), signer, o, write),
};

/**
 * The program. Returns the exit code: at once for `--help` without a node and
 * for anything it refuses, as a promise once it has a node to talk to.
 */
export function main(argv: readonly string[] = process.argv.slice(2), write: Write = (l) => process.stdout.write(l + "\n"), world: CrankWorld = realWorld): number | Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.kind === "help") {
    if (parsed.rpc === null) {
      for (const l of helpLines(null)) write(l);
      return 0;
    }
    return world.cluster(parsed.rpc).then((cluster) => {
      for (const l of helpLines(cluster)) write(l);
      return 0;
    });
  }
  const refuse = (message: string): number => {
    write(`${message}.`);
    write("bop-crank sends nothing. Run it with --help for the options.");
    write(NOTICE);
    return 1;
  };
  if (parsed.kind === "error") return refuse(parsed.message);
  const o = parsed.options;
  let signer: Keypair;
  try {
    signer = readKeypairFile(o.keypairPath, world.readFile);
  } catch (e) {
    return refuse(why(e));
  }
  return (async () => {
    const cluster = await world.cluster(o.rpc);
    write(`bop-crank, ${PREVIEW}. ${NOTICE}`);
    write(clusterLine(cluster));
    if (cluster === "mainnet-beta") {
      write("Stopping: this build does not run on mainnet-beta.");
      return 1;
    }
    if (cluster === "unknown") {
      write("Stopping: the node at --rpc did not answer, so nothing was sent.");
      return 1;
    }
    write(`wallet ${signer.publicKey.toBase58()} signs and pays. program ${o.programId.toBase58()}. ${o.mints.length ? `${o.mints.length} coin${o.mints.length === 1 ? "" : "s"}` : "every vault of the program"}.${o.dryRun ? " Dry run: nothing is sent." : ""}`);
    await runLoop(world.deps(o, signer, write), { dryRun: o.dryRun, once: o.once, intervalSecs: o.intervalSecs, signal: world.signal }, write);
    return 0;
  })();
}

/** True when this file is the program being run (also through the `bop-crank` link in node_modules/.bin), never when a test imports it. */
function startedAsProgram(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsProgram()) {
  const stop = new AbortController();
  for (const s of ["SIGINT", "SIGTERM"] as const) process.once(s, () => stop.abort());
  Promise.resolve(main(process.argv.slice(2), undefined, { ...realWorld, signal: stop.signal })).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(`bop-crank stopped: ${why(e)}\n`);
      process.exitCode = 1;
    },
  );
}
