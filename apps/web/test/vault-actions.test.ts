// The wallet actions of the coin pop-up (lib/vault-actions.ts): which buttons a wallet is shown for a hold, a dev lock
// and a claim link; the claim fragment's parser; and that the fragment leaves the address bar and is never stored.
// The mirrors in that file (window length, states, phases, the parser) are held to @bop/sdk here.
//   npm test   (with no NEXT_PUBLIC_* in the environment)
import { before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CLAIM_FRAGMENT_PREFIX, HOLD_COLLECT_WINDOW_DAYS, HOLD_COLLECT_WINDOW_SECS, HOLD_STATE, TEAM_SLOTS,
  captureClaimLink, claimLinkFor, claimLinkStore, claimState, clockStore, devReleaseView, forgetClaimLink, holdPhase, holdView, parseClaimFragment, takeClaimFragment,
  type DevLockFacts, type HoldFacts,
} from "../lib/vault-actions";
import { ACT, ALL, DEV, HELD, HOLD, STAGE } from "../lib/copy/actions";

// @bop/sdk is ESM only and this package's tests run as CommonJS, so it is loaded with import() (as lib/chain does).
let sdk: typeof import("@bop/sdk");
before(async () => { sdk = await import("@bop/sdk"); });

const CREATOR = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const OTHER = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const MINT = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const DAY = 86_400_000;
const END = Date.parse("2027-01-31T14:05:00Z");
const running: HoldFacts = { secs: 14 * 86_400, state: HOLD_STATE.running, endsAt: new Date(END).toISOString(), heldUnits: 420_000_000 };
const buttons = (hold: HoldFacts | null, wallet: string | null, nowMs: number, live = true) => holdView({ hold, authority: CREATOR, wallet, nowMs, live }).buttons;

// ---- F5: which buttons show for which wallet and state --------------------------------------------------------------
test("hold: the mirrors equal the SDK's constants", () => {
  assert.equal(HOLD_COLLECT_WINDOW_SECS, sdk.TRIAL_COMMIT_WINDOW_SECS);
  assert.equal(HOLD_COLLECT_WINDOW_DAYS, 14);
  assert.deepEqual({ ...HOLD_STATE }, { ...sdk.TRIAL_STATE });
  assert.equal(TEAM_SLOTS, sdk.MAX_TEAM);
  assert.equal(CLAIM_FRAGMENT_PREFIX, sdk.CLAIM_FRAGMENT_PREFIX);
});

test("hold: the creator's buttons by phase", () => {
  // while the hold runs: walking away is the one thing open
  assert.deepEqual(buttons(running, CREATOR, END - DAY), ["walk"]);
  // the moment it ends, and all through the collect window: collect, and still walk away
  assert.deepEqual(buttons(running, CREATOR, END), ["collect", "walk"]);
  assert.deepEqual(buttons(running, CREATOR, END + 14 * DAY - 1), ["collect", "walk"]);
  // the window has closed: the creator is offered what everyone is offered
  assert.deepEqual(buttons(running, CREATOR, END + 14 * DAY), ["settle"]);
});

test("hold: any other wallet gets a button only once the hold ran out, and no wallet gets none", () => {
  for (const at of [END - DAY, END, END + 13 * DAY]) assert.deepEqual(buttons(running, OTHER, at), []);
  assert.deepEqual(buttons(running, OTHER, END + 14 * DAY), ["settle"]);
  assert.deepEqual(buttons(running, OTHER, END + 400 * DAY), ["settle"]);
  for (const at of [END - DAY, END, END + 14 * DAY]) assert.deepEqual(buttons(running, null, at), []);
});

test("hold: nothing to press once it is settled, before it starts, with no hold, or with no chain", () => {
  for (const state of [HOLD_STATE.collected, HOLD_STATE.walked, HOLD_STATE.lapsed]) {
    for (const who of [CREATOR, OTHER]) for (const at of [END - DAY, END + DAY, END + 30 * DAY]) assert.deepEqual(buttons({ ...running, state }, who, at), [], `state ${state}`);
  }
  // made but never bound: the clock has not started, whatever the time is
  assert.deepEqual(buttons({ ...running, state: HOLD_STATE.off, endsAt: null }, CREATOR, END + 30 * DAY), []);
  assert.equal(holdPhase({ ...running, state: HOLD_STATE.off, endsAt: null }, END).phase, "not-started");
  assert.deepEqual(buttons({ ...running, state: HOLD_STATE.running, endsAt: null }, CREATOR, END), []);
  assert.deepEqual(buttons(null, CREATOR, END), []);
  assert.deepEqual(buttons({ ...running, secs: 0 }, CREATOR, END), []);
  assert.equal(holdPhase({ ...running, secs: 0 }, END).phase, "off");
  for (const at of [END - DAY, END, END + 14 * DAY]) assert.deepEqual(buttons(running, CREATOR, at, false), []);
});

test("hold: the phase is the SDK's trialStatus, for every state and time", () => {
  const endTs = BigInt(END / 1000);
  for (const state of [0, 1, 2, 3, 4]) {
    for (const bound of [true, false]) {
      for (const offset of [-DAY, -1000, 0, 1000, 14 * DAY - 1000, 14 * DAY, 14 * DAY + 1000, 90 * DAY]) {
        const now = END + offset;
        const mine = holdPhase({ secs: 1_209_600, state, endsAt: bound ? new Date(END).toISOString() : null }, now);
        const theirs = sdk.trialStatus({ trialSecs: 1_209_600, trialState: state, trialEndTs: bound ? endTs : BigInt(0), trialEscrowAmount: BigInt(0) }, BigInt(now / 1000));
        assert.equal(mine.phase, theirs.phase, `state ${state}, bound ${bound}, offset ${offset}`);
        assert.equal(mine.endsAt, theirs.endTs === null ? null : Number(theirs.endTs) * 1000);
        assert.equal(mine.collectBy, theirs.commitByTs === null ? null : Number(theirs.commitByTs) * 1000);
      }
    }
  }
  assert.equal(holdPhase(null, END).phase, sdk.trialStatus({ trialSecs: 0, trialState: 0, trialEndTs: BigInt(0), trialEscrowAmount: BigInt(0) }, BigInt(END / 1000)).phase);
});

// ---- F6: the release button -----------------------------------------------------------------------------------------
const START = Date.parse("2026-12-01T00:00:00Z");
const lock: DevLockFacts = { tokens: 10_000_000, cliffSeconds: 30 * 86_400, vestSeconds: 180 * 86_400, startedAt: new Date(START).toISOString() };
const release = (l: DevLockFacts | null, wallet: string | null, nowMs: number, live = true) => devReleaseView({ lock: l, wallet, nowMs, live });

test("dev lock: any connected wallet is offered the release once the cliff has passed, and nobody before", () => {
  for (const who of [CREATOR, OTHER]) {
    assert.equal(release(lock, who, START + 29 * DAY).show, false);
    assert.equal(release(lock, who, START + 30 * DAY).show, true);
    assert.equal(release(lock, who, START + 400 * DAY).show, true);
  }
  assert.equal(release(lock, CREATOR, START + 29 * DAY).phase, "cliff");
  assert.equal(release(lock, CREATOR, START + 30 * DAY).phase, "unlocking");
  assert.equal(release(lock, CREATOR, START + 180 * DAY).phase, "done");
  assert.equal(release(lock, null, START + 400 * DAY).show, false, "no wallet, no button");
  assert.equal(release(lock, CREATOR, START + 400 * DAY, false).show, false, "no chain, no button");
  assert.equal(release(null, CREATOR, START + 400 * DAY).show, false);
});

test("dev lock: no button when the creator's part is nothing, or is known to be fully released", () => {
  const allForHolders = { ...lock, holderTokens: lock.tokens };
  assert.deepEqual([release(allForHolders, CREATOR, START + 400 * DAY).phase, release(allForHolders, CREATOR, START + 400 * DAY).show], ["none", false]);
  assert.equal(release({ ...lock, holderTokens: 4_000_000, releasedTokens: 6_000_000 }, CREATOR, START + 400 * DAY).show, false);
  assert.equal(release({ ...lock, holderTokens: 4_000_000, releasedTokens: 5_999_999 }, CREATOR, START + 400 * DAY).show, true);
  assert.equal(release({ ...lock, releasedTokens: 0 }, CREATOR, START + 31 * DAY).show, true);
});

test("dev lock: a clock that starts at graduation shows nothing until the coin has graduated", () => {
  const fromGrad: DevLockFacts = { ...lock, vestFrom: "graduation", graduatedAt: null };
  const waiting = release(fromGrad, CREATOR, START + 400 * DAY);
  assert.deepEqual([waiting.phase, waiting.show, waiting.clockStart], ["waiting-graduation", false, null]);
  const grad = START + 100 * DAY;
  const after: DevLockFacts = { ...fromGrad, graduatedAt: new Date(grad).toISOString() };
  assert.equal(release(after, CREATOR, grad + 29 * DAY).show, false, "the cliff is counted from graduation, not from the buy");
  assert.equal(release(after, CREATOR, grad + 30 * DAY).show, true);
  assert.equal(release(after, CREATOR, grad + 30 * DAY).clockStart, grad);
  // never earlier than the dev buy
  assert.equal(release({ ...after, graduatedAt: new Date(START - DAY).toISOString() }, CREATOR, START).clockStart, START);
  // the default is the dev buy, as on every version 2 vault
  assert.equal(release({ ...lock, graduatedAt: null }, CREATOR, START + 30 * DAY).show, true);
});

test("dev lock: the phase is the SDK's devLockStatus", () => {
  const unit = BigInt(1_000_000);
  for (const mode of [0, 1]) {
    for (const graduated of [false, true]) {
      for (const holder of [0, 4_000_000, 10_000_000]) {
        for (const offset of [0, 29 * DAY, 30 * DAY, 100 * DAY, 180 * DAY, 181 * DAY, 500 * DAY]) {
          const now = START + offset;
          const grad = START + 10 * DAY;
          const mine = release({ ...lock, holderTokens: holder, vestFrom: mode === 1 ? "graduation" : "buy", graduatedAt: graduated ? new Date(grad).toISOString() : null }, CREATOR, now);
          const theirs = sdk.devLockStatus({
            devBuyDone: true, devLockStartTs: BigInt(START / 1000), devCliffSecs: BigInt(lock.cliffSeconds), devVestingSecs: BigInt(lock.vestSeconds - lock.cliffSeconds),
            devLockedTokens: BigInt(lock.tokens) * unit, devHolderAllocTokens: BigInt(holder) * unit, devReleasedTokens: BigInt(0),
            devVestStart: mode, graduated, graduatedAt: graduated ? BigInt(grad / 1000) : BigInt(0),
          }, BigInt(now / 1000));
          const where = `mode ${mode}, graduated ${graduated}, holder ${holder}, offset ${offset / DAY}d`;
          assert.equal(mine.phase, theirs.phase, where);
          assert.equal(mine.cliffEnd, theirs.cliffEnd === null ? null : Number(theirs.cliffEnd) * 1000, where);
          assert.equal(mine.vestEnd, theirs.vestEnd === null ? null : Number(theirs.vestEnd) * 1000, where);
          // the button is offered from the cliff's end on, which is every moment the SDK says something is releasable
          // (nothing has been released here) plus the cliff's own second, when the amount is still 0
          assert.equal(mine.show, theirs.phase === "unlocking" || theirs.phase === "done", where);
          if (theirs.releasable > BigInt(0)) assert.equal(mine.show, true, where);
        }
      }
    }
  }
});

// ---- F7: the fragment parser ----------------------------------------------------------------------------------------
test("claim fragment: reads what the SDK's claimLink writes, for every slot, and agrees with the SDK's parser", () => {
  for (let slot = 0; slot < TEAM_SLOTS; slot++) {
    const key = sdk.newClaimKey();
    const secret = sdk.claimSecret(key);
    const url = sdk.claimLink("https://example.test/", MINT, slot, key);
    const hash = url.slice(url.indexOf("#"));
    for (const text of [hash, hash.slice(1), url]) {
      assert.deepEqual(parseClaimFragment(text), { slot, secret });
      assert.deepEqual(parseClaimFragment(text), sdk.parseClaimFragment(text));
    }
    // the secret opens to the same key the link was made from
    assert.equal(sdk.claimKeyFromSecret(parseClaimFragment(hash)!.secret).publicKey.toBase58(), key.publicKey.toBase58());
  }
});

test("claim fragment: anything else is not a claim link, and the SDK's parser says the same", () => {
  const secret = sdk.claimSecret(sdk.newClaimKey());
  const bad = [
    "", "#", "#launch", "#how", "#claim", "#claim-", `#claim-${secret}`, `#claim-8-${secret}`, `#claim-99-${secret}`, `#claim--1-${secret}`, `#claim-x-${secret}`,
    `#claim-1-${secret.slice(0, 20)}`, `#claim-1-${secret}0`, `#claim-1-${secret}-extra`, `#Claim-1-${secret}`, `#claim-1-${"1".repeat(40)}`, `#claim-1-${"z".repeat(44)}`,
    `#claim-1-${secret}?x=1`, `#claim-1.5-${secret}`, `#claim-1-${MINT}${MINT}`.slice(0, 80),
  ];
  for (const text of bad) {
    assert.equal(parseClaimFragment(text), null, text);
    assert.equal(sdk.parseClaimFragment(text), null, `sdk: ${text}`);
  }
  // a 32-byte address is a well-formed seed as far as a parser can tell: both read it, and the chain is what refuses it
  assert.deepEqual(parseClaimFragment(`#claim-1-${MINT}`), sdk.parseClaimFragment(`#claim-1-${MINT}`));
});

// ---- F7: the fragment leaves the address bar ------------------------------------------------------------------------
type Call = { data: unknown; url: string };
function page(hash: string, pathname = `/coins/${MINT}`, search = "") {
  const calls: Call[] = [];
  const place = { hash, pathname, search };
  const past = {
    state: { tree: "kept" },
    replaceState(data: unknown, _unused: string, url?: string | URL | null) {
      calls.push({ data, url: String(url) });
      place.hash = "";
    },
  };
  return { place, past, calls };
}
beforeEach(() => forgetClaimLink());

test("claim link: the fragment is removed from the address bar in the same step it is read", () => {
  const secret = sdk.claimSecret(sdk.newClaimKey());
  const { place, past, calls } = page(`#claim-3-${secret}`, `/coins/${MINT}`, "?tab=rules");
  assert.deepEqual(takeClaimFragment(place, past), { kind: "link", slot: 3, secret });
  assert.equal(calls.length, 1, "one replaceState, so no new history entry and no hashchange");
  assert.equal(calls[0].url, `/coins/${MINT}?tab=rules`, "the path and the query stay; the fragment is gone");
  assert.ok(!calls[0].url.includes("#") && !calls[0].url.includes(secret) && !calls[0].url.includes("claim"));
  assert.deepEqual(calls[0].data, { tree: "kept" }, "the router's own history state is passed back untouched");
  assert.equal(place.hash, "");
  // read once: a second look finds nothing and touches nothing
  assert.equal(takeClaimFragment(place, past), null);
  assert.equal(calls.length, 1);
});

test("claim link: a fragment that is not a claim link is left alone; a broken one is removed and reported", () => {
  for (const hash of ["", "#launch", "#coins", "#top", "#reclaim-1-abc"]) {
    const { place, past, calls } = page(hash);
    assert.equal(takeClaimFragment(place, past), null);
    assert.equal(calls.length, 0, hash);
    assert.equal(place.hash, hash);
  }
  const secret = sdk.claimSecret(sdk.newClaimKey());
  const { place, past, calls } = page(`#claim-2-${secret.slice(0, 30)}`);
  assert.deepEqual(takeClaimFragment(place, past), { kind: "broken" });
  assert.equal(calls.length, 1, "most of a secret is still not left in the address bar");
  assert.equal(calls[0].url, `/coins/${MINT}`);
});

test("claim link: kept in memory for its own coin and slot only, and gone once forgotten", () => {
  const secret = sdk.claimSecret(sdk.newClaimKey());
  let told = 0;
  const off = claimLinkStore.subscribe(() => { told++; });
  assert.equal(claimLinkStore.getSnapshot(), null);
  assert.equal(claimLinkStore.getServerSnapshot(), null, "a server render never has a link");

  // a link opened on another coin's page is not this coin's: not taken, not removed
  const elsewhere = page(`#claim-1-${secret}`, `/coins/${OTHER}`);
  captureClaimLink(MINT, elsewhere.place, elsewhere.past);
  assert.equal(claimLinkStore.getSnapshot(), null);
  assert.equal(elsewhere.calls.length, 0);

  const here = page(`#claim-1-${secret}`);
  captureClaimLink(MINT, here.place, here.past);
  assert.equal(here.calls.length, 1);
  assert.equal(told, 1);
  const held = claimLinkStore.getSnapshot();
  assert.deepEqual(held, { mint: MINT, kind: "link", slot: 1, secret });
  // a second mount (another row, a re-render, strict mode) finds the fragment gone and keeps what is in memory
  captureClaimLink(MINT, here.place, here.past);
  assert.equal(here.calls.length, 1);
  assert.equal(claimLinkStore.getSnapshot(), held, "the same object: a stable snapshot");

  assert.equal(claimLinkFor(held, MINT, 1), held, "the box next to row 1");
  assert.equal(claimLinkFor(held, MINT, 0), null, "not the box next to another row");
  assert.equal(claimLinkFor(held, MINT), held, "one box for the whole coin answers to any slot");
  assert.equal(claimLinkFor(held, OTHER, 1), null, "never another coin");
  assert.equal(claimLinkFor(null, MINT, 1), null);

  forgetClaimLink();
  assert.equal(claimLinkStore.getSnapshot(), null);
  assert.equal(told, 2);
  forgetClaimLink();
  assert.equal(told, 2, "forgetting nothing tells nobody");
  off();

  const broken = page("#claim-1-short");
  captureClaimLink(MINT, broken.place, broken.past);
  const b = claimLinkStore.getSnapshot();
  assert.deepEqual(b, { mint: MINT, kind: "broken" });
  assert.equal(claimLinkFor(b, MINT, 5), b, "a broken link is said wherever a box is mounted");
});

test("claim link: nothing in lib/vault-actions.ts or the claim box writes to storage, a cookie or a URL", () => {
  for (const file of ["lib/vault-actions.ts", "components/coin-dialog/HeldShareClaim.tsx"]) {
    const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie|pushState|signMessage|fetch\(|sendBeacon|console\./, file);
    assert.doesNotMatch(source, /location\.(href|hash|assign|replace)\s*(=|\()/, file);
  }
  // the one replaceState in the library is the removal, and the page never calls it with a hash
  const lib = readFileSync("lib/vault-actions.ts", "utf8");
  assert.equal((lib.match(/\.replaceState\(/g) ?? []).length, 1);
  // the pure rules load no chain library with the page
  assert.doesNotMatch(lib, /^import [^\n]*(@bop\/sdk|@solana\/web3\.js|lib\/chain)/m);
  for (const file of ["TrialActions", "HeldShareClaim", "DevRelease"]) {
    const source = readFileSync(`components/coin-dialog/${file}.tsx`, "utf8");
    assert.doesNotMatch(source, /^import [^\n]*(@bop\/sdk|@solana\/web3\.js|lib\/chain)/m, `${file}: chain code loads on a press`);
    assert.match(source, /await import\("@\/lib\/chain\/vault-actions"\)/, file);
    assert.doesNotMatch(source, /show (it|the link) again/i, file);
  }
});

test("claim link: whether the button is offered, from what the indexer knows", () => {
  const now = Date.parse("2027-06-01T00:00:00Z");
  assert.equal(claimState(null, now), "open", "nothing known: offer it, the press asks the chain");
  assert.equal(claimState({ status: "open", deadline: "2027-06-30T00:00:00Z" }, now), "open");
  assert.equal(claimState({ status: "open", deadline: "2027-06-01T00:00:00Z" }, now), "expired", "the deadline itself is too late, as in the program");
  assert.equal(claimState({ status: "open", deadline: "2027-05-31T23:59:59Z" }, now), "expired");
  assert.equal(claimState({ status: "claimed", deadline: "2027-06-30T00:00:00Z" }, now), "used");
  assert.equal(claimState({ status: "expired" }, now), "expired");
});

// ---- the shared clock -----------------------------------------------------------------------------------------------
test("the clock is null on the server and a time in the browser, and stops when nobody listens", () => {
  assert.equal(clockStore.getServerSnapshot(), null);
  const off = clockStore.subscribe(() => {});
  const at = clockStore.getSnapshot();
  assert.ok(typeof at === "number" && Math.abs(at - Date.now()) < 5_000);
  assert.equal(clockStore.getSnapshot(), at, "a stable snapshot between ticks");
  off();
});

// ---- the words ------------------------------------------------------------------------------------------------------
test("copy: the plan's fixed phrases are the ones printed, and ALL covers the file", () => {
  assert.equal(HOLD.collect, "collect the held fees");
  assert.match(HOLD.collectHint, /Collecting is one signature and promises nothing after it\./);
  assert.match(HOLD.settleHint, /^Pressing pays you nothing extra\./);
  assert.equal(HELD.claim, "claim to this wallet");
  assert.match(HELD.warn, /Nobody checks who claims\./);
  // one destination in this build: buy and burn. Never holders, never back to the creator.
  for (const line of [HOLD.confirmBody, HOLD.lapsed("d"), HOLD.doneWalk, HOLD.doneSettle, HOLD.window("d"), HOLD.tooLate("d"), HOLD.alreadyBurned]) assert.match(line, /buy and burn/);
  for (const line of ALL) {
    assert.doesNotMatch(line, /\btrial\b|creator committed|eligible holders|show (it|the link) again|permanent/i, line);
    assert.doesNotMatch(line, /[‒-―−]|\s-\s|--/, line);
  }
  // the window's length is printed from the mirrored constant, never typed
  assert.match(HOLD.running("2027-01-31 14:05", HOLD_COLLECT_WINDOW_DAYS), /in the 14 days after that/);
  assert.match(HOLD.lostKey(HOLD_COLLECT_WINDOW_DAYS), /in the 14 days/);
  const every = [ACT, STAGE, HOLD, HELD, DEV].flatMap((deck) => Object.values(deck) as unknown[]);
  for (const v of every) if (typeof v === "string") assert.ok(ALL.includes(v), v);
  assert.equal(ALL.length, every.length, "every string once and every template called once");
  assert.equal(new Set(ALL).size, ALL.length);
});
