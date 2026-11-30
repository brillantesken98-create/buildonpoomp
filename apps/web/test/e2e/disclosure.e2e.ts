// End to end, against the LOCAL dev stack (scripts/dev-stack.sh start: validator, database, keeper) and the site
// (port 3331 unless NEXT_PUBLIC_SITE_URL says otherwise): after a launch, GET /api/disclosure?mint= is the panel
// @bop/sdk's getDisclosure reads from the chain (diffDisclosure finds nothing), and the panel the launch form made
// before signing (lib/disclosure.ts fromForm) is that panel too.
//   set -a && . ../../.dev-stack/web.env && set +a
//   npx esbuild test/e2e/disclosure.e2e.ts --bundle --platform=node --format=esm --packages=external --tsconfig=tsconfig.json --log-level=warning --outfile=.e2e-out/disclosure.e2e.mjs
//   node --test --test-concurrency=1 .e2e-out/disclosure.e2e.mjs
// (bundled to ES modules first, because @bop/sdk is ESM only and this package is not)
// Refuses anything that is not localnet on this machine. Nothing here reads a key file: every wallet is made in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, VersionedTransaction } from "@solana/web3.js";
import { OFFCHAIN_CODES, diffDisclosure, getDisclosure, type Disclosure } from "@bop/sdk";
import sharp from "sharp";
import { CONFIG } from "../../lib/config";
import { executeLaunch, prepareLaunch, type Deps } from "../../lib/chain/launch";
import { checkDisclosure } from "../../lib/chain/disclosure";
import { FINE, GROUP_LINE, factKey, fromForm, panelView, type DisclosureEnvelope } from "../../lib/disclosure";
import { DEFAULT_SPLIT, type LaunchInput } from "../../lib/launch";
import { NO_EXTRAS } from "../../lib/launch-extras";
import type { Signer } from "../../lib/wallet/store";

if (CONFIG.cluster !== "localnet" || !CONFIG.rpcUrl || !CONFIG.programId) throw new Error("load .dev-stack/web.env first: this test only runs on localnet");
const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3331";
if (!["localhost", "127.0.0.1"].includes(new URL(SITE).hostname)) throw new Error("the site under test must be on this machine");
const conn = new Connection(CONFIG.rpcUrl, "confirmed");
{
  const probe = await fetch(`${SITE}/api/disclosure?mint=x`).catch(() => null);
  if (!probe) throw new Error(`no site is answering on ${SITE}: build and start it with .dev-stack/web.env first`);
  if (probe.status !== 400) throw new Error(`the site on ${SITE} has no /api/disclosure (a junk mint got ${probe.status}, expected 400): rebuild it from this tree`);
}
const programId = new PublicKey(CONFIG.programId);
const show = (value: unknown) => JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The key rows a chain read can have: no keeper row, and no "keeper" among the roles an address also holds (as diffDisclosure compares them). */
const chainKeys = (d: Disclosure) => d.keys.filter((key) => key.role !== "keeper").map((key) => ({ ...key, sameAs: key.sameAs.filter((r) => r !== "keeper") }));

async function funded(sol: number): Promise<Keypair> {
  const k = Keypair.generate();
  const sig = await conn.requestAirdrop(k.publicKey, Math.round(sol * LAMPORTS_PER_SOL));
  await conn.confirmTransaction({ signature: sig, ...(await conn.getLatestBlockhash()) }, "confirmed");
  return k;
}
/** A wallet made of a keypair that lives in this process only. */
function walletOf(k: Keypair): Signer {
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(k.secretKey.slice(0, 32))]);
  const key = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  return {
    address: k.publicKey.toBase58(),
    async signTransaction(bytes: Uint8Array) { const tx = VersionedTransaction.deserialize(bytes); tx.sign([k]); return tx.serialize(); },
    async signMessage(message: Uint8Array) { return new Uint8Array(sign(null, message, key)); },
  };
}
const upload: Deps["upload"] = async (form) => {
  const r = await fetch(`${SITE}/api/metadata`, { method: "POST", body: form });
  const body = (await r.json()) as { uri?: string; error?: string };
  if (!r.ok || !body.uri) throw new Error(`upload ${r.status}: ${body.error}`);
  return { uri: body.uri };
};
let pictures = 0;
async function picture(): Promise<File> {
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 90, g: 60 + pictures++ * 40, b: 200 } } }).png().toBuffer();
  return new File([new Uint8Array(png)], "coin.png", { type: "image/png" });
}
async function launch(k: Keypair, over: Partial<LaunchInput> = {}): Promise<{ input: LaunchInput; mint: string; feeBps: number }> {
  const input: LaunchInput = { name: `fine print ${pictures}`, symbol: "FINE", description: "made by apps/web/test/e2e/disclosure", image: await picture(), split: DEFAULT_SPLIT, locked: true, payoutWallet: k.publicKey.toBase58(), devBuy: null, extras: NO_EXTRAS, ...over };
  const priced = await prepareLaunch(input, k.publicKey.toBase58());
  assert.ok(priced.ok, show(priced));
  const out = await executeLaunch(input, walletOf(k), priced.session, () => {}, { upload });
  assert.ok(out.ok, show(out));
  assert.ok(priced.session.quote.platformFeeBps !== null, "the launch was priced with a platform fee read from the chain");
  return { input, mint: out.mint, feeBps: priced.session.quote.platformFeeBps };
}

type Answer = { status: number; body: DisclosureEnvelope & { error?: string }; cache: string | null };
async function ask(mint: string): Promise<Answer> {
  const r = await fetch(`${SITE}/api/disclosure?mint=${mint}`);
  return { status: r.status, body: (await r.json()) as Answer["body"], cache: r.headers.get("cache-control") };
}
/**
 * The route's answer once the keeper has written the coin and the route agrees with the chain. The keeper's
 * discover pass runs every few seconds on the dev stack and the site keeps a read for 20 seconds, so this waits.
 */
async function settled(mint: string): Promise<{ answer: Answer; chain: Disclosure }> {
  let last = "nothing asked yet";
  for (let n = 0; n < 60; n++) {
    const answer = await ask(mint);
    if (answer.status === 200) {
      const chain = await getDisclosure(conn, { programId, mint: new PublicKey(mint), cluster: answer.body.disclosure.cluster, preview: true });
      assert.ok(chain, "the chain has the vault");
      const differences = diffDisclosure(answer.body.disclosure, chain);
      if (differences.length === 0) return { answer, chain };
      last = `differs: ${show(differences)}`;
    } else {
      last = `${answer.status} ${answer.body.error ?? ""}`;
    }
    await sleep(3_000);
  }
  return assert.fail(`/api/disclosure never agreed with the chain for ${mint}. Last: ${last}`);
}

test("a junk mint is refused and an unknown one has no panel; both answers carry the cluster and the notice", async () => {
  for (const [mint, status, error] of [["x", 400, FINE.apiBadMint], [Keypair.generate().publicKey.toBase58(), 404, FINE.apiNone]] as const) {
    const answer = await ask(mint);
    assert.equal(answer.status, status);
    assert.deepEqual([answer.body.cluster, answer.body.notice, answer.body.preview, answer.body.error], ["localnet", "Not affiliated with pump.fun", "devnet preview", error]);
    assert.equal(answer.cache, "no-store");
  }
});

test("after a default launch: /api/disclosure equals getDisclosure, and the form's panel was that panel", async () => {
  const k = await funded(5);
  const { input, mint, feeBps } = await launch(k);
  const { answer, chain } = await settled(mint);
  assert.deepEqual([answer.body.cluster, answer.body.notice, answer.body.preview], ["localnet", "Not affiliated with pump.fun", "devnet preview"]);
  const page = answer.body.disclosure;
  assert.deepEqual([page.schema, page.mint, page.programId, page.state, page.locked], [1, mint, programId.toBase58(), "active", true]);
  // the keys are the chain's, each with the kind of account behind it
  assert.deepEqual(chainKeys(page), chainKeys(chain));
  const launcher = page.keys.find((key) => key.role === "launcher");
  assert.deepEqual([launcher?.address, launcher?.kind, launcher?.sameAs.filter((r) => r !== "keeper")], [k.publicKey.toBase58(), "wallet", ["creator_wallet", "team"]]);
  // the keeper's own lines are there, and they are the only ones a chain read does not have
  assert.ok(page.facts.some((f) => f.code === "keeper_seen" || f.code === "keeper_silent"), "the keeper's heartbeat was read");
  assert.deepEqual(page.facts.filter((f) => !OFFCHAIN_CODES.includes(f.code)), chain.facts.filter((f) => !OFFCHAIN_CODES.includes(f.code)));

  // what the review printed before signing: the same lines in the same order, and every figure the form could know
  const form = fromForm(input, { platformFeeBps: feeBps, launcher: k.publicKey.toBase58(), cluster: page.cluster, preview: true, now: page.readAt });
  const real = chain.facts.filter((f) => !OFFCHAIN_CODES.includes(f.code));
  assert.deepEqual(form.facts.map((f) => `${f.group}/${factKey(f)}`), real.map((f) => `${f.group}/${factKey(f)}`));
  for (const [n, fact] of form.facts.entries()) {
    for (const [name, value] of Object.entries(fact.values)) {
      if (value === null || name === "days" || (fact.code === "upgradeable" && name === "authorityKnown")) continue;
      assert.deepEqual(value, real[n].values[name], `${fact.code}.${name}`);
    }
  }
  const ctx = { symbol: "FINE", unit: "SOL", crank: CONFIG.crank };
  const said = (d: Disclosure) => panelView(d, ctx).groups.flatMap((g) => g.lines.filter((l) => l.code === null || !OFFCHAIN_CODES.includes(l.code)).map((l) => l.text));
  // the sentences differ only where the chain knows more than a form can: the upgrade key was read (its own line, and the pointer to its row)
  const formLines = said(form);
  const pageLines = said(page);
  assert.equal(formLines.length, pageLines.length);
  assert.deepEqual(formLines.filter((l, n) => l !== pageLines[n]), [GROUP_LINE.enforcedWhileCodeUnread, formLines.find((l) => /upgrade key could not be read here/.test(l))]);

  // the browser's own check, through the same module the button loads
  const checked = await checkDisclosure(page);
  assert.ok(checked.ok && checked.differences.length === 0 && checked.slot > 0, show(checked));
  // and it does find a difference when the page is wrong
  const wrong = await checkDisclosure({ ...page, locked: false, facts: page.facts.filter((f) => f.code !== "split_locked") });
  assert.ok(wrong.ok && wrong.differences.some((d) => d.code === "locked") && wrong.differences.some((d) => d.code === "fact:split_locked"), show(wrong));
  // a mint with no vault is told apart from a chain that cannot be read
  assert.deepEqual(await checkDisclosure({ ...page, mint: Keypair.generate().publicKey.toBase58() }), { ok: false, why: "no-vault" });
});

test("a held share, the early rule and the stall rule: the route still equals the chain, and nothing is called permanent while the share is open", async () => {
  const k = await funded(5);
  const extras = { ...NO_EXTRAS, team: [{ wallet: k.publicKey.toBase58(), bps: 7500 }, { wallet: "", bps: 2500, held: true as const }], claimDays: 90, early: { windowSlots: 10 }, stallDays: 30 };
  const { mint } = await launch(k, { extras });
  const { answer, chain } = await settled(mint);
  const page = answer.body.disclosure;
  const codes = page.facts.map((f) => f.code);
  for (const code of ["team_locked_except_held", "held_share_open", "early_rule", "early_rule_operator", "stall_on"] as const) assert.ok(codes.includes(code), code);
  for (const code of ["split_locked", "team_locked", "payout_recipients_fixed"] as const) assert.ok(!codes.includes(code), `${code} is not said while a held share is open`);
  assert.deepEqual(page.keys.filter((key) => key.role === "team").map((key) => key.held), [null, "open"]);
  assert.deepEqual(chainKeys(page), chainKeys(chain));
  for (const line of panelView(page, { symbol: "FINE", unit: "SOL", crank: false }).groups.flatMap((g) => g.lines)) assert.doesNotMatch(line.text, /permanent|no way to change|undefined|NaN/, line.text);
});
