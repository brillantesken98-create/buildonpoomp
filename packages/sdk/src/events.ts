import { BorshCoder, EventParser, type Idl } from "@coral-xyz/anchor";
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import { bopVaultIdl } from "./program.js";
import { BOP_VAULT_IDL_JSON } from "./generated/idl.js";

export type VaultEventName =
  | "BuybackBurned"
  | "CreatorPaid"
  | "DevBuyCancelled"
  | "DevBuyExecuted"
  | "DevTokensReleased"
  | "FeesCollected"
  | "PlatformInitialized"
  | "PlatformPaid"
  | "PlatformUpdated"
  | "RewardClaimed"
  | "RewardsEpochCancelled"
  | "RewardsEpochExpired"
  | "RewardsEpochPosted"
  | "RulesUpdated"
  | "VaultActivated"
  | "VaultClosed"
  | "VaultInitialized";

export type VaultEventValue = bigint | number | boolean | string | PublicKey | Uint8Array | null;
export interface VaultEvent {
  name: VaultEventName;
  /** Position among the program's events in the transaction. */
  index: number;
  /** Fields in camelCase; u64/i64 as bigint, keys as PublicKey, byte arrays as Uint8Array. */
  data: Record<string, VaultEventValue>;
}

const NAMES = new Map<string, VaultEventName>(
  ((BOP_VAULT_IDL_JSON as { events?: { name: string }[] }).events ?? []).map((e) => [e.name.toLowerCase(), e.name as VaultEventName]),
);

function normalise(v: unknown): VaultEventValue {
  if (v === null || v === undefined) return null;
  if (BN.isBN(v)) return BigInt(v.toString());
  if (v instanceof PublicKey) return v;
  if (typeof v === "bigint" || typeof v === "number" || typeof v === "boolean" || typeof v === "string") return v;
  if (v instanceof Uint8Array) return Uint8Array.from(v);
  if (Array.isArray(v) && v.every((x) => typeof x === "number")) return Uint8Array.from(v as number[]);
  if (typeof v === "object" && v !== null && "toBase58" in v) return new PublicKey((v as { toBase58(): string }).toBase58());
  return String(v);
}

const camel = (k: string) => k.replace(/_+([a-z0-9])/g, (_m, c: string) => c.toUpperCase());

const parsers = new Map<string, EventParser>();
function parserFor(programId: PublicKey): EventParser {
  const key = programId.toBase58();
  let p = parsers.get(key);
  if (!p) {
    p = new EventParser(programId, new BorshCoder(bopVaultIdl(programId) as unknown as Idl));
    parsers.set(key, p);
  }
  return p;
}

/** Decodes the bop_vault events in a transaction's log messages. Logs of other programs are ignored. */
export function parseVaultEvents(programId: PublicKey, logs: readonly string[]): VaultEvent[] {
  const parser = parserFor(programId);
  const out: VaultEvent[] = [];
  for (const e of parser.parseLogs(logs as string[])) {
    const name = NAMES.get(e.name.toLowerCase());
    if (!name) continue;
    const data: Record<string, VaultEventValue> = {};
    // the IDL's field names are snake_case; the typed client's convention is camelCase
    for (const [k, v] of Object.entries(e.data as Record<string, unknown>)) data[camel(k)] = normalise(v);
    out.push({ name, index: out.length, data });
  }
  return out;
}

/** JSON-safe copy of an event's data: bigint as decimal string, keys as base58, bytes as hex. */
export function eventDataToJson(data: Record<string, VaultEventValue>): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === "bigint") out[k] = v.toString();
    else if (v instanceof PublicKey) out[k] = v.toBase58();
    else if (v instanceof Uint8Array) out[k] = Array.from(v, (x) => x.toString(16).padStart(2, "0")).join("");
    else out[k] = v;
  }
  return out;
}
