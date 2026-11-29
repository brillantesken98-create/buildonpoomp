import { loadOrCreateKeypair } from "../spike/lib";
console.log(loadOrCreateKeypair("spike-payer").publicKey.toBuffer().toString("hex"));
