// Writes a copy of the mainnet USDC mint (read-only RPC call) whose mint
// authority is the local test key .keys/spike-payer.json, in the JSON format
// `solana-test-validator --account` loads. LOCAL TEST FIXTURE ONLY: it lets the
// test bed mint "USDC" at the real USDC address, which pump.fun's programs
// recognise as the listed stable quote.
// Usage: npx tsx spike/patch-usdc-mint.ts [mint]   (default: USDC; any SPL Token
// mint works, e.g. a quote-control mint, for the custom-pair spike)
import { Connection, PublicKey } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { MAINNET_RPC, SPIKE_DIR, loadOrCreateKeypair } from "./lib";

export const USDC = new PublicKey(process.argv[2] ?? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const info = await new Connection(MAINNET_RPC, "confirmed").getAccountInfo(USDC);
if (!info) throw new Error("mint not found");
if (info.data.length !== 82) throw new Error("only plain SPL Token mints are patched here");
const data = Buffer.from(info.data);
const authority = loadOrCreateKeypair("spike-payer").publicKey;
data.writeUInt32LE(1, 0); // COption::Some
authority.toBuffer().copy(data, 4);
const dir = path.join(SPIKE_DIR, "fixtures", "v2-extra");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `${USDC.toBase58()}.json`);
fs.writeFileSync(
  file,
  JSON.stringify(
    {
      pubkey: USDC.toBase58(),
      account: {
        lamports: info.lamports,
        data: [data.toString("base64"), "base64"],
        owner: info.owner.toBase58(),
        executable: false,
        rentEpoch: 18446744073709551615n.toString(),
        space: data.length,
      },
    },
    null,
    2,
  ).replace('"18446744073709551615"', "18446744073709551615"),
);
console.log(`${USDC.toBase58()} mint authority -> ${authority.toBase58()} (decimals ${data[44]}); wrote ${file}`);
