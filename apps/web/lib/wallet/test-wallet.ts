// DEV ONLY. A wallet for automated checks on the local test bed: a keypair made in memory when you
// connect, funded by a localnet airdrop, signing without a prompt. It exists only when the site is built
// for localnet AND the page is served from this machine. next.config.ts resolves "bop-test-wallet" to this
// file in a localnet build only; every other build gets test-wallet.off.ts and does not contain this code.
// The marker below is what scripts/check-no-test-wallet.mjs searches a build for.
import { Connection, Keypair, LAMPORTS_PER_SOL, VersionedTransaction } from "@solana/web3.js";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import { CONFIG, clusterMismatch, testWalletAllowed } from "@/lib/config";

export const TEST_WALLET_MARKER = "bop-test-wallet-localnet-only-marker";
export const TEST_WALLET_NAME = "test wallet (localnet only)";

/** Knobs an automated check can turn from the page: window.__bopTestWallet. */
type Hooks = { marker: string; airdropSol: number; rejectNext: number; address: string | null };

const ICON = `data:image/svg+xml;base64,${typeof btoa === "function" ? btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#e5a93b"/><path d="M8 10h16v4H18v10h-4V14H8z" fill="#121512"/></svg>') : ""}` as const;

class Rejected extends Error {
  code = 4001;
  constructor() { super("User rejected the request."); this.name = "WalletSignError"; }
}

export function createTestWallet(): Wallet | null {
  if (typeof window === "undefined" || !testWalletAllowed(process.env.NEXT_PUBLIC_CLUSTER, window.location.hostname)) return null;
  if (CONFIG.cluster !== "localnet" || !CONFIG.rpcUrl) return null;
  const rpcUrl = CONFIG.rpcUrl;
  const hooks: Hooks = { marker: TEST_WALLET_MARKER, airdropSol: 10, rejectNext: 0, address: null };
  (window as unknown as { __bopTestWallet: Hooks }).__bopTestWallet = hooks;

  let keypair: Keypair | null = null;
  let accounts: WalletAccount[] = [];
  const refuse = () => {
    if (hooks.rejectNext > 0) {
      hooks.rejectNext -= 1;
      throw new Rejected();
    }
  };
  const held = () => {
    if (!keypair) throw new Error("The test wallet is not connected.");
    return keypair;
  };

  return {
    version: "1.0.0",
    name: TEST_WALLET_NAME,
    icon: ICON,
    chains: ["solana:localnet"],
    get accounts() { return accounts; },
    features: {
      "standard:connect": {
        version: "1.0.0",
        connect: async (input?: { silent?: boolean }) => {
          // Never comes back on its own: a new page load is a new, empty wallet until someone connects it.
          if (input?.silent) return { accounts };
          if (!keypair) {
            const connection = new Connection(rpcUrl, "confirmed");
            const wrong = clusterMismatch("localnet", await connection.getGenesisHash());
            if (wrong) throw new Error(wrong);
            const fresh = Keypair.generate();
            if (hooks.airdropSol > 0) {
              const signature = await connection.requestAirdrop(fresh.publicKey, Math.round(hooks.airdropSol * LAMPORTS_PER_SOL));
              await connection.confirmTransaction({ signature, ...(await connection.getLatestBlockhash()) }, "confirmed");
            }
            keypair = fresh;
            hooks.address = fresh.publicKey.toBase58();
            accounts = [{ address: hooks.address, publicKey: fresh.publicKey.toBytes(), chains: ["solana:localnet"], features: ["solana:signTransaction", "solana:signMessage"] }];
          }
          return { accounts };
        },
      },
      "standard:disconnect": {
        version: "1.0.0",
        disconnect: async () => { keypair = null; accounts = []; hooks.address = null; },
      },
      "solana:signTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0],
        signTransaction: async (...inputs: { transaction: Uint8Array }[]) => {
          refuse();
          return inputs.map(({ transaction }) => {
            const tx = VersionedTransaction.deserialize(transaction);
            tx.sign([held()]);
            return { signedTransaction: tx.serialize() };
          });
        },
      },
      "solana:signMessage": {
        version: "1.1.0",
        signMessage: async (...inputs: { message: Uint8Array }[]) => {
          refuse();
          // Ed25519 through the browser's own crypto: the 32-byte seed wrapped as a PKCS#8 key.
          const seed = held().secretKey.slice(0, 32);
          const pkcs8 = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20, ...seed]);
          const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
          return Promise.all(inputs.map(async ({ message }) => ({
            signedMessage: message,
            signature: new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, message as BufferSource)),
            signatureType: "ed25519" as const,
          })));
        },
      },
    },
  };
}
