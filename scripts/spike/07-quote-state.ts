// SPIKE 07: read (local validator, mainnet snapshot) the pump.fun state that
// decides what a non-SOL launch can do: quote whitelist, quote control,
// configurable creator fee bounds, curve depth, and the fee schedules per quote.
import { OnlinePumpSdk, PUMP_SDK, GLOBAL_PDA, QUOTE_CONTROL_PDA, PUMP_FEE_CONFIG_PDA, PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID } from "@pump-fun/pump-sdk";
import { PublicKey } from "@solana/web3.js";
import { localConnection, saveResult } from "./lib";

const conn = localConnection();
const sdk = new OnlinePumpSdk(conn);
const global: any = await sdk.fetchGlobal();
const gInfo = await conn.getAccountInfo(GLOBAL_PDA);
const feeConfig: any = await sdk.fetchFeeConfig();
const qcInfo = await conn.getAccountInfo(QUOTE_CONTROL_PDA);
let quoteControl: any = null;
try { quoteControl = await sdk.fetchQuoteControl(); } catch (e: any) { quoteControl = { error: String(e.message) }; }
const fees = (f: any) => ({ lp: f.lpFeeBps.toString(), protocol: f.protocolFeeBps.toString(), creator: f.creatorFeeBps.toString() });
const tiers = (t: any[]) => (t ?? []).map((x) => ({ mcapThreshold: x.marketCapLamportsThreshold.toString(), ...fees(x.fees) }));
const ammFeeConfigPda = PublicKey.findProgramAddressSync([Buffer.from("fee_config"), PUMP_AMM_PROGRAM_ID.toBuffer()], PUMP_FEE_PROGRAM_ID)[0];
const ammFc: any = (await import("@pump-fun/pump-sdk")).getPumpFeeProgram(conn).coder.accounts.decode("feeConfig", (await conn.getAccountInfo(ammFeeConfigPda))!.data);
let supported: any = null;
try { supported = (await sdk.fetchSupportedQuoteMints()).map((m) => ({ mint: m.mint.toBase58(), source: m.source, ivqr: m.initialVirtualQuoteReserves.toString() })); } catch (e: any) { supported = { error: String(e.message) }; }
const out = {
  globalDataLen: gInfo!.data.length,
  global: Object.fromEntries(Object.entries(global).filter(([k]) => !/[rR]ecipients?$/.test(k)).map(([k, v]: any) => [k, Array.isArray(v) ? v.map(String) : v?.toString?.() ?? v])),
  quoteControlDataLen: qcInfo?.data.length ?? null,
  quoteControl: quoteControl && quoteControl.mints ? { admin: quoteControl.admin.toBase58(), reservesAdmin: quoteControl.reservesAdmin?.toBase58?.(), mints: quoteControl.mints.map((m: any) => ({ mint: m.mint.toBase58(), ivqr: m.initialVirtualQuoteReserves.toString() })) } : quoteControl,
  supportedQuoteMints: supported,
  pumpFeeConfig: { flat: fees(feeConfig.flatFees), exoticFlat: feeConfig.exoticFlatFees ? fees(feeConfig.exoticFlatFees) : null, feeTiers: tiers(feeConfig.feeTiers), stableFeeTiers: tiers(feeConfig.stableFeeTiers) },
  ammFeeConfig: { flat: fees(ammFc.flatFees), exoticFlat: ammFc.exoticFlatFees ? fees(ammFc.exoticFlatFees) : null, feeTiers: tiers(ammFc.feeTiers), stableFeeTiers: tiers(ammFc.stableFeeTiers) },
};
console.log(JSON.stringify(out, null, 1));
saveResult("07-quote-state", out);
