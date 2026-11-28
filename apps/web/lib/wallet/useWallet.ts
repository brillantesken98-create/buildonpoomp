"use client";
import { useEffect, useSyncExternalStore } from "react";
import { startWallets, walletStore, type WalletState } from "./store";

/** The wallet connection, the same in every component that asks. */
export function useWallet(): WalletState {
  useEffect(() => { startWallets(); }, []);
  return useSyncExternalStore(walletStore.subscribe, walletStore.getSnapshot, walletStore.getServerSnapshot);
}
