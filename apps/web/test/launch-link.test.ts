import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SPLIT, EMPTY_VALUES, FIELD_ORDER, initialValues, toInput, validateValues, type FormValues } from "../lib/launch";
import { LINK_KEYS, LINK_MAX_CHARS, LINK_TEXT_CAP, LINK_VERSION, fromLaunchQuery, launchLink, rulesLinkFromCoin, splitQuery, toLaunchQuery, type Query } from "../lib/launch-link";
import { ALL, LINKS } from "../lib/copy/links";
import { EXAMPLE_COIN, type Coin } from "../lib/platform-shared";
import type { CoinExtras } from "../lib/coin-extras";
import { FORM_LIMITS } from "../lib/launch-extras";

const WALLET = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const W2 = "8ZzpBJ4DbVHLgcRt3fCJCmDhCQ5bJtvxKXBhfTiG2mzi";
const MINT = "So11111111111111111111111111111111111111112";
const q = (text: string): Query => {
  const out: Query = {};
  const params = new URLSearchParams(text);
  for (const key of new Set(params.keys())) out[key] = params.getAll(key);
  return out;
};
/** A link read the way the form reads it: into a whole set of form values. */
const open = (text: string, wallet: string | null = null) => initialValues(q(text), wallet);
const values = (patch: Partial<FormValues> = {}): FormValues => ({ ...EMPTY_VALUES, name: "brick", symbol: "BRICK", payoutWallet: WALLET, ...patch });
const GRAD = { buybackBurnBps: 2000, holderRewardsBps: 5000, creatorPayoutBps: 3000 };
/** Every option the form has, switched on with figures that pass. */
const everything = values({
  split: { buybackBurnBps: 5000, holderRewardsBps: 3000, creatorPayoutBps: 2000 }, locked: true, pair: "usdc",
  devBuyOn: true, devSol: "0.75", cliffDays: "14", vestDays: "90",
  gradOn: true, gradSplit: GRAD,
  loyaltyOn: true, loyaltyBoostPct: "40", loyaltyLookbackDays: "14", minEligibleCoins: "25000",
  teamOn: true, team: [{ wallet: WALLET, pct: "60" }, { wallet: W2, pct: "40" }],
  burnOn: true, reservePct: "10", reserveDeadlineDays: "120", burnMilestones: [{ cap: "100", releasePct: "50" }, { cap: "400", releasePct: "50" }],
  devMsOn: true, devMilestones: [{ cap: "700", releasePct: "25" }, { cap: "900", releasePct: "10" }],
  confirmHours: "12",
});
/** The rules a launch sends, with every wallet taken out: what a link is allowed to carry. */
const rulesOf = (v: FormValues) => {
  const input = toInput(v);
  return { ...input, name: "", symbol: "", payoutWallet: "", extras: { ...input.extras, team: input.extras.team?.map((t) => t.bps) ?? null } };
};

test("round trip: an untouched form writes only the version and the split, and reads back as the same form", () => {
  const text = toLaunchQuery(EMPTY_VALUES);
  assert.equal(text, `v=${LINK_VERSION}&burn=6000&holders=2500&creator=1500`);
  assert.deepEqual(open(text), EMPTY_VALUES);
  assert.deepEqual(fromLaunchQuery(q(text)), { values: { split: DEFAULT_SPLIT }, touched: ["split"], problem: null });
  // no query at all is today's empty form, and says nothing was set
  assert.deepEqual(open(""), EMPTY_VALUES);
  assert.deepEqual(fromLaunchQuery({}), { values: {}, touched: [], problem: null });
});

test("round trip: every extra on comes back as the same launch, with every wallet blank", () => {
  assert.deepEqual(validateValues(everything), {}, "the sample itself passes the form");
  const text = toLaunchQuery(everything);
  assert.equal(text, "v=1&burn=5000&holders=3000&creator=2000&lock=1&pair=usdc&dev=0.75&cliff=14&vest=90&g=2000.5000.3000&loy=40.14&min=25000&team=60.40&res=10.120&bm=100%3A50%2C400%3A50&dm=700%3A25%2C900%3A10&conf=12");
  const back = open(text);
  assert.deepEqual(rulesOf(back), rulesOf(everything));
  assert.equal(toLaunchQuery(back), text, "writing what was read gives the same link");
  assert.deepEqual(back.team, [{ wallet: "", pct: "60" }, { wallet: "", pct: "40" }]);
  assert.equal(back.payoutWallet, "");
  assert.deepEqual([back.name, back.symbol, back.description, back.image], ["", "", "", null], "no text and no picture unless asked for");
  // the team arrives switched on with blank wallets, so the form refuses it until each is typed by hand
  assert.match(validateValues({ ...back, name: "brick", symbol: "BRICK", payoutWallet: WALLET }).team ?? "", /^Wallet 1: paste a Solana address\.$/);
  const read = fromLaunchQuery(q(text));
  assert.deepEqual(read.touched, ["split", "devSol", "cliffDays", "vestDays", "pair", "gradSplit", "loyaltyBoost", "loyaltyLookback", "minEligible", "team", "reservePct", "reserveDeadline", "burnMilestones", "devMilestones", "confirmHours"]);
  for (const key of read.touched) assert.ok(FIELD_ORDER.includes(key), key);
  assert.equal(read.values.locked, true);
});

test("the name and ticker travel only when asked for, and a whole address is the form's own", () => {
  assert.equal(toLaunchQuery(values()), "v=1&burn=6000&holders=2500&creator=1500");
  const text = toLaunchQuery(values({ name: " brick & mortar ", symbol: "BR ICK" }), { withText: true });
  assert.equal(text, "v=1&name=brick+%26+mortar&symbol=BR+ICK&burn=6000&holders=2500&creator=1500");
  assert.deepEqual([open(text).name, open(text).symbol], ["brick & mortar", "BR ICK"]);
  assert.equal(launchLink("https://example.test/", values()), "https://example.test/launch?v=1&burn=6000&holders=2500&creator=1500");
  assert.equal(splitQuery(GRAD), "v=1&burn=2000&holders=5000&creator=3000");
  // a name long enough to break the reader's cap is left out, and the rules still travel
  const long = toLaunchQuery({ ...everything, name: "é".repeat(LINK_TEXT_CAP), symbol: "B" }, { withText: true });
  assert.ok(long.length < LINK_MAX_CHARS);
  assert.equal(long, toLaunchQuery(everything));
});

test("a link can never set a wallet, whatever it carries", () => {
  const crafted = [
    `payoutWallet=${W2}`, `wallet=${W2}`, `payout=${W2}`, `creatorPayoutWallet=${W2}`, `team=${W2}:60`, `team=${W2}:60.${WALLET}:40`, `team=${W2}`, `team[0][wallet]=${W2}`,
    `team=60.40&team0=${W2}`, `mint=${MINT}`, `image=https://example.test/x.png`, `description=hi`, `key=${W2}`, `claim=${W2}`,
  ];
  for (const text of crafted) {
    const back = open(text);
    assert.equal(back.payoutWallet, "", text);
    assert.ok(back.team.every((t) => t.wallet === ""), text);
    assert.equal(back.description, "", text);
    assert.equal(back.image, null, text);
    assert.doesNotMatch(JSON.stringify(back), new RegExp(`${W2}|${MINT}`), text);
    assert.doesNotMatch(JSON.stringify(fromLaunchQuery(q(text))), new RegExp(`${W2}|${MINT}|example\\.test`), text);
  }
  // a team that names an address is not a team at all
  assert.deepEqual([open(`team=${W2}:60`).teamOn, open(`team=${W2}:60`).team], [false, EMPTY_VALUES.team]);
  // the connected wallet is the only source of a payout wallet, and the writer never puts one out
  assert.equal(open(`payoutWallet=${W2}`, WALLET).payoutWallet, WALLET);
  assert.doesNotMatch(toLaunchQuery(everything, { withText: true }), new RegExp(`${WALLET}|${W2}`));
  assert.doesNotMatch(launchLink("https://example.test", everything, { withText: true }), new RegExp(`${WALLET}|${W2}`));
});

test("unknown keys are dropped, `ref` included: they set nothing, mark nothing and are not kept", () => {
  const read = fromLaunchQuery(q(`ref=${W2}&utm_source=x&sniper=10&partner=x&burn=5000&holders=3000&creator=2000&zzz=1`));
  assert.deepEqual(read, { values: { split: { buybackBurnBps: 5000, holderRewardsBps: 3000, creatorPayoutBps: 2000 } }, touched: ["split"], problem: null });
  assert.ok(!("ref" in read) && !(LINK_KEYS as readonly string[]).includes("ref"));
  assert.doesNotMatch(JSON.stringify(read), new RegExp(W2));
  assert.doesNotMatch(toLaunchQuery(open(`ref=${W2}&burn=5000&holders=3000&creator=2000`)), /ref|utm/);
});

test("junk, negative and over-limit values fall back to that field's default, one key at a time, and nothing throws", () => {
  const same = (text: string) => assert.deepEqual(open(text), EMPTY_VALUES, text);
  for (const text of [
    "burn=-5000&holders=10000&creator=5000", "burn=abc&holders=2500&creator=1500", "burn=6000&holders=2500", "burn=6100&holders=2400&creator=1500", "burn=33&holders=33&creator=34",
    "burn=60000&holders=2500&creator=1500", "burn=6e3&holders=2500&creator=1500", "lock=yes", "lock=0", "lock=true", "pair=doge", "pair=sol", "pair=USDC",
    "dev=-1", "dev=0", "dev=1e9", "dev=abc", "dev=1,5", "dev=0.0000000001", "cliff=-3&vest=90", "cliff=100&vest=90", "cliff=10&vest=0", "cliff=10&vest=99999", "cliff=10", "vest=90",
    "g=2000.5000", "g=2000.5000.3000.0", "g=-2000.7000.5000", "g=2100.4900.3000", "g=a.b.c",
    "loy=101.7", "loy=50.0", "loy=50.31", "loy=50", "loy=50.7.1", "loy=-5.7", "min=9999", "min=1000001", "min=-1", "min=1e5",
    "team=60.30", "team=60:40", "team=1.1.1.1.1.1.1.1.92", "team=-60.160", "team=", "team=..",
    "res=0.90", "res=101.90", "res=10.7", "res=10.730", "res=10", "bm=100:50,400:50", "res=x.90&bm=100:100",
    "dm=700:26", "dm=700:0", "dm=0:25", "dm=700", "dm=700:25:1", "dm=a:b", `dm=${Array.from({ length: 9 }, (_, i) => `${i + 1}00:1`).join(",")}`,
    "conf=0", "conf=169", "conf=-6", "conf=6.5",
    "name=&symbol=", "%00=%00", "__proto__=x&constructor=y&toString=z",
  ]) same(text);
  // one bad key does not take the good ones down with it
  const mixed = open("burn=5000&holders=3000&creator=2000&lock=1&loy=999.7&res=10.120&bm=junk&dev=0.5&cliff=999999&vest=90");
  assert.deepEqual([mixed.split.buybackBurnBps, mixed.locked, mixed.loyaltyOn, mixed.burnOn, mixed.burnMilestones, mixed.devBuyOn, mixed.devSol, mixed.cliffDays, mixed.vestDays], [5000, true, false, true, [], true, "0.5", "30", "180"]);
  // values given twice: the first one is read
  assert.equal(open("lock=1&lock=0").locked, true);
  // nothing here is a string a visitor typed, so none of it throws on odd shapes either
  assert.doesNotThrow(() => fromLaunchQuery({ burn: undefined, team: [], g: ["", ""], name: [] } as Query));
});

test("a query string over the cap is not read at all, and neither is another link version", () => {
  const long = `name=${"a".repeat(5000)}&burn=5000&holders=3000&creator=2000&lock=1`;
  assert.deepEqual(fromLaunchQuery(q(long)), { values: {}, touched: [], problem: "long" });
  assert.deepEqual(open(long), EMPTY_VALUES);
  // many small keys add up the same way, and so does one key given many times
  assert.equal(fromLaunchQuery(q(Array.from({ length: 300 }, (_, i) => `k${i}=1`).join("&"))).problem, "long");
  assert.equal(fromLaunchQuery(q(Array.from({ length: 300 }, () => "lock=1").join("&"))).problem, "long");
  assert.equal(fromLaunchQuery(q(`burn=5000&holders=3000&creator=2000&x=${"a".repeat(LINK_MAX_CHARS - 60)}`)).problem, null, "just under the cap is read");
  assert.deepEqual(fromLaunchQuery(q("v=2&burn=5000&holders=3000&creator=2000&lock=1")), { values: {}, touched: [], problem: "version" });
  assert.equal(fromLaunchQuery(q("v=abc&lock=1")).problem, "version");
  assert.equal(open("v=1&lock=1").locked, true);
  assert.equal(open("lock=1").locked, true, "a link from before versions is still read");
});

test("the name and ticker are capped where the form can still say they are too long", () => {
  const back = open(`name=${"n".repeat(300)}&symbol=${"s".repeat(300)}`);
  assert.deepEqual([back.name.length, back.symbol.length], [LINK_TEXT_CAP, LINK_TEXT_CAP]);
  assert.match(validateValues({ ...back, payoutWallet: WALLET }).name ?? "", /names stop at 32 bytes/);
  // markup in a name is only ever text: the form's own character rule and React's escaping deal with it
  assert.equal(open("name=%3Cscript%3Ealert(1)%3C%2Fscript%3E").name, "<script>alert(1)</script>");
});

test("the split reads as basis points or as whole percents, only in the form's 5% steps", () => {
  const split = { buybackBurnBps: 5000, holderRewardsBps: 3000, creatorPayoutBps: 2000 };
  assert.deepEqual(open("burn=5000&holders=3000&creator=2000").split, split);
  assert.deepEqual(open("burn=50&holders=30&creator=20").split, split);
  assert.deepEqual(open("burn=100&holders=0&creator=0").split, { buybackBurnBps: 10000, holderRewardsBps: 0, creatorPayoutBps: 0 });
  assert.deepEqual(open("burn=10000&holders=0&creator=0").split, { buybackBurnBps: 10000, holderRewardsBps: 0, creatorPayoutBps: 0 });
  assert.deepEqual(open("burn=50&holders=30&creator=20").gradSplit, split, "the second split starts as a copy of the first");
  assert.deepEqual(open("burn=5050&holders=2950&creator=2000").split, DEFAULT_SPLIT, "not a 5% step");
  assert.deepEqual(open("burn=50&holders=30&creator=25").split, DEFAULT_SPLIT, "does not add up");
  // the second split and the team read the same two ways
  assert.deepEqual(open("g=20.50.30").gradSplit, GRAD);
  assert.deepEqual(open("g=2000.5000.3000").gradSplit, GRAD);
  assert.deepEqual(open("team=3333.3333.3334").team.map((t) => t.pct), ["33.33", "33.33", "33.34"]);
  assert.deepEqual(open("team=100").team, [{ wallet: "", pct: "100" }]);
  const thirds = values({ teamOn: true, team: [{ wallet: WALLET, pct: "33.33" }, { wallet: W2, pct: "33.33" }, { wallet: MINT, pct: "33.34" }] });
  assert.match(toLaunchQuery(thirds), /&team=3333\.3333\.3334$/);
});

test("only what the launch would send is written: an option that is off, blocked or half typed stays out of the link", () => {
  const base = "v=1&burn=6000&holders=2500&creator=1500";
  // typed into an option that was then left off
  assert.equal(toLaunchQuery(values({ loyaltyBoostPct: "99", reservePct: "50", team: [{ wallet: W2, pct: "40" }], devMilestones: [{ cap: "1", releasePct: "9" }], confirmHours: "99", cliffDays: "1", vestDays: "2", devSol: "5" })), base);
  // blocked by the rest of the form: no holder share, no creator share, no buyback share, no dev buy
  assert.equal(toLaunchQuery(values({ split: { buybackBurnBps: 10000, holderRewardsBps: 0, creatorPayoutBps: 0 }, loyaltyOn: true, teamOn: true, team: [{ wallet: WALLET, pct: "100" }] })), "v=1&burn=10000&holders=0&creator=0");
  assert.equal(toLaunchQuery(values({ devMsOn: true, devMilestones: [{ cap: "700", releasePct: "25" }] })), base);
  // figures that would not pass the reader are left out, the rest still travels
  assert.equal(toLaunchQuery(values({ devBuyOn: true, devSol: "lots", cliffDays: "200", vestDays: "90", loyaltyOn: true, loyaltyBoostPct: "500" })), `${base}&min=10000`);
  assert.equal(toLaunchQuery(values({ teamOn: true, team: [{ wallet: WALLET, pct: "60" }, { wallet: W2, pct: "30" }] })), base, "shares that do not add up");
  assert.equal(toLaunchQuery(values({ burnOn: true, reservePct: "10", reserveDeadlineDays: "120", burnMilestones: [{ cap: "", releasePct: "" }] })), `${base}&res=10.120&conf=6`);
  // whatever is written is read back without a complaint from the reader
  for (const v of [everything, values(), values({ devBuyOn: true, devSol: "1", cliffDays: "0", vestDays: "1" })]) assert.equal(fromLaunchQuery(q(toLaunchQuery(v, { withText: true }))).problem, null);
});

const extras = (patch: Partial<CoinExtras> = {}): CoinExtras => ({ loyalty: null, minEligibleCoins: 0, team: [], milestones: [], lastReading: null, reserveDeadline: null, reserveBps: { bonding: 0, graduated: 0 }, reserveCumBps: 0, ...patch });
const member = (wallet: string, bps: number) => ({ wallet, bps, owed: 0, paid: 0, hasQuoteAccount: null });
const milestone = (threshold: number, reserveReleaseBps: number, devReleaseBps: number) => ({ threshold, reserveReleaseBps, devReleaseBps, status: "waiting" as const, confirmSecs: 12 * 3600, intervals: 144, good: null, bad: null });

test("a link made from a coin carries its rules and nothing that names it: no name, ticker, picture, mint or wallet", () => {
  const plain = rulesLinkFromCoin(EXAMPLE_COIN, null);
  assert.equal(plain, "/launch?v=1&burn=6000&holders=2500&creator=1500&lock=1&cliff=30&vest=180");
  const coin: Coin = {
    ...EXAMPLE_COIN, mint: MINT, name: "Very Secret Brick", symbol: "VSB", description: "do not copy me", imageUrl: "/m/secret.png", launcher: WALLET, createdAt: "2026-11-01T00:00:00Z",
    rules: {
      buybackBurnBps: 4000, holderRewardsBps: 3000, creatorPayoutBps: 2000, burnReserveBps: 1000, locked: false,
      phases: { bonding: { buybackBurnBps: 4000, holderRewardsBps: 3000, creatorPayoutBps: 2000, burnReserveBps: 1000 }, graduated: { buybackBurnBps: 1000, holderRewardsBps: 5000, creatorPayoutBps: 3000, burnReserveBps: 1000 }, graduatedInForce: false },
    },
    quote: { kind: 1, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, unit: "USDC" },
    devLock: { tokens: 5_000_000, cliffSeconds: 14 * 86400, vestSeconds: 90 * 86400, startedAt: "2026-11-01T00:00:00Z" },
  };
  const full = extras({
    loyalty: { boostBps: 4000, lookbackSecs: 14 * 86400 }, minEligibleCoins: 25_000, team: [member(WALLET, 6000), member(W2, 4000)],
    milestones: [milestone(100_000_000, 5000, 0), milestone(400_000_000, 5000, 0), milestone(700_000_000, 0, 2500)],
    reserveDeadline: "2027-03-01T00:00:00Z", reserveBps: { bonding: 1000, graduated: 1000 },
  });
  const link = rulesLinkFromCoin(coin, full);
  assert.equal(link, "/launch?v=1&burn=5000&holders=3000&creator=2000&pair=usdc&cliff=14&vest=90&g=2000.5000.3000&loy=40.14&min=25000&team=60.40&res=10.120&bm=100%3A50%2C400%3A50&dm=700%3A25&conf=12");
  for (const secret of [coin.mint, coin.name, coin.symbol, coin.description, "secret", coin.launcher, W2, coin.quote.mint, "name=", "symbol=", "dev="]) assert.ok(!decodeURIComponent(link).includes(secret), secret);
  assert.doesNotMatch(link, /[1-9A-HJ-NP-Za-km-z]{32,44}/, "nothing shaped like an address");
  // the form reads it back as the coin's rules: the same split with the share set aside inside buyback and burn
  const back = open(link.slice("/launch?".length));
  assert.deepEqual([back.split, back.gradOn, back.gradSplit], [{ buybackBurnBps: 5000, holderRewardsBps: 3000, creatorPayoutBps: 2000 }, true, GRAD]);
  assert.deepEqual([back.locked, back.pair, back.devBuyOn, back.cliffDays, back.vestDays], [false, "usdc", false, "14", "90"]);
  assert.deepEqual([back.loyaltyOn, back.teamOn, back.burnOn, back.devMsOn, back.confirmHours], [true, true, true, true, "12"]);
  assert.deepEqual(back.team, [{ wallet: "", pct: "60" }, { wallet: "", pct: "40" }]);
  assert.deepEqual(back.burnMilestones, [{ cap: "100", releasePct: "50" }, { cap: "400", releasePct: "50" }]);
  // a coin's record holds no dev buy amount, so its dev-lock milestones arrive switched on and waiting for a dev buy
  assert.deepEqual(toInput(back).extras.devMilestones, null);
  assert.deepEqual(back.devMilestones, [{ cap: "700", releasePct: "25" }]);
  // what the form cannot hold is left out, never bent to fit
  const odd = rulesLinkFromCoin({ ...coin, rules: { buybackBurnBps: 6100, holderRewardsBps: 2400, creatorPayoutBps: 1500, locked: true }, quote: { kind: 2, mint: MINT, decimals: 9, unit: "X" }, devLock: null }, extras({ team: [member(WALLET, 10000)], milestones: [milestone(1_500_000, 0, 2500)] }));
  assert.equal(odd, "/launch?v=1&lock=1");
});

test("a link made from a version 3 coin carries the lock clock, the stall rule, the hold and the early window, and only figures the form can hold", () => {
  const coin: Coin = {
    ...EXAMPLE_COIN,
    devLock: { tokens: 5_000_000, cliffSeconds: 7 * 86400, vestSeconds: 30 * 86400, startedAt: "2026-11-01T00:00:00Z", vestFrom: "graduation", graduatedAt: null },
    stall: { secs: FORM_LIMITS.stallDays * 86400, dueSince: null }, hold: { secs: 21 * 86400, state: 1, endsAt: null, heldUnits: 0 }, earlySlots: 50,
  };
  const link = rulesLinkFromCoin(coin, null);
  assert.equal(link, "/launch?v=1&burn=6000&holders=2500&creator=1500&lock=1&cliff=7&vest=30&vf=g&stall=1&trial=21&early=50");
  const back = open(link.slice("/launch?".length));
  assert.deepEqual([back.vestFrom, back.stallOn, back.trialOn, back.trialDays, back.earlyOn, back.earlySlots], ["graduation", true, true, "21", true, "50"]);
  // a stall period the site never sends, a hold that is not whole days and a window the form does not offer are left out
  const odd = rulesLinkFromCoin({ ...coin, devLock: null, stall: { secs: 45 * 86400, dueSince: null }, hold: { secs: 21 * 86400 + 5, state: 0, endsAt: null, heldUnits: 0 }, earlySlots: 7 }, null);
  assert.equal(odd, "/launch?v=1&burn=6000&holders=2500&creator=1500&lock=1");
  // a version 2 coin has none of the fields and its link is the one it always was
  assert.equal(rulesLinkFromCoin({ ...EXAMPLE_COIN, stall: null, hold: null, earlySlots: 0 }, null), rulesLinkFromCoin(EXAMPLE_COIN, null));
});

test("the copy for links: every line is in ALL, and the fixed sentences are the ones the plan gives", () => {
  assert.equal(ALL.length, Object.keys(LINKS).length);
  assert.equal(LINKS.notice, "A link filled in this form. Read every step before you sign. A link can never set a wallet.");
  assert.equal(LINKS.tooLong, "This link is too long to read. The form starts empty.");
  assert.equal(LINKS.reviewLabel, "Started from a link");
  assert.equal(LINKS.reviewValue, "Yes. Check every row below.");
  assert.equal(LINKS.copy, "copy launch link");
  assert.equal(LINKS.copyRules, "copy a link to these rules");
  assert.equal(LINKS.help, "A link that opens this form with the same rules. It carries no wallet, no picture and no key.");
  assert.equal(LINKS.fromCoin, "launch with these rules");
  assert.equal(LINKS.fromCoinNote, "Copies the rules only. Never the name, the ticker or the picture.");
  assert.equal(LINKS.teamBlank, "The link set the share. Type the wallet yourself.");
  assert.equal(LINKS.note, "same recipe, ur own cake");
  for (const line of ALL) {
    assert.doesNotMatch(line, /[‒-―]|\s-\s|--/, line);
    assert.doesNotMatch(line, /partner|referr|\bref\b|reward|points/i, line);
  }
});

// ---- version 3 keys: vf (the lock clock), stall, trial (days of the fee share hold), early (slots of the early window) ----
test("v3 keys: early, vf, trial and stall round trip, and each is read only inside its limits", () => {
  for (const key of ["vf", "stall", "trial", "early"]) assert.ok((LINK_KEYS as readonly string[]).includes(key), key);
  const on = values({ devBuyOn: true, devSol: "0.5", cliffDays: "14", vestDays: "90", vestFrom: "graduation", stallOn: true, trialOn: true, trialDays: "30", earlyOn: true, earlySlots: "50" });
  const query = toLaunchQuery(on);
  const params = new URLSearchParams(query);
  assert.deepEqual([params.get("vf"), params.get("stall"), params.get("trial"), params.get("early")], ["g", "1", "30", "50"]);
  const back = open(query, WALLET);
  assert.deepEqual([back.vestFrom, back.stallOn, back.trialOn, back.trialDays, back.earlyOn, back.earlySlots], ["graduation", true, true, "30", true, "50"]);
  assert.deepEqual(toInput({ ...back, name: "brick", symbol: "BRICK" }).extras, toInput(on).extras, "the same launch");
  assert.equal(toLaunchQuery(back), query);
  // the fields a link set are named, in the form's reading order where they have a field
  const read = fromLaunchQuery(q(query));
  for (const key of ["vestDays", "stall", "trialDays", "earlySlots"] as const) assert.ok(read.touched.includes(key), key);
  for (const key of read.touched) assert.ok(FIELD_ORDER.includes(key), key);
  // off, or ruled out by the rest of the form: not written
  assert.doesNotMatch(toLaunchQuery(values()), /vf|stall|trial|early/);
  const noHolders = { buybackBurnBps: 8500, holderRewardsBps: 0, creatorPayoutBps: 1500 };
  assert.doesNotMatch(toLaunchQuery(values({ split: noHolders, stallOn: true, earlyOn: true, vestFrom: "graduation" })), /vf|stall|early/);
  assert.doesNotMatch(toLaunchQuery(values({ trialOn: true, trialDays: "2" })), /trial/);
  assert.doesNotMatch(toLaunchQuery(values({ earlyOn: true, earlySlots: "7" })), /early/);
  // junk and out of range values leave the form as it was, one key at a time
  for (const text of ["vf=b", "vf=1", "vf=graduation", "stall=0", "stall=yes", "stall=30", "trial=2", "trial=91", "trial=-14", "trial=1e1", "trial=14.5", "early=0", "early=7", "early=151", "early=-10", "early=10.0", "early=all"]) {
    assert.deepEqual(open(text), EMPTY_VALUES, text);
  }
  assert.equal(open("early=150").earlySlots, "150");
  assert.equal(open("trial=3").trialDays, "3");
  assert.equal(open("trial=90").trialDays, "90");
  // the clock arrives without a dev buy amount, like the day counts: it is kept, and not sent until there is a dev buy
  const clock = open("vf=g&cliff=0&vest=30");
  assert.deepEqual([clock.vestFrom, clock.devBuyOn, toInput(clock).extras.vestFromGraduation], ["graduation", false, false]);
});

test("v3: a link never says which team rows are held, and never carries a claim key", () => {
  const held = values({ teamOn: true, team: [{ to: "link", wallet: "", pct: "30" }, { wallet: WALLET, pct: "70" }], claimDays: "365" });
  const query = toLaunchQuery(held, { withText: true });
  assert.equal(new URLSearchParams(query).get("team"), "30.70");
  assert.doesNotMatch(query, new RegExp(`${WALLET}|claim|held|link|key|365`));
  const back = open(query);
  assert.deepEqual(back.team, [{ wallet: "", pct: "30" }, { wallet: "", pct: "70" }]);
  assert.equal(back.claimDays, EMPTY_VALUES.claimDays);
  // no key a link could carry makes a row a held one
  for (const text of ["team=30.70&to=link", "team=30.70&held=0", "team=30.70&claim=abc", "team=30.70&claimDays=90"]) assert.ok(open(text).team.every((t) => t.to === undefined && t.wallet === ""), text);
  assert.ok(validateValues({ ...back, name: "brick", symbol: "BRICK", payoutWallet: WALLET }).team, "and the form refuses the rows until a wallet is typed or a claim link is chosen");
});
