import { Connection, PublicKey } from "@solana/web3.js";
import { getLaunchLookupAddresses } from "@bop/sdk";
const conn = new Connection("http://127.0.0.1:8899", "confirmed");
const programId = new PublicKey("2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW");
const table = (await conn.getAddressLookupTable(new PublicKey("F9QTTh1PUQN1P1fDEgYnBToSYJWcCqA2CQT3XdeY3TuX"))).value!;
const inTable = new Set(table.state.addresses.map((a) => a.toBase58()));
console.log("table size", inTable.size);
const counts = new Map<string, number>(); const sizes: number[] = [];
for (let i = 0; i < 12; i++) { const l = await getLaunchLookupAddresses({ connection: conn, programId }); sizes.push(l.length); for (const k of l) counts.set(k.toBase58(), (counts.get(k.toBase58()) ?? 0) + 1); }
console.log("sizes", sizes.join(","));
for (const [k, n] of counts) if (n < 12) console.log("unstable", k, n, inTable.has(k) ? "in table" : "");
for (const k of inTable) if (!counts.has(k)) console.log("table-only", k);
const info = await conn.getAccountInfo(new PublicKey("GXPFM2caqTtQYC2cJ5yJRi9VDkpsYZXzYdwYpGnLmtDL"));
console.log("GXPFM2 owner", info?.owner.toBase58(), info?.lamports, info?.data.length);
