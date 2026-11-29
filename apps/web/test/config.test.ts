import { test } from "node:test";
import assert from "node:assert/strict";
import { GENESIS_HASH, MAINNET_APPROVAL_PHRASE, clusterMismatch, resolveConfig, testWalletAllowed, walletChain } from "../lib/config";

const PROGRAM = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const local = { NEXT_PUBLIC_CLUSTER: "localnet", NEXT_PUBLIC_RPC_URL: "http://127.0.0.1:8899", NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID: PROGRAM, NEXT_PUBLIC_LAUNCH_ENABLED: "true" };

test("nothing set: the preview site, nothing switched on, no complaint", () => {
  const c = resolveConfig({});
  assert.deepEqual([c.cluster, c.chain, c.launch, c.crank, c.reason], [null, false, false, false, null]);
  assert.equal(c.siteUrl, "https://buildonpoomp.fun");
});

test("localnet with everything set switches chain and launch on", () => {
  const c = resolveConfig({ ...local, NEXT_PUBLIC_LOOKUP_TABLE: PROGRAM, NEXT_PUBLIC_SITE_URL: "http://localhost:3331/" });
  assert.deepEqual([c.cluster, c.chain, c.launch, c.lookupTable, c.siteUrl], ["localnet", true, true, PROGRAM, "http://localhost:3331"]);
});

test("launch stays off unless NEXT_PUBLIC_LAUNCH_ENABLED is exactly true", () => {
  for (const v of [undefined, "", "1", "TRUE", "yes", "false"]) {
    const c = resolveConfig({ ...local, NEXT_PUBLIC_LAUNCH_ENABLED: v });
    assert.deepEqual([c.chain, c.launch], [true, false], String(v));
  }
});

// The public cranks of version 3 are a new feature, so they are off until the exact word says otherwise, and they
// need a cluster: there is nothing for a wallet to sign on a build with no chain.
test("the crank buttons stay off unless NEXT_PUBLIC_CRANK_ENABLED is exactly true, and need a cluster", () => {
  for (const v of [undefined, "", "1", "TRUE", "yes", "false", "True"]) {
    assert.equal(resolveConfig({ ...local, NEXT_PUBLIC_CRANK_ENABLED: v }).crank, false, String(v));
  }
  assert.equal(resolveConfig({ ...local, NEXT_PUBLIC_CRANK_ENABLED: "true" }).crank, true);
  // Without a cluster, and on a configuration that is refused, nothing is switched on whatever the flag says.
  assert.equal(resolveConfig({ NEXT_PUBLIC_CRANK_ENABLED: "true" }).crank, false);
  assert.equal(resolveConfig({ ...local, NEXT_PUBLIC_CLUSTER: "mainnet-beta", NEXT_PUBLIC_RPC_URL: "https://api.mainnet-beta.solana.com", NEXT_PUBLIC_CRANK_ENABLED: "true" }).crank, false);
  // The crank flag is its own switch: it does not turn launching on, and launching does not turn it on.
  assert.deepEqual([resolveConfig({ ...local, NEXT_PUBLIC_CRANK_ENABLED: "true", NEXT_PUBLIC_LAUNCH_ENABLED: "false" }).launch, resolveConfig({ ...local }).crank], [false, false]);
});

test("mainnet-beta is refused without the approval phrase, whatever else is set", () => {
  const main = { ...local, NEXT_PUBLIC_CLUSTER: "mainnet-beta", NEXT_PUBLIC_RPC_URL: "https://api.mainnet-beta.solana.com" };
  for (const v of [undefined, "", "true", "1", "yes", "approved"]) {
    const c = resolveConfig({ ...main, NEXT_PUBLIC_MAINNET_APPROVED: v });
    assert.deepEqual([c.cluster, c.chain, c.launch, c.rpcUrl, c.programId], [null, false, false, null, null], String(v));
    assert.match(c.reason ?? "", /mainnet-beta is refused/);
  }
  const ok = resolveConfig({ ...main, NEXT_PUBLIC_MAINNET_APPROVED: MAINNET_APPROVAL_PHRASE });
  assert.deepEqual([ok.cluster, ok.chain], ["mainnet-beta", true]);
});

test("a cluster that does not match its RPC is refused", () => {
  assert.match(resolveConfig({ ...local, NEXT_PUBLIC_RPC_URL: "https://api.devnet.solana.com" }).reason ?? "", /localnet needs an RPC on this machine/);
  assert.match(resolveConfig({ ...local, NEXT_PUBLIC_CLUSTER: "devnet" }).reason ?? "", /cannot use an RPC on this machine/);
  assert.match(resolveConfig({ ...local, NEXT_PUBLIC_CLUSTER: "devnet", NEXT_PUBLIC_RPC_URL: "https://api.mainnet-beta.solana.com" }).reason ?? "", /says mainnet/);
  assert.equal(resolveConfig({ ...local, NEXT_PUBLIC_CLUSTER: "devnet", NEXT_PUBLIC_RPC_URL: "https://api.devnet.solana.com" }).chain, true);
});

test("bad values are refused, not guessed", () => {
  assert.match(resolveConfig({ ...local, NEXT_PUBLIC_CLUSTER: "mainnet" }).reason ?? "", /must be localnet, devnet or mainnet-beta/);
  assert.match(resolveConfig({ ...local, NEXT_PUBLIC_RPC_URL: "ftp://x" }).reason ?? "", /http\(s\)/);
  assert.match(resolveConfig({ ...local, NEXT_PUBLIC_RPC_URL: undefined }).reason ?? "", /http\(s\)/);
  assert.match(resolveConfig({ ...local, NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID: "nope" }).reason ?? "", /PROGRAM_ID/);
  assert.match(resolveConfig({ ...local, NEXT_PUBLIC_LOOKUP_TABLE: "nope" }).reason ?? "", /LOOKUP_TABLE/);
});

test("the genesis hash decides, not the URL", () => {
  assert.match(clusterMismatch("localnet", GENESIS_HASH.devnet) ?? "", /public network/);
  assert.match(clusterMismatch("localnet", GENESIS_HASH["mainnet-beta"]) ?? "", /is mainnet/);
  assert.match(clusterMismatch("devnet", GENESIS_HASH["mainnet-beta"]) ?? "", /is mainnet/);
  assert.match(clusterMismatch("devnet", "SomeLocalGenesisHash") ?? "", /different network/);
  assert.equal(clusterMismatch("devnet", GENESIS_HASH.devnet), null);
  assert.equal(clusterMismatch("localnet", "SomeLocalGenesisHash"), null);
  assert.equal(clusterMismatch("mainnet-beta", GENESIS_HASH["mainnet-beta"]), null);
  assert.match(clusterMismatch("mainnet-beta", GENESIS_HASH.devnet) ?? "", /different network/);
});

test("the test wallet: localnet and a local page, nothing else", () => {
  assert.equal(testWalletAllowed("localnet", "localhost"), true);
  assert.equal(testWalletAllowed("localnet", "127.0.0.1"), true);
  for (const [cluster, host] of [["localnet", "buildonpoomp.fun"], ["localnet", "localhost.evil.com"], ["devnet", "localhost"], ["mainnet-beta", "localhost"], [undefined, "localhost"], [null, "127.0.0.1"], ["", "localhost"]] as const) {
    assert.equal(testWalletAllowed(cluster, host), false, `${cluster} ${host}`);
  }
  assert.deepEqual([walletChain("localnet"), walletChain("devnet"), walletChain("mainnet-beta")], ["solana:localnet", "solana:devnet", "solana:mainnet"]);
});
