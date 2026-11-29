// pump.fun's fee schedule, read the same way the vault program reads it: the
// fee program's `get_fees_with_quote_mint` view. Off-chain that means one
// simulated (never sent) transaction.
import { Buffer } from "buffer";
import { type Connection, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { PUMP_FEE_PROGRAM_ID, WSOL_MINT } from "./constants.js";
import { PUMP_DISCRIMINATORS } from "./generated/pump-layout.js";
import type { PumpFees } from "./math.js";
import { pumpFeeConfigPda } from "./pda.js";

// From the vendored official IDL, so the one source for it is idl/pump/pump_fees.json.
const GET_FEES_WITH_QUOTE_MINT: readonly number[] = PUMP_DISCRIMINATORS.pumpFees.instructions.getFeesWithQuoteMint;

export function getFeesInstruction(configProgram: PublicKey, marketCap: bigint, quoteMint: PublicKey = WSOL_MINT): TransactionInstruction {
  if (marketCap < 0n || marketCap >= 1n << 128n) throw new Error("market cap out of range");
  const data = Buffer.alloc(8 + 1 + 16 + 32);
  Buffer.from(GET_FEES_WITH_QUOTE_MINT).copy(data, 0);
  data[8] = 1; // is_pump_pool
  data.writeBigUInt64LE(marketCap & ((1n << 64n) - 1n), 9);
  data.writeBigUInt64LE(marketCap >> 64n, 17);
  Buffer.from(quoteMint.toBytes()).copy(data, 25);
  return new TransactionInstruction({
    programId: PUMP_FEE_PROGRAM_ID,
    keys: [
      { pubkey: pumpFeeConfigPda(configProgram), isSigner: false, isWritable: false },
      { pubkey: configProgram, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export interface FetchPumpFeesParams {
  /** PUMP_PROGRAM_ID for a bonding curve, PUMP_AMM_PROGRAM_ID for a pool. */
  configProgram: PublicKey;
  /** See curveMarketCap / poolMarketCap. */
  marketCap: bigint;
  /** Any funded account; it only pays the simulated fee. Nothing is signed or sent. */
  payer: PublicKey;
  /** The coin's quote mint: pump.fun picks the schedule from it and reads the market cap in its units. Default SOL. */
  quoteMint?: PublicKey;
}

/**
 * pump.fun's LP, protocol and creator fee (basis points) for a coin at `marketCap`: the SCHEDULE rates.
 * A custom pair's own creator rate is not in this view; read it from the curve or pool (`creatorFeeBps`).
 */
export async function fetchPumpFees(connection: Connection, p: FetchPumpFeesParams): Promise<PumpFees> {
  const msg = new TransactionMessage({
    payerKey: p.payer,
    recentBlockhash: PublicKey.default.toBase58(), // replaced by the node
    instructions: [getFeesInstruction(p.configProgram, p.marketCap, p.quoteMint ?? WSOL_MINT)],
  }).compileToV0Message();
  const r = await connection.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" });
  const ret = r.value.returnData?.data?.[0];
  if (r.value.err || !ret) {
    throw new Error(`pump fee lookup failed: ${JSON.stringify(r.value.err)} ${(r.value.logs ?? []).slice(-3).join(" | ")}`);
  }
  const b = Buffer.from(ret, "base64");
  if (b.length < 24) throw new Error("pump fee lookup returned too little data");
  return { lpBps: b.readBigUInt64LE(0), protocolBps: b.readBigUInt64LE(8), creatorBps: b.readBigUInt64LE(16) };
}
