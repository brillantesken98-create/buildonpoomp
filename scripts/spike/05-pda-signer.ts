// SPIKE 05: prove the inbox PDA is USABLE, not just fundable. A test-only CPI
// proxy (spike/signer-program, deployed at the placeholder vault program id on
// the local validator) signs for the PDA with invoke_signed, the way the real
// vault program will. Checked here:
//   1. dev buy with user = inbox PDA in the creation transaction (the PDA is
//      the coin's tax_exempt_creator, so this is the block-0-tax-exempt path),
//   2. creator fees collected onto the PDA, then moved OUT by a system transfer
//      signed by the PDA,
//   3. Token-2022 burn of coins held by the PDA (buyback-and-burn building block),
//   4. closing a WSOL token account owned by the PDA (unwrap, AMM Route W),
//   5. create_fee_sharing_config + update_fee_shares_v2 signed by the PDA creator
//      (the fallback route when the creator is a PDA).
//
// Deploy first:  bash scripts/spike/deploy-signer.sh
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createBurnInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { PUMP_SDK, feeSharingConfigPda } from "@pump-fun/pump-sdk";
import BN from "bn.js";
import {
  WSOL,
  airdrop,
  describeAccount,
  inboxPda,
  lamports,
  loadOrCreateKeypair,
  localConnection,
  must,
  saveResult,
  trySend,
  trySendV0WithLookupTable,
} from "./lib";
import { buyV2, buyV3, collectCreatorFeeV2Ix, readCurve, sweepCreatorFeeIx, tokenBalance, userAta } from "./pump";

const conn = localConnection();
const payer = loadOrCreateKeypair("spike-payer");
const trader = loadOrCreateKeypair("spike-trader");
const cranker = loadOrCreateKeypair("spike-cranker");
const proxyProgram = loadOrCreateKeypair("placeholder-vault-program").publicKey;
for (const k of [payer, trader, cranker]) {
  if ((await lamports(conn, k.publicKey)) < 50e9) await airdrop(conn, k.publicKey, 200);
}
const prog = await describeAccount(conn, proxyProgram);
if (!prog.exists || !prog.executable) {
  throw new Error(`signer proxy is not deployed at ${proxyProgram.toBase58()}: run scripts/spike/deploy-signer.sh`);
}

const out: any = { proxyProgram: proxyProgram.toBase58(), steps: [] };
const step = (name: string, data: any) => out.steps.push({ name, ...data });

const mint = Keypair.generate();
const [inbox, bump] = inboxPda(proxyProgram, mint.publicKey);
console.log(`mint=${mint.publicKey.toBase58()} inbox=${inbox.toBase58()}`);

/** Wrap an instruction so the proxy signs it as the inbox PDA. */
function asInbox(inner: TransactionInstruction): TransactionInstruction {
  return new TransactionInstruction({
    programId: proxyProgram,
    keys: [
      { pubkey: inner.programId, isSigner: false, isWritable: false },
      ...inner.keys.map((k) => (k.pubkey.equals(inbox) ? { ...k, isSigner: false } : k)),
    ],
    data: Buffer.concat([Buffer.from([bump]), mint.publicKey.toBuffer(), inner.data]),
  });
}

// --- 1. launch: fund inbox, create_v2(creator=inbox), dev buy AS the inbox ------
console.log("1. create_v2(creator=PDA) + dev buy with user = PDA, one transaction");
const DEV_BUY = 0.5e9;
const inboxTokenAta = userAta(mint.publicKey, inbox);
const launchIxs = [
  SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: inbox, lamports: DEV_BUY + 0.01e9 }),
  await PUMP_SDK.createV2Instruction({
    mint: mint.publicKey,
    name: "Spike Coin",
    symbol: "SPIKE",
    uri: "https://example.invalid/spike.json",
    creator: inbox,
    user: payer.publicKey,
    mayhemMode: false,
  }),
  createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, inboxTokenAta, inbox, mint.publicKey, TOKEN_2022_PROGRAM_ID),
  asInbox(
    await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({
      user: inbox,
      mint: mint.publicKey,
      spendableQuoteIn: new BN(DEV_BUY),
      minTokensOut: new BN(1),
    }),
  ),
];
let launch = await trySend(conn, "launch (single legacy tx)", launchIxs, [payer, mint], { cu: 800_000 });
let launchMode = "single legacy transaction";
if (!launch.ok && /too large/i.test(launch.error ?? "")) {
  launchMode = "two transactions (single legacy tx was too large)";
  const a = await trySend(conn, "launch part 1: fund inbox + create_v2", launchIxs.slice(0, 2), [payer, mint]);
  must(a, "launch part 1");
  launch = await trySend(conn, "launch part 2: ATA + dev buy as PDA", launchIxs.slice(2), [payer], { cu: 800_000 });
}
step("launch_with_pda_dev_buy", { mode: launchMode, ok: launch.ok, error: launch.error, logsTail: launch.ok ? undefined : launch.logs?.slice(-14) });
must(launch, "launch");
const curve = await readCurve(conn, mint.publicKey);
const devTokens = await tokenBalance(conn, inboxTokenAta);
console.log(`   mode: ${launchMode}\n   tax_exempt_creator=${curve.taxExemptCreator} (== buyer PDA: ${curve.taxExemptCreator === inbox.toBase58()}); created_at_slot=${curve.createdAtSlot}, buy slot=${launch.slot}\n   PDA holds ${devTokens} tokens`);
step("dev_buy_result", {
  taxExemptCreator: curve.taxExemptCreator,
  buyerIsTaxExemptCreator: curve.taxExemptCreator === inbox.toBase58(),
  createdAtSlot: curve.createdAtSlot,
  buySlot: launch.slot,
  sameSlot: String(launch.slot) === curve.createdAtSlot,
  pdaTokenBalance: devTokens.toString(),
  inboxAccount: await describeAccount(conn, inbox),
});

// --- 2. fees in, then OUT by a PDA-signed system transfer ---------------------
console.log("2. trades, sweep + collect, then PDA-signed system transfer out");
must(await buyV2(conn, trader, mint.publicKey, 2e9, "trader buy_v2 2 SOL"), "buy_v2");
must(await buyV3(conn, trader, mint.publicKey, 2e9, "trader buy_exact_quote_in_v3 2 SOL"), "buy_v3");
const i0 = await lamports(conn, inbox);
must(
  await trySend(conn, "sweep_creator_fee + collect_creator_fee_v2", [await sweepCreatorFeeIx(cranker.publicKey, mint.publicKey, inbox), await collectCreatorFeeV2Ix(conn, inbox)], [cranker]),
  "collect",
);
const i1 = await lamports(conn, inbox);
const treasury = Keypair.generate().publicKey; // stand-in destination, generated per run
const payout = Math.floor((i1 - i0) / 2);
const xfer = await trySend(
  conn,
  "PDA-signed SystemProgram.transfer inbox -> destination",
  [asInbox(SystemProgram.transfer({ fromPubkey: inbox, toPubkey: treasury, lamports: payout }))],
  [cranker],
);
const i2 = await lamports(conn, inbox);
console.log(`   collected ${i1 - i0}; paid out ${payout}: inbox ${i1} -> ${i2}, destination now ${await lamports(conn, treasury)}`);
step("fees_in_and_out", {
  collected: i1 - i0,
  transferOk: xfer.ok,
  transferError: xfer.error,
  logsTail: xfer.ok ? undefined : xfer.logs?.slice(-10),
  payout,
  inboxBefore: i1,
  inboxAfter: i2,
  destinationLamports: await lamports(conn, treasury),
});

// --- 3. burn coins held by the PDA --------------------------------------------
console.log("3. Token-2022 burn of coins held by the PDA");
const burnAmt = devTokens / 2n;
const burn = await trySend(
  conn,
  "PDA-signed burn",
  [asInbox(createBurnInstruction(inboxTokenAta, mint.publicKey, inbox, burnAmt, [], TOKEN_2022_PROGRAM_ID))],
  [cranker],
);
const afterBurn = await tokenBalance(conn, inboxTokenAta);
console.log(`   ok=${burn.ok}; PDA tokens ${devTokens} -> ${afterBurn}`);
step("burn_from_pda", { ok: burn.ok, error: burn.error, logsTail: burn.ok ? undefined : burn.logs?.slice(-8), before: devTokens.toString(), after: afterBurn.toString() });

// --- 4. unwrap WSOL held by the PDA -------------------------------------------
console.log("4. close (unwrap) a WSOL token account owned by the PDA");
const inboxWsol = getAssociatedTokenAddressSync(WSOL, inbox, true, TOKEN_PROGRAM_ID);
must(
  await trySend(
    conn,
    "create PDA WSOL ATA and wrap 0.05 SOL into it",
    [
      createAssociatedTokenAccountIdempotentInstruction(cranker.publicKey, inboxWsol, inbox, WSOL, TOKEN_PROGRAM_ID),
      SystemProgram.transfer({ fromPubkey: cranker.publicKey, toPubkey: inboxWsol, lamports: 0.05e9 }),
      createSyncNativeInstruction(inboxWsol, TOKEN_PROGRAM_ID),
    ],
    [cranker],
  ),
  "wrap",
);
const w0 = await lamports(conn, inbox);
const wsolAcctLamports = await lamports(conn, inboxWsol);
const close = await trySend(
  conn,
  "PDA-signed CloseAccount(WSOL ATA -> inbox)",
  [asInbox(createCloseAccountInstruction(inboxWsol, inbox, inbox, [], TOKEN_PROGRAM_ID))],
  [cranker],
);
const w1 = await lamports(conn, inbox);
console.log(`   ok=${close.ok}; inbox lamports ${w0} -> ${w1} (WSOL account held ${wsolAcctLamports})`);
step("unwrap_wsol_from_pda", { ok: close.ok, error: close.error, logsTail: close.ok ? undefined : close.logs?.slice(-8), inboxBefore: w0, inboxAfter: w1, wsolAccountLamports: wsolAcctLamports, inboxAccount: await describeAccount(conn, inbox) });

// --- 5. fallback: fee sharing config created BY the PDA creator ------------------
console.log("5. create_fee_sharing_config + update_fee_shares_v2 signed by the PDA creator");
const sharingConfig = feeSharingConfigPda(mint.publicKey);
const shareA = Keypair.generate().publicKey;
const shareB = Keypair.generate().publicKey;
const cfg = await trySend(
  conn,
  "sweep + PDA-signed create_fee_sharing_config",
  [
    await sweepCreatorFeeIx(cranker.publicKey, mint.publicKey, inbox),
    asInbox(await PUMP_SDK.createFeeSharingConfig({ creator: inbox, mint: mint.publicKey, pool: null })),
  ],
  [cranker],
);
step("pda_create_fee_sharing_config", { ok: cfg.ok, error: cfg.error, logsTail: cfg.ok ? undefined : cfg.logs?.slice(-12) });
let upd: any = { ok: false, error: "skipped" };
let distOk = false;
let gains: any = null;
if (cfg.ok) {
  upd = await trySend(
    conn,
    "PDA-signed update_fee_shares_v2 -> [A 60%, B 40%]",
    [
      asInbox(
        await PUMP_SDK.updateFeeSharesV2({
          authority: inbox,
          mint: mint.publicKey,
          currentShareholders: [inbox],
          newShareholders: [
            { address: shareA, shareBps: 6000 },
            { address: shareB, shareBps: 4000 },
          ],
          quoteMint: WSOL,
          quoteTokenProgram: TOKEN_PROGRAM_ID,
          bondingCurveComplete: false,
        }),
      ),
    ],
    [cranker],
  );
  if (upd.ok) {
    must(await buyV3(conn, trader, mint.publicKey, 2e9, "trader buy_exact_quote_in_v3 2 SOL"), "buy");
    const sharing = PUMP_SDK.decodeSharingConfig((await conn.getAccountInfo(sharingConfig))!);
    const dist = await trySend(
      conn,
      "sweep + distribute_creator_fees_v2",
      [
        await sweepCreatorFeeIx(cranker.publicKey, mint.publicKey, sharingConfig),
        await PUMP_SDK.distributeCreatorFeesV2({
          mint: mint.publicKey,
          sharingConfig: sharing,
          sharingConfigAddress: sharingConfig,
          quoteMint: WSOL,
          payer: cranker.publicKey,
          shouldInitializeAta: false,
          quoteTokenProgram: TOKEN_PROGRAM_ID,
        }),
      ],
      [cranker],
    );
    distOk = dist.ok;
    gains = { a: await lamports(conn, shareA), b: await lamports(conn, shareB) };
  }
}
console.log(`   create ok=${cfg.ok}; update ok=${upd.ok}; distribute ok=${distOk} gains=${JSON.stringify(gains)}`);
step("pda_fee_sharing", { updateOk: upd.ok, updateError: upd.error, updateLogsTail: upd.ok ? undefined : upd.logs?.slice(-12), distributeOk: distOk, gains, curveCreatorNow: (await readCurve(conn, mint.publicKey)).creator });

// --- 6. atomic launch: the same four instructions as ONE v0 transaction ----------
console.log("6. atomic launch as one v0 transaction with an address lookup table");
const mint6 = Keypair.generate();
const [inbox6, bump6] = inboxPda(proxyProgram, mint6.publicKey);
const ata6 = userAta(mint6.publicKey, inbox6);
const buy6 = await PUMP_SDK.getBuyExactQuoteInV3InstructionRaw({
  user: inbox6,
  mint: mint6.publicKey,
  spendableQuoteIn: new BN(DEV_BUY),
  minTokensOut: new BN(1),
});
const atomic = await trySendV0WithLookupTable(
  conn,
  "fund inbox + create_v2(creator=PDA) + ATA + dev buy as PDA (v0 + ALT)",
  [
    SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: inbox6, lamports: DEV_BUY + 0.01e9 }),
    await PUMP_SDK.createV2Instruction({
      mint: mint6.publicKey,
      name: "Spike Coin",
      symbol: "SPIKE",
      uri: "https://example.invalid/spike.json",
      creator: inbox6,
      user: payer.publicKey,
      mayhemMode: false,
    }),
    createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata6, inbox6, mint6.publicKey, TOKEN_2022_PROGRAM_ID),
    new TransactionInstruction({
      programId: proxyProgram,
      keys: [
        { pubkey: buy6.programId, isSigner: false, isWritable: false },
        ...buy6.keys.map((k) => (k.pubkey.equals(inbox6) ? { ...k, isSigner: false } : k)),
      ],
      data: Buffer.concat([Buffer.from([bump6]), mint6.publicKey.toBuffer(), buy6.data]),
    }),
  ],
  payer,
  [payer, mint6],
);
let atomicCurve: any = null;
let atomicTokens = 0n;
if (atomic.ok) {
  atomicCurve = await readCurve(conn, mint6.publicKey);
  atomicTokens = await tokenBalance(conn, ata6);
  console.log(`   created_at_slot=${atomicCurve.createdAtSlot}, tx slot=${atomic.slot}; PDA holds ${atomicTokens} tokens`);
}
step("atomic_launch_v0", {
  ok: atomic.ok,
  error: atomic.error,
  logsTail: atomic.ok ? undefined : atomic.logs?.slice(-14),
  txBytes: atomic.txBytes,
  createdAtSlot: atomicCurve?.createdAtSlot ?? null,
  txSlot: atomic.slot ?? null,
  sameSlot: atomic.ok && String(atomic.slot) === atomicCurve?.createdAtSlot,
  pdaTokenBalance: atomicTokens.toString(),
  taxExemptCreatorIsBuyer: atomicCurve?.taxExemptCreator === inbox6.toBase58(),
});

out.addresses = { mint: mint.publicKey.toBase58(), inbox: inbox.toBase58() };
out.verdict = {
  devBuyAsPdaWorks: launch.ok && devTokens > 0n,
  devBuyerIsTaxExemptCreator: curve.taxExemptCreator === inbox.toBase58(),
  pdaSignedSystemTransferOut: xfer.ok && i2 === i1 - payout,
  pdaSignedBurn: burn.ok && afterBurn === devTokens - burnAmt,
  pdaSignedWsolUnwrap: close.ok && w1 > w0,
  pdaSignedFeeSharingConfig: cfg.ok && upd.ok && distOk,
  atomicCreatePlusPdaDevBuyInOneV0Tx: atomic.ok && atomicTokens > 0n,
};
console.log("\nVERDICT", out.verdict);
saveResult("05-pda-signer", out);
