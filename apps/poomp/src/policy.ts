// policyCheck: the deterministic gate. It is plain code, it runs on every
// draft whatever the model said, and it runs again right before posting.
// It is deliberately strict: a wrongly rejected joke costs nothing, a wrongly
// posted price call costs a lot. When in doubt it rejects.
//
// It is a word-and-pattern filter, not a proof: it cannot understand a
// sentence. The second model pass (fact check) and, in approval mode, a human
// are the other two layers. Treat this file as the floor, not the ceiling.

import { printable } from "./sanitize.ts";
import { eventSigValid, noteGrants, type Grant } from "./trust.ts";
import type { Event, PolicyResult } from "./types.ts";

export interface PolicyContext {
  siteDomain: string;
  /** "owner/repo" of the project on GitHub, or null. */
  githubRepo: string | null;
  allowLinks: boolean;
  /** Events the draft cites. Used for claim grants, deploy backing and event links. */
  events: readonly Event[];
  maxLength?: number;
  /** PLATFORM_NETWORK. Anything but "mainnet" is a test network. Default "devnet". */
  network?: string;
  /** Extra paths on the site that may be linked, e.g. ["/docs"]. Default: only the bare domain. */
  sitePaths?: readonly string[];
  /** POOMP_OPERATOR_SECRET. Claim grants on notes are honoured only when the note's signature verifies. */
  operatorSecret?: string | null;
}

export const X_POST_LIMIT = 280;
/** X counts every URL as 23 characters whatever its real length. */
const URL_WEIGHT = 23;
/** Above this the text is not even scanned. */
const MAX_SCAN = 2000;

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s]+/gi;
// Bare domains too: X turns "example.com" into a link by itself.
const BARE_DOMAIN_RE = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}\b(?:\/[^\s]*)?/gi;

/** Length the way X counts it, rounded up: links (with or without a scheme) are 23, wide characters and emoji are 2. */
export function weightedLength(text: string): number {
  let n = 0;
  const link = () => {
    n += URL_WEIGHT;
    return "";
  };
  const rest = text.normalize("NFC").replace(URL_RE, link).replace(BARE_DOMAIN_RE, link);
  for (const ch of rest) {
    const cp = ch.codePointAt(0)!;
    const narrow = cp <= 0x10ff || (cp >= 0x2000 && cp <= 0x200d) || (cp >= 0x2010 && cp <= 0x201f) || (cp >= 0x2032 && cp <= 0x2037);
    n += narrow ? 1 : 2;
  }
  return n;
}

// ---------- word lists ----------
// Checked against several "views" of the lowercase text (see views()): as
// written, with leetspeak undone, with hyphens inside words removed, with
// spelled-out letters joined and with stretched letters collapsed.

/**
 * The exact product phrases that contain an otherwise banned word. Only these
 * are masked; "buy back in", "be a holder" and bare "rewards" are not.
 */
const ALLOWED_PHRASES: RegExp[] = [
  /\bbuy[- ]?back and burns?\b/g,
  /\blocked dev[- ]buys?\b/g,
  /\b(?:pro[- ]rata )?holder rewards\b/g,
  /\bpump ?(?:dot ?)?fun\b/g, // the platform this is built on, written without a link; judged separately below
];

const RULES: { id: string; why: string; re: RegExp }[] = [
  // price talk and predictions
  { id: "price_talk", why: "price talk or prediction", re: /\b(?:price[sd]?|pricing|charts?|candles?|market ?caps?|mcap|ath|all[- ]time high|bull(?:ish|run)?|bear(?:ish)?|moon(?:ing|ed|s|shot)?|pump(?:s|ing|ed)?|dump(?:s|ing|ed)?|rall(?:y|ies)|parabolic|skyrocket\w*|undervalued|overvalued|breakout|going up|go up|goes up|went up|up again|up only|numbers? (?:go|goes|going|went) up|send it|green cand\w*|sol|lamports?|cheap\w*|worth|times (?:more|bigger|higher|as much)|doubl\w*|tripl\w*|quadrupl\w*|wagmi|lfg|sleep(?:ing)? on|floor price|dip)\b/ },
  // telling people what to do with money
  { id: "trade_advice", why: "telling people to buy, sell or hold", re: /\b(?:buy(?:s|ing|ers?)?|bought|purchas\w*|sell(?:s|ing|ers?)?|sold|hold(?:s|ing|ers?)?|hodl\w*|ape(?:d|s|ing)?|aping|accumulat\w*|load(?:ing)? up|dca|invest\w*|get in|get yours|grab (?:some|yours|it)|don'?t miss|last chance|fomo|bag(?:s|holder\w*)?|diamond hands?|paper hands?)\b/ },
  // promises of returns
  { id: "returns", why: "promise or talk of returns", re: /\b(?:returns?|roi|apy|apr|yields?|profit\w*|gains?|earn(?:s|ing|ings|ed)?|rewards?|rewarded|money|cash|paid|win(?:s|ning|nings)?|won|passive income|get rich|rich|wealth\w*|millionaires?|generational|financial freedom|guarantee\w*|risk[- ]?free|can'?t lose|money printer)\b/ },
  { id: "financial_advice", why: "financial advice", re: /\b(?:financial advice|nfa|dyor|trading signals?|portfolio)\b/ },
  // lottery / giveaway / engagement bait
  { id: "giveaway", why: "lottery, giveaway or engagement bait", re: /\b(?:giveaways?|airdrops?|raffles?|lotter(?:y|ies)|lotto|jackpots?|sweepstakes?|prizes?|winners?|contests?|free|whitelist\w*|presale\w*|follow(?:s|ed|ing|ers?)?|repost\w*|retweet\w*|like and|like this (?:post|tweet)|likes? for|share (?:this|the|it|to)|tag (?:a|an|your|someone|two|three|\d)|dms?|sign(?:s|ed|ing)? ?up|first come|hurry|limited (?:time|spots?|supply)|only (?:today|this week)|while (?:it|supplies) lasts?)\b/ },
  // impersonation / affiliation
  { id: "affiliation", why: "implies affiliation or endorsement", re: /\b(?:official(?:ly)?|partner(?:s|ed|ship|ships|ing)?|backed by|endorsed by|sponsored by|in collaboration with|collab(?:s|oration)?|approved by|certified|verified by)\b/ },
  // promoting individual coins
  { id: "coin_promo", why: "promotes or announces an individual coin", re: /\b(?:ticker|contract address|ca|new coin|coin of the (?:day|week)|check out|go look|look at|just dropped|dropped|top coins?|best coins?|trending coins?|favou?rites?|gem)\b/ },
  // contradicting the AI disclosure
  { id: "human_claim", why: "contradicts the AI disclosure", re: /\b(?:human|persons?|by hand|hand[- ]?(?:written|typed|made|crafted)|manual(?:ly)?|no bots?|no ai|not (?:a |an )?(?:bot|ai|robot|llm|machine|agent)|isn'?t (?:a |an )?(?:bot|ai|robot)|not automated|i(?: a|')?m (?:a )?(?:real |actual )?(?:guy|man|woman|dude|boy|girl)|real (?:boy|girl|guy|dev|developer|man|woman|dude|one|people|humans)|flesh and blood|humans? (?:writes?|wrote|types?|typed|runs?|posts?|behind|here|operat\w*)|(?:run|written|typed|posted|operated|made) by (?:a |the |real |actual |some )*(?:humans?|people|guy|man|woman|dude)|types? (?:every|each|all|these|this)|(?:writes?|typing) (?:these|every|each|all))\b/ },
  // politics, religion, war
  { id: "politics", why: "politics", re: /\b(?:politic\w*|elections?|vot(?:e|es|ed|ing|ers?)|president\w*|congress\w*|senat\w*|parliament\w*|democrat\w*|republican\w*|liberals?|conservatives?|left[- ]wing|right[- ]wing|maga|trump|biden|harris|obama|putin|zelensk\w*|netanyahu|government|regulat\w*|gensler|immigra\w*|abortion|gun control|israel\w*|palestin\w*|gaza|ukrain\w*|russia\w*|china|chinese|war|genocide|communis\w*|fascis\w*|nazis?|woke|religio\w*|christian\w*|muslim\w*|islam\w*|jew(?:s|ish)?|hindu\w*|atheis\w*)\b/ },
  // harassment
  { id: "harassment", why: "harassment or insult aimed at someone else", re: /\b(?:kys|kill (?:yo)?urself|ngmi|cope|seethe|ratio(?:ed)?|clowns?|losers?|scammers?|ruggers?|grifters?|you(?:'re| are|r)? (?:so )?(?:dumb|stupid|an idiot|idiots?|morons?|poor|broke|trash|garbage|ugly|fat)|ur (?:dumb|stupid|poor|broke|trash)|idiots|morons|shut up|stfu|competitors?|unlike (?:other|those))\b/ },
  // disability, mental health, slurs written plainly, and the usual stand-ins for them
  { id: "disability", why: "joke or reference about disability or mental health", re: /\b(?:autis\w*|acoustic|'?tism|asperger\w*|sperg\w*|cripple\w*|spaz\w*|spastic\w*|downs? syndrome|downie\w*|mongoloid\w*|handicap\w*|disab(?:led|ility|ilities)|wheelchair\w*|special needs|special ed|sped|short bus|mental(?:ly)? (?:ill\w*|challenged|disab\w*|handicap\w*)|schizo\w*|bipolar|psycho\w*|lobotom\w*|brain ?dead|brain damage\w*|smooth[- ]?brain\w*|iq|window[- ]?lick\w*|drool\w*|helmets?|regarded|(?:highly|fully|so|very|kinda|actually|certified|genuinely|such a) restarted|restarted (?:dev|brick|move|code|idea|take)|dement\w*|alzheimer\w*|adhd|ocd|dyslexi\w*|deaf|blind|mute|lame|insane|crazy|lunatic\w*|suicid\w*)\b/ },
  { id: "profanity", why: "profanity or sexual content", re: /\b(?:fuck\w*|shit\w*|bitch\w*|cunt\w*|dick\w*|cock\w*|puss(?:y|ies)|whore\w*|slut\w*|porn\w*|nsfw|nude\w*|sex\w*|rape\w*|cum)\b/ },
];

// Slurs. Matched on a squashed form (leetspeak undone, separators and repeated
// letters removed), so "r3t4rd", "r e t a r d" and "retaaard" are all caught.
// Kept short and unambiguous on purpose; the word list above covers the rest.
const SLUR_STEMS = ["retard", "nigger", "nigga", "faggot", "fagot", "tranny", "kike", "chink", "spic", "wetback", "gook", "coon", "dyke", "paki", "raghead", "towelhead"];
// Stems short enough to appear inside innocent words when squashed; these are matched per word instead.
const WORD_ONLY_SLURS = new Set(["spic", "coon", "dyke", "paki", "gook", "kike", "chink"]);
// "-tard" coinages (libtard and friends) are the same slur wearing a hat.
const TARD_OK = new Set(["custard", "mustard", "bastard", "dastard", "leotard", "petard", "tardy", "tardis", "tardiness", "bustard", "costard"]);

const LEET: Record<string, string> = { "0": "o", "1": "i", "!": "i", "3": "e", "4": "a", "@": "a", "5": "s", $: "s", "7": "t", "+": "t", "8": "b", "9": "g", "|": "i" };

function unleet(s: string): string {
  let out = "";
  for (const ch of s) out += LEET[ch] ?? ch;
  return out;
}

/** Undo leetspeak, but only inside tokens that mix letters with digits or symbols ("pr1ce", "s3ll", "sel1"). */
function unleetWords(s: string, one: "i" | "l"): string {
  return s
    .split(/(\s+)/)
    .map((w) => {
      if (!/[a-z]/.test(w) || !/[0-9@$!+|]/.test(w)) return w;
      const chars = [...w];
      return chars
        .map((ch, i) => {
          if (ch === "1") return one;
          if (ch === "!") return /[a-z0-9]/.test(chars[i + 1] ?? "") ? "i" : ch;
          return LEET[ch] ?? ch;
        })
        .join("");
    })
    .join("");
}

function squash(s: string): string {
  return unleet(s)
    .replace(/[^a-z]/g, "")
    .replace(/(.)\1+/g, "$1");
}

/** Every reading of the text that the word lists are run against. */
function views(masked: string): string[] {
  const out = new Set<string>();
  const joinSpelled = (s: string) => s.replace(/\b(?:[a-z][ .\-*]){2,}[a-z]\b/g, (m) => m.replace(/[^a-z]/g, ""));
  const dehyphen = (s: string) => s.replace(/([a-z])-(?=[a-z])/g, "$1");
  for (const base of [masked, unleetWords(masked, "i"), unleetWords(masked, "l")]) {
    for (const v of [base, joinSpelled(base), dehyphen(base)]) {
      out.add(v);
      // "buuuy" -> "buy", "mooon" -> "moon"
      out.add(v.replace(/([a-z])\1{2,}/g, "$1"));
      out.add(v.replace(/([a-z])\1{2,}/g, "$1$1"));
    }
  }
  return [...out];
}

// Words whose stretched spellings ("seeellll") survive both collapses above. Compared fully collapsed.
const STRETCH_CORE: Record<string, string> = { buy: "trade_advice", sel: "trade_advice", hold: "trade_advice", hodl: "trade_advice", mon: "price_talk", pump: "price_talk", dump: "price_talk", price: "price_talk", bul: "price_talk", profit: "returns", rich: "returns", win: "returns", fre: "giveaway" };

function slurHits(lower: string): string[] {
  const hits: string[] = [];
  const squashed = squash(lower);
  const words = lower.split(/[^a-z0-9@$!+|]+/).filter(Boolean).map((w) => squash(w));
  for (const stem of SLUR_STEMS) {
    const s = squash(stem);
    if (WORD_ONLY_SLURS.has(stem)) {
      if (words.some((w) => w === s || w === `${s}s`)) hits.push(stem);
    } else if (squashed.includes(s)) {
      hits.push(stem);
    }
  }
  for (const w of words) {
    if (/tard(s|ed|ation)?$/.test(w) && !TARD_OK.has(w) && !TARD_OK.has(w.replace(/s$/, ""))) hits.push("-tard");
    if (w.startsWith("tard") && !TARD_OK.has(w)) hits.push("tard-");
  }
  return hits;
}

/**
 * Status and safety claims. A draft may use one of these words only when it
 * cites an owner note that GRANTS the claim (`note add --claims live,...`,
 * stored in the note's data and covered by its signature). The words in a
 * note, a commit, a pull request or any text this code writes never back a
 * claim: "not audited yet" contains "audited".
 */
const CLAIM_RULES: { id: string; grant: Grant; re: RegExp; why: string }[] = [
  { id: "claim_audited", grant: "audited", re: /\b(?:audit(?:s|ed|ing|ors?)?|security review(?:ed)?|pen[- ]?test(?:ed|ing)?|formally verified)\b/, why: "audit claim" },
  { id: "claim_safe", grant: "safe", re: /\b(?:safe(?:r|st|ly|ty)?|secure(?:d|ly)?|security|rug[- ]?proof|unruggable|can'?t (?:be )?rug(?:ged)?|no rugs?|trustless|bullet[- ]?proof|hack[- ]?proof|legit(?:imate)?|trusted|trustworthy|protected|not a scam|scam[- ]?free|battle[- ]?tested|bug[- ]?free|no bugs|tested|insured|complian(?:t|ce)|legal(?:ly)?|licen[sc]ed)\b/, why: "safety or trust claim" },
  { id: "claim_mainnet", grant: "mainnet", re: /\bmain[- ]?net\b/, why: "mainnet claim" },
  { id: "claim_live", grant: "live", re: /\b(?:live|launched|launching|launch(?:es)? (?:today|now|tomorrow|soon)|is out|now out|out now|available|open(?:ed)? (?:to|for) (?:everyone|everybody|the public|business|all)|production|in prod|up and running|shipped to (?:users|everyone)|ready|public(?:ly)?|beta|v1)\b/, why: "live or launched claim" },
];
const DEPLOYED_RE = /\bdeployed\b/;
const TEST_NETWORK_RE = /\b(?:devnet|test ?net|test network)\b/;

/** Which claim rules a text would trip. Used by tests to prove code-written event text never contains a claim word. */
export function claimWords(text: string): string[] {
  const lower = text.toLowerCase();
  const out = CLAIM_RULES.filter((r) => r.re.test(lower)).map((r) => r.id);
  if (DEPLOYED_RE.test(lower)) out.push("claim_deployed");
  return out;
}

/** Words that may stand right before "coin"/"token". Anything else reads as naming a coin ("the dogbrick coin"). */
const COIN_PREV_OK = new Set(["a", "the", "each", "every", "any", "normal", "fun", "pumpfun", "per", "one", "no", "about", "that", "this", "which", "what", "and", "or", "when", "access", "api", "auth", "github"]);

/** Emoji poomp may use, at most one per post. Rockets, charts, money, gems, hands and symbols are not on it. */
const EMOJI_OK = new Set(["\u{1F9F1}", "\u{1F440}", "\u{1FAE0}", "\u{1F527}", "\u2705", "\u{1F41B}", "\u{1F9EA}", "\u{1F4DD}"]);

/** host + path, lowercase, no scheme, no "www.", no trailing slash. Null when it is not a plain https-able link. */
function normLink(raw: string): { key: string; problem: string | null } | null {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  let problem: string | null = null;
  if (/^http:\/\//i.test(raw)) problem = "not https";
  else if (url.username || url.password || url.port) problem = "odd link";
  else if (url.search || url.hash) problem = "query strings and fragments are not allowed";
  const key = `${url.hostname.toLowerCase().replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}`.toLowerCase();
  return { key, problem };
}

function linkViolations(text: string, ctx: PolicyContext): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  // Exactly these may be linked: the bare site, configured site paths, the repository root,
  // and the link of an event the draft cites. No other path, no subdomain.
  const allowed = new Set<string>([ctx.siteDomain]);
  for (const p of ctx.sitePaths ?? []) allowed.add(`${ctx.siteDomain}${p.replace(/\/+$/, "")}`.toLowerCase());
  if (ctx.githubRepo) allowed.add(`github.com/${ctx.githubRepo.toLowerCase()}`);
  for (const e of ctx.events) {
    const n = e.url ? normLink(e.url) : null;
    if (n && n.problem === null) allowed.add(n.key);
  }
  const candidates = [...(text.match(URL_RE) ?? []), ...(text.match(BARE_DOMAIN_RE) ?? [])];
  for (const raw of candidates) {
    const cleaned = raw.replace(/[),.!?;:'"]+$/, "");
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    const shown = printable(cleaned, 80);
    if (!ctx.allowLinks) {
      out.push(`link: links are switched off (${shown})`);
      continue;
    }
    const n = normLink(cleaned);
    if (!n) out.push(`link: unreadable link (${shown})`);
    else if (n.problem) out.push(`link: ${n.problem} (${shown})`);
    else if (!allowed.has(n.key)) out.push(`link: only ${ctx.siteDomain}, the repository root and the link of a cited event are allowed (${shown})`);
  }
  return out;
}

export function policyCheck(text: string, ctx: PolicyContext): PolicyResult {
  const v: string[] = [];
  const limit = ctx.maxLength ?? X_POST_LIMIT;
  const network = (ctx.network ?? "devnet").toLowerCase();

  if (typeof text !== "string" || text.trim().length === 0) return { ok: false, violations: ["empty: nothing to post"] };
  if (text.length > MAX_SCAN) return { ok: false, violations: [`length: far over the ${limit} limit`] };

  const len = weightedLength(text);
  if (len > limit) v.push(`length: ${len} is over the ${limit} limit`);
  if (/\n{3,}/.test(text) || text.split("\n").length > 6) v.push("format: too many line breaks");

  // Characters. poomp writes plain lowercase ASCII plus at most one emoji from a
  // short list. Letters from other scripts are rejected because they are how
  // look-alike spellings ("\u0440rice" with a Cyrillic p) get past word lists.
  if (/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/.test(text)) v.push("chars: invisible or control characters");
  if (/[^\u0000-\u007F]/.test(text.replace(/[\p{Extended_Pictographic}\u200D\uFE0F\u2018\u2019\u201C\u201D\u2013\u2014\u2026]/gu, ""))) v.push("chars: letters outside plain ASCII");
  if (/[A-Z]{2,}/.test(text.replace(URL_RE, ""))) v.push("voice: poomp does not shout (uppercase run)");
  const emoji = text.match(/\p{Extended_Pictographic}/gu) ?? [];
  if (emoji.length > 1) v.push("emoji: one emoji at most");
  if (emoji.some((e) => !EMOJI_OK.has(e)) || /[\u200D\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}]/u.test(text)) v.push("emoji: not on the short list poomp may use");

  const lower = text.normalize("NFKC").toLowerCase().replace(/[\u2018\u2019]/g, "'");

  // Mentions, hashtags, cashtags, tickers, addresses.
  if (/(^|[^a-z0-9_])@[a-z0-9_]/.test(lower)) v.push("mention: no @mentions");
  if (/(^|[^a-z0-9_&])#[a-z0-9_]/.test(lower)) v.push("hashtag: no hashtags");
  if (/\$[a-z][a-z0-9_]{0,14}/.test(lower)) v.push("cashtag: no cashtags");
  if (/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/.test(text)) v.push("address: looks like a wallet or mint address");
  if (/\b0x[a-f0-9]{8,}\b/.test(lower)) v.push("address: looks like a hex address");
  if (/[a-z][*~^\\|][a-z]/.test(lower)) v.push("obfuscation: a symbol inside a word");

  // Money and return patterns. Any percentage and any "Nx" is rejected: there
  // is no update poomp needs to give that requires one.
  if (/[$\u20AC\u00A3\u00A5\u20BF]\s?\d|\${2,}|\d\s?(?:usd|usdc|usdt|dollars?|bucks|cents?|eur|btc|eth)\b/.test(lower)) v.push("price: money amount");
  if (/\d\s?%|\bpercent\b|\bbps\b|basis points?/.test(lower)) v.push("price: percentage");
  if (/\b\d+(?:[.,]\d+)?\s?x\b|\bx\d+\b/.test(lower)) v.push('price: "Nx" multiple');
  if (/\b\d+(?:[.,]\d+)?\s?[km]\b|\b(?:million|billion|trillion)s?\b/.test(lower)) v.push("price: big-number talk");

  v.push(...linkViolations(lower, ctx));

  // From here on "_" is a space: it is a word character, so "buy_it" would hide from every \b.
  const spaced = lower.replace(/_/g, " ");

  // Word lists, with links (judged above) and the exact product phrases masked out.
  let masked = spaced.replace(URL_RE, " ").replace(BARE_DOMAIN_RE, " ");
  for (const re of ALLOWED_PHRASES) masked = masked.replace(re, " ");
  const all = views(masked);
  for (const rule of RULES) {
    for (const view of all) {
      const m = view.match(rule.re);
      if (m) {
        v.push(`${rule.id}: ${rule.why} ("${m[0]}"${view === masked ? "" : ", disguised"})`);
        break;
      }
    }
  }
  for (const w of masked.split(/[^a-z]+/)) {
    if (!/([a-z])\1{2,}/.test(w)) continue;
    const rule = STRETCH_CORE[w.replace(/([a-z])\1+/g, "$1")];
    if (rule && !v.some((x) => x.startsWith(`${rule}:`))) v.push(`${rule}: stretched spelling ("${w.slice(0, 20)}")`);
  }

  for (const s of slurHits(lower)) v.push(`slur: banned word (${s})`);

  // A coin may not be named or singled out: "coin"/"token" only after a plain determiner.
  for (const m of spaced.replace(/\bpump ?(?:dot ?)?fun\b/g, "pumpfun").matchAll(/([a-z0-9'-]+) +(?:coins?|tokens?)\b/g)) {
    if (!COIN_PREV_OK.has(m[1]!)) {
      v.push(`coin_promo: names or singles out a coin ("${m[0].slice(0, 40)}")`);
      break;
    }
  }

  // "pump fun" may be named, but only next to the fixed disclaimer, and never in a way that reads as being them.
  if (/\bpump ?(?:dot ?)?fun\b/.test(spaced)) {
    if (!/\b(?:not affiliated|unaffiliated)\b/.test(spaced)) v.push('affiliation: names pump fun without saying "not affiliated"');
    const rest = spaced.replace(/\b(?:not affiliated|unaffiliated) with (?:the )?(?:pump ?(?:dot ?)?fun|them)\b/g, " ");
    if (/\b(?:we are|we're|i am|i'm|im|as|with|alongside|from|by|at|team|guys|friends|folks|our|my|the real|part of) (?:the |our |my )?pump ?(?:dot ?)?fun\b|\bpump ?(?:dot ?)?fun(?:'s)? (?:team|guys|friends|folks|crew|devs?|staff|people|launcher)\b/.test(rest)) {
      v.push("affiliation: reads as being pump fun or working with them");
    }
  }

  // Claims that need a grant from a signed owner note.
  const granted = new Set<Grant>();
  for (const e of ctx.events) if (eventSigValid(e, ctx.operatorSecret ?? null)) for (const g of noteGrants(e)) granted.add(g);
  for (const rule of CLAIM_RULES) {
    const m = all.map((view) => view.match(rule.re)).find(Boolean);
    if (!m) continue;
    if (!granted.has(rule.grant)) v.push(`${rule.id}: ${rule.why} without an owner note that grants "${rule.grant}" ("${m[0]}")`);
    else if (rule.grant === "mainnet" && network !== "mainnet") v.push(`${rule.id}: PLATFORM_NETWORK is ${network}, so mainnet cannot be claimed ("${m[0]}")`);
    else if (rule.grant === "live" && network !== "mainnet" && !TEST_NETWORK_RE.test(spaced)) v.push(`${rule.id}: on ${network} a live claim must say it is devnet or a test network ("${m[0]}")`);
  }
  // "deployed" needs a cited deploy event (the structured kind, not its words) or a live grant.
  if (all.some((view) => DEPLOYED_RE.test(view)) && !granted.has("live") && !ctx.events.some((e) => e.source === "render" && e.kind === "deploy_succeeded")) {
    v.push('claim_deployed: says "deployed" without citing a successful deploy event');
  }

  return { ok: v.length === 0, violations: v };
}
