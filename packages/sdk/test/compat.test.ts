// Upstream drift guard, part one (P0.12a): the vendored pump.fun IDLs, the
// tables generated from them, and the hand-written CPI bindings in
// programs/vault/src/pump.rs must all say the same thing.
//
// U1  discriminators, account lists and arguments of the vault's CPIs equal the vendored IDL
// U2  layout offsets are the IDL's, and the reader offsets in pump.rs are too
// U3  the vendored files are the ones SOURCE.json names
//
// Every number pinned here describes the VENDORED IDL only. It is not a claim
// about what a live cluster runs: runtime code reads sizes live.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PUMP_AMM_ERRORS,
  PUMP_DISCRIMINATORS,
  PUMP_ERRORS,
  PUMP_FEES_ERRORS,
  PUMP_FIELDS,
  PUMP_IDL_ADDRESSES,
  PUMP_IDL_SOURCE,
  PUMP_LAYOUT,
} from "../src/generated/pump-layout.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const repo = path.resolve(root, "../..");
const idlDir = path.join(root, "idl/pump");
const FILES = ["pump.json", "pump_amm.json", "pump_fees.json"] as const;

type IdlType = string | { array?: [IdlType, number]; defined?: { name: string }; vec?: IdlType; option?: IdlType };
interface IdlField {
  name: string;
  type: IdlType;
}
interface IdlAccountMeta {
  name: string;
  writable?: boolean;
  signer?: boolean;
  optional?: boolean;
  accounts?: unknown[];
}
interface IdlInstruction {
  name: string;
  discriminator: number[];
  accounts: IdlAccountMeta[];
  args: IdlField[];
}
interface IdlTypeDef {
  name: string;
  serialization?: string;
  type: { kind: string; fields?: (IdlField | IdlType)[]; variants?: { name: string; fields?: unknown[] }[] };
}
interface Idl {
  address: string;
  metadata: { name: string };
  instructions: IdlInstruction[];
  accounts: { name: string; discriminator: number[] }[];
  events: { name: string; discriminator: number[] }[];
  errors: { code: number; name: string }[];
  types: IdlTypeDef[];
}
type IdlName = "pump" | "pump_amm" | "pump_fees";

const readIdl = (file: string): Idl => JSON.parse(fs.readFileSync(path.join(idlDir, file), "utf8")) as Idl;
const IDLS: Record<IdlName, Idl> = { pump: readIdl("pump.json"), pump_amm: readIdl("pump_amm.json"), pump_fees: readIdl("pump_fees.json") };
const KEY: Record<IdlName, "pump" | "pumpAmm" | "pumpFees"> = { pump: "pump", pump_amm: "pumpAmm", pump_fees: "pumpFees" };

const camel = (snake: string) => snake.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
const disc = (namespace: string, name: string) => [...crypto.createHash("sha256").update(`${namespace}:${name}`).digest().subarray(0, 8)];

// An independent recomputation of the layout, so the generator is not checked against itself.
const SIZES: Record<string, number> = { bool: 1, u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, u64: 8, i64: 8, u128: 16, i128: 16, pubkey: 32 };
function sizeOf(type: IdlType, idl: Idl): number {
  if (typeof type === "string") {
    const size = SIZES[type];
    assert.ok(size !== undefined, `no fixed size for ${type}`);
    return size;
  }
  if (type.array) return sizeOf(type.array[0], idl) * type.array[1];
  if (type.defined) {
    const def = idl.types.find((t) => t.name === type.defined!.name);
    assert.ok(def, `type ${type.defined.name} is defined`);
    assert.ok(!def.serialization || def.serialization === "borsh", `${def.name} is borsh`);
    if (def.type.kind === "enum") {
      assert.ok(def.type.variants!.every((v) => !v.fields || v.fields.length === 0), `${def.name} is a plain enum`);
      return 1;
    }
    let total = 0;
    for (const f of def.type.fields ?? []) total += sizeOf(typeof f === "object" && "name" in f && "type" in f ? f.type : (f as IdlType), idl);
    return total;
  }
  assert.fail(`no fixed size for ${JSON.stringify(type)}`);
}
function layoutOf(idl: Idl, name: string): { size: number; fields: Map<string, { offset: number; size: number }> } {
  const def = idl.types.find((t) => t.name === name);
  assert.ok(def && def.type.kind === "struct", `${idl.metadata.name} has struct ${name}`);
  const fields = new Map<string, { offset: number; size: number }>();
  let offset = 8;
  for (const f of def.type.fields as IdlField[]) {
    const size = sizeOf(f.type, idl);
    fields.set(f.name, { offset, size });
    offset += size;
  }
  return { size: offset, fields };
}

const STRUCTS = {
  global: { idl: "pump", type: "Global" },
  bondingCurve: { idl: "pump", type: "BondingCurve" },
  pool: { idl: "pump_amm", type: "Pool" },
  ammGlobalConfig: { idl: "pump_amm", type: "GlobalConfig" },
} as const satisfies Record<keyof typeof PUMP_LAYOUT, { idl: IdlName; type: string }>;

// ---------------------------------------------------------------------------
// Reading programs/vault/src/pump.rs
// ---------------------------------------------------------------------------

const RUST_FILE = path.join(repo, "programs/vault/src/pump.rs");
const PROGRAM_CONST: Record<string, IdlName> = { PUMP_PROGRAM_ID: "pump", PUMP_AMM_PROGRAM_ID: "pump_amm", PUMP_FEE_PROGRAM_ID: "pump_fees" };
/** The vault's seven CPIs. More may be added in Rust; these may not go missing. */
const SEVEN = [
  "pump::sweep_creator_fee",
  "pump::collect_creator_fee_v2",
  "pump::buy_exact_quote_in_v3",
  "pump_amm::buy_exact_quote_in_v2",
  "pump_amm::sweep_creator_fee",
  "pump_amm::transfer_creator_fees_to_pump_v2",
  "pump_fees::get_fees_with_quote_mint",
];
/** Rust parameter names that differ from the IDL account name. */
const ACCOUNT_ALIAS: Record<string, Record<string, string>> = { "pump_fees::get_fees_with_quote_mint": { config_program: "config_program_id" } };
/**
 * Trailing IDL arguments the vault leaves off on purpose. Upstream allows it
 * for `partial_fill` ("May be left off the end", docs/instructions/TRADE_V3.md).
 */
const OMITTED_TAIL: Record<string, string[]> = { "pump::buy_exact_quote_in_v3": ["partial_fill"] };

interface RustFn {
  name: string;
  body: string;
}
function rustSource(): string | null {
  if (!fs.existsSync(RUST_FILE)) return null;
  // comments quote offsets and IDL text; only code counts
  return fs
    .readFileSync(RUST_FILE, "utf8")
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
}
function rustFns(src: string): RustFn[] {
  const out: RustFn[] = [];
  const re = /^(?:pub )?fn (\w+)/gm;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const end = src.indexOf("\n}", m.index);
    assert.ok(end > m.index, `end of fn ${m[1]}`);
    out.push({ name: m[1]!, body: src.slice(m.index, end) });
  }
  return out;
}

interface RustCpi {
  fn: string;
  constName: string;
  idl: IdlName;
  ix: string;
  metas: { name: string; writable: boolean; signer: boolean }[];
  args: { name: string | null; type: string }[];
}
function rustCpis(src: string): RustCpi[] {
  const out: RustCpi[] = [];
  for (const f of rustFns(src)) {
    if (!/\bInstruction\s*\{/.test(f.body)) continue;
    const consts = [...new Set(f.body.match(/\bIX_[A-Z0-9_]+\b/g) ?? [])];
    assert.equal(consts.length, 1, `fn ${f.name} builds one instruction from one IX_ constant`);
    const constName = consts[0]!;
    const program = /program_id:\s*(\w+)/.exec(f.body)?.[1];
    assert.ok(program && PROGRAM_CONST[program], `fn ${f.name} names a pinned pump program id (found ${program})`);
    const idl = PROGRAM_CONST[program]!;
    const ix = constName
      .replace(/^IX_/, "")
      .replace(idl === "pump_amm" ? /^AMM_/ : /^$/, "")
      .toLowerCase();

    const metas = [...f.body.matchAll(/AccountMeta::(new|new_readonly)\(\s*(?:a\.)?(\w+)\.key\(\),\s*(true|false)\s*\)/g)].map((m) => ({
      name: m[2]!,
      writable: m[1] === "new",
      signer: m[3] === "true",
    }));
    assert.equal((f.body.match(/AccountMeta::/g) ?? []).length, metas.length, `every AccountMeta of fn ${f.name} was read`);

    const signature = f.body.slice(0, f.body.indexOf("->"));
    const paramType = (name: string): string => {
      const t = new RegExp(`\\b${name}:\\s*&?(\\w+)`).exec(signature)?.[1];
      assert.ok(t, `fn ${f.name} declares the type of ${name}`);
      return t === "Pubkey" ? "pubkey" : t;
    };
    const args: RustCpi["args"] = [];
    const noArgs = new RegExp(`data:\\s*${constName}\\.to_vec\\(\\)`).test(f.body);
    if (!noArgs) {
      const writes = [...f.body.matchAll(/data\.(?:extend_from_slice|push)\(([^;]*)\);/g)].map((m) => m[1]!.trim());
      assert.equal(writes[0], `&${constName}`, `fn ${f.name} writes the discriminator first`);
      for (const w of writes.slice(1)) {
        const le = /^&(\w+)\.to_le_bytes\(\)$/.exec(w);
        const key = /^(\w+)\.as_ref\(\)$/.exec(w);
        if (le) args.push({ name: le[1]!, type: paramType(le[1]!) });
        else if (key) args.push({ name: key[1]!, type: paramType(key[1]!) });
        else if (/^\d+$/.test(w)) args.push({ name: null, type: "byte" });
        else assert.fail(`fn ${f.name}: cannot read the data write "${w}"`);
      }
    }
    out.push({ fn: f.name, constName, idl, ix, metas, args });
  }
  return out;
}

// ---------------------------------------------------------------------------
// U1
// ---------------------------------------------------------------------------

test("U1: every pump.fun discriminator constant in pump.rs equals the vendored IDL", (t) => {
  const src = rustSource();
  if (!src) return t.skip("program source not present");
  const constants = [...src.matchAll(/const (IX_[A-Z0-9_]+): \[u8; 8\] = \[([^\]]+)\];/g)].map((m) => ({ name: m[1]!, bytes: m[2]!.split(",").map((x) => Number(x.trim())) }));
  assert.ok(constants.length >= 7, `at least seven IX_ constants (found ${constants.length})`);
  assert.equal((src.match(/\bconst IX_[A-Z0-9_]+\s*:/g) ?? []).length, constants.length, "every IX_ constant was read");
  const cpis = rustCpis(src);
  for (const c of constants) {
    const uses = cpis.filter((x) => x.constName === c.name);
    assert.ok(uses.length >= 1, `${c.name} is used by a CPI function`);
    for (const use of uses) {
      const ix = IDLS[use.idl].instructions.find((i) => i.name === use.ix);
      assert.ok(ix, `${c.name}: ${use.idl} IDL has an instruction ${use.ix}`);
      assert.deepEqual(c.bytes, ix.discriminator, `${c.name} equals ${use.idl}::${use.ix}`);
      assert.deepEqual(ix.discriminator, disc("global", use.ix), `${use.idl}::${use.ix} discriminator is sha256("global:${use.ix}")`);
    }
  }
  const ids = [...src.matchAll(/pub const (PUMP\w*_PROGRAM_ID): Pubkey = pubkey!\("(\w+)"\);/g)];
  assert.deepEqual(ids.map((m) => m[1]).sort(), Object.keys(PROGRAM_CONST).sort());
  for (const m of ids) assert.equal(m[2], IDLS[PROGRAM_CONST[m[1]!]!].address, `${m[1]} is the IDL address`);
});

test("U1: account count, order, signer and writable flags of the vault's CPIs equal the vendored IDL", (t) => {
  const src = rustSource();
  if (!src) return t.skip("program source not present");
  const cpis = rustCpis(src);
  const seen = cpis.map((c) => `${c.idl}::${c.ix}`);
  for (const want of SEVEN) assert.ok(seen.includes(want), `pump.rs still binds ${want}`);
  for (const c of cpis) {
    const id = `${c.idl}::${c.ix}`;
    const ix = IDLS[c.idl].instructions.find((i) => i.name === c.ix);
    assert.ok(ix, `${id} exists in the vendored IDL`);
    assert.ok(ix.accounts.every((a) => !a.accounts && !a.optional), `${id} has a flat list with no optional account`);
    const alias = ACCOUNT_ALIAS[id] ?? {};
    assert.deepEqual(
      c.metas.map((m) => ({ name: alias[m.name] ?? m.name, writable: m.writable, signer: m.signer })),
      ix.accounts.map((a) => ({ name: a.name, writable: a.writable === true, signer: a.signer === true })),
      `${id}: accounts in fn ${c.fn}`,
    );
  }
});

test("U1: argument lists of the vault's CPIs equal the vendored IDL", (t) => {
  const src = rustSource();
  if (!src) return t.skip("program source not present");
  for (const c of rustCpis(src)) {
    const id = `${c.idl}::${c.ix}`;
    const ix = IDLS[c.idl].instructions.find((i) => i.name === c.ix)!;
    assert.ok(c.args.length <= ix.args.length, `${id}: fn ${c.fn} sends no more arguments than the IDL has`);
    c.args.forEach((arg, i) => {
      const want = ix.args[i]!;
      if (arg.name === null) {
        // a literal byte: only a bool or a u8 can be written that way
        assert.ok(want.type === "bool" || want.type === "u8", `${id}: argument ${i} (${want.name}) is one byte`);
      } else {
        assert.equal(arg.name, want.name, `${id}: argument ${i} name`);
        assert.deepEqual(arg.type, want.type, `${id}: argument ${i} (${want.name}) type`);
      }
    });
    assert.deepEqual(
      ix.args.slice(c.args.length).map((a) => a.name),
      c.args.length === ix.args.length ? [] : (OMITTED_TAIL[id] ?? []),
      `${id}: arguments left off the end are the documented ones`,
    );
  }
  // the one documented omission is still a single optional bool at the very end
  const optionBool = IDLS.pump.types.find((x) => x.name === "OptionBool");
  assert.deepEqual(optionBool?.type, { kind: "struct", fields: ["bool"] });
  const buy = IDLS.pump.instructions.find((i) => i.name === "buy_exact_quote_in_v3")!;
  assert.deepEqual(buy.args.at(-1), { name: "partial_fill", type: { defined: { name: "OptionBool" } } });
});

test("U1: generated discriminators and the cpi lists equal the vendored IDL", (t) => {
  for (const name of Object.keys(IDLS) as IdlName[]) {
    const idl = IDLS[name];
    const table = PUMP_DISCRIMINATORS[KEY[name]];
    assert.equal(PUMP_IDL_ADDRESSES[KEY[name]], idl.address);
    const byCamel = new Map(idl.instructions.map((i) => [camel(i.name), i]));
    assert.equal(byCamel.size, idl.instructions.length, `${name}: camelCase instruction names are unique`);
    for (const [key, bytes] of Object.entries(table.instructions)) {
      const ix = byCamel.get(key);
      assert.ok(ix, `${name} instruction ${key}`);
      assert.deepEqual([...bytes], ix.discriminator);
      assert.deepEqual([...bytes], disc("global", ix.name));
    }
    for (const [key, bytes] of Object.entries(table.events)) {
      assert.deepEqual([...bytes], idl.events.find((e) => e.name === key)?.discriminator, `${name} event ${key}`);
      assert.deepEqual([...bytes], disc("event", key));
    }
    for (const [key, bytes] of Object.entries(table.accounts)) {
      assert.deepEqual([...bytes], idl.accounts.find((a) => a.name === key)?.discriminator, `${name} account ${key}`);
      assert.deepEqual([...bytes], disc("account", key));
    }
    for (const ix of table.cpi) assert.ok(camel(ix) in table.instructions, `${name} cpi ${ix} has a discriminator`);
  }
  assert.deepEqual(
    (Object.keys(IDLS) as IdlName[]).flatMap((name) => PUMP_DISCRIMINATORS[KEY[name]].cpi.map((ix) => `${name}::${ix}`)).sort(),
    [...SEVEN].sort(),
    "the cpi lists are the seven",
  );
  const src = rustSource();
  if (!src) return t.diagnostic("program source not present: cpi lists not compared with pump.rs");
  const bound = rustCpis(src).map((c) => `${c.idl}::${c.ix}`);
  for (const want of SEVEN) assert.ok(bound.includes(want), `${want} is bound in pump.rs`);
});

test("U1: error tables are the vendored IDL's, one table per program", () => {
  const tables: Record<IdlName, Readonly<Record<number, string>>> = { pump: PUMP_ERRORS, pump_amm: PUMP_AMM_ERRORS, pump_fees: PUMP_FEES_ERRORS };
  for (const name of Object.keys(IDLS) as IdlName[]) {
    const want = Object.fromEntries(IDLS[name].errors.map((e) => [e.code, e.name]));
    assert.equal(Object.keys(want).length, IDLS[name].errors.length, `${name}: codes are unique`);
    assert.deepEqual({ ...tables[name] }, want);
  }
  // the launch form's text limits lean on these three
  assert.deepEqual([PUMP_ERRORS[6043], PUMP_ERRORS[6044], PUMP_ERRORS[6045]], ["NameTooLong", "SymbolTooLong", "UriTooLong"]);
  // same number, different meaning per program: a decoder must know which program failed
  assert.notEqual(PUMP_ERRORS[6000], PUMP_AMM_ERRORS[6000]);
  assert.notEqual(PUMP_AMM_ERRORS[6000], PUMP_FEES_ERRORS[6000]);
});

// ---------------------------------------------------------------------------
// U2
// ---------------------------------------------------------------------------

test("U2: PUMP_LAYOUT and PUMP_FIELDS equal offsets recomputed from the vendored IDL", () => {
  assert.deepEqual(Object.keys(PUMP_FIELDS), Object.keys(PUMP_LAYOUT));
  for (const key of Object.keys(STRUCTS) as (keyof typeof STRUCTS)[]) {
    const spec = STRUCTS[key];
    const want = layoutOf(IDLS[spec.idl], spec.type);
    const table: Record<string, number> = PUMP_LAYOUT[key];
    const fields: Record<string, { offset: number; size: number }> = PUMP_FIELDS[key];
    assert.equal(table.size, want.size, `${spec.type} size`);
    assert.deepEqual(fields, Object.fromEntries(want.fields), `${spec.type} field table`);
    assert.deepEqual(Object.keys(fields), [...want.fields.keys()], `${spec.type} fields are in account order`);
    const starts = new Set([...want.fields.values()].map((f) => f.offset));
    for (const [short, offset] of Object.entries(table)) {
      if (short !== "size") assert.ok(starts.has(offset), `${key}.${short} = ${offset} is where a ${spec.type} field starts`);
    }
  }
  // the short names point at the fields they are named after
  const at = (key: keyof typeof STRUCTS, field: string) => layoutOf(IDLS[STRUCTS[key].idl], STRUCTS[key].type).fields.get(field)?.offset;
  assert.equal(PUMP_LAYOUT.global.block0TaxBps, at("global", "block0_tax_bps"));
  assert.equal(PUMP_LAYOUT.global.minConfigurableCreatorFeeBps, at("global", "min_configurable_creator_fee_bps"));
  assert.equal(PUMP_LAYOUT.global.maxCurveDepth, at("global", "max_curve_depth"));
  assert.equal(PUMP_LAYOUT.global.whitelistedQuoteMints, at("global", "whitelisted_quote_mints"));
  assert.equal(PUMP_LAYOUT.bondingCurve.virtualToken, at("bondingCurve", "virtual_token_reserves"));
  assert.equal(PUMP_LAYOUT.bondingCurve.virtualQuote, at("bondingCurve", "virtual_quote_reserves"));
  assert.equal(PUMP_LAYOUT.bondingCurve.realToken, at("bondingCurve", "real_token_reserves"));
  assert.equal(PUMP_LAYOUT.bondingCurve.realQuote, at("bondingCurve", "real_quote_reserves"));
  assert.equal(PUMP_LAYOUT.bondingCurve.complete, at("bondingCurve", "complete"));
  assert.equal(PUMP_LAYOUT.bondingCurve.creator, at("bondingCurve", "creator"));
  assert.equal(PUMP_LAYOUT.bondingCurve.isMayhem, at("bondingCurve", "is_mayhem_mode"));
  assert.equal(PUMP_LAYOUT.bondingCurve.isCashback, at("bondingCurve", "is_cashback_coin"));
  assert.equal(PUMP_LAYOUT.bondingCurve.quoteMint, at("bondingCurve", "quote_mint"));
  assert.equal(PUMP_LAYOUT.bondingCurve.creatorFeeBps, at("bondingCurve", "creator_fee_bps"));
  assert.equal(PUMP_LAYOUT.bondingCurve.isHolderReward, at("bondingCurve", "is_holder_reward"));
  assert.equal(PUMP_LAYOUT.bondingCurve.creatorFee, at("bondingCurve", "creator_fee"));
  assert.equal(PUMP_LAYOUT.bondingCurve.protocolFees, at("bondingCurve", "protocol_fees"));
  assert.equal(PUMP_LAYOUT.bondingCurve.depth, at("bondingCurve", "depth"));
  assert.equal(PUMP_LAYOUT.bondingCurve.seed, at("bondingCurve", "initial_virtual_quote_reserves"));
  assert.equal(PUMP_LAYOUT.bondingCurve.createdAtSlot, at("bondingCurve", "created_at_slot"));
  assert.equal(PUMP_LAYOUT.bondingCurve.taxExemptCreator, at("bondingCurve", "tax_exempt_creator"));
  assert.equal(PUMP_LAYOUT.pool.baseMint, at("pool", "base_mint"));
  assert.equal(PUMP_LAYOUT.pool.quoteMint, at("pool", "quote_mint"));
  assert.equal(PUMP_LAYOUT.pool.poolBase, at("pool", "pool_base_token_account"));
  assert.equal(PUMP_LAYOUT.pool.poolQuote, at("pool", "pool_quote_token_account"));
  assert.equal(PUMP_LAYOUT.pool.coinCreator, at("pool", "coin_creator"));
  assert.equal(PUMP_LAYOUT.pool.virtualQuoteReserves, at("pool", "virtual_quote_reserves"));
  assert.equal(PUMP_LAYOUT.pool.creatorFeeBps, at("pool", "creator_fee_bps"));
  assert.equal(PUMP_LAYOUT.pool.protocolFees, at("pool", "protocol_fees"));
  assert.equal(PUMP_LAYOUT.pool.creatorFees, at("pool", "creator_fees"));
  assert.equal(PUMP_LAYOUT.ammGlobalConfig.disableFlags, at("ammGlobalConfig", "disable_flags"));
});

test("U2: sizes 1104, 206, 287 and the newest offsets, for the vendored IDL only", () => {
  // Pins for the IDL at the commit in SOURCE.json. Not a runtime requirement:
  // a cluster on another build has other sizes, and runtime code must cope.
  assert.equal(PUMP_LAYOUT.global.size, 1104);
  assert.equal(PUMP_LAYOUT.bondingCurve.size, 206);
  assert.equal(PUMP_LAYOUT.pool.size, 287);
  assert.equal(PUMP_LAYOUT.bondingCurve.creatorFee, 125);
  assert.equal(PUMP_LAYOUT.bondingCurve.protocolFees, 133);
  assert.equal(PUMP_LAYOUT.bondingCurve.createdAtSlot, 166);
  assert.equal(PUMP_LAYOUT.bondingCurve.taxExemptCreator, 174);
  assert.equal(PUMP_LAYOUT.pool.protocolFees, 271);
  assert.equal(PUMP_LAYOUT.pool.creatorFees, 279);
  // the same pins straight from the IDL bytes, so a stale generated file cannot hide a change
  assert.equal(layoutOf(IDLS.pump, "Global").size, 1104);
  assert.equal(layoutOf(IDLS.pump, "BondingCurve").size, 206);
  assert.equal(layoutOf(IDLS.pump_amm, "Pool").size, 287);
  const curve = layoutOf(IDLS.pump, "BondingCurve").fields;
  const pool = layoutOf(IDLS.pump_amm, "Pool").fields;
  assert.deepEqual(
    [curve.get("creator_fee"), curve.get("protocol_fees"), curve.get("created_at_slot"), curve.get("tax_exempt_creator")],
    [{ offset: 125, size: 8 }, { offset: 133, size: 8 }, { offset: 166, size: 8 }, { offset: 174, size: 32 }],
  );
  assert.deepEqual([pool.get("protocol_fees"), pool.get("creator_fees")], [{ offset: 271, size: 8 }, { offset: 279, size: 8 }]);
  // block 0 fields are the last ones of their accounts
  assert.equal(PUMP_LAYOUT.global.block0TaxBps + 8, PUMP_LAYOUT.global.size);
  assert.equal(PUMP_LAYOUT.bondingCurve.taxExemptCreator + 32, PUMP_LAYOUT.bondingCurve.size);
  assert.equal(PUMP_LAYOUT.pool.creatorFees + 8, PUMP_LAYOUT.pool.size);
});

test("U2: the reader functions in pump.rs read at the vendored IDL's offsets", (t) => {
  const src = rustSource();
  if (!src) return t.skip("program source not present");
  const readers = rustFns(src).flatMap((f) => {
    if (!/try_borrow_data\(\)/.test(f.body)) return [];
    const amm = /\bPUMP_AMM_PROGRAM_ID\b/.test(f.body);
    const pump = /\bPUMP_PROGRAM_ID\b/.test(f.body);
    if (!amm && !pump) return []; // not a pump.fun account (token accounts)
    const global = /global/i.test(f.name);
    const spec = amm ? (global ? STRUCTS.ammGlobalConfig : STRUCTS.pool) : global ? STRUCTS.global : STRUCTS.bondingCurve;
    return [{ fn: f, spec, layout: layoutOf(IDLS[spec.idl], spec.type) }];
  });
  const names = readers.map((r) => r.fn.name);
  for (const want of ["read_curve", "read_pool", "pool_creator_fees"]) assert.ok(names.includes(want), `pump.rs still has ${want}`);

  let namedChecked = 0;
  for (const { fn, spec, layout } of readers) {
    const byOffset = new Map([...layout.fields].map(([name, f]) => [f.offset, { name, size: f.size }]));
    const where = `${fn.name} (${spec.type})`;
    // a field of the Rust struct filled from a fixed offset: same name, same place
    const named = [
      ...fn.body.matchAll(/\b(\w+):\s*(?:u64_at|u64_or_zero|pubkey_at)\(&d,\s*(\d+)\)/g),
      ...fn.body.matchAll(/\b(\w+):\s*key\((\d+)\)/g),
      ...fn.body.matchAll(/\b(\w+):\s*d\[(\d+)\]/g),
      ...fn.body.matchAll(/\b(\w+):\s*d\s*\.get\((\d+)(?:\.\.\d+)?\)/g),
      ...fn.body.matchAll(/\blet (\w+) = d\s*\.get\((\d+)(?:\.\.\d+)?\)/g),
    ];
    for (const m of named) {
      const field = layout.fields.get(m[1]!);
      if (!field) continue; // a local name that is not an IDL field: covered by the boundary check below
      assert.equal(Number(m[2]), field.offset, `${where}: ${m[1]} is read at its IDL offset`);
      namedChecked++;
    }
    // every fixed offset in the function is where a field starts, and every range is one whole field
    const used = [...fn.body.matchAll(/(?:&d,\s*|\bd\[|\.get\(|\bkey\()(\d+)(?:\.\.(\d+))?/g)];
    assert.ok(used.length > 0, `${where}: offsets were read`);
    for (const m of used) {
      const offset = Number(m[1]);
      const field = byOffset.get(offset);
      assert.ok(field, `${where}: offset ${offset} is where a field starts`);
      if (m[2] !== undefined) assert.equal(Number(m[2]) - offset, field.size, `${where}: range ${offset}..${m[2]} is the whole of ${field.name}`);
    }
    // minimum lengths cut between two fields, never through one
    for (const m of fn.body.matchAll(/d\.len\(\)\s*>=\s*(\d+)/g)) {
      const n = Number(m[1]);
      assert.ok(n === layout.size || byOffset.has(n), `${where}: length check ${n} falls on a field boundary`);
    }
  }
  // read_curve fills 13 fields and read_pool 8 today; fewer means the patterns above stopped matching
  assert.ok(namedChecked >= 21, `named reader offsets compared: ${namedChecked}`);
  // the one offset the creator-fee crank depends on
  assert.match(rustFns(src).find((f) => f.name === "pool_creator_fees")!.body, new RegExp(`\\.get\\(${PUMP_LAYOUT.pool.creatorFees}\\.\\.${PUMP_LAYOUT.pool.size}\\)`));
});

// ---------------------------------------------------------------------------
// U3
// ---------------------------------------------------------------------------

test("U3: the vendored IDL files are the ones SOURCE.json names", async () => {
  const source = JSON.parse(fs.readFileSync(path.join(idlDir, "SOURCE.json"), "utf8")) as {
    repo: string;
    branch: string;
    commit: string;
    fetchedAt: string;
    note: string;
    sha256: Record<string, string>;
  };
  assert.deepEqual(Object.keys(source.sha256).sort(), [...FILES].sort());
  for (const file of FILES) {
    const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(idlDir, file))).digest("hex");
    assert.equal(hash, source.sha256[file], `sha256 of idl/pump/${file}`);
  }
  assert.deepEqual(fs.readdirSync(idlDir).sort(), ["SOURCE.json", ...FILES].sort(), "nothing else lives in idl/pump");
  assert.equal(source.repo, "github.com/pump-fun/pump-public-docs");
  assert.equal(source.branch, "main");
  assert.match(source.commit, /^[0-9a-f]{40}$/);
  assert.match(source.fetchedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(source.note, /public docs repository is the only IDL source/);
  assert.match(source.note, /on-chain Anchor IDL accounts .* are stale on both clusters and are never used/);
  assert.deepEqual({ ...PUMP_IDL_SOURCE, sha256: { ...PUMP_IDL_SOURCE.sha256 } }, { repo: source.repo, branch: source.branch, commit: source.commit, fetchedAt: source.fetchedAt, sha256: source.sha256 });
  for (const name of Object.keys(IDLS) as IdlName[]) assert.equal(IDLS[name].metadata.name, name);

  // the generated file is what the generator writes from these files today
  const generator = pathToFileURL(path.join(root, "scripts/gen-idl.mjs")).href;
  const gen = (await import(generator)) as { buildPumpLayout(input: unknown): string; readVendoredPump(): unknown };
  assert.equal(fs.readFileSync(path.join(root, "src/generated/pump-layout.ts"), "utf8"), gen.buildPumpLayout(gen.readVendoredPump()), "run `node scripts/gen-idl.mjs --pump-only`");
});

test("U3: the generator reads a docs archive as bytes and gives no size to a variable-length struct", async () => {
  const generator = pathToFileURL(path.join(root, "scripts/gen-idl.mjs")).href;
  const gen = (await import(generator)) as {
    readTarGz(buffer: Buffer): { commit: string | null; files: Map<string, Buffer> };
    idlFilesFromArchive(buffer: Buffer): { commit: string | null; files: Record<string, Buffer> };
    structLayout(idl: unknown, name: string): { size: number | null; fields: { name: string; offset: number | null; size: number | null }[] };
  };
  const zlib = await import("node:zlib");
  // a hand-built archive: GitHub's global header with the commit, then three files
  const block = (name: string, type: string, body: Buffer) => {
    const header = Buffer.alloc(512);
    header.write(name, 0, "utf8");
    header.write("0000644\0", 100);
    header.write(body.length.toString(8).padStart(11, "0") + "\0", 124);
    header.write(type, 156);
    header.write("ustar\0", 257);
    return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
  };
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const pax = Buffer.from(`52 comment=${commit}\n`);
  assert.equal(pax.length, 52);
  const bodies: Record<string, Buffer> = Object.fromEntries(FILES.map((f) => [f, fs.readFileSync(path.join(idlDir, f))]));
  const tar = Buffer.concat([
    block("pax_global_header", "g", pax),
    ...FILES.map((f) => block(`pump-public-docs-main/idl/${f}`, "0", bodies[f]!)),
    block("pump-public-docs-main/docs/nested/idl/pump.json", "0", Buffer.from("{}")),
    Buffer.alloc(1024),
  ]);
  const read = gen.idlFilesFromArchive(zlib.gzipSync(tar));
  assert.equal(read.commit, commit);
  for (const f of FILES) assert.ok(read.files[f]!.equals(bodies[f]!), `${f} comes out byte for byte`);
  assert.throws(() => gen.idlFilesFromArchive(zlib.gzipSync(Buffer.concat([block("x/idl/pump.json", "0", Buffer.from("{}")), Buffer.alloc(1024)]))), /expected exactly one idl\/pump_amm\.json/);

  // a struct with a variable-size field has no fixed size after it
  const feeConfig = gen.structLayout(IDLS.pump_fees, "FeeConfig");
  assert.equal(feeConfig.size, null);
  assert.deepEqual(feeConfig.fields.slice(0, 4).map((f) => [f.name, f.offset, f.size]), [["bump", 8, 1], ["admin", 9, 32], ["flat_fees", 41, 24], ["fee_tiers", 65, null]]);
});
