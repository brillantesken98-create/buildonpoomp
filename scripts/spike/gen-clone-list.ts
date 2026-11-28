// Reads pump.fun state from MAINNET (read-only RPC calls, no transactions) and
// writes the list of accounts the local validator must clone.
import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  PUMP_SDK,
  GLOBAL_PDA,
  PUMP_FEE_CONFIG_PDA,
  FEE_PROGRAM_GLOBAL_PDA,
  GLOBAL_VOLUME_ACCUMULATOR_PDA,
  AMM_GLOBAL_PDA,
  AMM_GLOBAL_VOLUME_ACCUMULATOR_PDA,
  QUOTE_CONTROL_PDA,
  getGlobalParamsPda,
  getSolVaultPda,
  PUMP_AMM_PROGRAM_ID,
  PUMP_FEE_PROGRAM_ID,
} from "@pump-fun/pump-sdk";
import fs from "node:fs";
import path from "node:path";
import { MAINNET_RPC, SPIKE_DIR, WSOL } from "./lib";

const conn = new Connection(MAINNET_RPC, "confirmed");

const ammFeeConfig = PublicKey.findProgramAddressSync(
  [Buffer.from("fee_config"), PUMP_AMM_PROGRAM_ID.toBuffer()],
  PUMP_FEE_PROGRAM_ID,
)[0];

const globalInfo = await conn.getAccountInfo(GLOBAL_PDA);
if (!globalInfo) throw new Error("pump Global not found on mainnet");
const global = PUMP_SDK.decodeGlobal(globalInfo);

// PumpSwap GlobalConfig: admin(32) lp_fee(8) protocol_fee(8) disable_flags(1) protocol_fee_recipients[8]
const ammGlobalInfo = await conn.getAccountInfo(AMM_GLOBAL_PDA);
if (!ammGlobalInfo) throw new Error("PumpSwap GlobalConfig not found on mainnet");
const ammRecipients: PublicKey[] = [];
for (let i = 0; i < 8; i++) {
  const o = 8 + 32 + 8 + 8 + 1 + i * 32;
  ammRecipients.push(new PublicKey(ammGlobalInfo.data.subarray(o, o + 32)));
}

const wallets = new Map<string, PublicKey>();
for (const k of [
  global.feeRecipient,
  ...global.feeRecipients,
  global.reservedFeeRecipient,
  ...global.reservedFeeRecipients,
  ...global.buybackFeeRecipients,
  ...ammRecipients,
  global.withdrawAuthority,
]) {
  if (!k.equals(PublicKey.default)) wallets.set(k.toBase58(), k);
}

const out = new Map<string, string>();
const add = (k: PublicKey, why: string) => out.set(k.toBase58(), why);
add(GLOBAL_PDA, "pump Global");
add(PUMP_FEE_CONFIG_PDA, "pump-fees FeeConfig for pump");
add(ammFeeConfig, "pump-fees FeeConfig for PumpSwap");
add(FEE_PROGRAM_GLOBAL_PDA, "pump-fees global");
add(GLOBAL_VOLUME_ACCUMULATOR_PDA, "pump global volume accumulator");
add(AMM_GLOBAL_PDA, "PumpSwap GlobalConfig");
add(AMM_GLOBAL_VOLUME_ACCUMULATOR_PDA, "PumpSwap global volume accumulator");
add(QUOTE_CONTROL_PDA, "pump quote control");
add(getGlobalParamsPda(), "mayhem global params");
add(getSolVaultPda(), "mayhem sol vault");
add(WSOL, "wrapped SOL mint");
for (const w of wallets.values()) {
  add(w, "fee recipient wallet");
  add(getAssociatedTokenAddressSync(WSOL, w, true, TOKEN_PROGRAM_ID), "fee recipient WSOL ATA");
}

const file = path.join(SPIKE_DIR, "clone-accounts.txt");
fs.writeFileSync(
  file,
  [...out.entries()].map(([k, why]) => `${k} # ${why}`).join("\n") + "\n",
);
console.log(`wrote ${out.size} accounts to ${file}`);
console.log(
  JSON.stringify(
    {
      createV2Enabled: global.createV2Enabled,
      creatorFeeBasisPoints: global.creatorFeeBasisPoints.toString(),
      feeBasisPoints: global.feeBasisPoints.toString(),
      withdrawAuthority: global.withdrawAuthority.toBase58(),
      globalDataLen: globalInfo.data.length,
      block0TaxBps: globalInfo.data.length >= 1104 ? globalInfo.data.readBigUInt64LE(1096).toString() : "n/a",
    },
    null,
    2,
  ),
);
