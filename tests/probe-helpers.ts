// Frozen helper copy for tests/pump-probes.test.ts (the F4 probes P1 to P4).
//
// The probes are tripwires for a change on pump.fun's side, so they must not
// move when helpers.ts or v2-helpers.ts move: this file imports neither. It
// carries its own copy of the few pieces the probes need.
//
// SAFETY: localConnection refuses anything but a local validator. Keys come
// from .keys/ (gitignored) or are generated in memory. Nothing here reads
// ~/.config/solana.
//
//   SPIKE_RPC   RPC of the local validator (default http://127.0.0.1:8899)
//   BOP_IDL     path of the bop_vault IDL that matches the deployed program
//               (default packages/sdk/idl/bop_vault.json)
import * as anchor from "@coral-xyz/anchor";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SendTransactionError,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { OnlinePumpSdk, PUMP_SDK, canonicalPumpPoolPdaWithQuote, creatorVaultPda, getPumpAmmProgram } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");
const KEYS_DIR = path.join(ROOT, ".keys");
export const RPC = process.env.SPIKE_RPC ?? "http://127.0.0.1:8899";
export const WSOL = new PublicKey("So11111111111111111111111111111111111111112");
export const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
export const PUMP_PROGRAM_ID = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
export const PUMP_AMM_PROGRAM_ID = new PublicKey("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
export const PUMP_FEE_PROGRAM_ID = new PublicKey("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
/** Rent floor of the inbox (a 0-byte system account). */
export const INBOX_RESERVE = 890_880n;

export function localConnection(): Connection {
  const u = new URL(RPC);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) {
    throw new Error(`refusing to run the probes against non-local RPC ${RPC}`);
  }
  return new Connection(RPC, "confirmed");
}
function loadKeypair(name: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path.join(KEYS_DIR, `${name}.json`), "utf8"))));
}
/** A key kept under .keys/, shared with the version 2 test files (same platform roles). */
function namedKey(name: string): Keypair {
  const file = path.join(KEYS_DIR, `${name}.json`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  return loadKeypair(name);
}

const IDL_PATH = process.env.BOP_IDL ?? path.join(ROOT, "packages", "sdk", "idl", "bop_vault.json");
export const idl = JSON.parse(fs.readFileSync(IDL_PATH, "utf8"));
export const PROGRAM_ID = new PublicKey(idl.address);

export const conn = localConnection();
export const admin = loadKeypair("bop-admin");
/** pump.fun's patched admin on the test bed and mint authority of the USDC fixture. */
export const pumpAdmin = loadKeypair("spike-payer");
const rewardsAuthority = namedKey("test-v2-rewards");
const guardian = namedKey("test-v2-guardian");
const treasuryKp = namedKey("test-v2-treasury");
export const cranker = Keypair.generate();
export const trader = Keypair.generate();
export const launcher = Keypair.generate();
const teamWallet = Keypair.generate();

const wallet = {
  publicKey: admin.publicKey,
  signTransaction: async (tx: any) => tx,
  signAllTransactions: async (txs: any[]) => txs,
};
export const program = new anchor.Program(idl as anchor.Idl, new anchor.AnchorProvider(conn, wallet as any, { commitment: "confirmed" }));
const m = program.methods as any;
const acc = program.account as any;
export const amm: any = getPumpAmmProgram(conn);

export const bn = (n: bigint | number) => new BN(n.toString());
export const big = (b: any) => BigInt(b.toString());
export const SOL = (n: number) => BigInt(Math.round(n * LAMPORTS_PER_SOL));
export const USD = (n: number) => BigInt(Math.round(n * 1e6));
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const min = (...v: bigint[]) => v.reduce((a, b) => (b < a ? b : a));

// ---- PDAs --------------------------------------------------------------------
const pda = (seeds: (Buffer | Uint8Array)[], prog = PROGRAM_ID) => PublicKey.findProgramAddressSync(seeds, prog)[0];
const platformPda = () => pda([Buffer.from("platform")]);
export const vaultPda = (mint: PublicKey) => pda([Buffer.from("vault"), mint.toBuffer()]);
export const inboxPda = (mint: PublicKey) => pda([Buffer.from("inbox"), mint.toBuffer()]);
const bondingCurveOf = (mint: PublicKey) => pda([Buffer.from("bonding-curve"), mint.toBuffer()], PUMP_PROGRAM_ID);
const programDataPda = () => pda([PROGRAM_ID.toBuffer()], new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"));
export const ammGlobalConfig = () => pda([Buffer.from("global_config")], PUMP_AMM_PROGRAM_ID);
const ammEventAuthority = () => pda([Buffer.from("__event_authority")], PUMP_AMM_PROGRAM_ID);
const ammVolumeAcc = (u: PublicKey) => pda([Buffer.from("user_volume_accumulator"), u.toBuffer()], PUMP_AMM_PROGRAM_ID);
const feeConfigOf = (configProgram: PublicKey) => pda([Buffer.from("fee_config"), configProgram.toBuffer()], PUMP_FEE_PROGRAM_ID);
/** PumpSwap's creator vault authority of a coin creator. */
export const ammCreatorVaultAuthority = (creator: PublicKey) => pda([Buffer.from("creator_vault"), creator.toBuffer()], PUMP_AMM_PROGRAM_ID);
export const boostVaultAuthority = (pool: PublicKey) => pda([Buffer.from("boost_vault"), pool.toBuffer()], PUMP_AMM_PROGRAM_ID);
export { creatorVaultPda };

// ---- quotes ------------------------------------------------------------------
export interface Quote {
  name: "SOL" | "USDC";
  kind: number;
  mint: PublicKey;
  program: PublicKey;
  decimals: number;
}
export const Q_SOL: Quote = { name: "SOL", kind: 0, mint: WSOL, program: TOKEN_PROGRAM_ID, decimals: 9 };
export const Q_USDC: Quote = { name: "USDC", kind: 1, mint: USDC, program: TOKEN_PROGRAM_ID, decimals: 6 };
export const ata = (mint: PublicKey, owner: PublicKey, tokenProgram: PublicKey = TOKEN_2022_PROGRAM_ID) =>
  getAssociatedTokenAddressSync(mint, owner, true, tokenProgram);
export const createAta = (payer: PublicKey, mint: PublicKey, owner: PublicKey, tokenProgram: PublicKey = TOKEN_2022_PROGRAM_ID) =>
  createAssociatedTokenAccountIdempotentInstruction(payer, ata(mint, owner, tokenProgram), owner, mint, tokenProgram);

// ---- sending -----------------------------------------------------------------
export interface SendResult {
  ok: boolean;
  signature?: string;
  error?: string;
  logs?: string[];
}
export async function airdrop(to: PublicKey, sol: number) {
  const sig = await conn.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
  const bh = await conn.getLatestBlockhash();
  await conn.confirmTransaction({ signature: sig, ...bh }, "confirmed");
}
/** Sends a legacy transaction and never throws: a failure is returned with its logs. */
export async function send(ixs: TransactionInstruction[], signers: Keypair[], cu = 600_000): Promise<SendResult> {
  const tx = new Transaction();
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }));
  for (const ix of ixs) tx.add(ix);
  try {
    const signature = await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
    const t = await conn.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    return { ok: true, signature, logs: t?.meta?.logMessages ?? [] };
  } catch (e: any) {
    let logs: string[] | undefined = e?.logs ?? e?.transactionLogs;
    if (!logs && e instanceof SendTransactionError) {
      try {
        logs = await e.getLogs(conn);
      } catch {}
    }
    return { ok: false, error: String(e?.message ?? e), logs };
  }
}
export async function mustSend(label: string, ixs: TransactionInstruction[], signers: Keypair[], cu = 600_000): Promise<SendResult> {
  const r = await send(ixs, signers, cu);
  if (!r.ok) throw new Error(`${label} failed: ${r.error}\n${(r.logs ?? []).slice(-25).join("\n")}`);
  return r;
}
/** Simulates (never sends) and returns the error, the logs and the post-state of `addresses`. */
export async function simulate(ixs: TransactionInstruction[], payer: PublicKey, addresses: PublicKey[] = []) {
  const bh = await conn.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: bh.blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs],
  }).compileToLegacyMessage();
  const r = await conn.simulateTransaction(new VersionedTransaction(msg), {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "confirmed",
    accounts: { encoding: "base64", addresses: addresses.map((a) => a.toBase58()) },
  });
  const accounts = (r.value.accounts ?? []).map((a) => (a ? { lamports: BigInt(a.lamports), data: Buffer.from(a.data[0], "base64") } : null));
  return { err: r.value.err, logs: r.value.logs ?? [], returnData: r.value.returnData, accounts };
}
/**
 * What a failed transaction says about itself: the program that failed, its
 * custom error number, and Anchor's own error line when there is one.
 */
export function failureOf(r: SendResult) {
  const logs = r.logs ?? [];
  let failedProgram: string | null = null;
  let code: number | null = null;
  for (const l of logs) {
    const f = /^Program (\w+) failed: custom program error: 0x([0-9a-fA-F]+)/.exec(l);
    if (f) {
      failedProgram = f[1];
      code = parseInt(f[2], 16);
      break; // the innermost failure is logged first
    }
  }
  if (code === null) {
    const e = /custom program error: 0x([0-9a-fA-F]+)/.exec(r.error ?? "");
    if (e) code = parseInt(e[1], 16);
  }
  const anchorLine = logs.find((l) => /Error Code: /.test(l)) ?? null;
  const name = anchorLine ? (/Error Code: (\w+)/.exec(anchorLine)?.[1] ?? null) : null;
  return { failedProgram, code, name, anchorLine };
}
export const bal = async (k: PublicKey) => BigInt(await conn.getBalance(k, "confirmed"));
export async function tokenBalance(account: PublicKey): Promise<bigint> {
  try {
    return BigInt((await conn.getTokenAccountBalance(account, "confirmed")).value.amount);
  } catch {
    return 0n;
  }
}
export async function chainTime(): Promise<number> {
  const t = await conn.getBlockTime(await conn.getSlot("confirmed"));
  if (t === null) throw new Error("no block time");
  return t;
}
export const eventOf = (logs: string[] | undefined, name: string): any =>
  [...new anchor.EventParser(program.programId, program.coder).parseLogs(logs ?? [])].find((e) => e.name.toLowerCase() === name.toLowerCase());

// ---- platform ----------------------------------------------------------------
/**
 * Fills every field the IDL names and `value` leaves out with its zero value
 * (0, false, empty list, null option). A later program version that adds
 * arguments is then still driven by this frozen file, with the new arguments
 * at their "off" value.
 */
export function withIdlDefaults(typeName: string, value: Record<string, any>): Record<string, any> {
  const def = (idl.types as any[]).find((t) => t.name === typeName);
  if (!def || def.type.kind !== "struct") throw new Error(`IDL has no struct ${typeName}`);
  const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_m, c) => c.toUpperCase());
  const zero = (t: any): any => {
    if (typeof t === "string") {
      if (t === "bool") return false;
      if (t === "pubkey") return PublicKey.default;
      if (t === "string") return "";
      if (t === "bytes") return Buffer.alloc(0);
      if (["u8", "u16", "u32", "i8", "i16", "i32"].includes(t)) return 0;
      return new BN(0);
    }
    if (t.vec) return [];
    if (t.option) return null;
    if (t.array) return Array.from({ length: t.array[1] }, () => zero(t.array[0]));
    if (t.defined) return withIdlDefaults(t.defined.name, {});
    throw new Error(`no default for IDL type ${JSON.stringify(t)}`);
  };
  const fill = (t: any, v: any): any => {
    if (v === undefined) return zero(t);
    if (v === null || typeof t === "string") return v;
    if (t.defined) {
      const d = (idl.types as any[]).find((x) => x.name === t.defined.name);
      return d?.type.kind === "struct" ? withIdlDefaults(t.defined.name, v) : v;
    }
    if (t.vec) return (v as any[]).map((x) => fill(t.vec, x));
    if (t.array) return (v as any[]).map((x) => fill(t.array[0], x));
    if (t.option) return fill(t.option, v);
    return v;
  };
  const out: Record<string, any> = {};
  for (const f of def.type.fields) out[camel(f.name)] = fill(f.type, value[camel(f.name)]);
  return out;
}

/** Same platform the version 2 files set up (fee 100 bps, every quote kind on), created only when missing. */
export async function setupPlatform() {
  for (const k of [admin, cranker, launcher, pumpAdmin]) if ((await bal(k.publicKey)) < SOL(50)) await airdrop(k.publicKey, 100);
  await airdrop(trader.publicKey, 2000);
  if (await conn.getAccountInfo(platformPda())) return;
  await mustSend(
    "initialize_platform",
    [
      await m
        .initializePlatform(
          withIdlDefaults("InitializePlatformArgs", {
            admin: admin.publicKey,
            guardian: guardian.publicKey,
            treasury: treasuryKp.publicKey,
            rewardsAuthority: rewardsAuthority.publicKey,
            platformFeeBps: 100,
            minClaimWindowSecs: bn(5),
          }),
        )
        .accountsPartial({ upgradeAuthority: admin.publicKey, platform: platformPda(), program: PROGRAM_ID, programData: programDataPda(), systemProgram: SystemProgram.programId })
        .instruction(),
      await m
        .updatePlatform(withIdlDefaults("UpdatePlatformArgs", { allowedQuoteKinds: 0b1111 }))
        .accountsPartial({ admin: admin.publicKey, platform: platformPda() })
        .instruction(),
    ],
    [admin],
  );
}

// ---- launch and graduation ------------------------------------------------------
export const BUYBACK_INTERVAL_SECS = 10;
export const fetchVault = (mint: PublicKey) => acc.vault.fetch(vaultPda(mint));
export async function mintQuote(q: Quote, to: PublicKey, amount: bigint) {
  await mustSend("mint test quote", [createAta(pumpAdmin.publicKey, q.mint, to, q.program), createMintToInstruction(q.mint, ata(q.mint, to, q.program), pumpAdmin.publicKey, amount, [], q.program)], [pumpAdmin]);
}
/** Wraps `lamports` into `owner`'s wrapped-SOL account (created when missing). */
export const wrapIxs = (owner: PublicKey, lamports: bigint) => [
  createAta(owner, WSOL, owner, TOKEN_PROGRAM_ID),
  SystemProgram.transfer({ fromPubkey: owner, toPubkey: ata(WSOL, owner, TOKEN_PROGRAM_ID), lamports }),
  createSyncNativeInstruction(ata(WSOL, owner, TOKEN_PROGRAM_ID), TOKEN_PROGRAM_ID),
];
async function curveOf(mint: PublicKey) {
  const info = await conn.getAccountInfo(bondingCurveOf(mint), "confirmed");
  if (!info) throw new Error("no curve");
  const d = info.data;
  return { complete: d[48] !== 0, seed: d.length >= 150 ? d.readBigUInt64LE(142) : 0n };
}
const quoteArgs = (q: Quote) => (q.kind === 0 ? {} : { quoteMint: q.mint, quoteTokenProgram: q.program });

/** init_vault, pump.fun create_v2 (creator = the inbox), activate: a plain coin with a 50 / 30 / 20 split. */
export async function launch(q: Quote) {
  const mintKp = Keypair.generate();
  const mint = mintKp.publicKey;
  const sp = { buybackBps: 5000, holdersBps: 3000, creatorBps: 2000, reserveBps: 0 };
  const args = withIdlDefaults("InitVaultArgs", {
    rules: {
      creatorWallet: teamWallet.publicKey,
      splits: [sp, { ...sp }],
      teamBps: [10_000],
      buybackMaxSpend: bn(SOL(1)),
      buybackMinIntervalSecs: bn(BUYBACK_INTERVAL_SECS),
      buybackMaxSlippageBps: 500,
    },
    maxPlatformFeeBps: 1000,
    quoteKind: q.kind,
  });
  const initVault = await m
    .initVault(args)
    .accountsPartial({
      launcher: launcher.publicKey,
      mint,
      platform: platformPda(),
      vault: vaultPda(mint),
      inbox: inboxPda(mint),
      bondingCurve: bondingCurveOf(mint),
      milestones: null,
      quoteMint: q.mint,
      quoteTokenProgram: q.kind === 0 ? null : q.program,
      inboxQuoteAccount: q.kind === 0 ? null : ata(q.mint, inboxPda(mint), q.program),
      launcherQuoteAccount: null,
      associatedTokenProgram: q.kind === 0 ? null : ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .remainingAccounts([{ pubkey: teamWallet.publicKey, isSigner: false, isWritable: false }])
    .instruction();
  await mustSend("init_vault", [initVault], [launcher, mintKp]);
  const create = await PUMP_SDK.createV2Instruction({
    mint,
    name: "Probe Coin",
    symbol: "PROBE",
    uri: "https://example.invalid/probe.json",
    creator: inboxPda(mint),
    user: launcher.publicKey,
    mayhemMode: false,
    ...quoteArgs(q),
  } as any);
  await mustSend("create_v2", [create], [launcher, mintKp], 800_000);
  const seed = (await curveOf(mint)).seed;
  await mustSend(
    "activate",
    [await m.activate(bn(seed), bn(seed)).accountsPartial({ vault: vaultPda(mint), inbox: inboxPda(mint), mint, bondingCurve: bondingCurveOf(mint), quoteMint: q.mint, quoteBondingCurve: null, authority: null }).instruction()],
    [cranker],
  );
  return mint;
}
async function traderBuyCurve(mint: PublicKey, q: Quote, amount: bigint) {
  if (q.kind !== 0) await mintQuote(q, trader.publicKey, amount);
  const ix = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({ user: trader.publicKey, mint, spendableQuoteIn: bn(amount), minTokensOut: new BN(1), ...quoteArgs(q) } as any);
  const pre: TransactionInstruction[] = [createAta(trader.publicKey, mint, trader.publicKey)];
  if (q.kind !== 0) {
    const list: PublicKey[] = ((await new OnlinePumpSdk(conn).fetchGlobal()) as any).buybackFeeRecipients;
    const w = list.find((x) => ata(q.mint, x, q.program).equals(ix.keys[13].pubkey));
    if (w) pre.push(createAta(trader.publicKey, q.mint, w, q.program));
  }
  await mustSend("trader curve buy", [...pre, ix], [trader]);
}
async function collectIx(mint: PublicKey, q: Quote) {
  const inbox = inboxPda(mint);
  const sweep = await PUMP_SDK.sweepCreatorFeeInstruction({ payer: cranker.publicKey, mint, creator: inbox, quoteMint: q.mint, ...(q.kind === 0 ? {} : { quoteTokenProgram: q.program }) } as any);
  const k = sweep.keys.map((x) => x.pubkey);
  return m
    .collect()
    .accountsPartial({
      cranker: cranker.publicKey,
      vault: vaultPda(mint),
      inbox,
      mint,
      pumpGlobal: k[1],
      quoteMint: q.mint,
      quoteTokenProgram: q.program,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
      bondingCurve: k[7],
      associatedQuoteBondingCurve: k[8],
      creatorVault: creatorVaultPda(inbox),
      creatorVaultQuoteAccount: ata(q.mint, creatorVaultPda(inbox), q.program),
      inboxQuoteAccount: ata(q.mint, inbox, q.program),
      pumpEventAuthority: k[11],
      pumpProgram: PUMP_PROGRAM_ID,
    })
    .instruction();
}
/**
 * A coin taken all the way to its canonical PumpSwap pool: launched through the
 * vault, bought to completion on the curve, migrate_v2, then `collect` (which
 * latches the vault's graduation).
 */
export async function graduatedCoin(q: Quote) {
  const mint = await launch(q);
  const step = q.kind === 0 ? SOL(30) : USD(3_000);
  for (let i = 0; i < 40 && !(await curveOf(mint)).complete; i++) await traderBuyCurve(mint, q, step);
  if (!(await curveOf(mint)).complete) throw new Error("curve did not complete");
  const global: any = await new OnlinePumpSdk(conn).fetchGlobal();
  await mustSend(
    "migrate_v2",
    [await PUMP_SDK.migrateV2Instruction({ withdrawAuthority: global.withdrawAuthority, mint, user: cranker.publicKey, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: q.program, ...(q.kind === 0 ? {} : { quoteMint: q.mint }) } as any)],
    [cranker],
    1_200_000,
  );
  await mustSend("collect (latches graduation)", [await collectIx(mint, q)], [cranker], 800_000);
  if (!(await fetchVault(mint)).graduated) throw new Error("the vault did not latch graduation");
  return mint;
}

// ---- PumpSwap --------------------------------------------------------------------
export async function ammGlobal() {
  const info = (await conn.getAccountInfo(ammGlobalConfig(), "confirmed"))!;
  return { size: info.data.length, g: amm.coder.accounts.decode("globalConfig", info.data) as any };
}
export const poolOf = (mint: PublicKey, q: Quote) => canonicalPumpPoolPdaWithQuote(mint, q.mint);
/** The pool as pump.fun stores it, plus the live balances PumpSwap prices from. */
export async function poolState(mint: PublicKey, q: Quote) {
  const key = poolOf(mint, q);
  const info = await conn.getAccountInfo(key, "confirmed");
  if (!info) throw new Error("no pool");
  const p: any = amm.coder.accounts.decode("pool", info.data);
  const base = await tokenBalance(p.poolBaseTokenAccount);
  const quoteVault = await tokenBalance(p.poolQuoteTokenAccount);
  const virtualQuote = big(p.virtualQuoteReserves);
  return {
    key,
    p,
    size: info.data.length,
    base,
    quoteVault,
    virtualQuote,
    /** effective quote reserves as pump.fun's docs define them */
    quote: quoteVault + virtualQuote,
    creatorFees: big(p.creatorFees),
    protocolFees: big(p.protocolFees),
    lpSupply: big(p.lpSupply),
    creatorFeeBps: big(p.creatorFeeBps),
  };
}
async function ammRecipient() {
  return ((await ammGlobal()).g.buybackFeeRecipients as PublicKey[]).find((k) => !k.equals(PublicKey.default))!;
}
async function ammSwapAccounts(mint: PublicKey, q: Quote, user: PublicKey) {
  const s = await poolState(mint, q);
  return {
    pool: s.key,
    user,
    globalConfig: ammGlobalConfig(),
    baseMint: mint,
    quoteMint: q.mint,
    userBaseTokenAccount: ata(mint, user),
    userQuoteTokenAccount: ata(q.mint, user, q.program),
    poolBaseTokenAccount: s.p.poolBaseTokenAccount,
    poolQuoteTokenAccount: s.p.poolQuoteTokenAccount,
    baseTokenProgram: TOKEN_2022_PROGRAM_ID,
    quoteTokenProgram: q.program,
    userVolumeAccumulator: ammVolumeAcc(user),
    feeConfig: feeConfigOf(PUMP_AMM_PROGRAM_ID),
    buybackFeeRecipient: ata(q.mint, await ammRecipient(), q.program),
  };
}
/** Puts `amount` of the quote into `who`'s quote account: minted test USDC, or wrapped SOL. */
export async function fundQuote(q: Quote, who: Keypair, amount: bigint) {
  if (q.kind === 0) await mustSend("wrap SOL", wrapIxs(who.publicKey, amount), [who]);
  else await mintQuote(q, who.publicKey, amount);
}
/** PumpSwap buy_exact_quote_in_v2 as an ordinary wallet (the quote must already be in its quote account). */
export async function poolBuyIxs(mint: PublicKey, q: Quote, quoteIn: bigint, who = trader) {
  return [
    createAta(who.publicKey, mint, who.publicKey),
    createAta(who.publicKey, q.mint, await ammRecipient(), q.program),
    await amm.methods.buyExactQuoteInV2(bn(quoteIn), new BN(1)).accountsPartial(await ammSwapAccounts(mint, q, who.publicKey)).instruction(),
  ] as TransactionInstruction[];
}
export async function poolSellIx(mint: PublicKey, q: Quote, tokens: bigint, who = trader): Promise<TransactionInstruction> {
  return amm.methods.sellV2(bn(tokens), new BN(1)).accountsPartial(await ammSwapAccounts(mint, q, who.publicKey)).instruction();
}
/** What a buy of `quoteIn` would return right now: a simulation, nothing is sent. */
export async function buyQuoteNow(mint: PublicKey, q: Quote, quoteIn: bigint, who = trader): Promise<bigint> {
  const userBase = ata(mint, who.publicKey);
  const before = await tokenBalance(userBase);
  const r = await simulate(await poolBuyIxs(mint, q, quoteIn, who), who.publicKey, [userBase]);
  if (r.err || !r.accounts[0]) throw new Error(`buy quote simulation failed: ${JSON.stringify(r.err)}\n${r.logs.slice(-12).join("\n")}`);
  return r.accounts[0].data.readBigUInt64LE(64) - before;
}
export async function collectAmmIx(mint: PublicKey, q: Quote) {
  const inbox = inboxPda(mint);
  const s = await poolState(mint, q);
  const auth = ammCreatorVaultAuthority(inbox);
  return m
    .collectAmm()
    .accountsPartial({
      cranker: cranker.publicKey,
      vault: vaultPda(mint),
      inbox,
      quoteMint: q.mint,
      pool: s.key,
      poolQuoteTokenAccount: s.p.poolQuoteTokenAccount,
      ammGlobalConfig: ammGlobalConfig(),
      coinCreatorVaultAuthority: auth,
      coinCreatorVaultAta: ata(q.mint, auth, q.program),
      creatorVault: creatorVaultPda(inbox),
      creatorVaultQuoteAccount: ata(q.mint, creatorVaultPda(inbox), q.program),
      inboxQuoteAccount: ata(q.mint, inbox, q.program),
      ammEventAuthority: ammEventAuthority(),
      ammProgram: PUMP_AMM_PROGRAM_ID,
      pumpEventAuthority: pda([Buffer.from("__event_authority")], PUMP_PROGRAM_ID),
      pumpProgram: PUMP_PROGRAM_ID,
      quoteTokenProgram: q.program,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction() as Promise<TransactionInstruction>;
}
export async function ammBuybackIx(mint: PublicKey, q: Quote, spend: bigint, minOut: bigint) {
  const inbox = inboxPda(mint);
  const a = await ammSwapAccounts(mint, q, inbox);
  const g = (await ammGlobal()).g;
  const w = q.kind === 0 ? undefined : (g.buybackFeeRecipients as PublicKey[]).find((x) => ata(q.mint, x, q.program).equals(a.buybackFeeRecipient));
  return m
    .buybackAndBurnAmm(bn(spend), bn(minOut))
    .accountsPartial({
      cranker: cranker.publicKey,
      vault: vaultPda(mint),
      inbox,
      mint,
      inboxTokenAccount: ata(mint, inbox),
      inboxQuoteAccount: ata(q.mint, inbox, q.program),
      quoteMint: q.mint,
      pool: a.pool,
      poolBaseTokenAccount: a.poolBaseTokenAccount,
      poolQuoteTokenAccount: a.poolQuoteTokenAccount,
      ammGlobalConfig: a.globalConfig,
      userVolumeAccumulator: a.userVolumeAccumulator,
      ammFeeConfig: a.feeConfig,
      pumpFeeProgram: PUMP_FEE_PROGRAM_ID,
      buybackFeeRecipient: a.buybackFeeRecipient,
      ammEventAuthority: ammEventAuthority(),
      ammProgram: PUMP_AMM_PROGRAM_ID,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
      quoteTokenProgram: q.program,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .remainingAccounts(w ? [{ pubkey: w, isSigner: false, isWritable: false }] : [])
    .instruction() as Promise<TransactionInstruction>;
}

// ---- pool buyback plan (mirror of the deployed program's bounds) -------------------
async function fetchPumpFees(configProgram: PublicKey, marketCap: bigint, quoteMint: PublicKey) {
  const data = Buffer.alloc(8 + 1 + 16 + 32);
  Buffer.from([154, 237, 138, 92, 162, 2, 162, 187]).copy(data, 0);
  data[8] = 1;
  data.writeBigUInt64LE(marketCap & ((1n << 64n) - 1n), 9);
  data.writeBigUInt64LE(marketCap >> 64n, 17);
  quoteMint.toBuffer().copy(data, 25);
  const ix = new TransactionInstruction({
    programId: PUMP_FEE_PROGRAM_ID,
    keys: [
      { pubkey: feeConfigOf(configProgram), isSigner: false, isWritable: false },
      { pubkey: configProgram, isSigner: false, isWritable: false },
    ],
    data,
  });
  const r = await simulate([ix], cranker.publicKey);
  if (r.err || !r.returnData) throw new Error(`get_fees_with_quote_mint failed: ${JSON.stringify(r.err)}\n${r.logs.join("\n")}`);
  const ret = Buffer.from(r.returnData.data[0], "base64");
  const lp = ret.readBigUInt64LE(0);
  const protocol = ret.readBigUInt64LE(8);
  const creator = ret.readBigUInt64LE(16);
  return { lp, protocol, creator };
}
/** The most a pool buyback may spend right now and the min_tokens_out floor for a spend. */
export async function poolPlan(mint: PublicKey, q: Quote) {
  const s = await poolState(mint, q);
  const v = await fetchVault(mint);
  const supply = BigInt((await conn.getTokenSupply(mint, "confirmed")).value.amount);
  const fees = await fetchPumpFees(PUMP_AMM_PROGRAM_ID, (s.quote * supply) / s.base, q.mint);
  const share = !v.locked ? 10_000n : BigInt(v.splits[1].creatorBps);
  const lo = s.creatorFeeBps === 0n ? fees.creator : min(fees.creator, s.creatorFeeBps);
  const capCenti = min((fees.protocol * 100n + (lo * (10_000n - share)) / 100n) / 2n, 25n * 100n);
  const impactCap = (s.quote * capCenti) / 1_000_000n;
  const seed = big(v.seed);
  const maxSpend = q.kind === 0 ? big(v.buybackMaxSpend) : big(v.buybackMaxSpend) > seed / 3000n ? big(v.buybackMaxSpend) : seed / 3000n;
  const allowed = min(big(v.buybackAmount), maxSpend, impactCap);
  const hi = s.creatorFeeBps > fees.creator ? s.creatorFeeBps : fees.creator;
  let keep = 10_000n - (fees.lp + fees.protocol + hi) - BigInt(v.buybackMaxSlippageBps);
  if (keep < 0n) keep = 0n;
  return { allowed, bucket: big(v.buybackAmount), impactCap, floor: (x: bigint) => (((s.base * x) / (s.quote + x)) * keep) / 10_000n };
}
