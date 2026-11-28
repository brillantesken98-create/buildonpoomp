import Link from "next/link";
import type { ReactNode } from "react";
import { LockPill, Panel } from "@/components/coin/Panel";
import { RulesBar } from "@/components/coin/RulesBar";
import { CLUSTER_NAME, PUMP_SITE_HAS_COIN, explorerName, explorerTx, pumpCoinUrl } from "@/components/coin/format";
import { WalletControl } from "@/components/wallet/WalletControl";
import ui from "@/components/coin/ui.module.css";
import {
  BUYBACK_LIMITS, FIELD_LABEL, FIELD_ORDER, NOT_ENABLED_MESSAGE,
  lockSchedule, megabytes, parseAmount, parseDays, percent, solAmount, solExact, unlockDates,
  type Errors, type FieldKey, type FormValues, type Quote, type Stage,
} from "@/lib/launch";
import { isBusy, submitAction, type Status } from "@/lib/launch-status";
import { short } from "@/lib/platform-shared";
import s from "./launch.module.css";

const STAGE_TEXT: Record<Stage, string> = {
  message: "Waiting for your wallet. First it asks you to sign a message, not a transaction: it proves the picture and description come from this wallet. It costs nothing.",
  upload: "Saving the picture and description.",
  build: "Building the launch transaction.",
  sign: "Waiting for your wallet. This is the launch transaction: check it and approve it.",
  send: "Sending the launch.",
  confirm: "Sent. Waiting for the network to confirm it. Do not close this page.",
  "dev-buy-sign": "The coin and its vault exist. Waiting for your wallet: approve the dev buy.",
  "dev-buy-confirm": "Dev buy sent. Waiting for the network to confirm it.",
};

const Receipt = ({ rows }: { rows: [string, string][] }) => (
  <dl className={s.receipt}>
    {rows.map(([label, value]) => (
      <div key={label}>
        <dt>{label}</dt>
        <dd>{value}</dd>
      </div>
    ))}
  </dl>
);
const TxLink = ({ signature, children }: { signature: string; children: ReactNode }) => (
  <a className={ui.textLink} href={explorerTx(signature)} target="_blank" rel="noopener noreferrer">{children}<span className="sr-only"> (opens {explorerName} in a new tab)</span></a>
);

/** The price of a launch and exactly what the wallet will be asked to sign, shown before the wallet opens. */
function QuoteBlock({ quote }: { quote: Quote }) {
  const shortfall = quote.totalLamports - quote.balanceLamports;
  return (
    <div className={s.result} data-tone={quote.enough ? undefined : "negative"}>
      <p className={s.resultTitle}>{quote.exact ? "What this launch takes from your wallet" : "This wallet cannot pay for this launch"}</p>
      <dl className={s.cost}>
        {quote.lines.map((line) => (
          <div key={line.label}>
            <dt>{line.label}{line.note ? <span className={ui.sub}>{line.note}</span> : null}</dt>
            <dd>{solExact(line.lamports)} <span className={ui.unit}>SOL</span></dd>
          </div>
        ))}
        <div className={s.costTotal}>
          <dt>{quote.exact && !quote.devBuyRentUnpriced ? "Total" : "At least"}</dt>
          <dd>{solExact(quote.totalLamports)} <span className={ui.unit}>SOL</span></dd>
        </div>
        <div>
          <dt>Your wallet holds</dt>
          <dd>{solExact(quote.balanceLamports)} <span className={ui.unit}>SOL</span></dd>
        </div>
      </dl>
      {quote.exact && quote.devBuyRentUnpriced ? (
        <p>&quot;At least&quot; because this launch is two transactions. The first one is priced exactly, by simulating it on {CLUSTER_NAME}. The dev buy after it also pays rent for the accounts it creates, and that cannot be simulated until the coin exists. In our own tests it was about 0.006 SOL; yours is whatever the network charges.</p>
      ) : quote.exact ? (
        <p>The total is read from a simulation of the real transaction on {CLUSTER_NAME}, run a moment ago. It can move by a few lamports if pump.fun changes its fees before you sign.</p>
      ) : (
        <p>&quot;At least&quot; because pump.fun&apos;s own account rent can only be priced by simulating the launch, and a wallet has to hold enough to be simulated.</p>
      )}
      {quote.devBuy ? <p>The dev buy also needs 0.01 SOL spare in the wallet while it runs. The same instruction gives it straight back.</p> : null}
      {!quote.exact ? (
        <p className={s.resultTitle}>{shortfall > 0 ? `You are at least ${solExact(shortfall)} SOL short. ` : ""}Nothing was signed. Add SOL to the wallet and price it again for the exact figure.</p>
      ) : null}
      {!quote.enough && quote.exact ? (
        <p className={s.resultTitle}>{shortfall > 0 ? `You are ${solExact(shortfall)} SOL short.` : "That leaves less than the 0.01 SOL the dev buy needs spare."} Nothing was signed. Add SOL to the wallet and price it again.</p>
      ) : null}
      {quote.transactions.length > 0 && quote.enough ? (
        <>
          <p className={s.resultTitle}>What your wallet will ask you to sign</p>
          <ol className={s.resultList}>
            <li>A message, not a transaction. It says this wallet is uploading this picture and description. It moves no money.</li>
            {quote.transactions.map((t) => (
              <li key={t.label}>
                {t.label === "launch" ? "The launch transaction" : "The dev buy, as a second transaction"} ({t.bytes.toLocaleString("en-US")} bytes):
                <ul className={s.resultList}>{t.does.map((line) => <li key={line}>{line}</li>)}</ul>
              </li>
            ))}
          </ol>
          {quote.devBuy ? (
            <p>The dev buy is quoted at about {quote.devBuy.expectedTokens.toLocaleString("en-US", { maximumFractionDigits: 0 })} tokens before pump.fun&apos;s fee. It fails, and buys nothing, if it would get fewer than {quote.devBuy.minTokens.toLocaleString("en-US", { maximumFractionDigits: 0 })}.</p>
          ) : null}
          {quote.atomic ? null : (
            <p>Two transactions, because this site has no lookup table to fit them in one. Someone can buy between them. If the second one then fails, the coin still exists and you can retry the buy or take the {solAmount(quote.devBuy ? quote.devBuy.lamports / 1e9 : 0)} SOL back, here or on the coin page. The lock&apos;s dates count from the dev buy&apos;s own transaction, so a later retry moves them later.</p>
          )}
          <Receipt rows={[["The coin's address will be", quote.mint]]} />
          <p>The key for that address was made in this browser a moment ago. It signs the launch once and is then thrown away.</p>
        </>
      ) : null}
    </div>
  );
}

const Blank = ({ children = "Not filled in" }: { children?: ReactNode }) => <span className={ui.muted}>{children}</span>;

function Row({ label, sub, children }: { label: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <div className={ui.kvRow}>
      <dt>{label}</dt>
      <dd>{children}{sub ? <span className={ui.sub}>{sub}</span> : null}</dd>
    </div>
  );
}

function DevBuy({ values, today, launcher }: { values: FormValues; today: string; launcher: string | null }) {
  if (!values.devBuyOn) return <Row label="Dev buy">None</Row>;
  const sol = parseAmount(values.devSol);
  const cliff = parseDays(values.cliffDays);
  const vest = parseDays(values.vestDays);
  const dates = unlockDates(today, cliff, vest);
  const payout = values.payoutWallet.trim();
  const elsewhere = Boolean(launcher && payout && payout !== launcher);
  return (
    <>
      <Row label="Dev buy" sub="bought at launch, then locked">
        {Number.isFinite(sol) && sol > 0 ? <>{solAmount(sol)} <span className={ui.unit}>SOL</span></> : <Blank />}
      </Row>
      {/* The vault releases the locked tokens to the creator payout wallet, whoever paid for them. */}
      <Row label="Dev buy unlocks to" sub={elsewhere ? <strong className={s.warn}>the payout wallet, not the wallet that pays for it</strong> : "the creator payout wallet"}>
        {payout ? <span className={s.address}>{payout}</span> : <Blank />}
      </Row>
      <Row label="First unlock" sub={dates ? `if the buy lands ${today.slice(0, 10)} (UTC)` : undefined}>
        {dates ? <time dateTime={dates.cliff}>{dates.cliff}</time> : <Blank />}
      </Row>
      <Row label="Fully unlocked" sub={dates ? lockSchedule(cliff, vest) : undefined}>
        {dates ? <time dateTime={dates.vested}>{dates.vested}</time> : <Blank />}
      </Row>
    </>
  );
}

function Result({ status, errors, fieldId, onRetry, onRefund }: { status: Status; errors: Errors; fieldId: Record<FieldKey, string>; onRetry: () => void; onRefund: () => void }) {
  if (status.kind === "invalid") {
    const failing = FIELD_ORDER.filter((key) => errors[key]);
    if (failing.length === 0) return <p className={s.result} data-tone="positive">All fixed. Press the button again.</p>;
    return (
      <div className={s.result} data-tone="negative">
        <p className={s.resultTitle}>{failing.length === 1 ? "1 thing to fix first." : `${failing.length} things to fix first.`}</p>
        <ul className={s.resultList}>
          {failing.map((key) => (
            <li key={key}><a className={s.resultLink} href={`#${fieldId[key]}`} onClick={(e) => { e.preventDefault(); document.getElementById(fieldId[key])?.focus(); }}>{FIELD_LABEL[key]}</a><span>{errors[key]}</span></li>
          ))}
        </ul>
        <p>Everything you typed is still there.</p>
      </div>
    );
  }
  if (status.kind === "preview") {
    return (
      <div className={s.result} data-tone="warning">
        <p className={s.resultTitle}>{NOT_ENABLED_MESSAGE}</p>
        <p>The form passed every check, and that is as far as it goes today. Nothing was signed and nothing was sent anywhere.</p>
        <p className={s.resultTitle}>What was checked</p>
        <ul className={s.resultList}>
          {status.facts.map((fact) => <li key={fact}>{fact}</li>)}
        </ul>
      </div>
    );
  }
  if (status.kind === "needWallet") {
    return (
      <div className={s.result} data-tone="warning">
        <p className={s.resultTitle}>Connect a wallet first.</p>
        <p>The form passed every check. The launch is paid for and signed by a wallet, and none is connected. The button for that is just above.</p>
      </div>
    );
  }
  if (status.kind === "pricing") return <p className={s.result}>Pricing the launch: building the real transaction and simulating it. Your wallet stays closed.</p>;
  if (status.kind === "quoted") return <QuoteBlock quote={status.quote} />;
  if (status.kind === "submitting") return <p className={s.result}>{STAGE_TEXT[status.stage]}</p>;
  if (status.kind === "unknown") {
    return (
      <div className={s.result} data-tone="warning">
        <p className={s.resultTitle}>We do not know yet if the launch went through.</p>
        <p>{status.reason}</p>
        <Receipt rows={[["The coin's address, if it landed", status.mint], ["Signature", status.pending.signature]]} />
        <p>Do not start another launch. If this one landed, a second one would make a second coin and cost you twice. The button above asks the network again; it prices nothing and signs nothing.</p>
        <p className={s.resultActions}>
          <TxLink signature={status.pending.signature}>Look for the transaction</TxLink>
        </p>
      </div>
    );
  }
  if (status.kind === "failure") {
    return (
      <div className={s.result} data-tone="negative">
        <p className={s.resultTitle}>{status.certain ? "The launch did not go through." : "We do not know if the launch went through."}</p>
        <p>{status.reason}</p>
        {status.detail ? <p className={ui.muted}>{status.detail}</p> : null}
        {status.certain
          ? <p>No coin was created. The form is still filled in, so you can press the button to price it and try again.</p>
          : <p>Look in your wallet&apos;s history or an explorer before trying again. If the transaction is there, the coin exists and a second launch would make a second coin.</p>}
      </div>
    );
  }
  if (status.kind === "partial") {
    return (
      <div className={s.result} data-tone="warning">
        <p className={s.resultTitle}>{status.done ? (status.done.what === "retry" ? "Launched, and the dev buy went through on the second try." : "Launched. The dev buy was cancelled and its deposit is back in your wallet.") : "Half done: the coin and its vault exist, the dev buy did not happen."}</p>
        <Receipt rows={[["Mint", status.mint], ["Launch signature", status.signature], ...(status.done ? [[status.done.what === "retry" ? "Dev buy signature" : "Refund signature", status.done.signature] as [string, string]] : [])]} />
        {status.done ? null : (
          <>
            <p>{status.reason}</p>
            <p>The SOL for the dev buy is sitting in the coin&apos;s vault, and only this wallet can move it. Pick one. This box stays here while you edit the form, and the same two buttons are on the coin page whenever this wallet is connected there.</p>
            <p className={s.resultActions}>
              <button type="button" className={ui.textLink} onClick={onRetry} aria-disabled={status.working ? true : undefined}>{status.working === "retry" ? "Buying, check your wallet" : "Try the dev buy again"}</button>
              <button type="button" className={ui.textLink} onClick={onRefund} aria-disabled={status.working ? true : undefined}>{status.working === "refund" ? "Refunding, check your wallet" : "Take the deposit back"}</button>
            </p>
          </>
        )}
        <p className={s.resultActions}>
          <Link className={ui.textLink} href={`/coins/${status.mint}`}>Open the coin page</Link>
          <TxLink signature={status.signature}>See the launch transaction</TxLink>
          {status.done ? <TxLink signature={status.done.signature}>{status.done.what === "retry" ? "See the dev buy" : "See the refund"}</TxLink> : null}
        </p>
      </div>
    );
  }
  if (status.kind === "success") {
    return (
      <div className={s.result} data-tone="positive">
        <p className={s.resultTitle}>Launched. The coin and its vault exist now, on {CLUSTER_NAME}.</p>
        <Receipt rows={[["Mint", status.mint], ["Signature", status.signature], ...(status.devBuySignature ? [["Dev buy signature", status.devBuySignature] as [string, string]] : [])]} />
        <p>The network confirmed it. The coin page fills in once our keeper has read the vault, usually inside a minute.</p>
        <p className={s.resultActions}>
          <Link className={ui.textLink} href={`/coins/${status.mint}`}>Open the coin page</Link>
          {PUMP_SITE_HAS_COIN ? <a className={ui.textLink} href={pumpCoinUrl(status.mint)} target="_blank" rel="noopener noreferrer">See it on pump.fun<span className="sr-only"> (opens in a new tab)</span></a> : null}
          <TxLink signature={status.signature}>See the transaction</TxLink>
        </p>
      </div>
    );
  }
  return null;
}

type Props = {
  values: FormValues; errors: Errors; status: Status; today: string; enabled: boolean; ready: boolean; fieldId: Record<FieldKey, string>; className?: string;
  walletId: string; launcher: string | null; onRetry: () => void; onRefund: () => void;
};

/** The review: one list that states the launch exactly as it will be signed, then the button and its result. */
export function Review({ values, errors, status, today, enabled, ready, fieldId, className, walletId, launcher, onRetry, onRefund }: Props) {
  const name = values.name.trim();
  const symbol = values.symbol.trim();
  const wallet = values.payoutWallet.trim();
  const { split } = values;
  const busy = isBusy(status);
  const action = submitAction(status);
  const priced = action === "sign";
  const lockNote = values.locked ? "frozen by the lock" : "you can change it after launch";
  const fee = status.kind === "quoted" ? status.quote.platformFeeBps : null;

  return (
    <Panel id="review-title" title="Review" note="read it. we know. read it anyway" className={`${className ?? ""} ${s.review}`}>
      <div className={s.bricks}>
        <RulesBar rules={{ ...split, locked: values.locked }} size="large" />
        <p className={s.bricksLabel}>Each 1 SOL of creator fees, as the vault will split it.</p>
      </div>
      <dl className={ui.kv}>
        <Row label="Coin" sub={symbol || <Blank>No ticker yet</Blank>}>{name ? <span className={s.strong}>{name}</span> : <Blank />}</Row>
        <Row label="Image" sub={values.image ? megabytes(values.image.size) : undefined}>{values.image ? values.image.name : "None"}</Row>
        <Row label="Supply" sub="6 decimals, both fixed by pump.fun">1,000,000,000</Row>
        <Row label="Buyback and burn">{percent(split.buybackBurnBps)}</Row>
        <Row label="Holder rewards">{percent(split.holderRewardsBps)}</Row>
        <Row label="Creator payout">{percent(split.creatorPayoutBps)}</Row>
        <Row label="Split" sub={values.locked ? "nobody can change it, us included" : "you can change it after launch"}><LockPill locked={values.locked} /></Row>
        <Row label="Payout wallet">{wallet ? <span className={s.address}>{wallet}</span> : <Blank />}</Row>
        <Row label="Most one buyback spends" sub={`set by this site, ${lockNote}`}>{solExact(BUYBACK_LIMITS.maxSpendLamports)} <span className={ui.unit}>SOL</span></Row>
        <Row label="Shortest gap between buybacks" sub={`set by this site, ${lockNote}`}>{BUYBACK_LIMITS.minIntervalSeconds} <span className={ui.unit}>seconds</span></Row>
        <Row label="Buyback slippage limit" sub={values.locked ? "set by this site. with the lock on it can be raised, never lowered" : "set by this site, you can change it after launch"}>{percent(BUYBACK_LIMITS.maxSlippageBps)}</Row>
        <DevBuy values={values} today={today} launcher={launcher} />
        <Row label="Platform fee" sub={fee !== null ? "of creator fees, taken before the split, read from the chain just now" : undefined}>{fee !== null ? percent(fee) : enabled ? "Read from the chain when you price it" : "Fee to confirm"}</Row>
        <Row label="pump.fun fees" sub="its creator fee is 0.30% on the bonding curve, paid in SOL">Unchanged</Row>
      </dl>

      <div className={s.submit}>
        {enabled ? (
          <div className={s.walletRow}>
            <p className={s.label} id={`${walletId}-label`}>Launching wallet</p>
            <WalletControl variant="panel" id={walletId} />
            <p className={s.hint}>{launcher ? `${short(launcher)} pays for the launch, signs it, and is the only wallet that can change unlocked rules later.` : "The wallet that pays for the launch and signs it. Connecting only shows this site its address."}</p>
          </div>
        ) : null}
        <button className={`button ${s.go}`} type="submit" disabled={!ready} aria-disabled={busy || action === "settle-first" || undefined} data-busy={busy ? "" : undefined}>
          {status.kind === "pricing" ? "Pricing it"
            : status.kind === "unknown" ? (status.checking ? "Asking the network" : "Check again")
              : busy ? "Waiting for your wallet"
                : !enabled ? "Check this launch"
                  : action === "settle-first" ? "Finish the dev buy first"
                    : priced ? "Sign and launch" : "Price this launch"}
        </button>
        <p className={s.hint}>
          {!enabled
            ? "Launching is off in this preview, so this button checks the whole form and signs nothing."
            : action === "settle-first"
              ? "This launch is half done. Use one of the two buttons below first: its deposit is waiting in the vault."
            : action === "check"
              ? "This asks the network whether the launch landed. It prices nothing and signs nothing."
            : priced
              ? "Pressing this opens your wallet twice: once for a message, once for the transaction. You can still say no in the wallet."
              : "First press: checks the form and works out the exact cost. Nothing is signed until you press again."}
        </p>
        <noscript><p className={s.hint}>This form needs JavaScript to check anything, so the button is off without it.</p></noscript>
        <div role="status" aria-live="polite">
          <Result status={status} errors={errors} fieldId={fieldId} onRetry={onRetry} onRefund={onRefund} />
        </div>
      </div>
    </Panel>
  );
}
