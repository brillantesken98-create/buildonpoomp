import { BorshCoder, EventParser, type Idl } from "@coral-xyz/anchor";
import BN from "bn.js";
import { PublicKey } from "@solana/web3.js";
import { bopVaultIdl } from "./program.js";
import { BOP_VAULT_IDL_JSON } from "./generated/idl.js";

/** One of the program's 45 event names (see `VAULT_EVENT_NAMES`), PascalCase as in the IDL. */
export type VaultEventName = string;

/** A decoded field: u64/i64 as bigint, keys as PublicKey, byte arrays as Uint8Array, nested structs and lists as objects and arrays. */
export type VaultEventValue = bigint | number | boolean | string | PublicKey | Uint8Array | null | VaultEventValue[] | { [k: string]: VaultEventValue };
export interface VaultEvent {
  name: VaultEventName;
  /** Position among the program's events in the transaction. */
  index: number;
  /** Fields in camelCase. */
  data: Record<string, VaultEventValue>;
}

/** Every event the program emits. */
export const VAULT_EVENT_NAMES: readonly string[] = ((BOP_VAULT_IDL_JSON as { events?: { name: string }[] }).events ?? []).map((e) => e.name);

const NAMES = new Map<string, VaultEventName>(
  ((BOP_VAULT_IDL_JSON as { events?: { name: string }[] }).events ?? []).map((e) => [e.name.toLowerCase(), e.name as VaultEventName]),
);

const camel = (k: string) => k.replace(/_+([a-z0-9])/g, (_m, c: string) => c.toUpperCase());

function normalise(v: unknown): VaultEventValue {
  if (v === null || v === undefined) return null;
  if (BN.isBN(v)) return BigInt(v.toString());
  if (v instanceof PublicKey) return v;
  if (typeof v === "bigint" || typeof v === "number" || typeof v === "boolean" || typeof v === "string") return v;
  if (v instanceof Uint8Array) return Uint8Array.from(v);
  if (Array.isArray(v)) return v.length > 0 && v.every((x) => typeof x === "number") ? Uint8Array.from(v as number[]) : v.map(normalise);
  if (typeof v === "object" && "toBase58" in v) return new PublicKey((v as { toBase58(): string }).toBase58());
  if (typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [camel(k), normalise(x)]));
  return String(v);
}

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

/**
 * The ten events version 3 adds (PLAN 4.6). They are part of
 * `VAULT_EVENT_NAMES` like every other, which is read from the IDL; this list
 * is here so an indexer can switch on exactly the new ones, and so the tests
 * notice if a rebuild drops one.
 */
export const VAULT_V3_EVENT_NAMES = [
  "StalledRewardsReleased",
  "StalledDevTokensBurned",
  "TrialStarted",
  "TrialCommitted",
  "TrialForfeited",
  "DevVestingStarted",
  "HeldShareRegistered",
  "HeldShareClaimed",
  "HeldShareExpired",
  "HeldShareClosed",
] as const satisfies readonly string[];

/**
 * The identity PLAN 4.6 pins on `FeesCollected`: `amount` is exactly the sum
 * of the eight parts, `dust` apart (dust stays unbooked and arrives in the
 * next collection). An indexer that books the parts should check this on
 * every event rather than trust one field.
 */
export function feesCollectedIdentity(data: Record<string, VaultEventValue>): { amount: bigint; sum: bigint; ok: boolean } {
  const part = (k: string): bigint => {
    const v = data[k];
    return typeof v === "bigint" ? v : 0n;
  };
  const amount = part("amount");
  const sum =
    part("toPlatform") + part("toBuyback") + part("toHolders") + part("toCreator") + part("toReserve") + part("reserveToBuyback") + part("toTrialEscrow") + part("creatorRedirected");
  return { amount, sum, ok: amount === sum };
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };
const toJson = (v: VaultEventValue): JsonValue => {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof PublicKey) return v.toBase58();
  if (v instanceof Uint8Array) return Array.from(v, (x) => x.toString(16).padStart(2, "0")).join("");
  if (Array.isArray(v)) return v.map(toJson);
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJson(x)]));
  return v;
};
/** JSON-safe copy of an event's data: bigint as decimal string, keys as base58, bytes as hex, nested values likewise. */
export function eventDataToJson(data: Record<string, VaultEventValue>): Record<string, JsonValue> {
  return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toJson(v)]));
}
