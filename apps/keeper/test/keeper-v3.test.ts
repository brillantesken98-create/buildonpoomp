// WP16, the keeper's version 3 work: the heartbeat, who sent each event, the
// new event kinds, the hold that lapsed and the claim link past its deadline
// (one crank each), the payout that leaves a held slot alone, the dev lock's
// release, the stall fallbacks, the accrual reset after a stall release, and
// the two new public files.
//
// Two halves.
//  1. Always run: the real Keeper over a fake cluster (accounts encoded with
//     the program's own coder, so the SDK decodes them as it would on chain), a
//     fake chain that records what was simulated and what was sent, and a
//     database fake that records the writes. Nothing here can reach a network.
//  2. Run when TEST_DATABASE_URL is set (bash scripts/with-test-db.sh ...): the
//     real PgRepo against a throwaway PostgreSQL with every migration applied,
//     because "the accruals are zeroed in the same transaction" is a statement
//     about SQL. Skipped otherwise, and the skip says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import BN from "bn.js";
import pg from "pg";
import { Keypair, PublicKey, SystemProgram, type AccountInfo, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  BPF_UPGRADEABLE_LOADER_ID,
  HELD_STATUS,
  PUMP_AMM_PROGRAM_ID,
  PUMP_LAYOUT,
  PUMP_PROGRAM_ID,
  REWARDS_STALL_FLOOR_LAMPORTS,
  TRIAL_COMMIT_WINDOW_SECS,
  TRIAL_STATE,
  WSOL_MINT,
  bondingCurvePda,
  getProgram,
  getVaultState,
  heldSharePda,
  inboxPda,
  platformPda,
  programDataPda,
  tokenAta,
  vaultPda,
  type VaultEvent,
} from "@bop/sdk";
import { NOTICE, classifyAddresses, clusterLabel, feePayerOf, readCreatedSlot, readUpgradeRecord, type Chain, type TxResult } from "../src/chain.js";
import { loadConfig } from "../src/config.js";
import { Keeper, TASKS, eventToRow } from "../src/keeper.js";
import { createLogger } from "../src/log.js";
import { DryRepo, PgRepo, platformKeyChanges, platformKeys, type ClaimRow, type EventRow, type HeldShareRow, type NewEpoch, type PlatformRow, type PoolLike, type Queryable, type Repo } from "../src/repo.js";
import { main as crankMain } from "../src/crank-main.js";
import { earlyRound } from "../src/tasks/early.js";

const k = () => Keypair.generate().publicKey;
const PROGRAM = k();
const KEEPER = Keypair.generate();
const NOW = 1_800_000_000;
const env = { RPC_URL: "http://127.0.0.1:1", DATABASE_URL: "postgres://u@h/db", KEEPER_KEYPAIR: JSON.stringify([...KEEPER.secretKey]), BOP_VAULT_PROGRAM_ID: PROGRAM.toBase58() };
const quiet = createLogger("error", {}, () => {});

// ---- accounts, encoded the way the program writes them ---------------------------------
const anchor = getProgram({} as unknown as Connection, PROGRAM);
const coder = anchor.coder.accounts as unknown as { size(n: string): number; accountDiscriminator(n: string): Buffer; decode(n: string, b: Buffer): any; accountLayouts: Map<string, { layout: { encode(v: unknown, b: Buffer): number } }> };
type Acc = AccountInfo<Buffer>;
/** The account with every field zero, decoded, ready to have fields set. */
function blank(name: string): any {
  const b = Buffer.alloc(coder.size(name));
  coder.accountDiscriminator(name).copy(b);
  return coder.decode(name, b);
}
async function encoded(name: string, raw: unknown): Promise<Acc> {
  // the coder's own `encode` writes into a 1000-byte buffer, and a Vault is 1030: use its layout directly
  const body = Buffer.alloc(4096);
  const len = coder.accountLayouts.get(name)!.layout.encode(raw, body);
  const data = Buffer.alloc(Math.max(coder.size(name), 8 + len));
  coder.accountDiscriminator(name).copy(data, 0);
  body.copy(data, 8, 0, len);
  return { owner: PROGRAM, data, executable: false, lamports: 1_000_000, rentEpoch: 0 };
}
const bn = (n: number | bigint) => new BN(n.toString());
/** The log lines of a transaction in which the program emitted one event (discriminator, then the fields in Borsh). */
function eventLogs(name: string, data: unknown): string[] {
  const ev = (anchor.idl.events ?? []).find((e) => e.name.toLowerCase() === name.toLowerCase());
  if (!ev) throw new Error(`no event ${name} in the IDL`);
  const body = (anchor.coder.types as unknown as { encode(n: string, d: unknown): Buffer }).encode(ev.name, data);
  const bytes = Buffer.concat([Buffer.from(ev.discriminator), body]);
  return [`Program ${PROGRAM.toBase58()} invoke [1]`, `Program data: ${bytes.toString("base64")}`, `Program ${PROGRAM.toBase58()} success`];
}
const wallet = (): Acc => ({ owner: SystemProgram.programId, data: Buffer.alloc(0), executable: false, lamports: 1, rentEpoch: 0 });

/** A bound SOL vault with a 50 / 30 / 20 split and whatever `edit` sets on top. */
async function vaultAccount(mint: PublicKey, edit: (raw: any) => void = () => {}): Promise<Acc> {
  const raw = blank("vault");
  raw.mint = mint;
  raw.authority = k();
  raw.creatorWallet = k();
  raw.createdAt = bn(NOW - 86_400);
  raw.active = true;
  raw.quoteMint = WSOL_MINT;
  raw.quoteTokenProgram = TOKEN_PROGRAM_ID;
  raw.quoteKind = 0;
  raw.quoteDecimals = 9;
  raw.seed = bn(30_000_000_000n);
  raw.platformFeeBps = 100;
  for (const sp of raw.splits) Object.assign(sp, { buybackBps: 5000, holdersBps: 3000, creatorBps: 2000, reserveBps: 0 });
  raw.buybackMaxSpend = bn(1_000_000_000n);
  raw.buybackMinIntervalSecs = bn(60);
  raw.nextEpoch = bn(1);
  raw.nextDevEpoch = bn(1);
  edit(raw);
  return encoded("vault", raw);
}
function setTeam(raw: any, members: { wallet: PublicKey; bps: number; owed?: bigint }[]) {
  raw.teamLen = members.length;
  members.forEach((m, i) => {
    raw.team[i] = { wallet: m.wallet, bps: m.bps };
    raw.teamOwed[i] = bn(m.owed ?? 0n);
  });
}
async function heldShareAccount(mint: PublicKey, slot: number, o: { status: number; deadline: number; wallet?: PublicKey }): Promise<Acc> {
  const raw = blank("heldShare");
  Object.assign(raw, { vault: vaultPda(PROGRAM, mint), mint, payer: k(), claimKey: k(), wallet: o.wallet ?? PublicKey.default, slot, kind: 1, status: o.status, deadlineTs: bn(o.deadline), createdAt: bn(NOW - 1000), claimedAt: bn(o.wallet ? NOW - 5 : 0) });
  return encoded("heldShare", raw);
}
async function platformAccount(over: Record<string, unknown> = {}): Promise<Acc> {
  const raw = blank("platform");
  Object.assign(raw, { admin: k(), guardian: k(), treasury: k(), rewardsAuthority: KEEPER.publicKey, platformFeeBps: 100, minClaimWindowSecs: bn(5), allowedQuoteKinds: 3, ...over });
  return encoded("platform", raw);
}
/** A Token-2022 account of `mint`: enough of it for the holder snapshot (mint, owner, amount). */
function tokenAccount(mint: PublicKey, owner: PublicKey, amount: bigint): Acc {
  const d = Buffer.alloc(165);
  mint.toBuffer().copy(d, 0);
  owner.toBuffer().copy(d, 32);
  d.writeBigUInt64LE(amount, 64);
  return { owner: TOKEN_2022_PROGRAM_ID, data: d, executable: false, lamports: 2_039_280, rentEpoch: 0 };
}

// ---- the cluster: reads accounts, and has no method that could send anything -------------
class FakeConn {
  accounts = new Map<string, Acc>();
  signatures = new Map<string, { signature: string; slot: number; err: unknown; blockTime?: number }[]>();
  transactions = new Map<string, unknown>();
  slot = 5_000;
  time = NOW;
  put(key: PublicKey, a: Acc): this {
    this.accounts.set(key.toBase58(), a);
    return this;
  }
  private get(key: PublicKey): Acc | null {
    return this.accounts.get(key.toBase58()) ?? null;
  }
  async getAccountInfo(key: PublicKey) {
    return this.get(key);
  }
  async getAccountInfoAndContext(key: PublicKey) {
    return { context: { slot: this.slot }, value: this.get(key) };
  }
  async getMultipleAccountsInfo(keys: PublicKey[]) {
    return keys.map((x) => this.get(x));
  }
  async getMultipleAccountsInfoAndContext(keys: PublicKey[]) {
    return { context: { slot: this.slot }, value: keys.map((x) => this.get(x)) };
  }
  async getProgramAccounts(owner: PublicKey, cfg: { filters?: { memcmp?: { offset: number; bytes: string }; dataSize?: number }[]; dataSlice?: { offset: number; length: number }; withContext?: boolean } = {}) {
    const out: { pubkey: PublicKey; account: Acc }[] = [];
    for (const [key, a] of this.accounts) {
      if (!a.owner.equals(owner)) continue;
      const ok = (cfg.filters ?? []).every((f) => (f.dataSize !== undefined ? a.data.length === f.dataSize : f.memcmp ? memcmpBs58(a.data, f.memcmp) : true));
      if (!ok) continue;
      out.push({ pubkey: new PublicKey(key), account: cfg.dataSlice ? { ...a, data: a.data.subarray(cfg.dataSlice.offset, cfg.dataSlice.offset + cfg.dataSlice.length) } : a });
    }
    return cfg.withContext ? { context: { slot: this.slot }, value: out } : out;
  }
  async getSlot() {
    return this.slot;
  }
  async getBlockTime() {
    return this.time;
  }
  async getGenesisHash() {
    return "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
  }
  async getBalance() {
    return 10_000_000_000;
  }
  async getMinimumBalanceForRentExemption() {
    return 890_880;
  }
  async getSignaturesForAddress(key: PublicKey, o: { until?: string; before?: string } = {}) {
    // newest first, like a node; `until` is exclusive
    const all = [...(this.signatures.get(key.toBase58()) ?? [])].reverse();
    const from = o.before ? all.findIndex((x) => x.signature === o.before) + 1 : 0;
    const to = o.until ? all.findIndex((x) => x.signature === o.until) : -1;
    return all.slice(from, to === -1 ? undefined : to);
  }
  async getTransaction(signature: string) {
    return this.transactions.get(signature) ?? null;
  }
}
/** An 8-byte discriminator filter (Anchor's `all()`): the bytes are base58 of fewer than 32 bytes. */
function memcmpBs58(data: Buffer, f: { offset: number; bytes: string }): boolean {
  const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const ch of f.bytes) n = n * 58n + BigInt(ALPHABET.indexOf(ch));
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of f.bytes) {
    if (ch !== "1") break;
    bytes.unshift(0);
  }
  return data.subarray(f.offset, f.offset + bytes.length).equals(Buffer.from(bytes));
}

// ---- the chain: records what was simulated and what was sent -----------------------------
const ixName = (ix: TransactionInstruction): string => (ix.programId.equals(PROGRAM) ? ((anchor.coder.instruction as unknown as { decode(d: Buffer): { name: string } | null }).decode(ix.data)?.name ?? "?") : ix.programId.toBase58());
function fakeChain(conn: FakeConn, o: { failSim?: string[]; simLogs?: string[]; dryRun?: boolean; onSend?: (label: string) => void | Promise<void> } = {}) {
  const sent: { label: string; names: string[] }[] = [];
  const simulated: string[][] = [];
  let n = 0;
  const result = (ok: boolean, sim: boolean): TxResult => ({ ok, simulated: sim, signature: sim ? null : `sent-${++n}`, slot: conn.slot, logs: ok ? [] : (o.simLogs ?? []), events: [], error: ok ? null : "simulation failed", errorCode: null });
  const chain = {
    connection: conn as unknown as Connection,
    programId: PROGRAM,
    payer: KEEPER,
    dryRun: !!o.dryRun,
    sent,
    simulated,
    now: async () => conn.time,
    size: async () => 100,
    simulate: async (ixs: TransactionInstruction[]) => {
      const names = ixs.map(ixName);
      simulated.push(names);
      return result(!names.some((x) => (o.failSim ?? []).includes(x)), true);
    },
    send: async (label: string, ixs: TransactionInstruction[]) => {
      if (o.dryRun) return result(true, true);
      sent.push({ label, names: ixs.map(ixName) });
      await o.onSend?.(label);
      return result(true, false);
    },
  };
  return chain as typeof chain & Chain;
}

// ---- the database: records the writes ------------------------------------------------------
class MemRepo {
  writable = true;
  calls: [string, ...unknown[]][] = [];
  accruals = new Map<string, bigint>();
  resets: string[] = [];
  epochFiles: { asset: 0 | 1; epochId: bigint; commitment: string }[] = [];
  earlyFile: { commitment: string; body: string } | null = null;
  coinRows = new Map<string, { createdSlot: bigint | null }>();
  private note(name: string, ...args: unknown[]) {
    this.calls.push([name, ...args]);
  }
  of(name: string): unknown[][] {
    return this.calls.filter((c) => c[0] === name).map((c) => c.slice(1));
  }
  async listCoins() {
    return [...this.coinRows].map(([mint, r]) => ({ mint, name: "n", lastIndexedSignature: null, active: true, graduated: false, unsupportedReason: null, createdSlot: r.createdSlot }));
  }
  async upsertCoin(v: { mint: PublicKey }) {
    if (!this.coinRows.has(v.mint.toBase58())) this.coinRows.set(v.mint.toBase58(), { createdSlot: null });
  }
  async upsertMilestones() {}
  async setCoinMetadata() {}
  async recordRun(r: unknown) {
    this.note("recordRun", r);
  }
  async heartbeat(task: string, keeper: string, phase: string, error?: string | null) {
    this.note("heartbeat", task, keeper, phase, error ?? null);
  }
  async savePlatformState(p: PlatformRow) {
    this.note("savePlatformState", p);
    return 0;
  }
  async upsertHeldShares(mint: string, rows: readonly HeldShareRow[]) {
    this.note("upsertHeldShares", mint, rows);
  }
  async setCreatedSlot(mint: string, slot: bigint, source: string) {
    this.note("setCreatedSlot", mint, slot, source);
    this.coinRows.set(mint, { createdSlot: slot });
  }
  async pendingResets() {
    return this.resets;
  }
  async getAccruals() {
    return this.accruals;
  }
  async listOpenEpochs() {
    return [];
  }
  async listSamplePeriods() {
    return [];
  }
  async listSamples() {
    return [];
  }
  async insertSample(row: unknown) {
    this.note("insertSample", row);
  }
  async createPendingEpoch(e: NewEpoch, claims: ClaimRow[], accrualsAfter: Map<string, bigint> | null, file: { commitment: string; body: string } | null) {
    this.note("createPendingEpoch", e, claims, accrualsAfter, file);
  }
  async confirmEpoch() {}
  async abandonEpoch() {}
  async indexBatch(_mint: string, events: EventRow[]) {
    this.note("indexBatch", events);
    return events.length;
  }
  async listEpochFiles() {
    return this.epochFiles;
  }
  async getEarlyFile() {
    return this.earlyFile;
  }
  async getEpochFile() {
    return null;
  }
  async getSampleBody() {
    return null;
  }
  async pendingFeeCandidates() {
    return [];
  }
}
const asRepo = (r: MemRepo) => r as unknown as Repo;

/** A cluster with the platform account and one program record, plus whatever the test adds. */
async function cluster(platform: Record<string, unknown> = {}): Promise<FakeConn> {
  const conn = new FakeConn();
  conn.put(platformPda(PROGRAM), await platformAccount(platform));
  return conn;
}
const labels = (chain: { sent: { label: string }[] }) => chain.sent.map((s) => s.label);

// ============================================================================================
// 1. always run
// ============================================================================================

test("the task list after version 3, in the order one pass runs it", () => {
  assert.deepEqual([...TASKS], ["discover", "index", "trades", "early", "collect", "buyback", "payout", "sampling", "milestones", "rewards", "claims", "holders", "stall", "upstream"]);
  const c = loadConfig(env);
  assert.deepEqual([c.intervals.early, c.intervals.holders, c.intervals.stall], [30, 120, 3600]);
  for (const t of TASKS) assert.ok(c.intervals[t] >= 1, `${t} has an interval`);
});

test("new kinds: every version 3 event lands in one of the five new kinds with the amount that moved", () => {
  const mint = k();
  const ev = (name: string, data: Record<string, unknown>): VaultEvent => ({ name, index: 0, data: { mint, ...data } as VaultEvent["data"] });
  const row = (name: string, data: Record<string, unknown>) => eventToRow(ev(name, data), "sig", 9, 1_700_000_000, "PAYER");
  assert.deepEqual([row("StalledRewardsReleased", { amount: 70n, dueSince: 1n, stallSecs: 20 }).kind, row("StalledRewardsReleased", { amount: 70n }).lamports], ["stalled_release", 70n]);
  const burn = row("StalledDevTokensBurned", { milestoneIndex: 1, tokens: 500n });
  assert.deepEqual([burn.kind, burn.tokensBurned, burn.lamports], ["dev_stall_burn", 500n, null]);
  assert.equal(row("DevTokensReleased", { amount: 5n, creatorWallet: k() }).kind, "dev_release");
  assert.deepEqual([row("TrialStarted", { endTs: 5n, commitByTs: 9n }).kind, row("TrialStarted", {}).lamports], ["trial", null]);
  assert.deepEqual([row("TrialCommitted", { released: 11n, teamLen: 2, at: 3n }).kind, row("TrialCommitted", { released: 11n }).lamports], ["trial", 11n]);
  assert.deepEqual([row("TrialForfeited", { amount: 12n, reason: 1, at: 3n }).kind, row("TrialForfeited", { amount: 12n }).lamports], ["trial", 12n]);
  for (const name of ["HeldShareRegistered", "HeldShareClaimed", "HeldShareExpired", "HeldShareClosed"]) assert.equal(row(name, { slot: 1 }).kind, "held_share");
  assert.equal(row("HeldShareExpired", { slot: 1, moved: 44n }).lamports, 44n);
  // the moment a coin latches already has a row (Graduated): the dev clock starting in the same transaction is not a second one
  assert.equal(row("DevVestingStarted", { startTs: 1n }).kind, "other");
  // the old kinds are where they were
  assert.equal(row("FeesCollected", { amount: 3n }).kind, "collect");
});

test("fee payer: every event row carries the wallet that sent its transaction, and the claim key is never stored", () => {
  const mint = k();
  const claimKey = k();
  const held = k();
  const r = eventToRow({ name: "HeldShareRegistered", index: 2, data: { mint, slot: 3, heldShare: held, claimKey, deadlineTs: 99n } }, "sig", 1, null, "SENDER");
  assert.equal(r.feePayer, "SENDER");
  assert.deepEqual(Object.keys(r.data).sort(), ["deadlineTs", "heldShare", "mint", "slot"]);
  assert.ok(!JSON.stringify(r).includes(claimKey.toBase58()), "not even the public half of the claim key");
  assert.equal(eventToRow({ name: "FeesCollected", index: 0, data: { mint, amount: 1n } }, "s", 1, null).feePayer, null, "unknown stays unknown: the site then prints nothing");

  const payer = k();
  assert.equal(feePayerOf({ transaction: { message: { staticAccountKeys: [payer, k()] } } }), payer.toBase58(), "a versioned message");
  assert.equal(feePayerOf({ transaction: { message: { accountKeys: [payer] } } }), payer.toBase58(), "a legacy message");
  assert.equal(feePayerOf(null), null);
  assert.equal(feePayerOf({ transaction: { message: {} } }), null);
});

test("fee payer: the index task reads it from each transaction and hands it to the database with the event", async () => {
  const mint = k();
  const conn = await cluster();
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint));
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  await keeper.runTask("discover");
  const stranger = k();
  // a real event, encoded by the program's own coder, in a transaction a stranger paid for
  const logs = eventLogs("heldShareExpired", { mint, slot: 2, moved: bn(77) });
  conn.signatures.set(vaultPda(PROGRAM, mint).toBase58(), [{ signature: "tx-1", slot: 42, err: null, blockTime: NOW }]);
  conn.transactions.set("tx-1", { slot: 42, blockTime: NOW, meta: { logMessages: logs }, transaction: { message: { staticAccountKeys: [stranger, vaultPda(PROGRAM, mint)] } } });
  await keeper.runTask("index");
  const rows = repo.of("indexBatch").flatMap((c) => c[0] as EventRow[]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.eventName, rows[0]!.kind, rows[0]!.feePayer, rows[0]!.lamports], ["HeldShareExpired", "held_share", stranger.toBase58(), 77n]);
});

test("heartbeat: every task writes when it started and how it ended, with the fee wallet it ran as, and never fails because of it", async () => {
  const conn = await cluster();
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  assert.equal(await keeper.runTask("holders"), true);
  assert.deepEqual(repo.of("heartbeat"), [
    ["holders", KEEPER.publicKey.toBase58(), "start", null],
    ["holders", KEEPER.publicKey.toBase58(), "ok", null],
  ]);
  // a task that throws: started, then the error (and its text), never "ok"
  const broken = new MemRepo();
  (broken as unknown as { listCoins: () => Promise<never> }).listCoins = async () => {
    throw new Error("database down");
  };
  const k2 = new Keeper(loadConfig(env), fakeChain(conn), asRepo(broken), quiet);
  assert.equal(await k2.runTask("index"), false);
  assert.deepEqual(broken.of("heartbeat").map((h) => [h[0], h[2], h[3]]), [["index", "start", null], ["index", "error", "database down"]]);
  // a heartbeat that cannot be written is not a reason for the task to fail
  const mute = new MemRepo();
  (mute as unknown as { heartbeat: () => Promise<never> }).heartbeat = async () => {
    throw new Error("no such table");
  };
  assert.equal(await new Keeper(loadConfig(env), fakeChain(conn), asRepo(mute), quiet).runTask("early"), true);
  // DRY_RUN writes nothing at all
  const inner = new MemRepo();
  await new Keeper(loadConfig({ ...env, DRY_RUN: "true" }), fakeChain(conn, { dryRun: true }), new DryRepo(asRepo(inner)), quiet).runTask("holders");
  assert.deepEqual(inner.of("heartbeat"), []);
});

test("heartbeat: one statement whatever the phase, and a phase only moves its own column", async () => {
  const log: { text: string; params: unknown[] }[] = [];
  const query = async (text: string, params: unknown[] = []) => {
    log.push({ text, params });
    return { rows: [], rowCount: 0 };
  };
  const pool: PoolLike = { query, connect: async () => ({ query, release: () => {} }) as Queryable & { release(): void }, end: async () => {} };
  const repo = new PgRepo(pool);
  await repo.heartbeat("collect", "KEEPER", "start");
  await repo.heartbeat("collect", "KEEPER", "error", "x".repeat(900));
  assert.equal(log.length, 2);
  assert.match(log[0]!.text, /INSERT INTO keeper_heartbeat/);
  assert.match(log[0]!.text, /last_ok_at\s+= COALESCE\(EXCLUDED\.last_ok_at, keeper_heartbeat\.last_ok_at\)/, "a start does not erase the last good finish");
  assert.deepEqual(log[0]!.params, ["collect", "KEEPER", "start", null]);
  assert.equal((log[1]!.params[3] as string).length, 500, "a long error is cut, not stored whole");
});

test("discover sends one settle_trial for a hold whose collect window has passed, and one expire_held_share for a claim link past its deadline", async () => {
  const [lapsed, linkDue, linkOpen, running] = [k(), k(), k(), k()];
  const conn = await cluster();
  // a hold that ran out and that the creator did not collect in time
  conn.put(vaultPda(PROGRAM, lapsed), await vaultAccount(lapsed, (r) => Object.assign(r, { trialSecs: 3 * 86_400, trialState: TRIAL_STATE.running, trialEndTs: bn(NOW - TRIAL_COMMIT_WINDOW_SECS - 1), trialEscrowAmount: bn(9_000_000) })));
  // a hold still inside its collect window: the creator's call, nobody else's
  conn.put(vaultPda(PROGRAM, running), await vaultAccount(running, (r) => Object.assign(r, { trialSecs: 3 * 86_400, trialState: TRIAL_STATE.running, trialEndTs: bn(NOW - 10) })));
  // a team slot held for a claim link, past its deadline
  const dueShare = heldSharePda(PROGRAM, linkDue, 1);
  conn.put(vaultPda(PROGRAM, linkDue), await vaultAccount(linkDue, (r) => setTeam(r, [{ wallet: k(), bps: 6000 }, { wallet: dueShare, bps: 4000, owed: 5_000_000n }])));
  conn.put(dueShare, await heldShareAccount(linkDue, 1, { status: HELD_STATUS.open, deadline: NOW - 1 }));
  // and one whose link can still be used
  const openShare = heldSharePda(PROGRAM, linkOpen, 0);
  conn.put(vaultPda(PROGRAM, linkOpen), await vaultAccount(linkOpen, (r) => setTeam(r, [{ wallet: openShare, bps: 10_000 }])));
  conn.put(openShare, await heldShareAccount(linkOpen, 0, { status: HELD_STATUS.open, deadline: NOW + 86_400 }));

  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), quiet);
  assert.equal(await keeper.runTask("discover"), true);
  assert.deepEqual(labels(chain).sort(), ["expire_held_share", "settle_trial"], "one of each, and nothing for the two that are not due");
  assert.deepEqual(chain.sent.map((s) => s.names).sort(), [["expireHeldShare"], ["settleTrial"]]);
  assert.ok(chain.simulated.some((s) => s[0] === "settleTrial") && chain.simulated.some((s) => s[0] === "expireHeldShare"), "both were simulated before they were sent");
  // the database hears about both held slots, and that the due one is now closed off
  const held = new Map(repo.of("upsertHeldShares").map((c) => [c[0] as string, c[1] as HeldShareRow[]]));
  assert.deepEqual(held.get(linkDue.toBase58()), [{ idx: 1, address: dueShare.toBase58(), status: "expired", deadline: NOW - 1, wallet: null, claimedAt: null }]);
  assert.deepEqual(held.get(linkOpen.toBase58()), [{ idx: 0, address: openShare.toBase58(), status: "open", deadline: NOW + 86_400, wallet: null, claimedAt: null }]);
  assert.equal(held.size, 2, "a coin with no held slot writes no held rows");
  assert.ok(!JSON.stringify(repo.calls, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).includes("claimKey"), "nothing about a claim key reaches the database");
});

test("discover: a crank somebody else already sent fails in simulation and is simply not sent (no error row, nothing paid)", async () => {
  const mint = k();
  const conn = await cluster();
  const share = heldSharePda(PROGRAM, mint, 0);
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => {
    setTeam(r, [{ wallet: share, bps: 10_000 }]);
    Object.assign(r, { trialSecs: 3 * 86_400, trialState: TRIAL_STATE.running, trialEndTs: bn(NOW - TRIAL_COMMIT_WINDOW_SECS - 1) });
  }));
  conn.put(share, await heldShareAccount(mint, 0, { status: HELD_STATUS.open, deadline: NOW - 1 }));
  const repo = new MemRepo();
  const chain = fakeChain(conn, { failSim: ["settleTrial", "expireHeldShare"] });
  assert.equal(await new Keeper(loadConfig(env), chain, asRepo(repo), quiet).runTask("discover"), true);
  assert.deepEqual(chain.sent, []);
  assert.deepEqual(repo.of("recordRun"), [], "a lost race is not an error");
  assert.equal((repo.of("upsertHeldShares")[0]![1] as HeldShareRow[])[0]!.status, "open", "and the row says what the chain says, not what we hoped");
});

test("discover in DRY_RUN sends nothing for the new cranks either", async () => {
  const mint = k();
  const conn = await cluster();
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => Object.assign(r, { trialSecs: 3 * 86_400, trialState: TRIAL_STATE.running, trialEndTs: bn(NOW - TRIAL_COMMIT_WINDOW_SECS - 1) })));
  const chain = fakeChain(conn, { dryRun: true });
  const inner = new MemRepo();
  assert.equal(await new Keeper(loadConfig({ ...env, DRY_RUN: "true" }), chain, new DryRepo(asRepo(inner)), quiet).runTask("discover"), true);
  assert.deepEqual(chain.sent, []);
  assert.deepEqual(inner.calls.filter((c) => !["listCoins"].includes(c[0])), [], "and writes nothing");
});

test("discover writes the platform account, who can replace the program, and what kind of account each address is", async () => {
  const [admin, guardian, treasury, upgrader, pendingAdmin] = [k(), k(), k(), k(), k()];
  const conn = await cluster({ admin, guardian, treasury, pendingAdmin, rewardsAuthorityEffectiveAt: bn(0) });
  conn.put(admin, wallet());
  conn.put(treasury, { ...wallet(), owner: k(), data: Buffer.alloc(8) }); // a multisig's account, say
  conn.put(upgrader, { ...wallet(), executable: true, owner: BPF_UPGRADEABLE_LOADER_ID });
  // the program itself: upgradeable, last deployed at slot 777, by `upgrader`
  conn.put(PROGRAM, { owner: BPF_UPGRADEABLE_LOADER_ID, data: Buffer.alloc(36), executable: true, lamports: 1, rentEpoch: 0 });
  const pd = Buffer.alloc(45 + 16);
  pd.writeUInt32LE(3, 0);
  pd.writeBigUInt64LE(777n, 4);
  pd[12] = 1;
  upgrader.toBuffer().copy(pd, 13);
  conn.put(programDataPda(PROGRAM), { owner: BPF_UPGRADEABLE_LOADER_ID, data: pd, executable: false, lamports: 1, rentEpoch: 0 });

  const repo = new MemRepo();
  const chain = fakeChain(conn);
  await new Keeper(loadConfig(env), chain, asRepo(repo), quiet).runTask("discover");
  const rows = repo.of("savePlatformState");
  assert.equal(rows.length, 1, "one row per pass");
  const p = rows[0]![0] as PlatformRow;
  assert.deepEqual(
    [p.programId, p.admin, p.pendingAdmin, p.guardian, p.treasury, p.rewardsAuthority, p.pendingRewardsAuthority, p.rewardsAuthorityEffectiveAt, p.platformFeeBps, p.minClaimWindowSecs, p.allowedQuoteKinds],
    [PROGRAM.toBase58(), admin.toBase58(), pendingAdmin.toBase58(), guardian.toBase58(), treasury.toBase58(), KEEPER.publicKey.toBase58(), null, null, 100, 5n, 3],
  );
  assert.deepEqual([p.upgradeAuthority, p.upgradeAuthorityKnown, p.programLastDeployedSlot, p.readSlot], [upgrader.toBase58(), true, 777n, conn.slot]);
  assert.deepEqual(p.keyKinds, { [admin.toBase58()]: "wallet", [pendingAdmin.toBase58()]: "missing", [guardian.toBase58()]: "missing", [KEEPER.publicKey.toBase58()]: "missing", [treasury.toBase58()]: "program_account", [upgrader.toBase58()]: "program" });
  assert.deepEqual(chain.sent, [], "reading the platform sends nothing");
});

test("the upgrade record: frozen, immutable loader, unreadable. Nothing is claimed that was not read", async () => {
  const conn = new FakeConn();
  const [frozen, old, gone, odd] = [k(), k(), k(), k()];
  const pd = Buffer.alloc(45);
  pd.writeUInt32LE(3, 0);
  pd.writeBigUInt64LE(12n, 4); // option byte 0: no authority
  conn.put(frozen, { owner: BPF_UPGRADEABLE_LOADER_ID, data: Buffer.alloc(36), executable: true, lamports: 1, rentEpoch: 0 }).put(programDataPda(frozen), { owner: BPF_UPGRADEABLE_LOADER_ID, data: pd, executable: false, lamports: 1, rentEpoch: 0 });
  conn.put(old, { owner: new PublicKey("BPFLoader2111111111111111111111111111111111"), data: Buffer.alloc(8), executable: true, lamports: 1, rentEpoch: 0 });
  conn.put(odd, { owner: k(), data: Buffer.alloc(8), executable: true, lamports: 1, rentEpoch: 0 });
  const c = conn as unknown as Connection;
  assert.deepEqual(await readUpgradeRecord(c, frozen), { known: true, authority: null, lastDeployedSlot: 12n });
  assert.deepEqual(await readUpgradeRecord(c, old), { known: true, authority: null, lastDeployedSlot: null });
  assert.deepEqual(await readUpgradeRecord(c, gone), { known: false, authority: null, lastDeployedSlot: null });
  assert.deepEqual(await readUpgradeRecord(c, odd), { known: false, authority: null, lastDeployedSlot: null }, "a loader this code does not know is not called immutable");
  assert.deepEqual(await classifyAddresses(c, [frozen.toBase58(), gone.toBase58(), gone.toBase58()]), { [frozen.toBase58()]: "program", [gone.toBase58()]: "missing" });
});

test("platform keys: a change is one history row per role, and an upgrade key that could not be read is not a change", () => {
  const base = { admin: "A", pendingAdmin: null, guardian: "G", rewardsAuthority: "R", pendingRewardsAuthority: null, treasury: "T", upgradeAuthority: "U" };
  const before = platformKeys(base);
  assert.deepEqual(platformKeyChanges(before, platformKeys(base), true), []);
  assert.deepEqual(platformKeyChanges(before, platformKeys({ ...base, admin: "A2", pendingAdmin: "A3" }), true), [
    { role: "admin", oldAddress: "A", newAddress: "A2" },
    { role: "pending_admin", oldAddress: null, newAddress: "A3" },
  ]);
  assert.deepEqual(platformKeyChanges(before, platformKeys({ ...base, upgradeAuthority: null }), false), [], "not read is not the same as frozen");
  assert.deepEqual(platformKeyChanges(before, platformKeys({ ...base, upgradeAuthority: null }), true), [{ role: "upgrade_authority", oldAddress: "U", newAddress: null }], "read and gone: the program was frozen");
});

test("the creation slot: from the curve when it carries one, else the one transaction the mint signed, and never a guess", async () => {
  const mint = k();
  const conn = new FakeConn();
  const c = conn as unknown as Connection;
  assert.deepEqual(await readCreatedSlot(c, mint, 4321n), { slot: 4321n, source: "curve" });
  // somebody sent dust to the mint's address before the coin existed: that transaction names the mint but the mint did not sign it
  conn.signatures.set(mint.toBase58(), [
    { signature: "dust", slot: 90, err: null },
    { signature: "failed", slot: 95, err: { e: 1 } },
    { signature: "create", slot: 100, err: null },
    { signature: "buy", slot: 101, err: null },
  ]);
  const tx = (slot: number, keys: PublicKey[], signers: number) => ({ slot, meta: { err: null }, transaction: { message: { staticAccountKeys: keys, header: { numRequiredSignatures: signers } } } });
  conn.transactions.set("dust", tx(90, [k(), mint], 1));
  conn.transactions.set("create", tx(100, [k(), mint, k()], 2));
  conn.transactions.set("buy", tx(101, [k(), mint], 1));
  assert.deepEqual(await readCreatedSlot(c, mint, 0n), { slot: 100n, source: "create_tx" });
  assert.equal(await readCreatedSlot(c, k(), 0n), null, "no history, no slot");
});

test("payout skips an open held slot, pays the wallets that exist, and releases the dev lock in half-percent steps", async () => {
  const mint = k();
  const conn = await cluster();
  const alice = k();
  const share = heldSharePda(PROGRAM, mint, 1);
  let creator = PublicKey.default;
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => {
    setTeam(r, [{ wallet: alice, bps: 5000, owed: 20_000_000n }, { wallet: share, bps: 5000, owed: 20_000_000n }]);
    creator = r.creatorWallet;
    // a dev lock half way through its vesting: 500,000 of 1,000,000 can go to the creator
    Object.assign(r, { devBuyDone: true, devLockStartTs: bn(NOW - 1000), devCliffSecs: bn(0), devVestingSecs: bn(2000), devLockedTokens: bn(1_000_000), devReleasedTokens: bn(0) });
  }));
  conn.put(share, await heldShareAccount(mint, 1, { status: HELD_STATUS.open, deadline: NOW + 86_400 }));
  conn.put(tokenAta(mint, creator), tokenAccount(mint, creator, 0n));
  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), quiet);
  await keeper.runTask("discover");
  assert.deepEqual(chain.sent, [], "the link is not due, so discover leaves it alone");
  assert.equal(await keeper.runTask("payout"), true);
  assert.deepEqual(labels(chain), ["pay_team_member", "release_dev_tokens"], "one payout, to the member with a wallet; none to the held slot, though it is owed the same");
  const paid = repo.of("recordRun").map((c) => c[0] as { task: string; detail?: { index?: number } });
  assert.deepEqual(paid.filter((r) => r.task === "pay_team_member").map((r) => r.detail?.index), [0]);
  assert.ok(chain.simulated.some((s) => s[0] === "releaseDevTokens"), "the release is simulated first");

  // a creator with no token account for the coin: the keeper pays nobody's rent, so nothing is released
  const other = k();
  const conn2 = await cluster();
  conn2.put(vaultPda(PROGRAM, other), await vaultAccount(other, (r) => Object.assign(r, { devBuyDone: true, devLockStartTs: bn(NOW - 1000), devVestingSecs: bn(2000), devLockedTokens: bn(1_000_000) })));
  const chain2 = fakeChain(conn2);
  const k2 = new Keeper(loadConfig(env), chain2, asRepo(new MemRepo()), quiet);
  await k2.runTask("discover");
  await k2.runTask("payout");
  assert.deepEqual(chain2.sent, []);

  // under one step (0.5 percent of the creator's portion): wait, unless the schedule has run out
  for (const [vestedSecs, vesting, released, want] of [[9, 2000, 0, []], [3000, 2000, 999_000, ["release_dev_tokens"]], [3000, 2000, 1_000_000, []]] as const) {
    const m3 = k();
    const conn3 = await cluster();
    let cw = PublicKey.default;
    conn3.put(vaultPda(PROGRAM, m3), await vaultAccount(m3, (r) => {
      cw = r.creatorWallet;
      Object.assign(r, { devBuyDone: true, devLockStartTs: bn(NOW - vestedSecs), devVestingSecs: bn(vesting), devLockedTokens: bn(1_000_000), devReleasedTokens: bn(released) });
    }));
    conn3.put(tokenAta(m3, cw), tokenAccount(m3, cw, 0n));
    const chain3 = fakeChain(conn3);
    const k3 = new Keeper(loadConfig(env), chain3, asRepo(new MemRepo()), quiet);
    await k3.runTask("discover");
    await k3.runTask("payout");
    assert.deepEqual(labels(chain3), want, `vested ${vestedSecs}s of ${vesting}s, ${released} already released`);
  }
});

test("payout: a vesting-from-graduation lock releases nothing before the coin has graduated", async () => {
  const mint = k();
  const conn = await cluster();
  let cw = PublicKey.default;
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => {
    cw = r.creatorWallet;
    Object.assign(r, { devBuyDone: true, devVestStart: 1, devLockStartTs: bn(NOW - 50_000), devVestingSecs: bn(2000), devLockedTokens: bn(1_000_000) });
  }));
  conn.put(tokenAta(mint, cw), tokenAccount(mint, cw, 0n));
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(new MemRepo()), quiet);
  await keeper.runTask("discover");
  await keeper.runTask("payout");
  assert.deepEqual(chain.sent, [], "however old the coin is, the clock has not started");
});

/** A one-snapshot coin with a holder bucket above the keeper's threshold and two holders, 60 / 40. */
async function rewardsCoin(conn: FakeConn, edit: (raw: any) => void = () => {}) {
  const mint = k();
  const [alice, bob] = [k(), k()];
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => {
    Object.assign(r, { rewardsAmount: bn(100_000_000), loyaltyMode: 0 });
    edit(r);
  }));
  conn.put(k(), tokenAccount(mint, alice, 600_000_000n)).put(k(), tokenAccount(mint, bob, 400_000_000n));
  return { mint, alice: alice.toBase58(), bob: bob.toBase58() };
}
type Pending = [NewEpoch, ClaimRow[], Map<string, bigint> | null, { commitment: string; body: string }];

test("accruals present, stall release indexed: the next round plans from zero and carries the marker", async () => {
  const conn = await cluster();
  const { mint, alice, bob } = await rewardsCoin(conn, (r) => Object.assign(r, { rewardsStallSecs: 30 * 86_400 }));
  const repo = new MemRepo();
  // what the table would hold had the indexer NOT zeroed it: the round must not lean on that
  repo.accruals = new Map([[alice, 40_000_000n], [k().toBase58(), 7_000_000n]]);
  repo.resets = ["RELEASE-SIG-1", "RELEASE-SIG-2"];
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), quiet);
  await keeper.runTask("discover");
  assert.equal(await keeper.runTask("rewards"), true);
  assert.deepEqual(labels(chain), ["post_rewards_epoch"]);
  const [epoch, claims, accrualsAfter, file] = repo.of("createPendingEpoch")[0] as Pending;
  assert.equal(epoch.resetSignature, "RELEASE-SIG-2", "the row names the newest release");
  const f = JSON.parse(file.body);
  assert.equal(f.version, 2, "a marker needs version 2");
  assert.deepEqual(f.resets, [{ kind: "stall_release", signature: "RELEASE-SIG-1" }, { kind: "stall_release", signature: "RELEASE-SIG-2" }]);
  assert.deepEqual(f.accrualsBefore, {}, "planned from zero");
  assert.equal(f.early, undefined);
  assert.ok(f.weights.every((w: Record<string, unknown>) => !("countable" in w)), "no early rule, no countable column");
  // 100,000,000 shared 60 / 40 with nothing carried in: alice is owed 60, bob 40; the cap pays half of each
  const byHolder = new Map(claims.map((c) => [c.holder, c.amount]));
  assert.deepEqual([byHolder.get(alice), byHolder.get(bob)], [30_000_000n, 20_000_000n]);
  assert.deepEqual([accrualsAfter!.get(alice), accrualsAfter!.get(bob), accrualsAfter!.size], [30_000_000n, 20_000_000n, 2], "and what is carried forward is this round's own remainder, not the old 40 and 7");

  // the same coin without a release: version 1, written exactly as before, and the stored accruals count
  const conn2 = await cluster();
  const c2 = await rewardsCoin(conn2);
  const repo2 = new MemRepo();
  repo2.accruals = new Map([[c2.alice, 10_000_000n]]);
  const keeper2 = new Keeper(loadConfig(env), fakeChain(conn2), asRepo(repo2), quiet);
  await keeper2.runTask("discover");
  await keeper2.runTask("rewards");
  const [epoch2, , , file2] = repo2.of("createPendingEpoch")[0] as Pending;
  const f2 = JSON.parse(file2.body);
  assert.deepEqual([f2.version, "resets" in f2, "early" in f2, epoch2.resetSignature ?? null], [1, false, false, null]);
  assert.deepEqual(f2.accrualsBefore, { [c2.alice]: "10000000" });
  assert.deepEqual(Object.keys(f2).sort(), ["accrualsBefore", "asset", "bucket", "epoch", "epochId", "excludedOwners", "excludedTokenAccounts", "leaves", "lookback", "loyaltyBoostBps", "loyaltyLookbackSecs", "loyaltyMode", "merkleRoot", "milestoneIndex", "minEligibleBalance", "minLeaf", "mint", "periods", "programId", "quoteMint", "samples", "vault", "version", "weights", "window", "windowStartSlot"], "a version 1 file has the version 1 keys and no others");
});

test("rewards on a stall-rule coin first brings the event index up to now, so a release that just landed is seen before the round is planned", async () => {
  const conn = await cluster();
  const { mint } = await rewardsCoin(conn, (r) => Object.assign(r, { rewardsStallSecs: 30 * 86_400 }));
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  await keeper.runTask("discover");
  const vault = vaultPda(PROGRAM, mint);
  conn.signatures.set(vault.toBase58(), [{ signature: "release-tx", slot: 77, err: null, blockTime: NOW }]);
  conn.transactions.set("release-tx", { slot: 77, blockTime: NOW, meta: { logMessages: eventLogs("stalledRewardsReleased", { mint, amount: bn(100_000_000), dueSince: bn(NOW - 10), stallSecs: 30 * 86_400 }) }, transaction: { message: { staticAccountKeys: [k()] } } });
  await keeper.runTask("rewards");
  const order = repo.calls.map((c) => c[0]).filter((n) => n === "indexBatch" || n === "createPendingEpoch");
  assert.deepEqual(order, ["indexBatch", "createPendingEpoch"], "indexed first, planned second");
  const indexed = repo.of("indexBatch")[0]![0] as EventRow[];
  assert.deepEqual([indexed[0]!.eventName, indexed[0]!.kind, indexed[0]!.lamports], ["StalledRewardsReleased", "stalled_release", 100_000_000n]);
});

test("a coin with the early rule gets no round until the early-window reader says it can be cut, and no snapshot is kept for a round that waits", async () => {
  const conn = await cluster();
  await rewardsCoin(conn, (r) => Object.assign(r, { sniperWindowSlots: 5 }));
  const repo = new MemRepo();
  const lines: string[] = [];
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), createLogger("info", {}, (l) => lines.push(l)));
  await keeper.runTask("discover");
  await keeper.runTask("rewards");
  await keeper.runTask("rewards");
  assert.deepEqual(chain.sent, []);
  assert.deepEqual([repo.of("createPendingEpoch").length, repo.of("insertSample").length], [0, 0]);
  assert.equal(lines.map((l) => JSON.parse(l)).filter((r) => /early rule/.test(r.msg)).length, 1, "said once, not every pass");
  // the reader itself with no database behind it: never "ready" with made-up weights
  const g = await earlyRound({} as never, { mint: "m", windowSlots: 5, window: [], lookback: [], boostBps: 0 });
  assert.equal(g.ready, false);
});

test("stall: the two fallbacks are sent when the program's clock says they are due, with an ALERT, and not a second earlier", async () => {
  const [due, early, off, small] = [k(), k(), k(), k()];
  const conn = await cluster();
  const stall = 30 * 86_400;
  conn.put(vaultPda(PROGRAM, due), await vaultAccount(due, (r) => Object.assign(r, { rewardsStallSecs: stall, rewardsDueSince: bn(NOW - stall), rewardsAmount: bn(REWARDS_STALL_FLOOR_LAMPORTS) })));
  conn.put(vaultPda(PROGRAM, early), await vaultAccount(early, (r) => Object.assign(r, { rewardsStallSecs: stall, rewardsDueSince: bn(NOW - stall + 1), rewardsAmount: bn(REWARDS_STALL_FLOOR_LAMPORTS) })));
  conn.put(vaultPda(PROGRAM, off), await vaultAccount(off, (r) => Object.assign(r, { rewardsStallSecs: 0, rewardsDueSince: bn(NOW - 10 * stall), rewardsAmount: bn(REWARDS_STALL_FLOOR_LAMPORTS) })));
  conn.put(vaultPda(PROGRAM, small), await vaultAccount(small, (r) => Object.assign(r, { rewardsStallSecs: stall, rewardsDueSince: bn(NOW - 2 * stall), rewardsAmount: bn(REWARDS_STALL_FLOOR_LAMPORTS - 1n) })));
  const lines: string[] = [];
  const repo = new MemRepo();
  const chain = fakeChain(conn);
  const keeper = new Keeper(loadConfig(env), chain, asRepo(repo), createLogger("error", {}, (l) => lines.push(l)));
  await keeper.runTask("discover");
  assert.equal(await keeper.runTask("stall"), true);
  assert.deepEqual(chain.sent, [{ label: "release_stalled_rewards", names: ["releaseStalledRewards"] }]);
  const run = repo.of("recordRun").map((c) => c[0] as { task: string; mint: string }).find((r) => r.task === "release_stalled_rewards");
  assert.equal(run?.mint, due.toBase58(), "only the coin whose period has run out with the bucket at the floor");
  const alerts = lines.map((l) => JSON.parse(l)).filter((r) => /^ALERT/.test(r.msg));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].mint, due.toBase58());
});

test("collect_amm's fallback route is taken only on a PumpSwap error, only while the pool still names the inbox, and only for a threshold's worth", async () => {
  const mint = k();
  const conn = await cluster();
  conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => Object.assign(r, { graduated: true })));
  const vault = (await getVaultState(conn as unknown as Connection, mint, { programId: PROGRAM }))!;
  const inbox = inboxPda(PROGRAM, mint);
  const coin = (waiting: bigint, creator: PublicKey) => ({ mint, vault, milestones: null, market: { pool: { coinCreator: creator, creatorFeesWaiting: waiting } } });
  const failed = (logs: string[]): TxResult => ({ ok: false, simulated: true, signature: null, slot: 1, logs, events: [], error: "x", errorCode: null });
  const ammFailure = [`Program ${PROGRAM.toBase58()} invoke [1]`, `Program ${PUMP_AMM_PROGRAM_ID.toBase58()} invoke [2]`, `Program ${PUMP_AMM_PROGRAM_ID.toBase58()} failed: custom program error: 0x17c1`, `Program ${PROGRAM.toBase58()} failed: custom program error: 0x17c1`];
  const vaultFailure = [`Program ${PROGRAM.toBase58()} invoke [1]`, `Program ${PROGRAM.toBase58()} failed: custom program error: 0x1771`];
  const run = async (c: unknown, logs: string[]) => {
    const chain = fakeChain(conn);
    const keeper = new Keeper(loadConfig(env), chain, asRepo(new MemRepo()), quiet);
    await (keeper as unknown as { collectAmmFallback(c: unknown, f: TxResult, min: bigint): Promise<void> }).collectAmmFallback(c, failed(logs), 5_000_000n);
    return chain;
  };
  const taken = await run(coin(6_000_000n, inbox), ammFailure);
  assert.deepEqual(labels(taken), ["collect_amm_fallback", "unwrap_quote"], "pump.fun's own route to the inbox, then the vault's own booking");
  assert.equal(taken.sent[0]!.names.filter((n) => n === PUMP_AMM_PROGRAM_ID.toBase58()).length, 2, "PumpSwap's sweep and collect_coin_creator_fee, and no vault instruction beside them");
  assert.deepEqual(taken.sent[1]!.names, ["unwrapQuote"]);
  assert.deepEqual((await run(coin(6_000_000n, inbox), vaultFailure)).sent, [], "the vault's own refusal is not a reason to go around the vault");
  assert.deepEqual((await run(coin(6_000_000n, inbox), [])).sent, [], "nor is a failure nobody can name");
  assert.deepEqual((await run(coin(6_000_000n, k()), ammFailure)).sent, [], "a pool that names another creator pays somebody else: leave it");
  assert.deepEqual((await run(coin(4_999_999n, inbox), ammFailure)).sent, [], "under the threshold it is not worth a token account's rent");
});

test("discover never sends latch_graduation while the latching collect simulates fine, nor while a creator fee is parked on the curve", async () => {
  const scenario = async (o: { collectFails: boolean; parked: bigint }) => {
    const mint = k();
    const conn = await cluster();
    conn.put(vaultPda(PROGRAM, mint), await vaultAccount(mint, (r) => Object.assign(r, { completionNotedAt: bn(NOW - 4000) })));
    const curve = Buffer.alloc(PUMP_LAYOUT.bondingCurve.size);
    curve[PUMP_LAYOUT.bondingCurve.complete] = 1;
    inboxPda(PROGRAM, mint).toBuffer().copy(curve, PUMP_LAYOUT.bondingCurve.creator);
    curve.writeBigUInt64LE(30_000_000_000n, PUMP_LAYOUT.bondingCurve.seed);
    curve.writeBigUInt64LE(o.parked, PUMP_LAYOUT.bondingCurve.creatorFee);
    curve.writeBigUInt64LE(1234n, PUMP_LAYOUT.bondingCurve.createdAtSlot);
    conn.put(bondingCurvePda(mint), { owner: PUMP_PROGRAM_ID, data: curve, executable: false, lamports: 1, rentEpoch: 0 });
    const repo = new MemRepo();
    const chain = fakeChain(conn, { failSim: o.collectFails ? ["collect"] : [] });
    await new Keeper(loadConfig({ ...env, MIGRATE_GRADUATED: "false" }), chain, asRepo(repo), quiet).runTask("discover");
    return { sent: labels(chain), repo, mint };
  };
  const fine = await scenario({ collectFails: false, parked: 5n });
  assert.deepEqual(fine.sent, ["collect"], "the collect works: it latches, and the fallback is not touched");
  assert.deepEqual((await scenario({ collectFails: true, parked: 5n })).sent, [], "the collect fails and a fee is parked: the program would refuse the latch, so it is not sent");
  assert.deepEqual((await scenario({ collectFails: true, parked: 0n })).sent, ["latch_graduation"], "the collect fails and nothing is parked: the fallback, after its wait");
  // and the curve's own creation slot is recorded once, with where it came from
  assert.deepEqual(fine.repo.of("setCreatedSlot"), [[fine.mint.toBase58(), 1234n, "curve"]]);
});

test("the two new public files carry the cluster and the notice", async () => {
  const conn = await cluster();
  const repo = new MemRepo();
  const keeper = new Keeper(loadConfig(env), fakeChain(conn), asRepo(repo), quiet);
  const mint = k().toBase58();
  repo.epochFiles = [{ asset: 0, epochId: 1n, commitment: "aa" }, { asset: 1, epochId: 3n, commitment: "bb" }];
  const index = await keeper.files(`/epoch-files/${mint}/index.json`);
  assert.ok(index && typeof index.body === "string");
  assert.deepEqual(JSON.parse(index.body as string), {
    cluster: "devnet",
    notice: "Not affiliated with pump.fun",
    mint,
    files: [
      { asset: 0, epochId: "1", commitment: "aa", path: `/epoch-files/${mint}/0/1.json` },
      { asset: 1, epochId: "3", commitment: "bb", path: `/epoch-files/${mint}/1/3.json` },
    ],
  });
  assert.equal(index.cacheControl, "public, max-age=30", "a list that grows is not cached for a year");
  assert.equal(await keeper.files(`/early/${mint}.json`), null, "no window file yet is a 404, not an empty file");
  repo.earlyFile = { commitment: "cc", body: '{"buyers":[],"windowSlots":5}' };
  const early = await keeper.files(`/early/${mint}.json`);
  assert.deepEqual(JSON.parse(early!.body as string), { cluster: "devnet", notice: "Not affiliated with pump.fun", mint, commitment: "cc", file: { buyers: [], windowSlots: 5 } });
  assert.equal(await keeper.files("/early/not-a-mint.json"), null);
  assert.equal(await keeper.files(`/epoch-files/${mint}/2/1.json`), null, "the old routes are as strict as before");
  assert.equal(NOTICE, "Not affiliated with pump.fun");
  // the cluster's name comes from its genesis hash and is never guessed upward
  assert.deepEqual([clusterLabel("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"), clusterLabel("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"), clusterLabel("something-else"), clusterLabel(null)], ["mainnet-beta", "devnet", "local", "unknown"]);
});

test("bop-crank without a keypair refuses, names nobody it is not, and sends nothing", () => {
  const out: string[] = [];
  assert.equal(crankMain(["--rpc", "http://127.0.0.1:1"], (l) => out.push(l)), 1, "not a success: nobody should think a crank is running");
  assert.equal(crankMain(["--help"], () => {}), 0);
  assert.ok(out.includes("Not affiliated with pump.fun"));
  assert.match(out.join("\n"), /sends nothing/);
});

// ============================================================================================
// 2. the SQL, against a real PostgreSQL (when TEST_DATABASE_URL is set)
// ============================================================================================
const url = process.env.TEST_DATABASE_URL;
const hex = (c: string) => c.repeat(64);
const skip = url ? false : "TEST_DATABASE_URL not set (run under scripts/with-test-db.sh)";
const dbDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../packages/db");

/** A fresh database with schema.sql and every migration applied, dropped afterwards. */
async function withDb(fn: (repo: PgRepo, db: pg.Pool) => Promise<void>): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  const name = `keeper_v3_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const u = new URL(url!);
  u.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: u.toString(), max: 3 });
  try {
    await pool.query(fs.readFileSync(path.join(dbDir, "schema.sql"), "utf8"));
    for (const f of fs.readdirSync(path.join(dbDir, "migrations")).filter((x) => x.endsWith(".sql")).sort()) await pool.query(fs.readFileSync(path.join(dbDir, "migrations", f), "utf8"));
    await fn(new PgRepo(pool as unknown as PoolLike), pool);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  }
}
/** A coin row written by the keeper's own upsert, from a vault decoded by the SDK. */
async function storeCoin(repo: PgRepo, edit: (raw: any) => void = () => {}) {
  const mint = k();
  const conn = new FakeConn().put(vaultPda(PROGRAM, mint), await vaultAccount(mint, edit));
  const vault = (await getVaultState(conn as unknown as Connection, mint, { programId: PROGRAM }))!;
  await repo.upsertCoin(vault, { curveComplete: false, graduated: false, unsupportedReason: null });
  return { mint: mint.toBase58(), vault };
}
const event = (name: string, kind: EventRow["kind"], signature: string, slot: number, data: Record<string, unknown>, over: Partial<EventRow> = {}): EventRow => ({ signature, eventIndex: 0, eventName: name, kind, slot, blockTime: NOW, lamports: null, tokensBought: null, tokensBurned: null, data, feePayer: "PAYER", ...over });
const epoch = (mint: string, epochId: bigint, resetSignature: string | null): NewEpoch => ({ mint, asset: 0, epochId, epochAddress: `E${epochId}`, merkleRoot: "0".repeat(64), totalAmount: 10n, numLeaves: 1, claimWindowSecs: 60, snapshotSlot: 1, commitment: hex("c"), weighting: 0, minLeafAmount: 1n, milestoneIdx: null, resetSignature });

test("SQL: the coin row carries every version 3 rule, and a version 2 vault reads as every rule off", { skip }, async () => {
  await withDb(async (repo, db) => {
    const v3 = await storeCoin(repo, (r) => Object.assign(r, { rewardsStallSecs: 2_592_000, rewardsDueSince: bn(NOW - 5), stallAnchorTs: bn(NOW - 9), sniperWindowSlots: 12, trialSecs: 259_200, trialState: 1, trialEndTs: bn(NOW + 100), trialEscrowAmount: bn(4242), devVestStart: 1, heldExpired: 0b101 }));
    const v2 = await storeCoin(repo);
    const cols = "rewards_stall_secs::int AS a, extract(epoch from rewards_due_since)::int AS b, extract(epoch from stall_anchor)::int AS c, sniper_window_slots AS d, trial_secs AS e, trial_state AS f, extract(epoch from trial_end)::int AS g, trial_escrow_lamports::text AS h, dev_vest_start AS i, held_expired AS j";
    assert.deepEqual((await db.query(`SELECT ${cols} FROM coins WHERE mint = $1`, [v3.mint])).rows[0], { a: 2_592_000, b: NOW - 5, c: NOW - 9, d: 12, e: 259_200, f: 1, g: NOW + 100, h: "4242", i: 1, j: 5 });
    assert.deepEqual((await db.query(`SELECT ${cols} FROM coins WHERE mint = $1`, [v2.mint])).rows[0], { a: 0, b: null, c: null, d: 0, e: 0, f: 0, g: null, h: "0", i: 0, j: 0 });
    // the creation slot is written once and never replaced
    assert.equal((await repo.listCoins()).find((c) => c.mint === v3.mint)!.createdSlot, null);
    await repo.setCreatedSlot(v3.mint, 1234n, "create_tx");
    await repo.setCreatedSlot(v3.mint, 9999n, "curve");
    assert.equal((await repo.listCoins()).find((c) => c.mint === v3.mint)!.createdSlot, 1234n);
    assert.deepEqual((await db.query("SELECT created_slot::text AS s, created_slot_source AS src FROM coins WHERE mint = $1", [v3.mint])).rows[0], { s: "1234", src: "create_tx" });
  });
});

test("SQL: the heartbeat is one row per task, and each phase keeps what the others wrote", { skip }, async () => {
  await withDb(async (repo, db) => {
    await repo.heartbeat("collect", "K1", "start");
    await repo.heartbeat("collect", "K1", "error", "boom");
    await repo.heartbeat("collect", "K2", "start");
    await repo.heartbeat("collect", "K2", "ok");
    await repo.heartbeat("stall", "K2", "ok");
    const rows = (await db.query("SELECT task, keeper, last_started_at IS NOT NULL AS started, last_ok_at IS NOT NULL AS ok, last_error_at IS NOT NULL AS failed, last_error FROM keeper_heartbeat ORDER BY task")).rows;
    assert.deepEqual(rows, [
      { task: "collect", keeper: "K2", started: true, ok: true, failed: true, last_error: "boom" },
      { task: "stall", keeper: "K2", started: false, ok: true, failed: false, last_error: null },
    ]);
  });
});

test("SQL: a changed admin appends one history row, and not a second one on the next pass", { skip }, async () => {
  await withDb(async (repo, db) => {
    const base: PlatformRow = { programId: "PROG", admin: "A", pendingAdmin: null, guardian: "G", rewardsAuthority: "R", pendingRewardsAuthority: null, rewardsAuthorityEffectiveAt: null, treasury: "T", platformFeeBps: 100, minClaimWindowSecs: 3600n, allowedQuoteKinds: 3, upgradeAuthority: "U", upgradeAuthorityKnown: true, programLastDeployedSlot: 50n, keyKinds: { A: "wallet" }, readSlot: 10 };
    assert.equal(await repo.savePlatformState(base), 0, "the first reading is not a change");
    assert.equal(await repo.savePlatformState({ ...base, readSlot: 11 }), 0);
    assert.equal(await repo.savePlatformState({ ...base, admin: "A2", readSlot: 12 }), 1);
    assert.equal(await repo.savePlatformState({ ...base, admin: "A2", readSlot: 13 }), 0, "not two");
    // an upgrade record that could not be read this pass: nothing is recorded and the stored key stays
    assert.equal(await repo.savePlatformState({ ...base, admin: "A2", upgradeAuthority: null, upgradeAuthorityKnown: false, programLastDeployedSlot: null, readSlot: 14 }), 0);
    assert.deepEqual((await db.query("SELECT admin, upgrade_authority, upgrade_authority_known, program_last_deployed_slot::text AS slot, read_slot::int AS read_slot, key_kinds FROM platform_state WHERE program_id = 'PROG'")).rows[0], { admin: "A2", upgrade_authority: "U", upgrade_authority_known: true, slot: "50", read_slot: 14, key_kinds: { A: "wallet" } });
    // the program was frozen: read, and gone
    assert.equal(await repo.savePlatformState({ ...base, admin: "A2", upgradeAuthority: null, programLastDeployedSlot: 60n, readSlot: 15 }), 1);
    assert.deepEqual((await db.query("SELECT role, old_address, new_address, seen_slot::int AS seen_slot FROM platform_key_changes ORDER BY id")).rows, [
      { role: "admin", old_address: "A", new_address: "A2", seen_slot: 12 },
      { role: "upgrade_authority", old_address: "U", new_address: null, seen_slot: 15 },
    ]);
  });
});

test("SQL: events are stored with their fee payer under the new kinds, and a held share's row follows its events", { skip }, async () => {
  await withDb(async (repo, db) => {
    const { mint } = await storeCoin(repo);
    const held = k().toBase58();
    const who = k().toBase58();
    const batch: EventRow[] = [
      event("HeldShareRegistered", "held_share", "s1", 1, { slot: 2, heldShare: held, deadlineTs: String(NOW + 500) }),
      event("TrialStarted", "trial", "s2", 2, {}),
      event("DevTokensReleased", "dev_release", "s3", 3, {}, { feePayer: null }),
      event("StalledDevTokensBurned", "dev_stall_burn", "s4", 4, {}, { tokensBurned: 9n }),
    ];
    assert.equal(await repo.indexBatch(mint, batch, { signature: "s4", slot: 4 }), 4);
    assert.deepEqual((await db.query("SELECT kind, fee_payer FROM vault_events WHERE mint = $1 ORDER BY slot", [mint])).rows, [
      { kind: "held_share", fee_payer: "PAYER" },
      { kind: "trial", fee_payer: "PAYER" },
      { kind: "dev_release", fee_payer: null },
      { kind: "dev_stall_burn", fee_payer: "PAYER" },
    ]);
    const share = async () => (await db.query("SELECT idx, address, status, extract(epoch from deadline)::int AS deadline, wallet, moved_amount::text AS moved, register_signature AS reg, claim_signature AS claim, expire_signature AS exp FROM held_shares WHERE mint = $1", [mint])).rows;
    assert.deepEqual(await share(), [{ idx: 2, address: held, status: "open", deadline: NOW + 500, wallet: null, moved: null, reg: "s1", claim: null, exp: null }]);
    // what discover reads from the account agrees and changes nothing that an event wrote
    await repo.upsertHeldShares(mint, [{ idx: 2, address: held, status: "open", deadline: NOW + 500, wallet: null, claimedAt: null }]);
    assert.equal((await share())[0].reg, "s1");
    await repo.indexBatch(mint, [event("HeldShareClaimed", "held_share", "s5", 5, { slot: 2, wallet: who })], { signature: "s5", slot: 5 });
    assert.deepEqual((await share()).map((r) => [r.status, r.wallet, r.claim]), [["claimed", who, "s5"]]);
    // a stale "open" from a read that raced the event never takes the claim back
    await repo.upsertHeldShares(mint, [{ idx: 2, address: held, status: "open", deadline: NOW + 500, wallet: null, claimedAt: null }]);
    assert.deepEqual((await share()).map((r) => [r.status, r.wallet]), [["claimed", who]]);

    // a second slot that runs out instead
    const other = k().toBase58();
    await repo.upsertHeldShares(mint, [{ idx: 0, address: other, status: "open", deadline: NOW - 1, wallet: null, claimedAt: null }]);
    await repo.indexBatch(mint, [event("HeldShareExpired", "held_share", "s6", 6, { slot: 0, moved: "5000" }, { lamports: 5000n })], { signature: "s6", slot: 6 });
    assert.deepEqual((await share()).filter((r) => r.idx === 0).map((r) => [r.status, r.moved, r.exp, r.reg]), [["expired", "5000", "s6", null]]);
    // the same batch again changes nothing (events are stored once, effects applied once)
    assert.equal(await repo.indexBatch(mint, batch, { signature: "s6", slot: 6 }), 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM vault_events WHERE mint = $1", [mint])).rows[0].n, 6);
  });
});

test("SQL: a stall release zeroes the accruals in the transaction that stores it, and the next round carries its signature", { skip }, async () => {
  await withDb(async (repo, db) => {
    const { mint } = await storeCoin(repo);
    const other = await storeCoin(repo);
    const [alice, bob] = [k().toBase58(), k().toBase58()];
    // round 1 leaves alice and bob with accruals
    await repo.createPendingEpoch(epoch(mint, 1n, null), [], new Map([[alice, 700n], [bob, 300n]]), { commitment: hex("c"), body: "{}" });
    await repo.confirmEpoch(mint, 0, 1n, { signature: "post-1", postedAt: NOW, claimStart: NOW, expiresAt: NOW + 60 });
    await repo.createPendingEpoch(epoch(other.mint, 1n, null), [], new Map([[alice, 55n]]), null);
    await repo.confirmEpoch(other.mint, 0, 1n, { signature: "post-o", postedAt: NOW, claimStart: NOW, expiresAt: NOW + 60 });
    assert.deepEqual([...(await repo.getAccruals(mint))].sort(), [[alice, 700n], [bob, 300n]].sort(), "accruals present");
    assert.deepEqual(await repo.pendingResets(mint), []);

    // round 2 is staged and not confirmed when the release lands
    await repo.createPendingEpoch(epoch(mint, 2n, null), [], new Map([[alice, 900n]]), null);
    const release = event("StalledRewardsReleased", "stalled_release", "release-1", 50, { amount: "1000" }, { lamports: 1000n });
    assert.equal(await repo.indexBatch(mint, [release], { signature: "release-1", slot: 50 }), 1);
    assert.equal((await repo.getAccruals(mint)).size, 0, "zero, at once");
    assert.deepEqual([...(await repo.getAccruals(other.mint))], [[alice, 55n]], "another coin's accruals are not touched");
    // even if the staged round confirms afterwards, what it staged is zero too
    await repo.confirmEpoch(mint, 0, 2n, { signature: "post-2", postedAt: NOW, claimStart: NOW, expiresAt: NOW + 60 });
    assert.equal((await repo.getAccruals(mint)).size, 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM reward_accruals WHERE mint = $1", [mint])).rows[0].n, 0, "no row is left behind");

    // the next round finds the marker ...
    assert.deepEqual(await repo.pendingResets(mint), ["release-1"]);
    await repo.createPendingEpoch(epoch(mint, 3n, "release-1"), [], new Map([[bob, 10n]]), null);
    assert.deepEqual(await repo.pendingResets(mint), [], "... and once a round carries it, it is spent");
    assert.equal((await db.query("SELECT reset_signature FROM reward_epochs WHERE mint = $1 AND epoch_id = 3", [mint])).rows[0].reset_signature, "release-1");
    // a round that never landed gives the marker back to the next attempt
    await repo.abandonEpoch(mint, 0, 3n);
    assert.deepEqual(await repo.pendingResets(mint), ["release-1"]);
    await repo.createPendingEpoch(epoch(mint, 3n, "release-1"), [], new Map([[bob, 10n]]), null);
    await repo.confirmEpoch(mint, 0, 3n, { signature: "post-3", postedAt: NOW, claimStart: NOW, expiresAt: NOW + 60 });
    assert.deepEqual([...(await repo.getAccruals(mint))], [[bob, 10n]], "accruals start again from that round");
    // a second release later is a new marker; the first stays spent
    await repo.indexBatch(mint, [{ ...release, signature: "release-2", slot: 90 }], { signature: "release-2", slot: 90 });
    assert.deepEqual(await repo.pendingResets(mint), ["release-2"]);
    assert.equal((await repo.getAccruals(mint)).size, 0);
    // storing the same release twice does not zero anything twice (nothing to observe but the count)
    assert.equal(await repo.indexBatch(mint, [{ ...release, signature: "release-2", slot: 90 }], { signature: "release-2", slot: 90 }), 0);
  });
});

test("SQL: the epoch file index lists every published file of a coin, and the early file reads back", { skip }, async () => {
  await withDb(async (repo, db) => {
    const { mint } = await storeCoin(repo);
    await repo.createPendingEpoch(epoch(mint, 1n, null), [], null, { commitment: hex("1"), body: "{}" });
    await repo.createPendingEpoch({ ...epoch(mint, 1n, null), asset: 1, epochAddress: "D1" }, [], null, { commitment: hex("d"), body: "{}" });
    await repo.createPendingEpoch(epoch(mint, 2n, null), [], null, { commitment: hex("2"), body: "{}" });
    assert.deepEqual(await repo.listEpochFiles(mint), [{ asset: 0, epochId: 1n, commitment: hex("1") }, { asset: 0, epochId: 2n, commitment: hex("2") }, { asset: 1, epochId: 1n, commitment: hex("d") }]);
    assert.equal(await repo.getEarlyFile(mint), null);
    await db.query("INSERT INTO early_files (mint, commitment, body) VALUES ($1, $2, '{\"a\":1}')", [mint, hex("e")]);
    assert.deepEqual(await repo.getEarlyFile(mint), { commitment: hex("e"), body: '{"a":1}' });
  });
});
