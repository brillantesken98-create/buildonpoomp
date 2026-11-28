// Reads the LOCAL chain directly (no site, no database) and prints what it finds for one coin.
//   tsx state.mts <mint> [extra address to show the SOL and token balance of]...
import fs from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, getAccount, getMint, getTokenMetadata } from "@solana/spl-token";
import { bondingCurvePda, decodeCurve, devLockPda, getPlatformState, getVaultState, inboxPda, listRewardEpochs, tokenAta, vaultPda, PUMP_PROGRAM_ID } from "@bop/sdk";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8899";
if (!["127.0.0.1", "localhost"].includes(new URL(RPC).hostname)) throw new Error("local RPC only");
const KEYS = process.env.KEYS_DIR!;
const pub = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(`${KEYS}/${name}.json`, "utf8")))).publicKey;
const conn = new Connection(RPC, "confirmed");
const programId = pub("bop_vault-keypair");
const mint = new PublicKey(process.argv[2]);
const j = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x instanceof PublicKey ? x.toBase58() : x instanceof Uint8Array ? Buffer.from(x).toString("hex") : x)));

const mintAccount = await conn.getAccountInfo(mint);
const mintInfo = await getMint(conn, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
const meta = await getTokenMetadata(conn, mint, "confirmed", TOKEN_2022_PROGRAM_ID);
const curveAddr = bondingCurvePda(mint);
const curveAcc = await conn.getAccountInfo(curveAddr);
const curve = curveAcc ? decodeCurve(curveAddr, curveAcc.data) : null;
const vault = await getVaultState(conn, mint, { programId });
const platform = await getPlatformState(conn, { programId });
const inbox = inboxPda(programId, mint);
const lock = devLockPda(programId, mint);
const lockAcc = await getAccount(conn, lock, "confirmed", TOKEN_2022_PROGRAM_ID).catch(() => null);
const tokens = async (owner: PublicKey) => (await conn.getTokenAccountBalance(tokenAta(mint, owner)).catch(() => null))?.value.amount ?? "0";
const who: Record<string, PublicKey> = { payoutWallet: pub("proof-payout"), treasury: pub("dev-treasury"), keeper: pub("dev-keeper"), traderA: pub("proof-trader-a"), traderB: pub("proof-trader-b") };
process.argv.slice(3).forEach((a, i) => (who[`extra${i}`] = new PublicKey(a)));
const balances: Record<string, unknown> = {};
for (const [name, key] of Object.entries(who)) balances[name] = { address: key.toBase58(), lamports: await conn.getBalance(key), tokens: await tokens(key) };
const epochs = await listRewardEpochs(conn, mint, { programId });

console.log(JSON.stringify(j({
  slot: await conn.getSlot("confirmed"),
  programId,
  mint: { address: mint, ownerProgram: mintAccount?.owner, isToken2022: mintAccount?.owner.equals(TOKEN_2022_PROGRAM_ID), decimals: mintInfo.decimals, supplyBaseUnits: mintInfo.supply, supplyTokens: Number(mintInfo.supply) / 1e6, mintAuthority: mintInfo.mintAuthority, freezeAuthority: mintInfo.freezeAuthority },
  metadata: meta && { name: meta.name, symbol: meta.symbol, uri: meta.uri },
  bondingCurve: curve && { address: curveAddr, ownerProgram: curveAcc!.owner, ownedByPump: curveAcc!.owner.equals(PUMP_PROGRAM_ID), creator: curve.creator, creatorIsVaultInbox: curve.creator.equals(inbox), complete: curve.complete, realToken: curve.realToken, virtualQuote: curve.virtualQuote, virtualToken: curve.virtualToken, curveTokenBalance: await tokens(curveAddr) },
  vaultAddress: vaultPda(programId, mint),
  inbox: { address: inbox, lamports: await conn.getBalance(inbox) },
  vault,
  devLock: { address: lock, exists: !!lockAcc, tokenAccountOwner: lockAcc?.owner, mint: lockAcc?.mint, amount: lockAcc?.amount },
  platform,
  balances,
  rewardEpochs: epochs,
}), null, 1));
