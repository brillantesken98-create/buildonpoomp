// SPIKE 04 (fallback route): pump-fees sharing config with the never-allocated
// PDA as a shareholder. create_fee_sharing_config must be signed by the coin's
// creator, so here the creator is an ordinary keypair (a PDA creator would need
// the vault program to sign by CPI). The question answered: does
// distribute_creator_fees_v2 pay lamports to a PDA shareholder?
import { Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PUMP_SDK, OnlinePumpSdk, feeSharingConfigPda } from "@pump-fun/pump-sdk";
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
} from "./lib";
import { buyV2, buyV3, collectCreatorFeeV2Ix, createCoinWithMint, readCurve, sweepCreatorFeeIx } from "./pump";

const conn = localConnection();
const payer = loadOrCreateKeypair("spike-payer"); // also the coin creator here
const trader = loadOrCreateKeypair("spike-trader");
const cranker = loadOrCreateKeypair("spike-cranker");
const placeholderVaultProgram = loadOrCreateKeypair("placeholder-vault-program").publicKey;
for (const k of [payer, trader, cranker]) {
  if ((await lamports(conn, k.publicKey)) < 50e9) await airdrop(conn, k.publicKey, 200);
}
const out: any = { steps: [] };
const step = (name: string, data: any) => out.steps.push({ name, ...data });

const mint = Keypair.generate();
const [inbox] = inboxPda(placeholderVaultProgram, mint.publicKey);
const other = Keypair.generate().publicKey; // a second shareholder (plain wallet)
const sharingConfig = feeSharingConfigPda(mint.publicKey);
console.log(`mint=${mint.publicKey.toBase58()} inbox=${inbox.toBase58()} sharingConfig=${sharingConfig.toBase58()}`);

must(await createCoinWithMint(conn, { payer, mint, creator: payer.publicKey, label: "create_v2(creator=wallet)" }), "create");

const cfg = await trySend(
  conn,
  "create_fee_sharing_config (signed by creator wallet)",
  [await PUMP_SDK.createFeeSharingConfig({ creator: payer.publicKey, mint: mint.publicKey, pool: null })],
  [payer],
);
step("create_fee_sharing_config", { ok: cfg.ok, error: cfg.error, logsTail: cfg.ok ? undefined : cfg.logs?.slice(-10) });
must(cfg, "create_fee_sharing_config");
const curveAfterCfg = await readCurve(conn, mint.publicKey);
console.log(`  curve.creator is now ${curveAfterCfg.creator} (sharing config: ${curveAfterCfg.creator === sharingConfig.toBase58()})`);

const upd = await trySend(
  conn,
  "update_fee_shares_v2 -> [PDA 70%, wallet 30%]",
  [
    await PUMP_SDK.updateFeeSharesV2({
      authority: payer.publicKey,
      mint: mint.publicKey,
      currentShareholders: [payer.publicKey],
      newShareholders: [
        { address: inbox, shareBps: 7000 },
        { address: other, shareBps: 3000 },
      ],
      quoteMint: WSOL,
      quoteTokenProgram: TOKEN_PROGRAM_ID,
      bondingCurveComplete: false,
    }),
  ],
  [payer],
);
step("update_fee_shares_v2", { ok: upd.ok, error: upd.error, logsTail: upd.ok ? undefined : upd.logs?.slice(-12) });
must(upd, "update_fee_shares_v2");

must(await buyV2(conn, trader, mint.publicKey, 2e9, "buy_v2 2 SOL"), "buy_v2");
must(await buyV3(conn, trader, mint.publicKey, 2e9, "buy_exact_quote_in_v3 2 SOL"), "buy_v3");

// Direct collect must now be refused / no-op (creator is owned by pump-fees).
const direct = await trySend(conn, "collect_creator_fee_v2 on a sharing-config coin (expected to fail)", [await collectCreatorFeeV2Ix(conn, sharingConfig)], [cranker]);
step("direct_collect_on_sharing_config", { ok: direct.ok, error: direct.error, logsTail: direct.logs?.slice(-6) });

const sdk = new OnlinePumpSdk(conn);
const sharing = PUMP_SDK.decodeSharingConfig((await conn.getAccountInfo(sharingConfig))!);
const inbox0 = await lamports(conn, inbox);
const other0 = await lamports(conn, other);
const dist = await trySend(
  conn,
  "sweep_creator_fee + distribute_creator_fees_v2 (permissionless)",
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
const inbox1 = await lamports(conn, inbox);
const other1 = await lamports(conn, other);
console.log(`  PDA shareholder lamports ${inbox0} -> ${inbox1}; wallet shareholder ${other0} -> ${other1}`);
step("distribute_creator_fees_v2", {
  ok: dist.ok,
  error: dist.error,
  logsTail: dist.ok ? undefined : dist.logs?.slice(-12),
  shareholders: sharing.shareholders.map((s: any) => ({ address: s.address.toBase58(), shareBps: s.shareBps })),
  adminRevoked: (sharing as any).adminRevoked,
  pdaGain: inbox1 - inbox0,
  walletGain: other1 - other0,
  ratio: other1 - other0 > 0 ? (inbox1 - inbox0) / (other1 - other0) : null,
  inboxAccount: await describeAccount(conn, inbox),
});
void sdk;

out.addresses = { mint: mint.publicKey.toBase58(), inbox: inbox.toBase58(), sharingConfig: sharingConfig.toBase58() };
out.verdict = { pdaShareholderPaid: dist.ok && inbox1 > inbox0 };
console.log("\nVERDICT", out.verdict);
saveResult("04-fee-sharing-fallback", out);
