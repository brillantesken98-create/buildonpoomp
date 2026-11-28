// Writes a copy of pump's mainnet Global account with Global::block0_tax_bps
// (bytes 1096..1104, see BLOCK0_TAX.md) overridden, in the JSON format that
// `solana-test-validator --account` loads. LOCAL TEST FIXTURE ONLY: this is how
// the spike observes the block-0 tax, which is 0 on mainnet today.
// Usage: npx tsx spike/patch-global-block0-tax.ts <bps>
import { Connection } from "@solana/web3.js";
import { GLOBAL_PDA } from "@pump-fun/pump-sdk";
import fs from "node:fs";
import path from "node:path";
import { MAINNET_RPC, SPIKE_DIR } from "./lib";

const bps = BigInt(process.argv[2] ?? "500");
const info = await new Connection(MAINNET_RPC, "confirmed").getAccountInfo(GLOBAL_PDA);
if (!info) throw new Error("Global not found");
if (info.data.length < 1104) throw new Error(`Global is ${info.data.length} bytes: no block0_tax_bps field`);
const data = Buffer.from(info.data);
const before = data.readBigUInt64LE(1096);
data.writeBigUInt64LE(bps, 1096);
const dir = path.join(SPIKE_DIR, "fixtures");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, "global-block0-tax.json");
fs.writeFileSync(
  file,
  JSON.stringify(
    {
      pubkey: GLOBAL_PDA.toBase58(),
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
console.log(`block0_tax_bps ${before} -> ${bps}; wrote ${file}`);
