"use client";
import { useId, useRef, type CSSProperties } from "react";
import { CONFIG } from "@/lib/config";
import { short } from "@/lib/platform-shared";
import { clearWalletError, connectWallet, disconnectWallet, walletStore } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import styles from "./WalletControl.module.css";

type Props = {
  /** "header": the compact control in the site header. "panel": the full-width one inside a form. */
  variant: "header" | "panel";
  /** Lets a form move focus here when it needs a wallet. */
  id?: string;
};

/**
 * Connect, show and disconnect a wallet. One button that opens a native popover: the browser gives it
 * Escape to close, a click outside to close, and focus back on the button. Renders nothing when the
 * build has no cluster configured, so the preview site is unchanged.
 */
export function WalletControl({ variant, id }: Props) {
  const wallet = useWallet();
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!CONFIG.chain) return null;

  // Each control anchors its own menu: a page can hold two (the header's and a form's).
  const anchor = `--wallet-${menuId.replace(/[^a-zA-Z0-9]/g, "")}`;
  // Closing puts focus back on the button, also when the item that was pressed has just left the page.
  const close = () => {
    menu.current?.hidePopover?.();
    trigger.current?.focus();
  };
  const connected = wallet.status === "connected" && wallet.address;
  const busy = wallet.status === "connecting";
  const label = connected ? short(wallet.address!) : busy ? "connecting" : "connect wallet";

  return (
    <div className={styles.wrap} data-variant={variant}>
      <button
        ref={trigger} type="button" id={id} className={styles.trigger} data-connected={connected ? "" : undefined} style={{ anchorName: anchor } as CSSProperties}
        popoverTarget={menuId} aria-haspopup="dialog" disabled={!wallet.ready}
        aria-label={connected ? `Wallet ${wallet.address}, connected. Open wallet menu` : undefined}
        onClick={clearWalletError}
      >
        {connected ? <span className={styles.dot} aria-hidden="true" /> : null}
        <span className={connected ? styles.address : undefined}>{label}</span>
      </button>

      <div ref={menu} id={menuId} popover="auto" className={styles.menu} style={{ positionAnchor: anchor } as CSSProperties} role="dialog" aria-label={connected ? "Connected wallet" : "Connect a wallet"}>
        {connected ? (
          <>
            <p className={styles.title}>{wallet.walletName}</p>
            <p className={styles.full}>{wallet.address}</p>
            <p className={styles.note}>on {CONFIG.cluster}</p>
            <button type="button" className={styles.item} onClick={() => { close(); void disconnectWallet(); }}>disconnect</button>
          </>
        ) : wallet.options.length === 0 ? (
          <>
            <p className={styles.title}>no wallet found</p>
            <p className={styles.note}>This browser has no Solana wallet that speaks the Wallet Standard. Install one (Phantom, Solflare and Backpack all do), then reload this page.</p>
          </>
        ) : (
          <>
            <p className={styles.title}>pick a wallet</p>
            <ul className={styles.list}>
              {wallet.options.map((option) => (
                <li key={option.name}>
                  {/* aria-disabled, not disabled: the wallet pressed keeps its focus while it asks, and after a refusal. */}
                  <button type="button" className={styles.item} aria-disabled={busy || undefined} onClick={() => { if (busy) return; void connectWallet(option.name).then(() => { if (walletStore.getSnapshot().status === "connected") close(); }); }}>
                    {/* A wallet's own icon, as the data: URI the wallet supplied. Nothing is fetched. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {option.icon ? <img src={option.icon} alt="" width={20} height={20} /> : <span className={styles.blank} aria-hidden="true" />}
                    <span>{option.name}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className={styles.note}>Connecting shows this site your address. It cannot move anything until you approve a transaction in the wallet.</p>
          </>
        )}
        {wallet.error ? <p className={styles.error} role="alert">{wallet.error}</p> : null}
      </div>
    </div>
  );
}
