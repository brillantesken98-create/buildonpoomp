// SPIKE 01 (the architecture gate): can a pump.fun coin be created with
// create_v2 where `creator` is a never-allocated PDA of a third-party program,
// and do creator fees really arrive on that PDA?
//
// Run against the local validator started by start-validator.sh.
import { Keypair, SystemProgram } from "@solana/web3.js";
import {
  airdrop,
  describeAccount,
  inboxPda,
  lamports,
  loadOrCreateKeypair,
  localConnection,
  must,
  saveResult,
  sol,
  trySend,
} from "./lib";
import {
  buyV2,
  buyV3,
  collectCreatorFeeV2Ix,
  createCoinWithMint,
  creatorVaultPda,
  readCurve,
  sellV2,
  sellV3,
  sweepCreatorFeeIx,
  tokenBalance,
  userAta,
} from "./pump";

const conn = localConnection();
const payer = loadOrCreateKeypair("spike-payer"); // launches the coin, does the dev buy
const trader = loadOrCreateKeypair("spike-trader"); // unrelated wallet that trades
const cranker = loadOrCreateKeypair("spike-cranker"); // unrelated wallet that sweeps/collects
// Placeholder for the future bop_vault program id: only used to derive the PDA.
const placeholderVaultProgram = loadOrCreateKeypair("placeholder-vault-program").publicKey;

for (const k of [payer, trader, cranker]) {
  if ((await lamports(conn, k.publicKey)) < 50e9) await airdrop(conn, k.publicKey, 200);
}

const RENT_EXEMPT_0 = await conn.getMinimumBalanceForRentExemption(0);
const out: any = { rentExemptMinimumForEmptyAccount: RENT_EXEMPT_0, steps: [] };
const step = (name: string, data: any) => {
  out.steps.push({ name, ...data });
};

// ---------------------------------------------------------------------------
// A. create_v2 + dev buy in the same transaction, creator = never-allocated PDA
// ---------------------------------------------------------------------------
console.log("A. create_v2 with creator = never-allocated PDA, dev buy in the same tx");
const mint = Keypair.generate();
const [inbox, inboxBump] = inboxPda(placeholderVaultProgram, mint.publicKey);
const creatorVault = creatorVaultPda(inbox);
out.addresses = {
  placeholderVaultProgram: placeholderVaultProgram.toBase58(),
  mint: mint.publicKey.toBase58(),
  inboxPda: inbox.toBase58(),
  inboxBump,
  pumpCreatorVault: creatorVault.toBase58(),
};
console.log(`  mint=${mint.publicKey.toBase58()} inbox(creator)=${inbox.toBase58()}`);

const inboxBefore = await describeAccount(conn, inbox);
// A0: the SDK's create_v2 + buy_v2 pairing in a legacy tx (expected: too large)
const createV2Buy = await createCoinWithMint(conn, {
  payer,
  mint,
  creator: inbox,
  devBuyLamports: 0.5e9,
  devBuyVia: "v2",
  label: "create_v2(creator=PDA) + buy_v2 dev buy, legacy tx",
});
step("create_v2_plus_buy_v2_legacy_tx", { ok: createV2Buy.ok, error: createV2Buy.error });
// A1: create_v2 + buy_exact_quote_in_v3 dev buy in one legacy tx
const create = createV2Buy.ok
  ? createV2Buy
  : await createCoinWithMint(conn, {
      payer,
      mint,
      creator: inbox,
      devBuyLamports: 0.5e9,
      label: "create_v2(creator=PDA) + buy_exact_quote_in_v3 dev buy",
    });
step("create_v2_with_dev_buy", { ok: create.ok, error: create.error, slot: create.slot, logsTail: create.logs?.slice(-8) });
must(create, "create_v2 with PDA creator");

const curve0 = await readCurve(conn, mint.publicKey);
const devTokens = await tokenBalance(conn, userAta(mint.publicKey, payer.publicKey));
console.log(
  `  curve.creator=${curve0.creator}\n  tax_exempt_creator=${curve0.taxExemptCreator} created_at_slot=${curve0.createdAtSlot} (tx slot ${create.slot})\n  dev tokens=${devTokens}`,
);
step("curve_after_create", {
  curve: curve0,
  creatorIsInbox: curve0.creator === inbox.toBase58(),
  taxExemptCreatorIsInbox: curve0.taxExemptCreator === inbox.toBase58(),
  devBuyerIsTaxExempt: curve0.taxExemptCreator === payer.publicKey.toBase58(),
  devTokens: devTokens.toString(),
  inboxBefore,
  inboxAfterCreate: await describeAccount(conn, inbox),
  creatorVaultAfterDevBuy: await describeAccount(conn, creatorVault),
});

// ---------------------------------------------------------------------------
// B. trades from an unrelated wallet
// ---------------------------------------------------------------------------
console.log("B. trades from an unrelated wallet (v2 pays per trade, v3 accrues on the curve)");
const vault0 = await lamports(conn, creatorVault);
must(await buyV2(conn, trader, mint.publicKey, 1e9, "trader buy_v2 1 SOL"), "buy_v2");
const vault1 = await lamports(conn, creatorVault);
must(await buyV3(conn, trader, mint.publicKey, 1e9, "trader buy_exact_quote_in_v3 1 SOL"), "buy_v3");
const vault2 = await lamports(conn, creatorVault);
const curveAfterV3 = await readCurve(conn, mint.publicKey);
const bal = await tokenBalance(conn, userAta(mint.publicKey, trader.publicKey));
must(await sellV3(conn, trader, mint.publicKey, bal / 4n, "trader sell_v3 25%"), "sell_v3");
must(await sellV2(conn, trader, mint.publicKey, bal / 4n, "trader sell_v2 25%"), "sell_v2");
const vault3 = await lamports(conn, creatorVault);
const curve1 = await readCurve(conn, mint.publicKey);
console.log(
  `  creator_vault lamports: start=${vault0} afterBuyV2=${vault1} afterBuyV3=${vault2} afterSells=${vault3}\n  curve.creator_fee (unswept, from v3 trades)=${curve1.creatorFeeUnswept}`,
);
step("trades", {
  creatorVaultLamports: { start: vault0, afterBuyV2: vault1, afterBuyV3: vault2, afterSells: vault3 },
  buyV2PaidCreatorVaultDirectly: vault1 > vault0,
  buyV3LeftVaultUntouched: vault2 === vault1,
  curveCreatorFeeAfterBuyV3: curveAfterV3.creatorFeeUnswept,
  curveCreatorFeeUnsweptAfterAll: curve1.creatorFeeUnswept,
});

// ---------------------------------------------------------------------------
// C. sweep + collect, called by an unrelated wallet (permissionless)
// ---------------------------------------------------------------------------
console.log("C. sweep_creator_fee + collect_creator_fee_v2 by an unrelated wallet");
const inbox0 = await lamports(conn, inbox);
const vaultPre = await lamports(conn, creatorVault);
const sweepCollect = await trySend(
  conn,
  "sweep_creator_fee + collect_creator_fee_v2",
  [await sweepCreatorFeeIx(cranker.publicKey, mint.publicKey, inbox), await collectCreatorFeeV2Ix(conn, inbox)],
  [cranker],
);
const inbox1 = await lamports(conn, inbox);
const inboxInfo = await describeAccount(conn, inbox);
const vaultPost = await describeAccount(conn, creatorVault);
const curve2 = await readCurve(conn, mint.publicKey);
console.log(
  `  inbox PDA lamports ${inbox0} -> ${inbox1} (+${sol(inbox1 - inbox0)} SOL)\n  inbox owner=${inboxInfo.exists ? inboxInfo.owner : "n/a"} dataLen=${inboxInfo.exists ? inboxInfo.dataLen : "n/a"}\n  creator_vault left with ${vaultPost.lamports} lamports; curve.creator_fee now ${curve2.creatorFeeUnswept}`,
);
step("sweep_and_collect", {
  ok: sweepCollect.ok,
  error: sweepCollect.error,
  logsTail: sweepCollect.logs?.slice(-10),
  inboxLamportsBefore: inbox0,
  inboxLamportsAfter: inbox1,
  inboxGain: inbox1 - inbox0,
  creatorVaultBefore: vaultPre,
  expectedGain: vaultPre + Number(curve1.creatorFeeUnswept) - vaultPost.lamports,
  inboxAccount: inboxInfo,
  creatorVaultAfter: vaultPost,
  curveCreatorFeeAfter: curve2.creatorFeeUnswept,
});

// ---------------------------------------------------------------------------
// D. edge: collecting LESS than the rent-exempt minimum into an empty inbox
// ---------------------------------------------------------------------------
console.log("D. edge: first collect smaller than the rent-exempt minimum (empty inbox)");
const mint2 = Keypair.generate();
const [inbox2] = inboxPda(placeholderVaultProgram, mint2.publicKey);
must(await createCoinWithMint(conn, { payer, mint: mint2, creator: inbox2, label: "create_v2 (no dev buy)" }), "create #2");
must(await buyV3(conn, trader, mint2.publicKey, 0.02e9, "tiny buy_v3 0.02 SOL"), "tiny buy");
const c2 = await readCurve(conn, mint2.publicKey);
const tiny = await trySend(
  conn,
  "sweep+collect of a sub-rent amount into EMPTY inbox",
  [await sweepCreatorFeeIx(cranker.publicKey, mint2.publicKey, inbox2), await collectCreatorFeeV2Ix(conn, inbox2)],
  [cranker],
);
const inbox2AfterTiny = await lamports(conn, inbox2);
// mitigation: pre-fund the inbox with the rent-exempt minimum, then retry
const prefund = await trySend(
  conn,
  "prefund inbox with rent-exempt minimum",
  [SystemProgram.transfer({ fromPubkey: cranker.publicKey, toPubkey: inbox2, lamports: RENT_EXEMPT_0 })],
  [cranker],
);
const inbox2Pre = await lamports(conn, inbox2);
const tinyRetry = await trySend(
  conn,
  "sweep+collect of a sub-rent amount into PREFUNDED inbox",
  [await sweepCreatorFeeIx(cranker.publicKey, mint2.publicKey, inbox2), await collectCreatorFeeV2Ix(conn, inbox2)],
  [cranker],
);
const inbox2Post = await lamports(conn, inbox2);
console.log(
  `  accrued creator fee=${c2.creatorFeeUnswept} lamports (rent-exempt min ${RENT_EXEMPT_0})\n  empty inbox collect ok=${tiny.ok}; prefunded collect ok=${tinyRetry.ok}, gain=${inbox2Post - inbox2Pre}`,
);
step("sub_rent_collect_edge", {
  accruedCreatorFee: c2.creatorFeeUnswept,
  emptyInbox: { ok: tiny.ok, error: tiny.error, logsTail: tiny.logs?.slice(-8), inboxLamportsAfter: inbox2AfterTiny },
  prefundOk: prefund.ok,
  prefundedInbox: { ok: tinyRetry.ok, error: tinyRetry.error, logsTail: tinyRetry.logs?.slice(-8), gain: inbox2Post - inbox2Pre },
});

out.verdict = {
  createWithPdaCreatorWorks: create.ok && curve0.creator === inbox.toBase58(),
  feesArrivedOnPda: sweepCollect.ok && inbox1 > inbox0,
  inboxStaysSystemOwned: inboxInfo.exists && inboxInfo.owner === SystemProgram.programId.toBase58() && inboxInfo.dataLen === 0,
};
console.log("\nVERDICT", out.verdict);
saveResult("01-pda-creator-direct", out);
if (!out.verdict.createWithPdaCreatorWorks || !out.verdict.feesArrivedOnPda) process.exit(1);
