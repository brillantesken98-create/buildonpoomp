import Link from "next/link";
import { Wordmark } from "./Logo";
import { NavLink } from "./NavLink";
import { WalletControl } from "./wallet/WalletControl";
import { CONFIG } from "@/lib/config";
import styles from "./SiteHeader.module.css";

// One line about where this build points. With no cluster configured it is the preview line it has always been.
const STATUS: Record<string, string> = {
  localnet: "localnet test bed. coins here exist only on this computer and are worth nothing. not affiliated with pump.fun.",
  devnet: "devnet. test coins, pretend money. nothing here is live on mainnet yet. not affiliated with pump.fun.",
  "mainnet-beta": "mainnet. real coins, real money, no undo. not affiliated with pump.fun.",
};
const PREVIEW = "devnet preview. nothing here is live on mainnet yet. not affiliated with pump.fun.";

export function SiteHeader() {
  return (
    <header className={styles.header}>
      <div className={styles.status}>
        <p className="small">{CONFIG.cluster ? STATUS[CONFIG.cluster] : PREVIEW}</p>
      </div>
      <nav className={`wrap ${styles.bar}`} aria-label="Main" data-wallet={CONFIG.chain ? "" : undefined}>
        <NavLink href="/" className={styles.home} aria-label="build on poomp, home"><Wordmark size={36} /></NavLink>
        <ul className={styles.links}>
          <li><NavLink className="link" href="/coins">coins</NavLink></li>
          <li className={styles.wide}><Link className="link" href="/#how">how it works</Link></li>
          <li className={styles.wide}><Link className="link" href="/#faq">questions</Link></li>
        </ul>
        {CONFIG.chain ? <div className={styles.wallet}><WalletControl variant="header" /></div> : null}
        <NavLink className="button" href="/launch">launch a coin</NavLink>
      </nav>
    </header>
  );
}
