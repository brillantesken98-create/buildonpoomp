// Thin wrappers over @pump-fun/pump-sdk used by all spike scripts.
import { Connection, Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import {
  PUMP_SDK,
  OnlinePumpSdk,
  bondingCurvePda,
  creatorVaultPda,
  getBuyTokenAmountFromSolAmount,
  getPumpProgram,
} from "@pump-fun/pump-sdk";
import BN from "bn.js";
import { WSOL, trySend, SendResult } from "./lib";

export { bondingCurvePda, creatorVaultPda };

export interface CurveView {
  dataLen: number;
  lamports: number;
  complete: boolean;
  creator: string;
  creatorFeeUnswept: string;
  protocolFeesUnswept: string;
  realTokenReserves: string;
  realQuoteReserves: string;
  createdAtSlot: string | null;
  taxExemptCreator: string | null;
}

export async function readCurve(conn: Connection, mint: PublicKey): Promise<CurveView> {
  const info = await conn.getAccountInfo(bondingCurvePda(mint), "confirmed");
  if (!info) throw new Error("bonding curve missing");
  const bc = PUMP_SDK.decodeBondingCurve(info);
  const d = info.data;
  return {
    dataLen: d.length,
    lamports: info.lamports,
    complete: bc.complete,
    creator: bc.creator.toBase58(),
    creatorFeeUnswept: bc.creatorFee.toString(),
    protocolFeesUnswept: bc.protocolFees.toString(),
    realTokenReserves: bc.realTokenReserves.toString(),
    realQuoteReserves: bc.realQuoteReserves.toString(),
    // BLOCK0_TAX.md: created_at_slot at 166..174, tax_exempt_creator at 174..206
    createdAtSlot: d.length >= 174 ? d.readBigUInt64LE(166).toString() : null,
    taxExemptCreator: d.length >= 206 ? new PublicKey(d.subarray(174, 206)).toBase58() : null,
  };
}

export const userAta = (mint: PublicKey, owner: PublicKey) =>
  getAssociatedTokenAddressSync(mint, owner, true, TOKEN_2022_PROGRAM_ID);

export async function tokenBalance(conn: Connection, ata: PublicKey): Promise<bigint> {
  try {
    return BigInt((await conn.getTokenAccountBalance(ata, "confirmed")).value.amount);
  } catch {
    return 0n;
  }
}

/** create_v2 with an arbitrary `creator`, optionally with a dev buy (buy_v2) in the same tx. */
export async function createCoin(
  conn: Connection,
  o: {
    payer: Keypair;
    creator: PublicKey;
    devBuyLamports?: number;
    devBuyVia?: "v2" | "v3";
    label?: string;
    extraIxsBefore?: TransactionInstruction[];
  },
): Promise<{ mint: Keypair; res: SendResult }> {
  const mint = Keypair.generate();
  const res = await createCoinWithMint(conn, { ...o, mint });
  return { mint, res };
}

export async function createCoinWithMint(
  conn: Connection,
  o: {
    payer: Keypair;
    mint: Keypair;
    creator: PublicKey;
    devBuyLamports?: number;
    devBuyVia?: "v2" | "v3";
    label?: string;
    extraIxsBefore?: TransactionInstruction[];
  },
): Promise<SendResult> {
  const sdk = new OnlinePumpSdk(conn);
  const common = {
    mint: o.mint.publicKey,
    name: "Spike Coin",
    symbol: "SPIKE",
    uri: "https://example.invalid/spike.json",
    creator: o.creator,
    user: o.payer.publicKey,
    mayhemMode: false,
  };
  // Dev buy uses buy_exact_quote_in_v3 (17 accounts). create_v2 + buy_v2 (27
  // accounts) is 1458 bytes: over the 1232-byte legacy transaction limit, so
  // that pairing needs a v0 transaction with an address lookup table.
  let ixs: TransactionInstruction[] = [await PUMP_SDK.createV2Instruction(common)];
  if (o.devBuyLamports && o.devBuyVia === "v2") {
    const global = await sdk.fetchGlobal();
    const feeConfig = await sdk.fetchFeeConfig();
    const quoteAmount = new BN(o.devBuyLamports);
    const amount = getBuyTokenAmountFromSolAmount({
      global,
      feeConfig,
      mintSupply: null,
      bondingCurve: null,
      amount: quoteAmount,
      quoteMint: WSOL,
    });
    ixs = await PUMP_SDK.createV2AndBuyV2Instructions({
      ...common,
      global,
      amount,
      quoteAmount,
      slippage: 5,
    });
  } else if (o.devBuyLamports) {
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        o.payer.publicKey,
        userAta(o.mint.publicKey, o.payer.publicKey),
        o.payer.publicKey,
        o.mint.publicKey,
        TOKEN_2022_PROGRAM_ID,
      ),
      await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({
        user: o.payer.publicKey,
        mint: o.mint.publicKey,
        spendableQuoteIn: new BN(o.devBuyLamports),
        minTokensOut: new BN(1),
      }),
    );
  }
  return trySend(
    conn,
    o.label ?? "create_v2",
    [...(o.extraIxsBefore ?? []), ...ixs],
    [o.payer, o.mint],
  );
}

/** buy_v2: pays protocol + creator fee out per trade (creator fee -> creator_vault). */
export async function buyV2(conn: Connection, user: Keypair, mint: PublicKey, lamportsIn: number, label = "buy_v2") {
  const sdk = new OnlinePumpSdk(conn);
  const global = await sdk.fetchGlobal();
  const feeConfig = await sdk.fetchFeeConfig();
  const { bondingCurveAccountInfo, bondingCurve, associatedUserAccountInfo } = await sdk.fetchBuyState(
    mint,
    user.publicKey,
    TOKEN_2022_PROGRAM_ID,
  );
  const supply = new BN((await conn.getTokenSupply(mint, "confirmed")).value.amount);
  const quoteAmount = new BN(lamportsIn);
  const amount = getBuyTokenAmountFromSolAmount({
    global,
    feeConfig,
    mintSupply: supply,
    bondingCurve,
    amount: quoteAmount,
    quoteMint: WSOL,
  });
  const ixs = await PUMP_SDK.buyV2Instructions({
    global,
    bondingCurveAccountInfo,
    bondingCurve,
    associatedUserAccountInfo,
    mint,
    user: user.publicKey,
    amount,
    quoteAmount,
    slippage: 5,
    tokenProgram: TOKEN_2022_PROGRAM_ID,
  });
  return trySend(conn, label, ixs, [user]);
}

/** buy_exact_quote_in_v3: fees stay on the curve until swept. */
export async function buyV3(
  conn: Connection,
  user: Keypair,
  mint: PublicKey,
  lamportsIn: number | BN,
  label = "buy_exact_quote_in_v3",
) {
  const ixs = [
    createAssociatedTokenAccountIdempotentInstruction(
      user.publicKey,
      userAta(mint, user.publicKey),
      user.publicKey,
      mint,
      TOKEN_2022_PROGRAM_ID,
    ),
    await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({
      user: user.publicKey,
      mint,
      spendableQuoteIn: new BN(lamportsIn),
      minTokensOut: new BN(1),
    }),
  ];
  return trySend(conn, label, ixs, [user]);
}

export async function sellV3(conn: Connection, user: Keypair, mint: PublicKey, tokens: bigint, label = "sell_v3") {
  const ix = await PUMP_SDK.getSellV3InstructionRaw({
    user: user.publicKey,
    mint,
    amount: new BN(tokens.toString()),
    quoteAmount: new BN(1),
  });
  return trySend(conn, label, [ix], [user]);
}

export async function sellV2(conn: Connection, user: Keypair, mint: PublicKey, tokens: bigint, label = "sell_v2") {
  const sdk = new OnlinePumpSdk(conn);
  const global = await sdk.fetchGlobal();
  const { bondingCurveAccountInfo, bondingCurve } = await sdk.fetchSellState(
    mint,
    user.publicKey,
    TOKEN_2022_PROGRAM_ID,
  );
  const ixs = await PUMP_SDK.sellV2Instructions({
    global,
    bondingCurveAccountInfo,
    bondingCurve,
    mint,
    user: user.publicKey,
    amount: new BN(tokens.toString()),
    quoteAmount: new BN(1),
    slippage: 0,
    tokenProgram: TOKEN_2022_PROGRAM_ID,
  });
  return trySend(conn, label, ixs, [user]);
}

export async function sweepCreatorFeeIx(payer: PublicKey, mint: PublicKey, creator: PublicKey) {
  return PUMP_SDK.sweepCreatorFeeInstruction({ payer, mint, creator, quoteMint: WSOL });
}

/** collect_creator_fee_v2 for a SOL-paired coin. Permissionless: `creator` does not sign. */
export async function collectCreatorFeeV2Ix(conn: Connection, creator: PublicKey) {
  return getPumpProgram(conn)
    .methods.collectCreatorFeeV2()
    .accountsPartial({
      creator,
      quoteMint: WSOL,
      quoteTokenProgram: TOKEN_PROGRAM_ID,
      creatorVault: creatorVaultPda(creator),
    })
    .instruction();
}
