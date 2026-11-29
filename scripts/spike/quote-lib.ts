// Helpers shared by the V2 design spikes (08 USDC pair, 09 custom pair): token
// quotes, the PDA signer proxy, pump-fees view calls. LOCAL VALIDATOR ONLY.
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { PUMP_FEE_PROGRAM_ID, PUMP_PROGRAM_ID, PUMP_AMM_PROGRAM_ID, PUMP_SDK, bondingCurvePda, getPumpProgram } from "@pump-fun/pump-sdk";
import BN from "bn.js";

export const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

export const ata = (mint: PublicKey, owner: PublicKey, program: PublicKey) =>
  getAssociatedTokenAddressSync(mint, owner, true, program);

export const createAta = (payer: PublicKey, mint: PublicKey, owner: PublicKey, program: PublicKey) =>
  createAssociatedTokenAccountIdempotentInstruction(payer, ata(mint, owner, program), owner, mint, program);

/** Wrap an instruction so the test-only proxy signs it as the inbox PDA ["inbox", mint]. */
export function asInbox(proxyProgram: PublicKey, mint: PublicKey, inbox: PublicKey, bump: number, inner: TransactionInstruction) {
  return new TransactionInstruction({
    programId: proxyProgram,
    keys: [
      { pubkey: inner.programId, isSigner: false, isWritable: false },
      ...inner.keys.map((k) => (k.pubkey.equals(inbox) ? { ...k, isSigner: false } : k)),
    ],
    data: Buffer.concat([Buffer.from([bump]), mint.toBuffer(), inner.data]),
  });
}

export const feeConfigPda = (configProgram: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("fee_config"), configProgram.toBuffer()], PUMP_FEE_PROGRAM_ID)[0];

/**
 * pump-fees `get_fees_with_quote_mint` as a view (simulateTransaction, nothing
 * is sent): the Fees pump.fun / PumpSwap charge a canonical curve or pool at
 * `marketCap` (in the quote's base units) for `quoteMint`.
 */
export async function viewFees(conn: Connection, payer: PublicKey, venue: "curve" | "pool", marketCap: bigint, quoteMint: PublicKey) {
  const configProgram = venue === "curve" ? PUMP_PROGRAM_ID : PUMP_AMM_PROGRAM_ID;
  const data = Buffer.alloc(8 + 1 + 16 + 32);
  Buffer.from([154, 237, 138, 92, 162, 2, 162, 187]).copy(data, 0);
  data[8] = 1;
  data.writeBigUInt64LE(marketCap & ((1n << 64n) - 1n), 9);
  data.writeBigUInt64LE(marketCap >> 64n, 17);
  quoteMint.toBuffer().copy(data, 25);
  const ix = new TransactionInstruction({
    programId: PUMP_FEE_PROGRAM_ID,
    keys: [
      { pubkey: feeConfigPda(configProgram), isSigner: false, isWritable: false },
      { pubkey: configProgram, isSigner: false, isWritable: false },
    ],
    data,
  });
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ix);
  tx.feePayer = payer;
  tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  const sim = await conn.simulateTransaction(tx);
  if (sim.value.err) return { error: JSON.stringify(sim.value.err), logs: sim.value.logs?.slice(-4) };
  const ret = Buffer.from(sim.value.returnData!.data[0], "base64");
  return {
    lp: Number(ret.readBigUInt64LE(0)),
    protocol: Number(ret.readBigUInt64LE(8)),
    creator: Number(ret.readBigUInt64LE(16)),
    cu: sim.value.unitsConsumed,
  };
}

export async function curveState(conn: Connection, mint: PublicKey) {
  const info = await conn.getAccountInfo(bondingCurvePda(mint), "confirmed");
  if (!info) throw new Error("no curve");
  const bc: any = PUMP_SDK.decodeBondingCurve(info);
  return {
    dataLen: info.data.length,
    lamports: info.lamports,
    vToken: bc.virtualTokenReserves.toString(),
    vQuote: bc.virtualQuoteReserves.toString(),
    realToken: bc.realTokenReserves.toString(),
    realQuote: bc.realQuoteReserves.toString(),
    complete: bc.complete as boolean,
    creator: bc.creator.toBase58(),
    quoteMint: bc.quoteMint.toBase58(),
    creatorFeeBps: bc.creatorFeeBps?.toString(),
    canEditCreatorFee: bc.canEditCreatorFee,
    creatorFeeUnswept: bc.creatorFee?.toString(),
    protocolFeesUnswept: bc.protocolFees?.toString(),
    depth: bc.depth,
    initialVQuote: bc.initialVirtualQuoteReserves?.toString(),
    /** quote-denominated market cap the way pump.fun computes it for its fee tiers (supply fixed at 1e15) */
    marketCap: bc.virtualTokenReserves.isZero()
      ? "0"
      : bc.virtualQuoteReserves.mul(new BN("1000000000000000")).div(bc.virtualTokenReserves).toString(),
  };
}

export async function tokBal(conn: Connection, account: PublicKey): Promise<bigint> {
  try {
    return BigInt((await conn.getTokenAccountBalance(account, "confirmed")).value.amount);
  } catch {
    return 0n;
  }
}

/** pump `collect_creator_fee_v2` for any quote. Nobody signs. */
export async function collectCreatorFeeV2(conn: Connection, creator: PublicKey, quoteMint: PublicKey, quoteTokenProgram: PublicKey) {
  return getPumpProgram(conn)
    .methods.collectCreatorFeeV2()
    .accountsPartial({ creator, quoteMint, quoteTokenProgram })
    .instruction();
}

export function keypairNamed(load: (n: string) => Keypair, n: string) {
  return load(n);
}
export { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID };
