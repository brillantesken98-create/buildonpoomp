// Sets up the platform on the LOCAL dev stack (scripts/dev-stack.sh): keeper,
// guardian and treasury keys under .keys/, initialize_platform, and the launch
// lookup table. Prints one JSON line. Refuses any RPC that is not this machine.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, LAMPORTS_PER_SOL, Transaction, type TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { PublicKey } from "@solana/web3.js";
import { USDC_QUOTE, getLaunchLookupAddresses, getPlatformState, initializePlatformInstruction, lookupTableInstructions, updatePlatformInstruction, type Ctx } from "@bop/sdk";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8899";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(RPC).hostname)) throw new Error(`refusing to run against non-local RPC ${RPC}`);

const keyPath = (name: string) => path.join(ROOT, ".keys", `${name}.json`);
const loadKey = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath(name), "utf8"))));
function loadOrCreate(name: string): Keypair {
  if (fs.existsSync(keyPath(name))) return loadKey(name);
  const k = Keypair.generate();
  fs.writeFileSync(keyPath(name), JSON.stringify([...k.secretKey]), { mode: 0o600 });
  return k;
}

const conn = new Connection(RPC, "confirmed");
const admin = loadKey("bop-admin");
const programId = loadKey("bop_vault-keypair").publicKey;
const ctx: Ctx = { connection: conn, programId };
const keeper = loadOrCreate("dev-keeper");
const guardian = loadOrCreate("dev-guardian");
const treasury = loadOrCreate("dev-treasury");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const send = (ixs: TransactionInstruction[]) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [admin], { commitment: "confirmed" });

const sig = await conn.requestAirdrop(keeper.publicKey, 20 * LAMPORTS_PER_SOL);
await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");

if (!(await getPlatformState(conn, { programId }))) {
  await send([
    await initializePlatformInstruction(ctx, {
      upgradeAuthority: admin.publicKey,
      admin: admin.publicKey,
      guardian: guardian.publicKey,
      treasury: treasury.publicKey,
      rewardsAuthority: keeper.publicKey,
      platformFeeBps: Number(process.env.DEV_PLATFORM_FEE_BPS ?? 100),
      minClaimWindowSecs: 5,
    }),
  ]);
}

// version 2: USDC and custom-pair launches are off until the admin switches them on
if (((await getPlatformState(conn, { programId }))?.allowedQuoteKinds ?? 0) !== 0b1111) await send([await updatePlatformInstruction(ctx, { admin: admin.publicKey, allowedQuoteKinds: 0b1111 })]);

// the lookup table holds what a SOL launch and a USDC launch always touch
const byKey = new Map<string, PublicKey>();
for (const q of [undefined, USDC_QUOTE]) for (const a of await getLaunchLookupAddresses(ctx, q)) byKey.set(a.toBase58(), a);
const addresses = [...byKey.values()];
const lut = lookupTableInstructions({ authority: admin.publicKey, payer: admin.publicKey, recentSlot: await conn.getSlot("finalized"), addresses });
await send([lut.create]);
for (const ext of lut.extend) await send([ext]);
// a table can be used one slot after its last extension
const start = await conn.getSlot("confirmed");
while ((await conn.getSlot("confirmed")) < start + 2) await sleep(200);
const table = (await conn.getAddressLookupTable(lut.table)).value;
if (!table || table.state.addresses.length !== addresses.length) throw new Error("the lookup table was not filled");

const platform = await getPlatformState(conn, { programId });
process.stdout.write(JSON.stringify({ programId: programId.toBase58(), lookupTable: lut.table.toBase58(), keeper: keeper.publicKey.toBase58(), platformFeeBps: platform?.platformFeeBps ?? null, lookupAddresses: addresses.length }) + "\n");
