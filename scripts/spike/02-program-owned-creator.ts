// SPIKE 02: is a data-carrying account owned by a third-party program rejected
// as `creator`? And an executable account? (COLLECT_CREATOR_FEE.md says the
// creator "must not be owned by the Pump Fees program and must not be executable".)
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  airdrop,
  describeAccount,
  lamports,
  loadOrCreateKeypair,
  localConnection,
  saveResult,
  trySend,
} from "./lib";
import {
  buyV2,
  buyV3,
  collectCreatorFeeV2Ix,
  createCoin,
  creatorVaultPda,
  readCurve,
  sweepCreatorFeeIx,
} from "./pump";

const conn = localConnection();
const payer = loadOrCreateKeypair("spike-payer");
const trader = loadOrCreateKeypair("spike-trader");
const cranker = loadOrCreateKeypair("spike-cranker");
const placeholderVaultProgram = loadOrCreateKeypair("placeholder-vault-program").publicKey;
for (const k of [payer, trader, cranker]) {
  if ((await lamports(conn, k.publicKey)) < 50e9) await airdrop(conn, k.publicKey, 200);
}

const out: any = { cases: [] };

async function runCase(name: string, creator: PublicKey, note: string) {
  console.log(`\n== ${name}: creator=${creator.toBase58()} (${note})`);
  const before = await describeAccount(conn, creator);
  const { mint, res: create } = await createCoin(conn, { payer, creator, label: "create_v2" });
  const c: any = { name, note, creator: creator.toBase58(), creatorAccountBefore: before, create: { ok: create.ok, error: create.error, logsTail: create.logs?.slice(-6) } };
  out.cases.push(c);
  if (!create.ok) return c;
  c.curveCreator = (await readCurve(conn, mint.publicKey)).creator;
  const b2 = await buyV2(conn, trader, mint.publicKey, 1e9, "buy_v2 1 SOL");
  const b3 = await buyV3(conn, trader, mint.publicKey, 1e9, "buy_exact_quote_in_v3 1 SOL");
  c.buyV2 = { ok: b2.ok, error: b2.error, logsTail: b2.ok ? undefined : b2.logs?.slice(-6) };
  c.buyV3 = { ok: b3.ok, error: b3.error, logsTail: b3.ok ? undefined : b3.logs?.slice(-6) };
  const l0 = await lamports(conn, creator);
  const sweep = await trySend(conn, "sweep_creator_fee", [await sweepCreatorFeeIx(cranker.publicKey, mint.publicKey, creator)], [cranker]);
  const vaultBefore = await lamports(conn, creatorVaultPda(creator));
  const collect = await trySend(conn, "collect_creator_fee_v2", [await collectCreatorFeeV2Ix(conn, creator)], [cranker]);
  const l1 = await lamports(conn, creator);
  c.sweep = { ok: sweep.ok, error: sweep.error, logsTail: sweep.ok ? undefined : sweep.logs?.slice(-6) };
  c.collect = { ok: collect.ok, error: collect.error, logsTail: collect.ok ? undefined : collect.logs?.slice(-8) };
  c.creatorVaultLamportsBeforeCollect = vaultBefore;
  c.creatorLamports = { before: l0, after: l1, gain: l1 - l0 };
  c.creatorAccountAfter = await describeAccount(conn, creator);
  console.log(`   creator lamports ${l0} -> ${l1} (gain ${l1 - l0}); vault before collect ${vaultBefore}`);
  return c;
}

// (b1) a 64-byte data account OWNED BY the placeholder third-party program id.
//      (The owner program does not need to be deployed for the ownership check.)
const dataAcct = Keypair.generate();
const space = 64;
await trySend(
  conn,
  "create 64-byte account owned by placeholder program",
  [
    SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: dataAcct.publicKey,
      lamports: await conn.getMinimumBalanceForRentExemption(space),
      space,
      programId: placeholderVaultProgram,
    }),
  ],
  [payer, dataAcct],
);
const b1 = await runCase("program_owned_data_account", dataAcct.publicKey, "64 bytes of data, owner = third-party program id");

// (b2) a zero-data account assigned to the third-party program (owned, no data)
const assigned = Keypair.generate();
await trySend(
  conn,
  "create 0-byte account owned by placeholder program",
  [
    SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: assigned.publicKey,
      lamports: await conn.getMinimumBalanceForRentExemption(0),
      space: 0,
      programId: placeholderVaultProgram,
    }),
  ],
  [payer, assigned],
);
const b2 = await runCase("program_owned_empty_account", assigned.publicKey, "0 bytes, owner = third-party program id");

// (b3) an executable account (the SPL Token program) as creator
const b3 = await runCase("executable_account", TOKEN_PROGRAM_ID, "executable program account");

// (b4) baseline: plain wallet creator
const b4 = await runCase("plain_wallet_baseline", Keypair.generate().publicKey, "ordinary never-funded wallet address");

out.summary = Object.fromEntries(
  [b1, b2, b3, b4].map((c) => [c.name, { create: c.create.ok, collect: c.collect?.ok ?? null, gain: c.creatorLamports?.gain ?? null }]),
);
console.log("\nSUMMARY", out.summary);
saveResult("02-program-owned-creator", out);
