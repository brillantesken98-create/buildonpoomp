// The split step's three named rule sets, each kept as the query string of a launch link (lib/launch-link.ts), so a
// preset is read by the same reader, with the same checks, as a link someone pasted. A preset sets the split and
// nothing else: every extra is off in each, and none names a wallet. Values: PLAN 13.6 (the owner may change them).
// No React and no chain library here.
import { PRESETS } from "./copy/form";
import { DEFAULT_SPLIT, type FormValues } from "./launch";
import { fromLaunchQuery, splitQuery, type Query } from "./launch-link";
import type { Split } from "@/components/FeeSplitter";

export type PresetId = "usual" | "burn" | "holders";
export const PRESET_IDS: readonly PresetId[] = ["usual", "burn", "holders"];

/** Buy and burn / holder rewards / creator, in the form's own order. "the usual" is the form's default split. */
const SPLITS: Record<PresetId, Split> = {
  usual: DEFAULT_SPLIT,
  burn: { buybackBurnBps: 8000, holderRewardsBps: 1000, creatorPayoutBps: 1000 },
  holders: { buybackBurnBps: 4000, holderRewardsBps: 4500, creatorPayoutBps: 1500 },
};

/** Each preset as a launch link's query string: the link version and the three shares. */
export const PRESET_QUERY: Record<PresetId, string> = { usual: splitQuery(SPLITS.usual), burn: splitQuery(SPLITS.burn), holders: splitQuery(SPLITS.holders) };
export const PRESET_LABEL: Record<PresetId, string> = { usual: PRESETS.usual, burn: PRESETS.burn, holders: PRESETS.holders };

const asQuery = (text: string): Query => Object.fromEntries(new URLSearchParams(text));
/** What a preset sets, read by the launch link reader. Only the split: a press never switches an extra on or off. */
export const presetValues = (id: PresetId): Partial<FormValues> => fromLaunchQuery(asQuery(PRESET_QUERY[id])).values;

const same = (a: Split, b: Split) => a.buybackBurnBps === b.buybackBurnBps && a.holderRewardsBps === b.holderRewardsBps && a.creatorPayoutBps === b.creatorPayoutBps;
/** The preset a split is, or null when it was set by hand. */
export function presetOf(split: Split): PresetId | null {
  return PRESET_IDS.find((id) => { const s = presetValues(id).split; return s !== undefined && same(s, split); }) ?? null;
}
