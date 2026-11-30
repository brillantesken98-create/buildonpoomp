"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { CLUSTER_NAME, PUMP_SITE_HAS_COIN, explorerName, explorerTx, pumpCoinUrl } from "@/components/coin/format";
import { Poomp } from "@/components/Logo";
import { Burst } from "@/components/decor/Burst";
import { Button } from "@/components/ui/Button";
import { Dialog, type DialogHandle } from "@/components/ui/Dialog";
import { SplitBar } from "@/components/ui/SplitBar";
import { Tag } from "@/components/ui/Tag";
import { CheckIcon, LockIcon, PlusIcon } from "@/components/ui/icons";
import { HelpDot } from "@/components/ui/HelpDot";
import { WalletControl } from "@/components/wallet/WalletControl";
import { CLAIM_BOX, EARLY, GRAD, HELD, HOLD, STALL } from "@/lib/copy/form";
import { LINKS } from "@/lib/copy/links";
import { launchLink } from "@/lib/launch-link";
import {
  BUYBACK_LIMITS, FIELD_LABEL, FIELD_ORDER, NOT_ENABLED_MESSAGE,
  lockSchedule, megabytes, parseAmount, parseDays, percent, solAmount, solExact, toInput, unlockDates,
  type Errors, type FieldKey, type FormValues, type Quote, type Stage,
} from "@/lib/launch";
import { EXTRA_LIMITS, PAIR_DECIMALS, PAIR_UNIT, SAY, devHolderBps, extrasOn, heldRows, holderPart, mergeMilestones, moreOn, reserveShown, splitsSent, type LaunchFacts } from "@/lib/launch-extras";
import { isBusy, submitAction, type Status } from "@/lib/launch-status";
import { unitsExact } from "@/lib/sol";
import { readingShort, type FirstBlockView } from "@/lib/block0";
import { short } from "@/lib/platform-shared";
import { CoinPreview } from "./art";
import { EXTRAS_TEXT, FIRST_BLOCK, PRETEND_WALLET } from "./copy";
import { FinePrintGroup } from "./FinePrintGroup";
import s from "./launch.module.css";

const STAGE_TEXT: Record<Stage, string> = {
  message: "Waiting for your wallet. First it asks you to sign a message, not a transaction: it proves the picture and description come from this wallet. It costs nothing.",
  upload: "Saving the picture and description.",
  build: "Building the launch.",
  sign: "Waiting for your wallet. This is the launch transaction: check it and approve it.",
  send: "Sending the launch.",
  confirm: "Sent. Waiting for the network to confirm it. Do not close this page.",
  "vault-sign": "Waiting for your wallet. This is the first of two transactions: it makes the vault. Nothing is sent until both are signed.",
  "create-sign": "Waiting for your wallet. This is the second transaction: it creates the coin and binds the vault to it. A wallet cannot preview it before the first one has landed.",
  "vault-send": "Both signed. Sending the first transaction: the vault.",
  "vault-confirm": "The vault's transaction is sent. Waiting for the network to confirm it. Do not close this page.",
  "create-send": "The vault exists. Sending the second transaction: the coin.",
  "create-confirm": "The coin's transaction is sent. Waiting for the network to confirm it. Do not close this page.",
};
const TX_NAME = { launch: "The launch transaction", "init-vault": "First transaction, the vault", create: "Second transaction, the coin" } as const;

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
  <a className={`link ${s.act}`} href={explorerTx(signature)} target="_blank" rel="noopener noreferrer">{children}<span className="sr-only"> (opens {explorerName} in a new tab)</span></a>
);

/** The price of a launch and exactly what the wallet will be asked to sign, shown before the wallet opens. */
function QuoteBlock({ quote }: { quote: Quote }) {
  const shortfall = quote.totalLamports - quote.balanceLamports;
  const two = quote.transactions.length > 1;
  // A USDC coin's dev buy is paid in USDC: it has its own line, and the wallet has to hold it besides the SOL.
  const tokens = quote.quoteTokens > 0;
  const tokensShort = quote.quoteTokens - quote.quoteBalance;
  const amount = (units: number) => unitsExact(units, quote.decimals);
  return (
    <div className={s.result} data-tone={quote.enough ? undefined : "negative"}>
      <p className={s.resultTitle}>{quote.exact ? "What this launch takes from your wallet" : "This wallet cannot pay for this launch"}</p>
      <dl className={s.cost}>
        {quote.lines.map((line) => (
          <div key={line.label}>
            <dt>{line.label}{line.note ? <span className={s.sub}>{line.note}</span> : null}</dt>
            <dd>{solExact(line.lamports)} <span className={s.unit}>SOL</span></dd>
          </div>
        ))}
        <div className={s.costTotal}>
          <dt>{quote.exact && !quote.secondUnpriced ? "Total" : "At least"}</dt>
          <dd>{solExact(quote.totalLamports)} <span className={s.unit}>SOL</span></dd>
        </div>
        <div>
          <dt>Your wallet holds</dt>
          <dd>{solExact(quote.balanceLamports)} <span className={s.unit}>SOL</span></dd>
        </div>
        {tokens ? (
          <>
            <div className={s.costTotal}>
              <dt>Dev buy, in {quote.unit}<span className={s.sub}>spent on your own coin, then locked. Not in the SOL total</span></dt>
              <dd>{amount(quote.quoteTokens)} <span className={s.unit}>{quote.unit}</span></dd>
            </div>
            <div>
              <dt>Your wallet holds</dt>
              <dd>{amount(quote.quoteBalance)} <span className={s.unit}>{quote.unit}</span></dd>
            </div>
          </>
        ) : null}
      </dl>
      {quote.exact && two ? (
        <>
          <p>
            This launch is two transactions, and the total covers both. The first, which makes the vault, is priced by simulating it on {CLUSTER_NAME}. The second creates the coin. It cannot be simulated whole until the vault exists, so it is priced in parts: pump.fun&apos;s own step is simulated by itself
            {!quote.devBuy ? "." : quote.secondUnpriced ? "." : ", and the accounts the dev buy opens are measured on this same launch with a one-letter name, which fits one transaction."}
            {quote.secondUnpriced ? null : " It can move by a few lamports if pump.fun changes its fees before you sign."}
          </p>
          {quote.secondUnpriced ? (
            <p>&quot;At least&quot; because the rent of the accounts the dev buy opens could not be measured that way, so it is not in the total. This page asks for {solExact(quote.marginLamports)} SOL more than the total before it lets you sign. If the wallet still cannot pay that rent, the second transaction fails as a whole, no coin is made, and everything in the vault can be taken back.</p>
          ) : null}
        </>
      ) : quote.exact ? (
        <p>The total is read from a simulation of the real transaction on {CLUSTER_NAME}, run a moment ago. It can move by a few lamports if pump.fun changes its fees before you sign.</p>
      ) : (
        <p>&quot;At least&quot; because pump.fun&apos;s own account rent can only be priced by simulating the launch, and a wallet has to hold enough to be simulated.</p>
      )}
      {quote.devBuy && !tokens ? <p>The dev buy also needs 0.01 SOL spare in the wallet while it runs. The same instruction gives it straight back.</p> : null}
      {tokensShort > 0 ? (
        <p className={s.resultTitle}>This wallet holds {amount(quote.quoteBalance)} {quote.unit}. The dev buy needs {amount(quote.quoteTokens)}. This coin is priced in {quote.unit}, so its dev buy is paid in {quote.unit}, not SOL.</p>
      ) : null}
      {!quote.exact ? (
        <p className={s.resultTitle}>{shortfall > 0 ? `You are at least ${solExact(shortfall)} SOL short. ` : ""}Nothing was signed. Add {shortfall > 0 || tokensShort <= 0 ? "SOL" : quote.unit} to the wallet and price it again for the exact figure.</p>
      ) : null}
      {!quote.enough && quote.exact && tokensShort <= 0 ? (
        <p className={s.resultTitle}>{shortfall > 0 ? `You are ${solExact(shortfall)} SOL short.` : quote.marginLamports > 0 ? `That leaves less than this page asks for on top of the total: the 0.01 SOL the dev buy needs spare, and ${solExact(quote.marginLamports)} SOL for the rent it could not price.` : "That leaves less than the 0.01 SOL the dev buy needs spare."} Nothing was signed. Add SOL to the wallet and price it again.</p>
      ) : null}
      {quote.transactions.length > 0 && quote.enough ? (
        <>
          <p className={s.resultTitle}>What your wallet will ask you to sign</p>
          <ol className={s.resultList}>
            <li>A message, not a transaction. It says this wallet is uploading this picture and description. It moves no money.</li>
            {quote.transactions.map((t) => (
              <li key={t.label}>
                {TX_NAME[t.label]} ({t.bytes.toLocaleString("en-US")} bytes):
                <ul className={s.resultList}>{t.does.map((line) => <li key={line}>{line}</li>)}</ul>
              </li>
            ))}
          </ol>
          {quote.devBuy ? (
            <p>The dev buy is quoted at about {quote.devBuy.expectedTokens.toLocaleString("en-US", { maximumFractionDigits: 0 })} tokens before pump.fun&apos;s fee. It fails, and buys nothing, if it would get fewer than {quote.devBuy.minTokens.toLocaleString("en-US", { maximumFractionDigits: 0 })}.</p>
          ) : null}
          {quote.atomic ? null : (
            <p>Two transactions, because this launch does not fit in one. Your wallet and the coin&apos;s key sign both before either is sent. The coin does not exist until the second one lands, and that one {quote.binding === "dev-buy" ? "creates the coin, makes the dev buy and binds the vault" : "creates the coin and binds the vault"} all at once or not at all, so nobody can buy in between. If the first lands and the second does not, no coin exists: you can send the second one again from this page, or close the vault and take back everything the launch put in it{quote.devBuy ? `, the ${amount(quote.devBuy.units)} ${quote.unit} included` : ""}.</p>
          )}
          <Receipt rows={[["The coin's address will be", quote.mint]]} />
          {quote.held.length ? <p>{CLAIM_BOX.pending(quote.held.length)}</p> : null}
          <p>The key for that address was made in this browser a moment ago. It signs {quote.transactions.length > 1 ? "both transactions of the launch" : "the launch once"} and is then thrown away.</p>
        </>
      ) : null}
    </div>
  );
}

/**
 * Copies a launch link for the form as it stands (lib/launch-link.ts): the rules only, never the name, the ticker, a
 * wallet, the picture or a key. The address is built on the press, so it always matches what is on screen. The word
 * on the button says what happened; `said` adds the same for a screen reader where no live region already holds it.
 */
function CopyLink({ label, values, said = true }: { label: string; values: FormValues; said?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(launchLink(window.location.origin, values));
      setState("copied");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2000);
  };
  return (
    <>
      <button type="button" className={`link ${s.act}`} onClick={copy} data-copy-link={state}>{state === "copied" ? LINKS.copied : state === "failed" ? LINKS.copyFailed : label}</button>
      {said ? <span className="sr-only" role="status">{state === "copied" ? LINKS.copiedSaid : state === "failed" ? LINKS.copyFailedSaid : ""}</span> : null}
    </>
  );
}

const Blank = ({ children = "Not filled in" }: { children?: ReactNode }) => <span className={s.blank}>{children}</span>;

function Row({ label, sub, wide, children }: { label: string; sub?: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <div className={wide ? `${s.kvRow} ${s.kvWide}` : s.kvRow}>
      <dt>{label}</dt>
      <dd>{children}{sub ? <span className={s.sub}>{sub}</span> : null}</dd>
    </div>
  );
}

/** A group of rows that opens on a tap. Open from the start whenever a wallet can sign: nothing signed is ever folded away. */
function Group({ title, note, open, children }: { title: string; note?: string; open: boolean; children: ReactNode }) {
  return (
    <details className={s.group} open={open || undefined}>
      <summary className={s.groupHead}>
        <span>{title}</span>
        <span className={s.groupMark} aria-hidden="true"><PlusIcon /></span>
      </summary>
      <div className={s.groupBody}>
        {note ? <p className={s.sub}>{note}</p> : null}
        <dl className={s.kv}>{children}</dl>
      </div>
    </details>
  );
}

type DevBuyFacts = { amount: number; cliff: number; vest: number; dates: { cliff: string; vested: string } | null; payout: string; elsewhere: boolean };
function devBuyFacts(values: FormValues, today: string, launcher: string | null): DevBuyFacts | null {
  if (!values.devBuyOn) return null;
  const cliff = parseDays(values.cliffDays);
  const vest = parseDays(values.vestDays);
  const payout = values.payoutWallet.trim();
  // With the clock starting at graduation there is no date to print: both day counts run from a day nobody knows yet.
  const fromGrad = toInput(values).extras.vestFromGraduation;
  return { amount: parseAmount(values.devSol), cliff, vest, dates: fromGrad ? null : unlockDates(today, cliff, vest), payout, elsewhere: Boolean(launcher && payout && payout !== launcher) };
}

/**
 * The preview's happy end: every rule passed, and nothing was signed. Poomp cheers, bricks fly once, the coin as
 * typed is shown, and the list of what was checked waits behind one tap. Never shown for anything a network did.
 */
function Checked({ values, picture, facts }: { values: FormValues; picture: string | null; facts: string[] }) {
  return (
    <div className={s.checked}>
      <div className={s.checkedArt} aria-hidden="true">
        <span className={s.checkedBurst}><Burst fire={1} count={18} /></span>
        <Poomp pose="happy" className={s.checkedPoomp} />
        <CoinPreview className={s.checkedCard} picture={picture} name={values.name.trim()} symbol={values.symbol.trim()} split={values.split} locked={values.locked} />
      </div>
      <p className={s.checkedTitle}><CheckIcon />Every rule passes. Nothing was signed.</p>
      <p className={s.checkedLine}>{NOT_ENABLED_MESSAGE} Nothing was sent anywhere.</p>
      <p className={`hand ${s.checkedHand}`} aria-hidden="true">i checkd it. twise. ur rules pass</p>
      <Group title="what was checked" open={false}>
        {facts.map((fact) => <div key={fact} className={s.fact}><dt className="sr-only">Checked</dt><dd><CheckIcon />{fact}</dd></div>)}
      </Group>
    </div>
  );
}

type ResultProps = {
  status: Status; errors: Errors; onFix: (key: FieldKey) => void; onRetry: () => void; onRefund: () => void;
  /** The form as it was launched: after a confirmed launch the box offers a link to the same rules. */
  values?: FormValues;
  /** How many claim links this launch had. They are shown once, in their own box, and the receipt says they are gone. */
  heldShown?: number;
};

/** What the launch button's last press came to. Never a success the network did not confirm. */
export function Result({ status, errors, onFix, onRetry, onRefund, values, heldShown = 0 }: ResultProps) {
  if (status.kind === "invalid") {
    const failing = FIELD_ORDER.filter((key) => errors[key]);
    if (failing.length === 0) return <p className={s.result} data-tone="positive">All fixed. Press the button again.</p>;
    return (
      <div className={s.result} data-tone="negative">
        <p className={s.resultTitle}>{failing.length === 1 ? "1 thing to fix first." : `${failing.length} things to fix first.`}</p>
        <ul className={s.resultList}>
          {failing.map((key) => (
            <li key={key}><button type="button" className={`link ${s.act}`} onClick={() => onFix(key)}>{FIELD_LABEL[key]}</button><span>{errors[key]}</span></li>
          ))}
        </ul>
        <p>Everything you typed is still there.</p>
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
        <p>Do not start another launch. If this one landed, a second one would make a second coin and cost you twice. The button below asks the network again; it prices nothing and signs nothing.</p>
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
        {status.detail ? <p className={s.blank}>{status.detail}</p> : null}
        {status.certain
          ? <p>No coin was created. The form is still filled in, so you can press the button to price it and try again.</p>
          : <p>Look in your wallet&apos;s history or an explorer before trying again. If the transaction is there, the coin exists and a second launch would make a second coin.</p>}
      </div>
    );
  }
  if (status.kind === "partial") {
    const done = status.done;
    return (
      <div className={s.result} data-tone={done?.what === "retry" ? "positive" : "warning"}>
        <p className={s.resultTitle}>
          {done ? (done.what === "retry" ? `Launched. The coin and its vault exist now, on ${CLUSTER_NAME}.` : "Undone. The vault is closed, and no coin was created.")
            : status.restored ? "An earlier launch from this wallet stopped half way: its vault exists, the coin was not created."
              : "Half done: the vault exists, the coin was not created."}
        </p>
        <Receipt rows={[
          [done?.what === "retry" ? "Mint" : "The address the coin would have had", status.mint], ...(status.signature ? [["Vault signature", status.signature] as [string, string]] : []),
          ...(done ? [[done.what === "retry" ? "Signature" : "Closing signature", done.signature] as [string, string]] : []),
        ]} />
        {done ? (
          <>
            <p>{done.what === "retry" ? "The network confirmed it. The coin page fills in once our keeper has read the vault." : "The network confirmed it. What the launch put in the vault is back in your wallet. The network fees are not."}</p>
            {done.what === "retry" && heldShown > 0 ? <p>{CLAIM_BOX.shown(heldShown)}</p> : null}
          </>
        ) : status.restored ? (
          <>
            <p>{status.reason}</p>
            <p>{CLAIM_BOX.lost}</p>
            <p>The coin&apos;s key lived only in the page that started that launch, and that page is gone, so the launch cannot be finished. Only this wallet can move what the vault holds. Closing the vault returns everything the launch put in it. The network fees already paid do not come back.</p>
            <p className={s.resultActions}>
              <button type="button" className={`link ${s.act}`} onClick={onRefund} aria-disabled={status.working ? true : undefined}>{status.working === "refund" ? "Closing, check your wallet" : "Close the vault and take it all back"}</button>
            </p>
          </>
        ) : (
          <>
            <p>{status.reason}</p>
            <p>The first transaction made the vault, and the second, which creates the coin, did not land. So there is no coin, the vault is bound to nothing, and it is holding what the launch put in it. Only this wallet can move that. Pick one. Sending again sends the launch exactly as it was priced, so the form is held as it was until this is settled. If you close this page, the launch can no longer be finished, because the coin&apos;s key lives only here: closing the vault is then the way to take everything back. If this browser lets this site store it, a note of the vault&apos;s address is kept here, and this form then shows that button again when you come back with this wallet. The vault&apos;s page has it too, once our keeper has read the vault.</p>
            <p className={s.resultActions}>
              <button type="button" className={`link ${s.act}`} onClick={onRetry} aria-disabled={status.working ? true : undefined}>{status.working === "retry" ? "Sending, check your wallet" : "Send the coin's transaction again"}</button>
              <button type="button" className={`link ${s.act}`} onClick={onRefund} aria-disabled={status.working ? true : undefined}>{status.working === "refund" ? "Closing, check your wallet" : "Close the vault and take it all back"}</button>
            </p>
          </>
        )}
        <p className={s.resultActions}>
          {done?.what === "retry" ? <Link className={`link ${s.act}`} href={`/coins/${status.mint}`}>Open the coin page</Link> : null}
          {/* Not prefetched: the page does not exist until the keeper has read the vault, and an early copy of "nothing here" must not be what a later click shows. */}
          {done ? null : <Link className={`link ${s.act}`} href={`/coins/${status.mint}`} prefetch={false}>Open the vault&apos;s page</Link>}
          {status.signature ? <TxLink signature={status.signature}>See the vault&apos;s transaction</TxLink> : null}
          {done ? <TxLink signature={done.signature}>{done.what === "retry" ? "See the coin's transaction" : "See the closing transaction"}</TxLink> : null}
          {done?.what === "retry" && values ? <CopyLink label={LINKS.copyRules} values={values} said={false} /> : null}
        </p>
      </div>
    );
  }
  if (status.kind === "success") {
    return (
      <div className={s.result} data-tone="positive">
        <p className={s.resultTitle}>Launched. The coin and its vault exist now, on {CLUSTER_NAME}.</p>
        <Receipt rows={[["Mint", status.mint], ["Signature", status.signature], ...(status.vaultSignature ? [["Vault signature", status.vaultSignature] as [string, string]] : [])]} />
        <p>The network confirmed it. The coin page fills in once our keeper has read the vault, usually inside a minute.</p>
        {heldShown > 0 ? <p>{CLAIM_BOX.shown(heldShown)}</p> : null}
        <p className={s.resultActions}>
          <Link className={`link ${s.act}`} href={`/coins/${status.mint}`}>Open the coin page</Link>
          {PUMP_SITE_HAS_COIN ? <a className={`link ${s.act}`} href={pumpCoinUrl(status.mint)} target="_blank" rel="noopener noreferrer">See it on pump.fun<span className="sr-only"> (opens in a new tab)</span></a> : null}
          <TxLink signature={status.signature}>See the transaction</TxLink>
          {values ? <CopyLink label={LINKS.copyRules} values={values} said={false} /> : null}
        </p>
      </div>
    );
  }
  return null;
}

type Props = {
  ref: Ref<DialogHandle>;
  values: FormValues; errors: Errors; status: Status; today: string; enabled: boolean; ready: boolean;
  /** The picked picture's local preview, for the coin card in the result. */
  picture: string | null;
  walletId: string; launcher: string | null;
  /** pump.fun's first-block fee rate as last read (asked again when this dialog opens and every few seconds while it is open), or that it was not read. Never a guessed rate. */
  firstBlock: FirstBlockView;
  /** pump.fun's starting figures, when they have been read: milestones are then also shown as multiples of them. */
  facts: LaunchFacts | null;
  /** True when a launch link filled in the form: the review says so in its first row. */
  fromLink?: boolean;
  /** How many claim links the confirmed launch had (they are shown once, outside this dialog). */
  heldShown?: number;
  onFix: (key: FieldKey) => void; onRetry: () => void; onRefund: () => void; onClose: () => void;
  /** Closes the review from its own "done" button. */
  onDone: () => void;
};

/**
 * The review: one screen that states the launch exactly as it will be signed, then the one button that can price it,
 * sign it or (in the preview) check it, and that button's result. The only submit button of the form lives in here,
 * so a wallet can never open without this list on screen. The numbers nobody typed (this site's buyback limits,
 * pump.fun's fixed values) sit in groups: folded in the preview, where nothing is signed, and open whenever a
 * wallet can sign.
 */
export function ReviewDialog({ ref, values, errors, status, today, enabled, ready, picture, walletId, launcher, firstBlock, facts, fromLink = false, heldShown = 0, onFix, onRetry, onRefund, onClose, onDone }: Props) {
  const name = values.name.trim();
  const symbol = values.symbol.trim();
  const wallet = values.payoutWallet.trim();
  const { split } = values;
  const busy = isBusy(status);
  const action = submitAction(status);
  const priced = action === "sign";
  const two = status.kind === "quoted" && status.quote.transactions.length > 1;
  // A launch found again after a reload: its box takes the list's place until it is settled.
  const restored = status.kind === "partial" && Boolean(status.restored);
  const found = restored && status.kind === "partial" && !status.done;
  const lockNote = values.locked ? "frozen by the lock" : "you can change it after launch";
  const fee = status.kind === "quoted" ? status.quote.platformFeeBps : null;
  const dev = devBuyFacts(values, today, launcher);
  // The extras, exactly as they parse: what is off is null and is not printed.
  const x = toInput(values).extras;
  const unit = PAIR_UNIT[x.pair];
  const decimals = PAIR_DECIMALS[x.pair];
  const anyExtras = extrasOn(values).length + moreOn(values).length > 0;
  // F6: the lock clock from graduation. F7: the team shares held for a claim link, and the day their link stops working.
  const fromGrad = Boolean(dev) && x.vestFromGraduation;
  const held = heldRows(x);
  const [curve, after] = splitsSent(values);
  const quoted = status.kind === "quoted" ? status.quote : null;
  // The vault's one milestone table, both lists merged by reading (decimals 0: the readings stay in whole units here).
  const table = mergeMilestones(x.burn?.milestones ?? [], x.devMilestones ?? [], 0).map((m) => ({ cap: Number(m.threshold), burnBps: m.burnReserveReleaseBps, devBps: m.devReleaseBps }));
  // Readings of a new coin and at graduation: from the priced launch when there is one, else as read for the extras step.
  const readings = quoted?.launchReading && quoted.graduationReading ? { launchCap: BigInt(quoted.launchReading), gradCap: BigInt(quoted.graduationReading), decimals }
    : facts?.[x.pair] ? { launchCap: facts[x.pair]!.launchCap, gradCap: facts[x.pair]!.gradCap, decimals } : null;
  // Null for anything that is not a date a calendar holds: this is drawn while the form is still being typed.
  const day = (ms: number) => (Number.isFinite(ms) && Math.abs(ms) < 8e15 ? new Date(ms).toISOString().slice(0, 10) : null);
  // The burn deadline is fixed when the launch is priced. Before that, the review shows the day it would be if priced today.
  const deadline = !x.burn ? null : quoted?.reserveDeadlineTs ? day(quoted.reserveDeadlineTs * 1000) : day(Date.parse(today) + x.burn.deadlineDays * 86_400_000);
  // What dev-lock milestones take out of the dev buy: that share never unlocks by date and never goes to the payout wallet.
  const holderBps = dev ? devHolderBps(x) : 0;
  const creatorBps = EXTRA_LIMITS.bps - holderBps;
  const allToHolders = holderBps >= EXTRA_LIMITS.bps;
  // The dev rows as the vault keeps them: lowest reading first, each named by its reading.
  const devReleases = table.filter((m) => m.devBps > 0).map((m) => ({ cap: m.cap, bps: m.devBps }));
  // The share set aside comes out of buyback and burn in both splits: the bar and every figure show what the vault will hold.
  const reserveBps = reserveShown(x, split);
  const threeOf = (of: typeof split) => `${percent(of.buybackBurnBps - reserveBps)}${reserveBps ? ` + ${percent(reserveBps)} set aside` : ""} / ${percent(of.holderRewardsBps)} / ${percent(of.creatorPayoutBps)}`;
  const inTeam = Boolean(x.team?.some((t) => !t.held && t.wallet === wallet));
  // A held share's deadline is fixed when the launch is priced. Before that, the review shows the day it would be if priced today.
  const claimBy = x.claimDays === null ? null : quoted?.held[0] ? day(quoted.held[0].deadlineTs * 1000) : day(Date.parse(today) + x.claimDays * 86_400_000);
  // The preview's result takes the list's place. "the list" brings the list back without losing the result.
  const [listAgain, setListAgain] = useState(false);
  const checked = status.kind === "preview" && !listAgain;
  const [seen, setSeen] = useState(status.kind);
  if (seen !== status.kind) {
    setSeen(status.kind);
    setListAgain(false);
  }

  // A new result is brought into view inside the dialog (its body is the one place that may scroll).
  const result = useRef<HTMLDivElement>(null);
  const stage = status.kind === "submitting" ? status.stage : "";
  useEffect(() => {
    if (status.kind !== "idle") result.current?.scrollIntoView({ block: "nearest" });
    // The check's result takes the place of the button that was pressed, so focus would fall to the page: it goes to
    // the dialog's title (now the result's), as when the dialog opens.
    if (status.kind === "preview") document.getElementById(result.current?.closest("dialog")?.getAttribute("aria-labelledby") ?? "")?.focus({ preventScroll: true });
  }, [status.kind, stage]);

  const hint = !enabled
    ? status.kind === "preview" ? "That was a check, not a launch. Close this to change anything." : "Launching is off in this preview, so this button checks the whole form and signs nothing."
    : action === "settle-first"
      ? restored ? "An earlier launch is half done. Close its vault with the button above first: it is holding what that launch put in it."
        : "This launch is half done. Use one of the two buttons above first: the vault is holding what the launch put in it."
      : action === "check"
        ? "This asks the network whether the launch landed. It prices nothing and signs nothing."
        : priced
          ? two
            ? "Pressing this opens your wallet three times: once for a message, then once for each of the two transactions. Nothing is sent until both are signed. You can still say no in the wallet."
            : "Pressing this opens your wallet twice: once for a message, once for the transaction. You can still say no in the wallet."
          : "First press: checks the form and works out the exact cost. Nothing is signed until you press again.";

  return (
    <Dialog
      ref={ref} size="m" className={s.reviewDialog} onClose={onClose}
      title={checked ? "checked. all gud" : found ? "an unfinished launch" : "the launch, exactly"}
      lede={checked ? "this is a preview, so that is as far as it goes today." : found ? "found again after a reload. its vault is still waiting." : "your launch. read it anyway."}
      footer={
        <>
          <p className={s.footHint} id="launch-go-hint">{hint}</p>
          {status.kind === "preview" ? (
            <>
              <Button tone="ghost" onClick={() => setListAgain((was) => !was)}>{listAgain ? "the result" : "the list"}</Button>
              <Button icon={<CheckIcon />} aria-describedby="launch-go-hint" onClick={onDone}>done</Button>
            </>
          ) : (
            <Button type="submit" disabled={!ready} aria-disabled={busy || action === "settle-first" || undefined} aria-describedby="launch-go-hint" data-busy={busy ? "" : undefined} className={s.go}>
              {status.kind === "pricing" ? "Pricing it"
                : status.kind === "unknown" ? (status.checking ? "Asking the network" : "Check again")
                  : busy ? "Waiting for your wallet"
                    : !enabled ? "Check this launch"
                      : action === "settle-first" ? (restored ? "Close its vault first" : "Finish or undo it first")
                        : priced ? "Sign and launch" : "Price this launch"}
            </Button>
          )}
        </>
      }
    >
      <div className={s.review}>
        {checked || found ? null : (
          <>
            <div className={s.sumCoin}>
              <p className={s.sumName}>{name ? name : <Blank />} <span className={s.sumTicker}>{symbol || <Blank>No ticker yet</Blank>}</span></p>
              <p className={s.sub}>{values.image ? `Picture: ${values.image.name}, ${megabytes(values.image.size)}` : "No picture"}</p>
            </div>
            <div className={s.bricks}>
              {x.gradSplit ? <p className={s.sub}>{EXTRAS_TEXT.gradCurve}</p> : null}
              <SplitBar burnBps={split.buybackBurnBps - reserveBps} holdersBps={split.holderRewardsBps} creatorBps={split.creatorPayoutBps} reserveBps={reserveBps} locked={values.locked} size="l" />
              <dl className={s.legend}>
                <div data-part="burn"><dt>Buyback and burn</dt><dd>{percent(split.buybackBurnBps - reserveBps)}</dd></div>
                <div data-part="holders"><dt>Holder rewards</dt><dd>{percent(split.holderRewardsBps)}</dd></div>
                <div data-part="creator"><dt>Creator payout</dt><dd>{percent(split.creatorPayoutBps)}</dd></div>
                {reserveBps ? <div data-part="reserve"><dt>Set aside for milestones</dt><dd>{percent(reserveBps)}</dd></div> : null}
              </dl>
              {x.gradSplit ? (
                <>
                  <p className={s.sub}>{EXTRAS_TEXT.gradAfter}</p>
                  <SplitBar burnBps={after.buybackBurnBps - reserveBps} holdersBps={after.holderRewardsBps} creatorBps={after.creatorPayoutBps} reserveBps={reserveBps} size="m" />
                </>
              ) : null}
            </div>
            <dl className={s.kv}>
              {fromLink ? <Row label={LINKS.reviewLabel}>{LINKS.reviewValue}</Row> : null}
              {x.gradSplit ? (
                // Two splits: the bricks above are the first column, and the second sits beside it in numbers.
                <Row label="Split" wide sub={`${values.locked ? SAY.splitLocked : SAY.splitOpen}${values.locked ? (x.trial ? ` ${HOLD.lockedExcept}` : "") : " With the lock off, the vault makes smaller buybacks."}`}>
                  {values.locked ? <Tag tone="green" icon={<LockIcon />}>Locked</Tag> : <Tag tone="butter">Not locked</Tag>}
                  <span className={s.twoSplits}>
                    <span><span className={s.sub}>{EXTRAS_TEXT.gradCurve}</span>{threeOf(curve)}</span>
                    <span><span className={s.sub}>{EXTRAS_TEXT.gradAfter}</span>{threeOf(after)}</span>
                  </span>
                </Row>
              ) : (
                <Row label="Split" sub={`one split, the same on the bonding curve and after graduation. ${values.locked ? "nobody can change it, us included" : "you can change it after launch. with the lock off, the vault makes smaller buybacks"}${values.locked && x.trial ? `. ${HOLD.lockedExcept}` : ""}`}>
                  {values.locked ? <Tag tone="green" icon={<LockIcon />}>Locked</Tag> : <Tag tone="butter">Not locked</Tag>}
                </Row>
              )}
              <Row
                label="Payout wallet"
                sub={[
                  !enabled && wallet === PRETEND_WALLET ? "a pretend address for this preview. nobody owns it." : null,
                  // With a team the creator share goes to the team: this wallet is paid from fees only as one of them.
                  x.team ? (inTeam ? SAY.payoutInTeam : SAY.payoutNoFees) : null,
                  x.team && dev && !allToHolders ? `${holderBps > 0 ? "The creator's part of the dev buy" : "The dev buy"} unlocks to it.` : null,
                  x.team && !inTeam && (!dev || allToHolders) ? (dev ? "Nothing unlocks to it either: the dev buy is released only at milestones." : "With no dev buy it receives nothing.") : null,
                ].filter(Boolean).join(" ") || undefined}
              >
                {wallet ? <span className={s.address}>{wallet}</span> : <Blank />}
              </Row>
              <Row
                label="Dev buy"
                sub={dev ? (
                  <>
                    bought at launch, then locked
                    {allToHolders ? <>. Nothing unlocks by date. {holderPart(holderBps)}</>
                      : dev.dates ? <>. {holderBps > 0 ? `The creator's ${percent(creatorBps)}: first unlock ` : "First unlock "}<time dateTime={dev.dates.cliff}>{dev.dates.cliff}</time>, fully unlocked <time dateTime={dev.dates.vested}>{dev.dates.vested}</time>{holderBps > 0 ? `. ${holderPart(holderBps)}` : null}</>
                        : holderBps > 0 ? <>. {holderPart(holderBps)}</> : null}
                    {fromGrad && !allToHolders ? <>. {GRAD.dates}</> : null}
                    {dev.elsewhere && !allToHolders ? <strong className={s.warn}> {holderBps > 0 ? "The creator's part unlocks" : "Unlocks"} to the payout wallet, not the wallet that pays for it.</strong> : null}
                  </>
                ) : undefined}
              >
                {dev ? (Number.isFinite(dev.amount) && dev.amount > 0 ? <>{solAmount(dev.amount)} <span className={s.unit}>{unit}</span></> : <Blank />) : "None"}
              </Row>
              <Row label="Platform fee" sub={fee !== null ? "of creator fees, taken before the split, read from the chain just now" : undefined}>{fee !== null ? percent(fee) : enabled ? "Read from the chain when you price it" : "Fee to confirm"}</Row>
              {/* One line on a phone, with the note cut to its last word or two, so the review still fits a 360 by 740 screen. */}
              <div className={`${s.kvRow} ${s.firstBlockRow}`}>
                <dt>{FIRST_BLOCK.row}</dt>
                <dd>
                  <span data-first-block={firstBlock.state}>{firstBlock.state === "ok" ? readingShort(firstBlock) : <Blank>{readingShort(firstBlock)}</Blank>}</span>
                  <span className={s.sub}>
                    {firstBlock.state === "ok" && firstBlock.simulated ? `${FIRST_BLOCK.test}. ` : `${FIRST_BLOCK.whose}. `}
                    {dev ? <><span className={s.firstBlockMore}>{FIRST_BLOCK.exemptWhat} </span>{FIRST_BLOCK.exempt}</> : <>{FIRST_BLOCK.none}<span className={s.firstBlockMore}> {FIRST_BLOCK.noneWhen}</span></>}
                  </span>
                </dd>
              </div>
              {/* A link to these rules, for passing on. Built on the press from the form as it stands. */}
              <Row label={LINKS.rowLabel}><CopyLink label={LINKS.copy} values={values} /> <HelpDot label={LINKS.helpLabel}>{LINKS.help}</HelpDot></Row>
            </dl>

            <div className={s.groups}>
              {dev ? (
                <Group title="dev buy lock" open={enabled}>
                  {/* The vault releases what unlocks by date to the creator payout wallet, whoever paid for it. With dev-lock
                      milestones that is the creator's part only: the rest is released at milestones and has no date. */}
                  {allToHolders ? (
                    <Row label="Unlocks by date" sub={`${holderPart(holderBps)} Nothing goes to the creator payout wallet.`}>Nothing</Row>
                  ) : (
                    <>
                      <Row label={holderBps > 0 ? `The creator's ${percent(creatorBps)} unlocks to` : "Unlocks to"} sub={dev.elsewhere ? <strong className={s.warn}>the payout wallet, not the wallet that pays for it</strong> : "the creator payout wallet"}>
                        {dev.payout ? <span className={s.address}>{dev.payout}</span> : <Blank />}
                      </Row>
                      {fromGrad ? (
                        // No dates: both day counts run from the day the coin graduates. No deadline, and nothing is burned.
                        <Row label={GRAD.rowLabel} sub={Number.isInteger(dev.cliff) && Number.isInteger(dev.vest) && dev.cliff <= dev.vest ? `${lockSchedule(dev.cliff, dev.vest, holderBps, true)} ${GRAD.scope}` : undefined}>{GRAD.rowValue}</Row>
                      ) : (
                        <>
                          <Row label="First unlock" sub={dev.dates ? `if the buy lands ${today.slice(0, 10)} (UTC)${holderBps > 0 ? ". For the creator's part only" : ""}` : undefined}>
                            {dev.dates ? <time dateTime={dev.dates.cliff}>{dev.dates.cliff}</time> : <Blank />}
                          </Row>
                          <Row label="Fully unlocked" sub={dev.dates ? lockSchedule(dev.cliff, dev.vest, holderBps) : undefined}>
                            {dev.dates ? <time dateTime={dev.dates.vested}>{dev.dates.vested}</time> : <Blank />}
                          </Row>
                        </>
                      )}
                    </>
                  )}
                </Group>
              ) : null}
              {anyExtras ? (
                <Group title="extras" open={enabled}>
                  <Row label="Pair" sub={<>{SAY.pair(x.pair)}{x.pair === "usdc" ? ` ${SAY.usdcAccount} ${SAY.mayhem}` : null}</>}>{unit}</Row>
                  {x.gradSplit ? (
                    <Row label="After graduation" sub={values.locked ? SAY.splitLocked : SAY.splitOpen}>
                      {threeOf(after)}
                      <span className={s.sub}>{EXTRAS_TEXT.gradAfter}: buyback and burn, holder rewards, creator payout. {EXTRAS_TEXT.gradCurve}: {threeOf(curve)}.</span>
                    </Row>
                  ) : null}
                  {x.loyalty && x.minEligibleCoins !== null ? (
                    <Row label="Holder rewards" sub={<>{SAY.loyalty(x.loyalty.boostBps, x.loyalty.lookbackDays, x.minEligibleCoins)} {SAY.loyaltyTrust} {values.locked ? SAY.loyaltyLocked : SAY.loyaltyOpen}</>}>Weighted by time held</Row>
                  ) : null}
                  {x.team ? (
                    <Row label="Team" sub={<>{SAY.teamOf(curve.creatorPayoutBps, after.creatorPayoutBps)}. {values.locked ? SAY.teamLocked : SAY.teamOpen}{values.locked && held.length ? ` ${HELD.lockedExcept}` : null}{SAY.teamDevBuy(holderBps) ? ` ${SAY.teamDevBuy(holderBps)}` : null}{x.pair === "usdc" ? ` ${SAY.teamUsdc}` : null}</>}>
                      {x.team.map((t, i) => <span className={s.teamRow} key={i}>{t.held ? <span>{HELD.listed}</span> : <span className={s.address}>{t.wallet}</span>} <span>{percent(t.bps)}</span></span>)}
                    </Row>
                  ) : null}
                  {held.length && claimBy ? (
                    <Row label={HELD.rowLabel} sub={<>{SAY.identityLinkLocked} {HELD.once}{quoted ? null : " That date is fixed when the launch is priced: this is the one it would get today."}</>}>
                      {held.map((h) => <span className={s.teamRow} key={h.slot}>{HELD.rowValue(h.bps, claimBy)}</span>)}
                    </Row>
                  ) : null}
                  {x.trial ? (
                    <Row label={HOLD.rowLabel} sub={<>{SAY.trial(x.trial.days)} {HOLD.starts}{x.team ? ` ${HOLD.team}` : null}</>}>{HOLD.rowValue(x.trial.days)}</Row>
                  ) : null}
                  {x.early ? (
                    <Row label={EARLY.rowLabel} sub={<>{SAY.early(x.early.windowSlots)} {SAY.earlyTrust} {EARLY.fixed}</>}>{EARLY.rowValue(x.early.windowSlots)}</Row>
                  ) : null}
                  {x.stallDays !== null ? (
                    <Row label={STALL.rowLabel} sub={<>{SAY.stall(x.stallDays)} {STALL.floor}{x.devMilestones ? ` ${STALL.devBurn(x.stallDays)}` : null} {STALL.operator} {values.locked ? STALL.locked : STALL.open}</>}>{STALL.rowValue(x.stallDays)}</Row>
                  ) : null}
                  {x.burn ? (
                    <Row label="Burn milestones">
                      {percent(x.burn.reserveBps)} set aside, out of buyback and burn
                      <span className={s.sub}>
                        {SAY.reserve(x.burn.reserveBps)} {deadline ? SAY.reserveDeadline(deadline) : null}{deadline && !quoted ? " That date is fixed when the launch is priced: this is the one it would get today." : null}
                        {deadline && !values.locked ? ` ${SAY.reserveOpen(x.burn.reserveBps, deadline)}` : null}
                      </span>
                    </Row>
                  ) : null}
                  {x.devMilestones && dev && x.minEligibleCoins !== null ? (
                    <Row label="Dev-lock milestones" sub={<>{SAY.devWho} {SAY.devExcluded(x.minEligibleCoins)}{values.locked || x.loyalty ? null : ` ${SAY.minOpen}`} {SAY.devNever} {SAY.devClaim}</>}>
                      {percent(holderBps)} of the dev tokens
                      <span className={s.sub}>
                        {SAY.devLock(Number.isFinite(dev.amount) ? solAmount(dev.amount) : "?", unit, devReleases, dev.vest, dev.cliff, fromGrad)}
                        {quoted?.devBuy ? ` The buy is quoted at about ${quoted.devBuy.expectedTokens.toLocaleString("en-US", { maximumFractionDigits: 0 })} coins before pump.fun's fee, ${(quoted.devBuy.expectedTokens / 1e7).toLocaleString("en-US", { maximumFractionDigits: 2 })}% of the supply.` : " The locked amount in coins and percent of supply is shown once the launch is priced."}
                      </span>
                    </Row>
                  ) : null}
                  {table.length > 0 && x.confirmHours !== null ? (
                    // The rule is said once; each milestone is then one short line: its reading and what it releases.
                    <Row label="Milestones" sub={<>{SAY.readings}{x.burn ? ` ${SAY.boost}` : null}</>}>
                      {table.length === 1 ? "1 milestone" : `${table.length} milestones`}
                      <span className={s.sub}>{SAY.milestoneRule(x.confirmHours)}</span>
                      <ul className={s.msList}>
                        {table.map((m) => (
                          <li key={m.cap}>
                            <span className={s.msAt}>{SAY.milestoneAt(m.cap, unit)}</span> <span>{SAY.milestoneDoes(m.burnBps, m.devBps)}.</span>
                            {readings && SAY.multiples(m.cap, readings) ? <span className={s.sub}>{SAY.multiples(m.cap, readings)}</span> : null}
                          </li>
                        ))}
                      </ul>
                    </Row>
                  ) : null}
                </Group>
              ) : null}
              <Group
                title="buyback limits" open={enabled}
                note={`This site sets three limits on each buyback the vault makes: how much one may spend, how soon the next may follow, and how far the price may move while it buys.${values.locked ? "" : " With the lock off, the vault makes smaller buybacks, most of all after graduation, so one buyback can spend far less than the first limit. Locking lifts this."}`}
              >
                <Row label="Most one buyback spends" sub={x.pair === "usdc" ? `pump.fun's starting figure for a USDC coin, divided by ${EXTRA_LIMITS.seedMaxSpendDivisor.toLocaleString("en-US")}. ${lockNote}` : values.locked ? lockNote : `an upper limit. ${lockNote}`}>
                  {x.pair === "sol" ? <>{solExact(BUYBACK_LIMITS.maxSpendLamports)} <span className={s.unit}>SOL</span></>
                    : quoted?.buybackMaxSpend ? <>{unitsExact(quoted.buybackMaxSpend, decimals)} <span className={s.unit}>USDC</span></>
                      : <Blank>{enabled ? "Read from pump.fun when you price it" : "Read from pump.fun when launching is on"}</Blank>}
                </Row>
                <Row label="Shortest gap between buybacks" sub={lockNote}>{BUYBACK_LIMITS.minIntervalSeconds} <span className={s.unit}>seconds</span></Row>
                <Row label="Buyback slippage limit" sub={values.locked ? "with the lock on it can be raised, never lowered" : "you can change it after launch"}>{percent(BUYBACK_LIMITS.maxSlippageBps)}</Row>
              </Group>
              <Group title="pump.fun's part" note="pump.fun fixes these for every coin. Launching here does not change them." open={enabled}>
                <Row label="Supply" sub="6 decimals, both fixed by pump.fun">1,000,000,000</Row>
                <Row label="pump.fun fees" sub={`its creator fee is 0.30% on the bonding curve, paid in ${unit}`}>Unchanged</Row>
                <Row label="Creator fees" sub={SAY.detach}>Can be redirected</Row>
              </Group>
              <FinePrintGroup values={values} open={enabled} feeBps={fee} launcher={launcher} />
            </div>

            {enabled ? (
              <div className={s.walletRow}>
                <p className={s.walletLabel} id={`${walletId}-label`}>Launching wallet</p>
                <WalletControl variant="panel" id={walletId} />
                <p className={s.sub}>{launcher ? `${short(launcher)} pays for the launch, signs it, and is the only wallet that can change unlocked rules later.` : "The wallet that pays for the launch and signs it. Connecting only shows this site its address."}</p>
              </div>
            ) : null}
          </>
        )}

        <div ref={result} role="status" aria-live="polite" className={s.resultSlot}>
          {status.kind === "preview"
            ? (checked ? <Checked values={values} picture={picture} facts={status.facts} /> : <p className={s.result} data-tone="positive">Checked: every rule passes. Nothing was signed.</p>)
            : <Result status={status} errors={errors} onFix={onFix} onRetry={onRetry} onRefund={onRefund} values={values} heldShown={heldShown} />}
        </div>
      </div>
    </Dialog>
  );
}
