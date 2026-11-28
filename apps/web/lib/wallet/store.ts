// The site's wallet connection, on the Wallet Standard: any wallet that registers itself in the page
// (Phantom, Solflare, Backpack and the rest) shows up here with no adapter per wallet. One store for the
// whole page, read by React through useSyncExternalStore, so the header and the forms always agree.
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { StandardConnectFeature, StandardDisconnectFeature, StandardEventsFeature } from "@wallet-standard/features";
import type { SolanaSignMessageFeature, SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { CONFIG, walletChain } from "@/lib/config";
import { base58Encode } from "@/lib/base58";

type Needed = StandardConnectFeature & SolanaSignTransactionFeature & SolanaSignMessageFeature & Partial<StandardDisconnectFeature & StandardEventsFeature>;

/** What the rest of the site signs with. Bytes in, bytes out: no wallet object leaves this file. */
export type Signer = {
  address: string;
  /** Signs a serialized transaction and returns it serialized, with the wallet's signature in place. */
  signTransaction(transaction: Uint8Array): Promise<Uint8Array>;
  /** Signs a text message and returns the 64-byte signature. */
  signMessage(message: Uint8Array): Promise<Uint8Array>;
};

export type WalletOption = { name: string; icon: string };
export type WalletState = {
  /** False until the browser has looked for wallets, so the server and the first paint agree. */
  ready: boolean;
  options: WalletOption[];
  status: "disconnected" | "connecting" | "connected";
  walletName: string | null;
  address: string | null;
  error: string | null;
};

const SERVER_STATE: WalletState = { ready: false, options: [], status: "disconnected", walletName: null, address: null, error: null };
const REMEMBER_KEY = "bop.wallet";

let state: WalletState = SERVER_STATE;
let wallets: Wallet[] = [];
let current: { wallet: Wallet; account: WalletAccount; off: (() => void) | null } | null = null;
let started = false;
const listeners = new Set<() => void>();

const set = (patch: Partial<WalletState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

const usable = (wallet: Wallet): wallet is Wallet & { features: Needed } =>
  wallet.chains.some((c) => c.startsWith("solana:")) &&
  "standard:connect" in wallet.features && "solana:signTransaction" in wallet.features && "solana:signMessage" in wallet.features;

function refresh(extra: Wallet[] = []) {
  const seen = new Set<string>();
  wallets = [...extra, ...wallets.filter((w) => !extra.includes(w))].filter((w) => usable(w) && !seen.has(w.name) && seen.add(w.name));
  // A wallet's own icon is a data: URI by the standard; anything else is dropped rather than fetched.
  set({ ready: true, options: wallets.map((w) => ({ name: w.name, icon: /^data:image\/(png|svg\+xml|webp|gif);/.test(w.icon) ? w.icon : "" })) });
}

function pickAccount(wallet: Wallet, accounts: readonly WalletAccount[]): WalletAccount | null {
  return accounts.find((a) => a.chains.some((c) => c.startsWith("solana:")) && a.publicKey.length === 32) ?? null;
}

function adopt(wallet: Wallet & { features: Needed }, account: WalletAccount) {
  current?.off?.();
  const off = wallet.features["standard:events"]?.on("change", ({ accounts }) => {
    if (!accounts || current?.wallet !== wallet) return;
    const next = pickAccount(wallet, accounts);
    if (!next) return drop();
    current = { ...current, account: next };
    set({ address: base58Encode(Uint8Array.from(next.publicKey)) });
  }) ?? null;
  current = { wallet, account, off };
  try { window.localStorage.setItem(REMEMBER_KEY, wallet.name); } catch { /* private mode: nothing to remember */ }
  set({ status: "connected", walletName: wallet.name, address: base58Encode(Uint8Array.from(account.publicKey)), error: null });
}

function drop() {
  current?.off?.();
  current = null;
  try { window.localStorage.removeItem(REMEMBER_KEY); } catch { /* nothing stored */ }
  set({ status: "disconnected", walletName: null, address: null });
}

/** Looks for wallets once, in the browser. Safe to call from every component that uses the wallet. */
export function startWallets() {
  if (started || typeof window === "undefined" || !CONFIG.chain) return;
  started = true;
  const registry = getWallets();
  wallets = [...registry.get()];
  refresh();
  registry.on("register", (...added) => { wallets = [...wallets, ...added]; refresh(); reconnect(); });
  registry.on("unregister", (...gone) => {
    wallets = wallets.filter((w) => !gone.includes(w));
    if (current && gone.includes(current.wallet)) drop();
    refresh();
  });
  // The test wallet exists only in a localnet build. In every other build "bop-test-wallet" is an empty stub and
  // BOP_TEST_WALLET is "off" (both set in next.config.ts), so its code is not in the bundle at all.
  // scripts/check-no-test-wallet.mjs proves it on a finished build.
  if (process.env.BOP_TEST_WALLET === "on") {
    void import("bop-test-wallet").then(({ createTestWallet }) => {
      const test = createTestWallet();
      if (test) { refresh([test]); reconnect(); }
    });
  }
  reconnect();
}

let reconnecting = false;
/** Comes back to the wallet used last time, without opening it. A wallet that wants a click stays disconnected. */
function reconnect() {
  if (current || reconnecting) return;
  let name: string | null = null;
  try { name = window.localStorage.getItem(REMEMBER_KEY); } catch { /* nothing stored */ }
  const wallet = wallets.find((w) => w.name === name);
  if (!wallet || !usable(wallet)) return;
  reconnecting = true;
  wallet.features["standard:connect"].connect({ silent: true })
    .then(({ accounts }) => {
      const account = pickAccount(wallet, accounts.length ? accounts : wallet.accounts);
      if (account && !current) adopt(wallet, account);
    })
    .catch(() => { /* it wants a click: stay disconnected */ })
    .finally(() => { reconnecting = false; });
}

export async function connectWallet(name: string): Promise<void> {
  const wallet = wallets.find((w) => w.name === name);
  if (!wallet || !usable(wallet)) return set({ error: "That wallet is no longer in this browser." });
  set({ status: "connecting", error: null });
  try {
    const { accounts } = await wallet.features["standard:connect"].connect();
    const account = pickAccount(wallet, accounts.length ? accounts : wallet.accounts);
    if (!account) throw new Error("The wallet connected but shared no Solana account.");
    adopt(wallet, account);
  } catch (error) {
    const said = error instanceof Error ? error.message : "The wallet did not connect.";
    set({ status: "disconnected", error: /reject|denied|cancel|declin/i.test(said) ? "You closed the wallet without connecting. Nothing happened." : `The wallet did not connect: ${said.slice(0, 200)}` });
  }
}

export async function disconnectWallet(): Promise<void> {
  const held = current;
  drop();
  try { await (held?.wallet.features as Needed | undefined)?.["standard:disconnect"]?.disconnect(); } catch { /* already gone */ }
}

export const clearWalletError = () => { if (state.error) set({ error: null }); };

/** The connected wallet as a signer, or null. Checked again at call time, so a wallet that left cannot sign. */
export function getSigner(): Signer | null {
  if (!current || !CONFIG.cluster) return null;
  const { wallet, account } = current;
  const features = wallet.features as Needed;
  const chain = walletChain(CONFIG.cluster);
  return {
    address: base58Encode(Uint8Array.from(account.publicKey)),
    async signTransaction(transaction) {
      // A wallet that does not list this chain (few list localnet) is asked without one and uses its own setting.
      const [out] = await features["solana:signTransaction"].signTransaction({ account, transaction, ...(wallet.chains.includes(chain) ? { chain } : {}) });
      if (!out?.signedTransaction) throw new Error("The wallet returned no signed transaction.");
      return Uint8Array.from(out.signedTransaction);
    },
    async signMessage(message) {
      const [out] = await features["solana:signMessage"].signMessage({ account, message });
      if (!out?.signature || out.signature.length !== 64) throw new Error("The wallet returned no signature.");
      if (out.signedMessage.length !== message.length || out.signedMessage.some((b, i) => b !== message[i])) throw new Error("The wallet signed a different message than the one it was shown.");
      return Uint8Array.from(out.signature);
    },
  };
}

export const walletStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  getSnapshot: () => state,
  getServerSnapshot: () => SERVER_STATE,
};
