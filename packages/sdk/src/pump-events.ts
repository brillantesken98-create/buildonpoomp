// P0.10: pump.fun's and PumpSwap's trade events, decoded with Anchor's own
// Borsh event coder over the event and type definitions of the VENDORED
// official IDLs (idl/pump/*.json). @pump-fun/pump-sdk 4.3.1 predates
// `block0_fee` and never decodes it, and it guesses the boost event's field
// names, so its coder is no longer used for trades.
//
// PUMP_EVENT_IDL and PUMP_AMM_EVENT_IDL are copied out of the vendored files
// unchanged. test/trade.test.ts compares them with idl/pump/*.json and fails
// on any difference, so they cannot drift; they are kept here instead of
// importing the whole IDLs (half a megabyte of JSON) so the browser bundle
// stays small. Borsh is read field by field, so an event a future upgrade made
// LONGER still decodes and its extra tail is ignored; a shorter one throws and
// the caller falls back to the old decoder rather than dropping the trade.
import { Buffer } from "buffer";
import { BorshEventCoder } from "@coral-xyz/anchor";
import { PUMP_IDL_ADDRESSES } from "./generated/pump-layout.js";

/** Events of the pump (bonding curve) program this module decodes. */
export type PumpEventName = "TradeEvent" | "PostCompleteBuyEvent";
/** Events of PumpSwap this module decodes. */
export type PumpAmmEventName = "BuyEvent" | "SellEvent" | "BoostBuyAndBurnEvent";

/** A decoded event: its IDL name, and its fields under their own IDL (snake_case) names. */
export interface DecodedPumpEvent<N extends string> {
  name: N;
  data: Readonly<Record<string, unknown>>;
}

/** The TradeEvent and PostCompleteBuyEvent definitions of idl/pump/pump.json. */
export const PUMP_EVENT_IDL = {
  events: [
    {"name":"PostCompleteBuyEvent","discriminator":[111,176,109,139,49,108,213,251]},
    {"name":"TradeEvent","discriminator":[189,219,127,211,78,230,97,238]},
  ],
  types: [
    { name: "PostCompleteBuyEvent", type: { kind: "struct", fields: [
      {"name":"user","type":"pubkey"},
      {"name":"mint","type":"pubkey"},
      {"name":"bonding_curve","type":"pubkey"},
      {"name":"quote_mint","type":"pubkey"},
      {"name":"timestamp","type":"i64"},
      {"name":"base_out","type":"u64"},
      {"name":"quote_in","type":"u64"},
      {"name":"fee_basis_points","type":"u64"},
      {"name":"fee","type":"u64"},
      {"name":"creator_fee_basis_points","type":"u64"},
      {"name":"creator_fee","type":"u64"},
      {"name":"buyback_fee","type":"u64"},
      {"name":"pool_base_reserves_before","type":"u64"},
      {"name":"pool_quote_reserves_before","type":"u64"},
      {"name":"pool_base_reserves_after","type":"u64"},
      {"name":"pool_quote_reserves_after","type":"u64"},
      {"name":"block0_fee","type":"u64"},
    ] } },
    { name: "Shareholder", type: { kind: "struct", fields: [
      {"name":"address","type":"pubkey"},
      {"name":"share_bps","type":"u16"},
    ] } },
    { name: "TradeEvent", docs: ["ix_name: \"buy\" | \"sell\" | \"buy_exact_sol_in\""], type: { kind: "struct", fields: [
      {"name":"mint","type":"pubkey"},
      {"name":"sol_amount","type":"u64"},
      {"name":"token_amount","type":"u64"},
      {"name":"is_buy","type":"bool"},
      {"name":"user","type":"pubkey"},
      {"name":"timestamp","type":"i64"},
      {"name":"virtual_sol_reserves","type":"u64"},
      {"name":"virtual_token_reserves","type":"u64"},
      {"name":"real_sol_reserves","type":"u64"},
      {"name":"real_token_reserves","type":"u64"},
      {"name":"fee_recipient","type":"pubkey"},
      {"name":"fee_basis_points","type":"u64"},
      {"name":"fee","type":"u64"},
      {"name":"creator","type":"pubkey"},
      {"name":"creator_fee_basis_points","type":"u64"},
      {"name":"creator_fee","type":"u64"},
      {"name":"track_volume","type":"bool"},
      {"name":"total_unclaimed_tokens","type":"u64"},
      {"name":"total_claimed_tokens","type":"u64"},
      {"name":"current_sol_volume","type":"u64"},
      {"name":"last_update_timestamp","type":"i64"},
      {"name":"ix_name","type":"string"},
      {"name":"mayhem_mode","type":"bool"},
      {"name":"cashback_fee_basis_points","type":"u64"},
      {"name":"cashback","type":"u64"},
      {"name":"buyback_fee_basis_points","type":"u64"},
      {"name":"buyback_fee","type":"u64"},
      {"name":"shareholders","type":{"vec":{"defined":{"name":"Shareholder"}}}},
      {"name":"quote_mint","type":"pubkey"},
      {"name":"quote_amount","type":"u64"},
      {"name":"virtual_quote_reserves","type":"u64"},
      {"name":"real_quote_reserves","type":"u64"},
      {"name":"holder_rewards_bps","type":"u64"},
      {"name":"holder_rewards","type":"u64"},
      {"name":"creator_fee_unclaimed","type":"u64"},
      {"name":"quote_transfer_fee","type":"u64"},
      {"name":"block0_fee","type":"u64"},
    ] } },
  ],
} as const;

/** The BuyEvent, SellEvent and BoostBuyAndBurnEvent definitions of idl/pump/pump_amm.json. */
export const PUMP_AMM_EVENT_IDL = {
  events: [
    {"name":"BoostBuyAndBurnEvent","discriminator":[63,69,28,22,48,92,194,185]},
    {"name":"BuyEvent","discriminator":[103,244,82,31,44,245,119,119]},
    {"name":"SellEvent","discriminator":[62,47,55,10,165,3,220,42]},
  ],
  types: [
    { name: "BoostBuyAndBurnEvent", type: { kind: "struct", fields: [
      {"name":"timestamp","type":"i64"},
      {"name":"mint","type":"pubkey"},
      {"name":"bonding_curve","type":"pubkey"},
      {"name":"pool","type":"pubkey"},
      {"name":"authority","type":"pubkey"},
      {"name":"quote_amount_in_requested","type":"u64"},
      {"name":"quote_amount_in_used","type":"u64"},
      {"name":"base_amount_burned","type":"u64"},
      {"name":"virtual_quote_reserves","type":"i128"},
      {"name":"real_quote_reserves_after","type":"u64"},
      {"name":"base_reserves_after","type":"u64"},
      {"name":"boost_vault_remaining","type":"u64"},
    ] } },
    { name: "BuyEvent", docs: ["ix_name: \"buy\" | \"buy_exact_quote_in\""], type: { kind: "struct", fields: [
      {"name":"timestamp","type":"i64"},
      {"name":"base_amount_out","type":"u64"},
      {"name":"max_quote_amount_in","type":"u64"},
      {"name":"user_base_token_reserves","type":"u64"},
      {"name":"user_quote_token_reserves","type":"u64"},
      {"name":"pool_base_token_reserves","type":"u64"},
      {"name":"pool_quote_token_reserves","type":"u64"},
      {"name":"quote_amount_in","type":"u64"},
      {"name":"lp_fee_basis_points","type":"u64"},
      {"name":"lp_fee","type":"u64"},
      {"name":"protocol_fee_basis_points","type":"u64"},
      {"name":"protocol_fee","type":"u64"},
      {"name":"quote_amount_in_with_lp_fee","type":"u64"},
      {"name":"user_quote_amount_in","type":"u64"},
      {"name":"pool","type":"pubkey"},
      {"name":"user","type":"pubkey"},
      {"name":"user_base_token_account","type":"pubkey"},
      {"name":"user_quote_token_account","type":"pubkey"},
      {"name":"protocol_fee_recipient","type":"pubkey"},
      {"name":"protocol_fee_recipient_token_account","type":"pubkey"},
      {"name":"coin_creator","type":"pubkey"},
      {"name":"coin_creator_fee_basis_points","type":"u64"},
      {"name":"coin_creator_fee","type":"u64"},
      {"name":"track_volume","type":"bool"},
      {"name":"total_unclaimed_tokens","type":"u64"},
      {"name":"total_claimed_tokens","type":"u64"},
      {"name":"current_sol_volume","type":"u64"},
      {"name":"last_update_timestamp","type":"i64"},
      {"name":"min_base_amount_out","type":"u64"},
      {"name":"ix_name","type":"string"},
      {"name":"cashback_fee_basis_points","type":"u64"},
      {"name":"cashback","type":"u64"},
      {"name":"buyback_fee_basis_points","type":"u64"},
      {"name":"buyback_fee","type":"u64"},
      {"name":"virtual_quote_reserves","type":"i128"},
      {"name":"can_boost","type":"bool"},
      {"name":"base_supply","type":"u64"},
      {"name":"holder_rewards_bps","type":"u64"},
      {"name":"holder_rewards","type":"u64"},
      {"name":"creator_fee_unclaimed","type":"u64"},
    ] } },
    { name: "SellEvent", type: { kind: "struct", fields: [
      {"name":"timestamp","type":"i64"},
      {"name":"base_amount_in","type":"u64"},
      {"name":"min_quote_amount_out","type":"u64"},
      {"name":"user_base_token_reserves","type":"u64"},
      {"name":"user_quote_token_reserves","type":"u64"},
      {"name":"pool_base_token_reserves","type":"u64"},
      {"name":"pool_quote_token_reserves","type":"u64"},
      {"name":"quote_amount_out","type":"u64"},
      {"name":"lp_fee_basis_points","type":"u64"},
      {"name":"lp_fee","type":"u64"},
      {"name":"protocol_fee_basis_points","type":"u64"},
      {"name":"protocol_fee","type":"u64"},
      {"name":"quote_amount_out_without_lp_fee","type":"u64"},
      {"name":"user_quote_amount_out","type":"u64"},
      {"name":"pool","type":"pubkey"},
      {"name":"user","type":"pubkey"},
      {"name":"user_base_token_account","type":"pubkey"},
      {"name":"user_quote_token_account","type":"pubkey"},
      {"name":"protocol_fee_recipient","type":"pubkey"},
      {"name":"protocol_fee_recipient_token_account","type":"pubkey"},
      {"name":"coin_creator","type":"pubkey"},
      {"name":"coin_creator_fee_basis_points","type":"u64"},
      {"name":"coin_creator_fee","type":"u64"},
      {"name":"cashback_fee_basis_points","type":"u64"},
      {"name":"cashback","type":"u64"},
      {"name":"buyback_fee_basis_points","type":"u64"},
      {"name":"buyback_fee","type":"u64"},
      {"name":"virtual_quote_reserves","type":"i128"},
      {"name":"can_boost","type":"bool"},
      {"name":"base_supply","type":"u64"},
      {"name":"holder_rewards_bps","type":"u64"},
      {"name":"holder_rewards","type":"u64"},
      {"name":"creator_fee_unclaimed","type":"u64"},
    ] } },
  ],
} as const;

// Anchor wants a whole IDL; only events and types are read by its event coder.
const asIdl = (address: string, name: string, part: { events: unknown; types: unknown }) => ({
  address,
  metadata: { name, version: "0.0.0", spec: "0.1.0" },
  instructions: [],
  accounts: [],
  events: part.events,
  types: part.types,
});

let pumpCoder: BorshEventCoder | null = null;
let ammCoder: BorshEventCoder | null = null;
const coderFor = (which: "pump" | "pumpAmm"): BorshEventCoder => {
  if (which === "pump") return (pumpCoder ??= new BorshEventCoder(asIdl(PUMP_IDL_ADDRESSES.pump, "pump", PUMP_EVENT_IDL) as never));
  return (ammCoder ??= new BorshEventCoder(asIdl(PUMP_IDL_ADDRESSES.pumpAmm, "pump_amm", PUMP_AMM_EVENT_IDL) as never));
};

/** Decodes 8 discriminator bytes plus a Borsh body; null when the discriminator is not one of the events above. Throws on a body too short for the layout. */
function decode<N extends string>(which: "pump" | "pumpAmm", data: Uint8Array): DecodedPumpEvent<N> | null {
  const event = coderFor(which).decode(Buffer.from(data).toString("base64"));
  return event ? ({ name: event.name, data: event.data as Record<string, unknown> } as DecodedPumpEvent<N>) : null;
}

/** One event of the pump program (discriminator included), or null when it is another event. */
export const decodePumpEvent = (data: Uint8Array): DecodedPumpEvent<PumpEventName> | null => decode<PumpEventName>("pump", data);
/** One event of PumpSwap (discriminator included), or null when it is another event. */
export const decodePumpAmmEvent = (data: Uint8Array): DecodedPumpEvent<PumpAmmEventName> | null => decode<PumpAmmEventName>("pumpAmm", data);
