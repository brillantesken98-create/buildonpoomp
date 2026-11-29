// Which cluster this build talks to, read from the environment once. Safe to import anywhere:
// it only reads NEXT_PUBLIC_* values, which Next.js writes into the bundle at build time.
// With nothing set the site is the preview it has always been: no wallet, no chain, nothing signed.
import { isAddress } from "./base58";

export type Cluster = "localnet" | "devnet" | "mainnet-beta";
export const CLUSTERS: readonly Cluster[] = ["localnet", "devnet", "mainnet-beta"];

/** The value NEXT_PUBLIC_MAINNET_APPROVED must hold before this code will talk to mainnet. The owner has not set it. */
export const MAINNET_APPROVAL_PHRASE = "the-owner-approved-mainnet";

export const GENESIS_HASH = {
  "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  testnet: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
} as const;

export type PublicEnv = {
  NEXT_PUBLIC_CLUSTER?: string;
  NEXT_PUBLIC_RPC_URL?: string;
  NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID?: string;
  NEXT_PUBLIC_LOOKUP_TABLE?: string;
  NEXT_PUBLIC_LAUNCH_ENABLED?: string;
  NEXT_PUBLIC_CRANK_ENABLED?: string;
  NEXT_PUBLIC_MAINNET_APPROVED?: string;
  NEXT_PUBLIC_SITE_URL?: string;
};

export type SiteConfig = {
  /** Null when no cluster is configured, or when the configuration is refused. */
  cluster: Cluster | null;
  rpcUrl: string | null;
  programId: string | null;
  lookupTable: string | null;
  /** Origin that serves this site and its metadata files, no trailing slash. */
  siteUrl: string;
  /** True when the wallet and chain features may load at all. */
  chain: boolean;
  /** True when the launch form may sign and send. */
  launch: boolean;
  /**
   * True when the site may offer the public crank steps (collect, buy back and burn, pay out, settle a hold, expire a
   * held share) as buttons a visitor's own wallet signs. Off by default and needs a cluster: with it off the site says
   * so and names the command line tool instead. It never changes what any wallet may send with the SDK.
   */
  crank: boolean;
  /** Why chain or launch is off, for logs and tests. Never shown as a promise. */
  reason: string | null;
};

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
export const isLocalHost = (hostname: string) => LOCAL_HOSTS.includes(hostname);

const clean = (v: string | undefined) => (v ?? "").trim();

/** Every rule about what the environment may switch on. Pure, so each refusal has a test. */
export function resolveConfig(env: PublicEnv): SiteConfig {
  const siteUrl = (clean(env.NEXT_PUBLIC_SITE_URL) || "https://buildonpoomp.fun").replace(/\/+$/, "");
  const off = (reason: string | null): SiteConfig => ({ cluster: null, rpcUrl: null, programId: null, lookupTable: null, siteUrl, chain: false, launch: false, crank: false, reason });

  const cluster = clean(env.NEXT_PUBLIC_CLUSTER);
  if (!cluster) return off(null);
  if (!(CLUSTERS as readonly string[]).includes(cluster)) return off(`NEXT_PUBLIC_CLUSTER must be localnet, devnet or mainnet-beta, got "${cluster}"`);

  // The owner has not approved mainnet. Without the exact phrase, a mainnet configuration switches nothing on.
  if (cluster === "mainnet-beta" && clean(env.NEXT_PUBLIC_MAINNET_APPROVED) !== MAINNET_APPROVAL_PHRASE) {
    return off("mainnet-beta is refused: NEXT_PUBLIC_MAINNET_APPROVED is not set to the approval phrase");
  }

  const rpcUrl = clean(env.NEXT_PUBLIC_RPC_URL);
  let rpc: URL;
  try {
    rpc = new URL(rpcUrl);
    if (rpc.protocol !== "http:" && rpc.protocol !== "https:") throw new Error("protocol");
  } catch {
    return off("NEXT_PUBLIC_RPC_URL must be an http(s) URL");
  }
  if (cluster === "localnet" && !isLocalHost(rpc.hostname)) return off("localnet needs an RPC on this machine (localhost, 127.0.0.1 or [::1])");
  if (cluster !== "localnet" && isLocalHost(rpc.hostname)) return off(`${cluster} cannot use an RPC on this machine`);
  // A second lock on top of the genesis-hash check made before anything is signed.
  if (cluster !== "mainnet-beta" && /mainnet/i.test(rpc.hostname)) return off(`${cluster} is configured with an RPC whose name says mainnet`);

  const programId = clean(env.NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID);
  if (!isAddress(programId)) return off("NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID is not a Solana address");
  const lookupTable = clean(env.NEXT_PUBLIC_LOOKUP_TABLE);
  if (lookupTable && !isAddress(lookupTable)) return off("NEXT_PUBLIC_LOOKUP_TABLE is not a Solana address");

  const launch = clean(env.NEXT_PUBLIC_LAUNCH_ENABLED) === "true";
  // A new feature is off until the exact word says so, like every other switch here.
  const crank = clean(env.NEXT_PUBLIC_CRANK_ENABLED) === "true";
  return { cluster: cluster as Cluster, rpcUrl, programId, lookupTable: lookupTable || null, siteUrl, chain: true, launch, crank, reason: launch ? null : "NEXT_PUBLIC_LAUNCH_ENABLED is not \"true\"" };
}

// Each name is written out in full: Next.js replaces these exact expressions at build time.
export const CONFIG: SiteConfig = resolveConfig({
  NEXT_PUBLIC_CLUSTER: process.env.NEXT_PUBLIC_CLUSTER,
  NEXT_PUBLIC_RPC_URL: process.env.NEXT_PUBLIC_RPC_URL,
  NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID: process.env.NEXT_PUBLIC_BOP_VAULT_PROGRAM_ID,
  NEXT_PUBLIC_LOOKUP_TABLE: process.env.NEXT_PUBLIC_LOOKUP_TABLE,
  NEXT_PUBLIC_LAUNCH_ENABLED: process.env.NEXT_PUBLIC_LAUNCH_ENABLED,
  NEXT_PUBLIC_CRANK_ENABLED: process.env.NEXT_PUBLIC_CRANK_ENABLED,
  NEXT_PUBLIC_MAINNET_APPROVED: process.env.NEXT_PUBLIC_MAINNET_APPROVED,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
});

/** The Wallet Standard chain id for a cluster. */
export const walletChain = (cluster: Cluster) => (cluster === "mainnet-beta" ? "solana:mainnet" : cluster === "devnet" ? "solana:devnet" : "solana:localnet");

/**
 * Checks the genesis hash an RPC reports against the configured cluster. This is the lock that holds even if
 * the RPC URL lies about what it is: a cluster that is not the one configured gets nothing signed.
 */
export function clusterMismatch(cluster: Cluster, genesisHash: string): string | null {
  if (cluster === "mainnet-beta") return genesisHash === GENESIS_HASH["mainnet-beta"] ? null : "This site is set to mainnet, but its RPC is a different network.";
  if (genesisHash === GENESIS_HASH["mainnet-beta"]) return "This site is not set to mainnet, but its RPC is mainnet. Nothing will be signed.";
  if (cluster === "devnet") return genesisHash === GENESIS_HASH.devnet ? null : "This site is set to devnet, but its RPC is a different network.";
  return genesisHash === GENESIS_HASH.devnet || genesisHash === GENESIS_HASH.testnet ? "This site is set to localnet, but its RPC is a public network." : null;
}

/** The dev-only test wallet exists on localnet, on a page served from this machine, and nowhere else. */
export const testWalletAllowed = (cluster: string | null | undefined, hostname: string) => cluster === "localnet" && isLocalHost(hostname);
