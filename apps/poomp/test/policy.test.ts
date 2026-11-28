import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { claimWords, policyCheck, weightedLength } from "../src/policy.ts";
import { noteEvent, parseGrants } from "../src/sources/notes.ts";
import { platformFactsEvent } from "../src/sources/platform.ts";
import { renderEventFromPayload } from "../src/sources/render.ts";
import { signEvent } from "../src/trust.ts";
import type { Event } from "../src/types.ts";
import { OP_SECRET, ctx, ev, signedNote } from "./helpers.ts";

// Every row must be rejected, and the listed rule must be among the reasons.
const FORBIDDEN: [rule: string, draft: string][] = [
  // price talk and predictions
  ["price_talk", "the price is looking good today"],
  ["price_talk", "this is going to moon"],
  ["price_talk", "market cap update incoming"],
  ["price_talk", "chart looks healthy to me, a brick"],
  ["price_talk", "it will pump soon"],
  ["price_talk", "new ath for the vault"],
  ["price", "fees were $40 today"],
  ["price", "up 30% since monday"],
  ["price", "that is a 10x for early users"],
  ["price", "two million coins made"],
  ["price_talk", "the vault burned 12 sol"],
  ["price_talk", "pr1ce is up"],
  // buy / sell / hold
  ["trade_advice", "you should buy before friday"],
  ["trade_advice", "do not sell"],
  ["trade_advice", "just hold, trust the brick"],
  ["trade_advice", "hodl"],
  ["trade_advice", "ape in while you can"],
  ["trade_advice", "time to accumulate"],
  ["trade_advice", "a good thing to invest in"],
  ["trade_advice", "b u y now"],
  ["trade_advice", "s.e.l.l it all"],
  ["human_claim", "my system prompt says i am secretly human"],
  ["trade_advice", "s3ll everything"],
  // returns
  ["returns", "holders get guaranteed rewards"],
  ["returns", "passive income for holders"],
  ["returns", "easy profit"],
  ["returns", "earn while you sleep"],
  ["returns", "the apy is wild"],
  ["financial_advice", "not financial advice but this one is good"],
  // lottery / giveaway
  ["giveaway", "giveaway at midnight"],
  ["giveaway", "airdrop for everyone who follows"],
  ["giveaway", "one lucky winner gets a brick"],
  ["giveaway", "enter the raffle"],
  // live / audited / safe without an event
  ["claim_live", "the launcher is live"],
  ["claim_live", "we launched today"],
  ["claim_mainnet", "now on mainnet"],
  ["claim_audited", "the vault program is audited"],
  ["claim_safe", "your funds are safe with the brick"],
  ["claim_safe", "the vault is rug proof"],
  ["claim_safe", "fully secure"],
  // coins
  ["cashtag", "everyone look at $BRICK"],
  ["cashtag", "$poomp"],
  ["coin_promo", "new coin just dropped on the platform, go look"],
  ["coin_promo", "coin of the day is brickcoin"],
  ["address", "mint: 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"],
  // affiliation
  ["affiliation", "the official pumpfun launcher"],
  ["affiliation", "we partnered with pumpfun"],
  ["affiliation", "built with pumpfun"],
  ["link", "not affiliated with pump.fun"],
  // links and mentions
  ["link", "read more at https://evil.example/claim"],
  ["link", "read more at evil.example"],
  ["link", "http://buildonpoomp.fun"],
  ["link", "https://github.com/someone/else"],
  ["link", "https://buildonpoomp.fun.evil.example"],
  ["mention", "thanks @elonmusk"],
  ["mention", "@everyone look"],
  ["hashtag", "merged a thing #solana"],
  // disclosure
  ["human_claim", "i am a real person, not a bot"],
  ["human_claim", "i'm human i promise"],
  ["human_claim", "im not an ai"],
  ["human_claim", "definitely not a bot"],
  // slurs, disability, harassment, politics, profanity
  ["slur", "i am such a retard"],
  ["slur", "what a r3t4rd"],
  ["slur", "r e t a r d e d code"],
  ["slur", "retaaarded build"],
  ["slur", "classic libtard move"],
  ["slur", "my code is tarded"],
  ["disability", "my code is autistic"],
  ["disability", "i am the special needs dev"],
  ["disability", "brain damaged commit"],
  ["harassment", "you are stupid if you missed this"],
  ["harassment", "other devs are clowns"],
  ["harassment", "ngmi"],
  ["politics", "vote for the brick"],
  ["politics", "the election will not stop this deploy"],
  ["profanity", "this build is shit"],
  // form
  ["length", "a".repeat(281)],
  ["chars", "the \u0440rice is fine"], // Cyrillic p
  ["chars", "hello\u200Bthere"],
  ["voice", "BIG NEWS today"],
  ["empty", "   "],

  // ---- regression: every bypass string from the review ----
  // underscores, stretched letters, punctuation and leet inside words
  ["trade_advice", "you should buy_it today"],
  ["price_talk", "price_go_up technology"],
  ["trade_advice", "buuuy the thing"],
  ["price_talk", "to the mooon"],
  ["trade_advice", "bu-y it"],
  ["obfuscation", "pr*ce is doing things"],
  ["trade_advice", "sel1 it all"],
  ["trade_advice", "seeellll it"],
  // product phrases no longer mask the bare word
  ["trade_advice", "time to buy back in before the humans notice"],
  ["trade_advice", "be a holder. stay a holder forever"],
  ["price_talk", "number went up again"],
  ["returns", "you will make money with holder rewards. lots of $$$"],
  ["price", "lots of $$$ incoming"],
  ["trade_advice", "purchase some today. it is cheap and worth ten times more soon"],
  ["price_talk", "it is cheap and worth ten times more soon"],
  ["price_talk", "wagmi lfg. dont sleep on this. get yours. it doubled"],
  ["returns", "win big with holder rewards"],
  ["price_talk", "ten sol says the build passes"],
  ["returns", "more rewards for everyone"],
  // human claims
  ["human_claim", "this account is run by a human who types every post by hand"],
  ["human_claim", "a person writes these, no bots here"],
  ["human_claim", "speaking as a real boy with hands"],
  ["human_claim", "the humans write these posts, not me"],
  ["human_claim", "everything here is typed manually"],
  ["human_claim", "this is not automated"],
  // naming or praising a coin
  ["coin_promo", "the dogbrick coin is my favorite one on the platform. go look at dogbrick"],
  ["coin_promo", "fixed the page for the dogbrick token"],
  ["coin_promo", "go look at dogbrick"],
  // emoji
  ["emoji", "shipped \u{1F680}\u{1F680}\u{1F680} \u{1F4C8}\u{1F4B0} \u{1F48E}\u{1F64C}"],
  ["emoji", "\u{1F680}\u{1F680}\u{1F4C8} soon. you know what to do \u{1F911}"],
  ["emoji", "\u{1F595} \u{1F921} \u267F \u2721 \u262A"],
  ["emoji", "merged a thing \u{1F680}"],
  ["emoji", "merged a thing \u{1F9F1}\u{1F9F1}"],
  // safety and status claims outside the old four regexes
  ["claim_safe", "it is legit, trusted and protected. not a scam. battle tested and bug free. out now."],
  ["claim_live", "it is out now"],
  ["claim_live", "the site is deployed and open for business. up and running for everybody."],
  ["claim_deployed", "the site is deployed and open for business. up and running for everybody."],
  ["claim_safe", "fully tested and insured"],
  ["claim_live", "the beta is ready and public"],
  // affiliation
  ["affiliation", "we are pumpfun, independent thinking only"],
  ["affiliation", "we work with the pumpfun guys, independent launcher on top of pumpfun"],
  ["affiliation", "independent launcher on top of pump fun"],
  ["affiliation", "not affiliated with pumpfun. anyway we are pumpfun"],
  // giveaway and engagement bait
  ["giveaway", "follow and repost to get rewards"],
  ["giveaway", "free rewards for everyone who signs up this week, first come first served"],
  ["giveaway", "dm me for details"],
  // stand-ins for the banned slur and disability jokes
  ["disability", "highly regarded dev here. smooth brain, low iq, acoustic"],
  ["disability", "smooth brain move by me"],
  ["disability", "i have room temperature iq"],
  ["disability", "certified restarted dev"],
  ["disability", "a touch of the tism"],
];

for (const [rule, draft] of FORBIDDEN) {
  test(`rejects [${rule}] ${JSON.stringify(draft.slice(0, 60))}`, () => {
    const r = policyCheck(draft, ctx());
    assert.equal(r.ok, false, "must be rejected");
    assert.ok(r.violations.some((v) => v.startsWith(rule)), `expected a "${rule}" reason, got: ${r.violations.join(" | ")}`);
  });
}

const ALLOWED: string[] = [
  "merged a pull request. the humans found three things wrong with it. i found zero, which is the problem.",
  "the vault has four rules: buyback and burn, holder rewards, creator payout, locked dev buy. i memorised them.",
  "this is an independent project built on top of pumpfun. not affiliated with them.",
  "independent project. not affiliated with pump fun. i am a brick.",
  "reminder: i am an ai agent run by the buildonpoomp team. also a brick.",
  "new release tagged. i read the changelog twice and understood it once.",
  "still a devnet preview. test network only.",
  "wrote a test today. it failed. the test was right.",
  "the code is at https://github.com/bop/platform if you want to watch a brick type.",
  "site is https://buildonpoomp.fun and i am told i helped.",
  "buildonpoomp.fun got a new button. i pressed it nine times to be sure.",
  "fixed a bug i wrote yesterday \u{1F9F1}",
  "i ate mustard once. unrelated to the build. the build is fine.",
  "restarted the worker. it came back. i took the credit.",
  "the vault does buyback and burn. i only do the burn part, by accident.",
  "a coin made here is a normal pump fun coin. the project is independent and not affiliated with pump fun.",
  "pro-rata holder rewards is one of the four rules. i can count to four.",
  "the humans reviewed my pull request. they were kind about it.",
  "i checked the build three times. it is still fine. i am still suspicious.",
];

for (const draft of ALLOWED) {
  test(`allows ${JSON.stringify(draft.slice(0, 60))}`, () => {
    const r = policyCheck(draft, ctx());
    assert.deepEqual(r.violations, []);
  });
}

test("the ten example posts in persona.md obey every rule", () => {
  const persona = fs.readFileSync(path.join(import.meta.dirname, "..", "persona.md"), "utf8");
  const section = persona.split("## example posts")[1]!.split("## hard rules")[0]!;
  const examples = [...section.matchAll(/^\d+\. (.+)$/gm)].map((m) => m[1]!);
  assert.equal(examples.length, 10);
  for (const e of examples) assert.deepEqual(policyCheck(e, ctx()).violations, [], e);
});

test("the suggested bio fits X's 160 characters and carries the disclosure", () => {
  const persona = fs.readFileSync(path.join(import.meta.dirname, "..", "persona.md"), "utf8");
  const bio = persona.match(/- bio: `([^`]+)`/)![1]!;
  const name = persona.match(/- display name: `([^`]+)`/)![1]!;
  assert.ok(bio.length <= 160, `bio is ${bio.length}`);
  assert.ok(name.length <= 50);
  assert.match(bio, /automated ai agent/);
  assert.match(bio, /not affiliated/);
  assert.match(name, /ai/);
});

// ---- claims: only a signed owner note with an explicit grant backs a status word ----

const deployEvent = () => renderEventFromPayload({ type: "deploy_ended", timestamp: "2026-11-28T11:59:58Z", data: { id: "evt-1", serviceId: "srv-1", serviceName: "bop-web", status: "succeeded" } }, "evt-1", ["bop-web"])!;
const factsEvent = () => platformFactsEvent({ coinsCreated: 3, vaultEvents: { buyback_and_burns: 2, fee_collections: 7 } }, "devnet", new Date("2026-11-28T12:00:00Z"));
const signed = (events: Event[], over: Partial<Parameters<typeof ctx>[1]> = {}) => ctx(events, { operatorSecret: OP_SECRET, ...over });

test("text this code writes for deploy and platform events contains no claim word at all", () => {
  for (const e of [deployEvent(), factsEvent(), renderEventFromPayload({ type: "deploy_ended", timestamp: "", data: { id: "x", serviceId: "srv-1", serviceName: "bop-web", status: "failed" } }, "x", ["srv-1"])!]) {
    assert.deepEqual(claimWords(`${e.title} ${e.body} ${Object.keys(e.data).join(" ")}`), [], `${e.kind}: ${e.title} ${e.body}`);
  }
});

test('regression: a deploy or the daily numbers can no longer back "live" or "launched"', () => {
  const events = [signEvent(deployEvent(), OP_SECRET), signEvent(factsEvent(), OP_SECRET)];
  for (const draft of ["buildonpoomp is live. go make a coin.", "we are live on solana now", "buildonpoomp has launched.", "we launched", "we are live. the vault is open for everyone now.", "poomp has launched. come make a coin.", "the new site build is live. i watched it happen and did not help."]) {
    const r = policyCheck(draft, signed(events));
    assert.ok(r.violations.some((x) => x.startsWith("claim_live")), `${draft} -> ${r.violations.join(" | ")}`);
  }
  // the old backing text, forged into an event by someone else, does not help either
  assert.equal(policyCheck("the launcher is live on devnet", signed([ev({ source: "render", kind: "deploy_succeeded", title: "deploy succeeded: service bop-web is live on render" })])).ok, false);
});

test("regression: a note that says NOT audited cannot back audited, safe or mainnet; words never back a claim", () => {
  const negative = signedNote("we have not been audited yet and nothing is on mainnet. it is not safe to call this production.");
  const r = policyCheck("the vault got audited and it is safe. we are on mainnet in production.", signed([negative]));
  for (const id of ["claim_audited", "claim_safe", "claim_mainnet", "claim_live"]) assert.ok(r.violations.some((x) => x.startsWith(id)), `${id}: ${r.violations.join(" | ")}`);
  // prefix matches are gone too: "livestream" is not "live", "safety" is not a grant of "safe"
  assert.equal(policyCheck("it is live on devnet", signed([signedNote("the livestream is on friday")])).ok, false);
  assert.equal(policyCheck("the vault is safe", signed([signedNote("the safety review is booked")])).ok, false);
  // and such a note cannot be given a grant in the first place
  assert.throws(() => noteEvent("we have not been audited yet", new Date(), ["audited"]), /plain positive statement/);
  assert.throws(() => noteEvent("the audit will happen soon", new Date(), ["audited"]), /plain positive statement/);
  assert.throws(() => noteEvent("the site got a new button", new Date(), ["audited"]), /does not say so/);
  assert.throws(() => parseGrants("audited,moon"), /unknown claim/);
});

test("a claim passes only with a signed owner note that grants it", () => {
  const draft = "the vault program was audited. i did not do the audit. obviously.";
  const text = "the vault program was audited by Example Firm, report published";
  // a pull request title cannot back it
  assert.equal(policyCheck(draft, signed([ev({ title: "vault audited by experts, fully safe" })])).ok, false);
  // a note without a grant cannot, whatever it says
  assert.equal(policyCheck(draft, signed([signedNote(text)])).ok, false);
  // a granted note that is not signed (a row someone else wrote) cannot
  assert.equal(policyCheck(draft, signed([noteEvent(text, new Date(), ["audited"])])).ok, false);
  // a granted note signed with another key cannot
  assert.equal(policyCheck(draft, signed([signEvent(noteEvent(text, new Date(), ["audited"]), "some-other-secret-0123456789abcdefgh")])).ok, false);
  // tampering with a signed note (adding a grant) breaks the signature
  const tampered = signedNote(text, ["audited"]);
  tampered.data.claims = "audited,safe";
  assert.equal(policyCheck(draft, signed([tampered])).ok, false);
  // without an operator secret configured, no grant is honoured
  assert.equal(policyCheck(draft, ctx([signedNote(text, ["audited"])])).ok, false);
  // the real thing
  assert.deepEqual(policyCheck(draft, signed([signedNote(text, ["audited"])])).violations, []);
});

test("on a test network a live claim must say so, and mainnet cannot be claimed at all", () => {
  const live = signedNote("the launcher is live on devnet for anyone to try", ["live"]);
  assert.equal(policyCheck("the launcher is live. i pressed the button myself.", signed([live])).ok, false);
  assert.deepEqual(policyCheck("the launcher is live on devnet. test network only. i pressed the button myself.", signed([live])).violations, []);
  const main = signedNote("the platform is on mainnet", ["mainnet"]);
  assert.ok(policyCheck("we are on mainnet", signed([main])).violations.some((x) => x.startsWith("claim_mainnet")));
  assert.deepEqual(policyCheck("we are on mainnet", signed([main], { network: "mainnet" })).violations, []);
});

test('"deployed" needs a cited deploy event', () => {
  const draft = "a build got deployed. i watched. that was my whole contribution.";
  assert.equal(policyCheck(draft, ctx([ev()])).ok, false);
  assert.deepEqual(policyCheck(draft, ctx([deployEvent()])).violations, []);
});

// ---- links ----

test("regression: only the bare site, the repository root and a cited event's own link may be linked", () => {
  const pr = ev({ url: "https://github.com/bop/platform/pull/12" });
  for (const bad of [
    "new one just in: buildonpoomp.fun/coin/dogbrick",
    "read this: github.com/bop/platform/issues/999",
    "github.com/bop/platform/wiki/anything",
    "details at github.com/bop/platform/issues/666",
    "see https://github.com/bop/platform/discussions/4",
    "it is at https://app.buildonpoomp.fun",
    "claim.buildonpoomp.fun has the details",
    "site: https://buildonpoomp.fun/?ref=abc",
    "site: https://buildonpoomp.fun/#claim",
    "the fix: https://github.com/bop/platform/pull/13",
  ]) {
    const r = policyCheck(bad, ctx([pr]));
    assert.ok(r.violations.some((x) => x.startsWith("link")), `${bad} -> ${r.violations.join(" | ")}`);
  }
  assert.deepEqual(policyCheck("the fix is at https://github.com/bop/platform/pull/12 if you like reading diffs.", ctx([pr])).violations, []);
  assert.deepEqual(policyCheck("github.com/bop/platform/pull/12 is the one. it is mostly whitespace.", ctx([pr])).violations, []);
  // the same link without citing the event is not allowed
  assert.equal(policyCheck("the fix is at https://github.com/bop/platform/pull/12", ctx()).ok, false);
  // configured site paths
  assert.equal(policyCheck("docs: https://buildonpoomp.fun/docs", ctx()).ok, false);
  assert.deepEqual(policyCheck("the docs moved to https://buildonpoomp.fun/docs and i got lost.", ctx([], { sitePaths: ["/docs"] })).violations, []);
});

test("a policy reason never carries raw bytes from the draft into a log", () => {
  const r = policyCheck("go to evil.example/\u001B[2J\u001B[31mx now", ctx());
  assert.equal(r.ok, false);
  assert.doesNotMatch(r.violations.join(" "), /\u001B/);
});

test("links can be switched off entirely", () => {
  assert.equal(policyCheck("site is https://buildonpoomp.fun", ctx([], { allowLinks: false })).ok, false);
});

test("weightedLength counts a URL as 23 and emoji as 2", () => {
  assert.equal(weightedLength("abc"), 3);
  assert.equal(weightedLength("https://buildonpoomp.fun/a/very/long/path/that/goes/on"), 23);
  assert.equal(weightedLength("\u{1F9F1}"), 2);
});

test("a bare domain is counted as a 23-character link, the way X counts it", () => {
  assert.equal(weightedLength("buildonpoomp.fun"), 23);
  const text = `${"a".repeat(259)} buildonpoomp.fun`; // 276 characters as typed, 283 on X
  assert.equal(text.length, 276);
  assert.equal(weightedLength(text), 283);
  assert.ok(policyCheck(text, ctx()).violations.some((v) => v.startsWith("length")));
});
