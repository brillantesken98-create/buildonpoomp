"use client";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { HelpDot } from "@/components/ui/HelpDot";
import { WalletControl } from "@/components/wallet/WalletControl";
import type { Pending } from "@/lib/chain/launch";
import type { PreparedTrade, TradeRead } from "@/lib/chain/trade";
import { FIRST_SLOT, UPSTREAM } from "@/lib/copy/p0";
import { firstSlotShown, pumpPaused, type PumpGate } from "@/lib/platform-shared";
import {
  BUTTON, COIN_DECIMALS, CONNECT_TEXT, CROSSES, FATE_UNKNOWN, LANDED_FAILED, MIGRATE_TEXT, MOVED, NEVER_LANDED, REREAD_MS, STAGE_TEXT, UNAVAILABLE,
  accountsLine, ackSentence, balanceProblem, builtIsFresh, busy, customPairNote, defaultSlippageBps, feeLines, feeSummary, firstSlotFee, liveUnavailable, needsAck, pairMismatch, parseUnits,
  receiptLines, receiptOf, simulatedLine, slippagePercent, staticUnavailable, step, tradeKey, unitsExact, unitsShort, unitsShortUp, unitsToText, venueLine,
  type Holdings, type Receipt, type Side, type Status, type TradeEvent,
} from "@/lib/trade";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { SlippageDialog, type SlippageHandle } from "./SlippageDialog";
import { explorerTx } from "./format";
import s from "./dialog.module.css";

type ChainTrade = typeof import("@/lib/chain/trade");
type Props = {
  mint: string; symbol: string; unit: string; decimals: number; quoteKind: number; quoteMint: string; isExample?: boolean; noCoin?: boolean;
  /** The keeper has seen pump.fun redirect this coin's creator fees: they no longer go to its vault. */
  detached?: boolean;
};
type Said = { reason: string; detail?: string };
/** A slippage limit above 10%, accepted for one trade: this side, this wallet, this limit, and a worst case no larger than the one that was shown. */
type Accepted = { side: Side; wallet: string; bps: number; worst: bigint };
const ACCEPT_FIRST = "A slippage limit above 10% has to be accepted in the slippage pop-up first. Nothing was signed.";
const ACCEPT_AGAIN = "The trade changed since you accepted this slippage limit, and it can now cost more than the amount you accepted. Accept it again for this trade. Nothing was signed.";

const GearIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" />
  </svg>
);
const TxLink = ({ signature }: { signature: string }) => (
  <a className={s.textLink} href={explorerTx(signature)} target="_blank" rel="noopener noreferrer">See the transaction<span className="sr-only"> (opens in a new tab)</span></a>
);

/**
 * The trade tab of a coin's pop-up: buy or sell the coin straight on pump.fun (its bonding curve, or its PumpSwap pool
 * after graduation) from the connected wallet. This site adds no fee and no instruction. One button, two presses: the
 * first builds the trade and simulates it with the wallet closed, the second opens the wallet. When nothing can be
 * signed (an example coin, a build without trading, no coin) the tab says why and holds no field and no button.
 */
export function Trade(props: Props) {
  const off = staticUnavailable(props);
  if (off) return <div className={s.stack}><p className={s.strong} data-trade-off={off}>{UNAVAILABLE[off]}</p></div>;
  return <LiveTrade {...props} />;
}

function LiveTrade({ mint, symbol, unit, decimals, quoteKind, quoteMint, detached = false }: Props) {
  const amountId = useId();
  const alertId = useId();
  const says = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const wallet = useWallet();
  const address = wallet.address;
  const root = useRef<HTMLElement>(null);
  const slip = useRef<SlippageHandle>(null);
  const sides = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const quiet = useRef(true);
  const [chainMod, setChainMod] = useState<ChainTrade | null>(null);
  const [shown, setShown] = useState(false);
  const [read, setRead] = useState<TradeRead | null>(null);
  // P0.12b: pump.fun's own programs on this cluster, read live. null until the first read, and null again when a read
  // could not be made: neither pauses anything.
  const [gate, setGate] = useState<PumpGate | null>(null);
  const [unread, setUnread] = useState(false);
  const [wanted, setWanted] = useState<Side>("buy");
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const [accepted, setAccepted] = useState<Accepted | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [trade, setTrade] = useState<PreparedTrade | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pressed, setPressed] = useState(false);
  const [result, setResult] = useState<{ side: Side; signature: string; receipt: Receipt | null } | null>(null);
  const [pending, setPending] = useState<{ pending: Pending; side: Side; before: Holdings; reason: string; asking?: boolean } | null>(null);
  const go = (event: TradeEvent) => setStatus((now) => step(now, event));

  // The chain is asked only once the tab is on screen: every view of the dialog is in the page, this one hidden until chosen.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const seen = new IntersectionObserver((entries) => setShown(entries.some((e) => e.isIntersecting)));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  useEffect(() => { quiet.current = !busy(status) && status !== "unknown"; }, [status]);

  const fetchRead = useCallback(async () => {
    const mod = await import("@/lib/chain/trade");
    // The compatibility read is kept for a minute inside that module and asks about the cluster, not this coin, so
    // every re-read and every coin's tab shares one answer. A gate read that fails answers null and gates nothing.
    const [next, gate] = await Promise.all([mod.readTrade(mint, address), mod.readPumpCompat()]);
    return { mod, next, gate };
  }, [mint, address]);
  const load = useCallback(() => {
    const mine = ++seq.current;
    return fetchRead().then(({ mod, next, gate }) => {
      if (mine !== seq.current) return;
      setChainMod(mod);
      setRead(next);
      setGate(gate);
      setUnread(false);
      setStatus((now) => step(now, { type: "read-ok" }));
    }, () => {
      // A read that fails after an earlier one worked keeps the earlier figures: the check before signing reads again anyway.
      if (mine === seq.current) setUnread(true);
    });
  }, [fetchRead]);

  useEffect(() => {
    if (!shown) return;
    void load();
    const timer = setInterval(() => { if (!document.hidden && root.current?.offsetParent && quiet.current) void load(); }, REREAD_MS);
    return () => clearInterval(timer);
  }, [shown, load]);

  const state = read?.state ?? null;
  const venue = state?.venue ?? null;
  const holdings = read && read.wallet === address ? read.holdings : null;
  // Every amount here is parsed and printed with the decimals and the unit of this site's record of the coin. The chain
  // is the authority: if it says the coin trades in something else, nothing is quoted and nothing is built.
  const mismatch = Boolean(state && (venue === "curve" || venue === "pool") && pairMismatch(state, { decimals, isSol: quoteKind === 0 }));
  // Paused only when a live read of pump.fun's programs said so (P0): a read that has not happened or failed is null.
  const paused = pumpPaused(gate);
  const gone = liveUnavailable(read ? { error: false, venue, mismatch, paused } : unread ? { error: true, venue: null, paused } : paused ? { error: false, venue: null, paused } : null);
  const buyOff = Boolean(state?.buysDisabled);
  const sellOff = Boolean(state?.sellsDisabled);
  const side: Side = buyOff && !sellOff ? "sell" : wanted;
  const slipBps = picked ?? defaultSlippageBps(venue);
  const payDecimals = side === "buy" ? decimals : COIN_DECIMALS;
  const payName = side === "buy" ? unit : symbol;
  const getName = side === "buy" ? symbol : unit;
  const getDecimals = side === "buy" ? COIN_DECIMALS : decimals;
  const parsed = useMemo(() => (text.trim() ? parseUnits(text, payDecimals, payName) : null), [text, payDecimals, payName]);
  const units = parsed?.ok ? parsed.units : null;
  const live = useMemo(() => (chainMod && read && units !== null && !mismatch && (venue === "curve" || venue === "pool") ? chainMod.quoteTrade(read, side, units, slipBps) : null), [chainMod, read, units, side, slipBps, venue, mismatch]);
  const held = trade && (status === "ready" || status === "signing" || status === "sending" || status === "confirming") ? trade : null;
  const figures = held?.figures ?? (live?.ok ? live.figures : null);
  const locked = busy(status) || status === "unknown";
  const quoteIsSol = Boolean(state?.quoteIsSol);
  const redirected = detached || Boolean(read?.redirected);
  // An acceptance covers the trade it was given for and nothing larger: the same side, wallet and limit, and a worst
  // case, on the amount typed now, that is no more than the one the visitor ticked.
  const liveWorst = live?.ok ? live.figures.worstCase : null;
  const ackOk = Boolean(accepted && accepted.side === side && accepted.wallet === address && accepted.bps === slipBps && liveWorst !== null && liveWorst <= accepted.worst);
  const askAgain = (why: string) => {
    setAccepted(null);
    setSaid({ reason: why });
    slip.current?.open(root.current?.querySelector('button[aria-label="change the slippage limit"]') ?? null, slipBps);
  };

  // What the last press came to is brought into view inside the dialog (its body is the one place that may scroll):
  // on a phone the lines under the button, and a refusal, would otherwise sit below the fold.
  useEffect(() => {
    if (said || status === "unknown") alert.current?.scrollIntoView({ block: "nearest" });
    else if (status === "ready") says.current?.scrollIntoView({ block: "nearest" });
  }, [said, status]);

  const edit = () => { setTrade(null); setNote(null); setSaid(null); go({ type: "edit" }); };
  const refuse = (reason: Said) => { setSaid(reason); };

  const finish = async (did: Side, signature: string, before: Holdings) => {
    let receipt: Receipt | null = null;
    try {
      const after = chainMod ? await chainMod.readTrade(mint, address) : null;
      if (after) setRead(after);
      if (after?.holdings) receipt = receiptOf(before, after.holdings);
    } catch { /* the trade is confirmed either way; the receipt says the balances could not be read again */ }
    setResult({ side: did, signature, receipt });
    setTrade(null);
    setPending(null);
    setText("");
    setPressed(false);
    go({ type: "landed" });
  };

  const sign = async (built: PreparedTrade) => {
    const signer = getSigner();
    if (!chainMod || !signer || signer.address !== address) { refuse({ reason: "Connect the wallet this trade was checked for. Nothing was signed." }); return; }
    go({ type: "sign" });
    const sent = await chainMod.sendTrade(built, signer, (stage) => go({ type: "stage", stage }));
    if (sent.ok) return finish(built.side, sent.signature, built.before);
    if (sent.sent) {
      setPending({ pending: sent.sent, side: built.side, before: built.before, reason: sent.reason });
      go({ type: "lost" });
      return;
    }
    setTrade(null);
    refuse({ reason: sent.reason, detail: sent.detail });
    go({ type: "failed" });
    void load();
  };

  const recheck = async () => {
    if (!chainMod || !pending || pending.asking) return;
    setPending({ ...pending, asking: true });
    const checked = await chainMod.checkTrade(pending.pending);
    if (checked.state === "landed") return finish(pending.side, pending.pending.signature, pending.before);
    if (checked.state === "unknown") { setPending({ ...pending, reason: checked.reason, asking: false }); return; }
    setPending(null);
    setTrade(null);
    refuse({ reason: checked.state === "failed" ? LANDED_FAILED : NEVER_LANDED, detail: `signature ${pending.pending.signature}` });
    go({ type: checked.state === "failed" ? "failed" : "gone" });
    void load();
  };

  const press = async () => {
    if (status === "unknown") return recheck();
    if (!chainMod || !address || busy(status) || status === "idle" || status === "reading") return;
    setPressed(true);
    setSaid(null);
    setNote(null);
    // No amount, or one that does not parse: the field says so itself, and takes focus.
    if (units === null) { document.getElementById(amountId)?.focus(); return; }
    const short = holdings ? balanceProblem({ side, have: side === "buy" ? holdings.quote : holdings.coin, need: units, decimals: payDecimals, name: payName, quoteIsSol }) : null;
    if (short) return refuse({ reason: short });
    if (live && !live.ok) return refuse({ reason: live.reason });
    if (needsAck(slipBps) && !ackOk) return askAgain(accepted ? ACCEPT_AGAIN : ACCEPT_FIRST);
    const key = tradeKey(side, units, slipBps, address);
    const was = status === "ready" ? trade : null;
    if (was && builtIsFresh(was, key, Date.now())) return sign(was);
    setResult(null);
    go({ type: "check" });
    const made = await chainMod.prepareTrade({ mint, wallet: address, side, units, slippageBps: slipBps, acknowledgeHighSlippage: ackOk && needsAck(slipBps) });
    if (!made.ok) {
      setTrade(null);
      refuse({ reason: made.reason, detail: made.detail });
      go({ type: "refused" });
      void load();
      return;
    }
    setRead(made.read);
    // The market is read again when the trade is built. If the limit can now cost more than was accepted, the trade is dropped.
    if (needsAck(slipBps) && (!accepted || made.trade.figures.worstCase > accepted.worst)) {
      setTrade(null);
      go({ type: "refused" });
      return askAgain(ACCEPT_AGAIN);
    }
    setTrade(made.trade);
    go({ type: "built" });
    // A trade built again because the first went stale is signed at once only when its floor is the one on screen.
    if (was) {
      if (made.trade.figures.least === was.figures.least) return sign(made.trade);
      setNote(MOVED);
    }
  };

  const onSides = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key) || locked) return;
    event.preventDefault();
    const to: Side = side === "buy" ? "sell" : "buy";
    if ((to === "buy" && buyOff) || (to === "sell" && sellOff)) return;
    setWanted(to);
    setText("");
    edit();
    sides.current?.querySelector<HTMLButtonElement>(`[data-side="${to}"]`)?.focus();
  };
  const pick = (to: Side) => {
    if (locked || to === side || (to === "buy" && buyOff) || (to === "sell" && sellOff)) return;
    setWanted(to);
    setText("");
    edit();
  };

  const worstCase = (bps: number): bigint | null => {
    if (!chainMod || !read || units === null) return null;
    const at = chainMod.quoteTrade(read, side, units, bps);
    return at.ok ? at.figures.worstCase : null;
  };

  if (gone === "unread") {
    return (
      <section ref={root} className={s.stack} aria-label={`Trade ${symbol}`}>
        <p className={s.strong} role="alert">{UNAVAILABLE.unread}</p>
        <div><Button tone="soft" size="s" onClick={() => { setUnread(false); void load(); }}>try again</Button></div>
      </section>
    );
  }
  if (gone === "migrating" || gone === "not-found" || gone === "mismatch" || gone === "paused") {
    return (
      <section ref={root} className={s.stack} aria-label={`Trade ${symbol}`}>
        <p className={s.strong} role={gone === "mismatch" || gone === "paused" ? "alert" : undefined} data-trade-off={gone}>{UNAVAILABLE[gone]}</p>
        {gone === "migrating" ? (address ? <Migrate mint={mint} address={address} chainMod={chainMod} onDone={load} /> : <div className={s.connect}><p>{CONNECT_TEXT}</p><WalletControl variant="panel" /></div>) : null}
      </section>
    );
  }

  const have = holdings ? (side === "buy" ? holdings.quote : holdings.coin) : null;
  // pump.fun's first-slot fee: in scope for this coin, this wallet and this slot, as the quote itself worked it out
  // (P0.4). The rate is inside every figure above, so this is a row of the quote, never an amount added to it.
  const firstSlot = firstSlotShown(gate, Boolean(state?.block0?.applies));
  const firstSlotAmount = figures ? firstSlotFee(figures) : null;
  const help = figures && (venue === "curve" || venue === "pool") ? feeLines(figures, unit, decimals, venue, redirected) : [];
  // pump.fun has changed something since this build was checked against it: a note, and both presses stay live.
  const upstreamChanged = Boolean(gate?.upstreamChanged);
  const creates = held ? accountsLine(held.tokenAccountCreates) : null;
  const amountError = parsed && !parsed.ok ? parsed.error : pressed && !text.trim() ? "Type an amount, like 0.5." : null;
  // The receipt of the trade that just landed. It takes the quote box's place until a new amount is typed, then moves under the button.
  const receipt = result && (status === "done" || status === "quoted") ? (
    <div className={s.tradeReceipt} data-receipt="">
      <p className={s.strong}>{result.side === "buy" ? "Bought" : "Sold"}. <TxLink signature={result.signature} /></p>
      {result.receipt ? receiptLines(result.receipt, symbol, unit, decimals).map((line) => <p key={line} className="nums">{line}</p>) : <p>The trade is confirmed. This wallet&apos;s balances could not be read again just now.</p>}
    </div>
  ) : null;
  const receiptFirst = Boolean(receipt) && status === "done" && !figures;
  const waiting = <><span aria-hidden="true">…</span><span className="sr-only">no amount yet</span></>;

  return (
    <section ref={root} className={s.trade} aria-label={`Trade ${symbol}`} data-status={status}>
      <div className={s.tradeForm}>
        <p className={s.tradeVenue}>
          {venue === "curve" || venue === "pool" ? <><strong>{venueLine(venue, read?.progressBps ?? null)}.</strong> Trades in {unit}.</> : <span role="status">Reading the market.</span>}
        </p>
        {quoteKind === 3 ? <p className={s.tradeNote}>{customPairNote(quoteMint)}</p> : null}
        {buyOff ? <p className={s.tradeNote} role="status">pump.fun has paused buying on PumpSwap.{sellOff ? "" : " Selling still works."}</p> : null}
        {sellOff ? <p className={s.tradeNote} role="status">pump.fun has paused selling on PumpSwap.</p> : null}
        <div ref={sides} className={s.seg} role="radiogroup" aria-label="Buy or sell" onKeyDown={onSides}>
          {(["buy", "sell"] as const).map((v) => (
            <button key={v} type="button" role="radio" data-side={v} className={s.segButton} aria-checked={side === v} aria-disabled={(v === "buy" ? buyOff : sellOff) || locked || undefined} tabIndex={side === v ? 0 : -1} onClick={() => pick(v)}>{v}</button>
          ))}
        </div>
        <Field
          id={amountId} aria-describedby={said ? alertId : undefined}
          label={side === "buy" ? `Amount of ${unit} to pay` : `Amount of ${symbol} to sell`}
          inputMode="decimal" autoComplete="off" spellCheck={false} placeholder="0.0" trailing={payName}
          value={text} readOnly={locked} error={amountError} showError={pressed}
          onChange={(e) => { setText(e.target.value); edit(); }}
        />
        {address ? (
          <p className={s.holds}>
            <span>{have === null ? "Reading this wallet." : <>Wallet holds <span className="nums">{unitsExact(have, payDecimals)}</span> {payName}{side === "buy" && quoteIsSol ? ", keep some for fees" : ""}.</>}</span>
            {side === "sell" && have !== null && have > BigInt(0) && !locked ? <button type="button" className={`${s.textLink} ${s.useAll}`} onClick={() => { setText(unitsToText(have, COIN_DECIMALS)); edit(); }}>use all</button> : null}
          </p>
        ) : null}
      </div>

      <div className={s.tradeQuote}>
        {receiptFirst ? <div role="status" aria-live="polite" className={s.tradeSays}>{receipt}</div> : null}
        <dl className={s.quote} hidden={receiptFirst || undefined}>
          <div className={s.quoteRow}>
            <dt>You pay</dt>
            <dd className="nums">{figures ? <>{unitsExact(figures.pay, payDecimals)} <span className={s.unit}>{payName}</span></> : waiting}</dd>
          </div>
          <div className={s.quoteRow}>
            <dt>You receive about</dt>
            <dd className="nums">{figures ? <>{unitsShort(figures.receive, getDecimals)} <span className={s.unit}>{getName}</span></> : waiting}</dd>
          </div>
          <div className={s.quoteRow} data-limit="">
            <dt>At least<span className={s.sub}>slippage limit {slippagePercent(slipBps)}</span></dt>
            <dd className="nums">
              {figures ? <>{unitsShort(figures.least, getDecimals)} <span className={s.unit}>{getName}</span></> : waiting}
              <IconButton label="change the slippage limit" className={s.gear} aria-disabled={locked || undefined} onClick={(e) => { if (!locked) slip.current?.open(e, slipBps); }}><GearIcon /></IconButton>
            </dd>
          </div>
          {firstSlot ? (
            <div className={s.quoteRow} data-first-slot="">
              <dt>{FIRST_SLOT.row}<HelpDot label={FIRST_SLOT.helpLabel}>{FIRST_SLOT.note}<br />{FIRST_SLOT.inside}</HelpDot></dt>
              <dd className="nums">{firstSlotAmount === null ? waiting : <>{unitsShortUp(firstSlotAmount, decimals)} <span className={s.unit}>{unit}</span></>}</dd>
            </div>
          ) : null}
        </dl>
        {receiptFirst ? null : figures ? (
          <p className={s.feeLine}>{feeSummary(figures, unit, decimals)}<HelpDot label="the fees and limits of this trade">{help.map((line, i) => <span key={i}>{i ? <br /> : null}{line}</span>)}</HelpDot></p>
        ) : (
          <p className={s.feeLine}>pump.fun&apos;s fees are inside the amounts. This site adds no fee.</p>
        )}
        {figures?.crossesGraduation ? <p className={s.tradeNote}>{CROSSES}</p> : null}
        {figures && needsAck(slipBps) ? <p className={s.tradeNote}>{ackSentence(unitsShortUp(figures.worstCase, decimals), unit)}</p> : null}

        {/* A refusal sits above the button, where it is on screen on a phone too; the lines about a built trade stay under it. */}
        {status === "unknown" && pending ? (
          <div ref={alert} id={alertId} role="alert" className={s.tradeSays}>
            <p className={s.error}>{FATE_UNKNOWN}</p>
            <p>{pending.reason} <TxLink signature={pending.pending.signature} /></p>
          </div>
        ) : said ? (
          <div ref={alert} id={alertId} role="alert" className={s.tradeSays}>
            <p className={s.error}>{said.reason}</p>
            {said.detail ? <p className={s.faint}>{said.detail}</p> : null}
          </div>
        ) : null}

        {/* P0: pump.fun changed something. The note sits above the button and the button stays live: every trade is
            built and simulated before the wallet opens, so a change that breaks something refuses instead of filling. */}
        {upstreamChanged ? (
          <>
            <p className={s.tradeNote} data-upstream="" role="status">{UPSTREAM.program}</p>
            <p className="hand" aria-hidden="true">{UPSTREAM.note}</p>
          </>
        ) : null}

        {address ? (
          <div className={s.tradeGo}>
            <Button full onClick={press} aria-disabled={busy(status) || pending?.asking || status === "idle" || status === "reading" || undefined} data-press="trade">{pending?.asking ? "asking the network" : BUTTON[status]}</Button>
          </div>
        ) : (
          <div className={s.connect}><p>{CONNECT_TEXT}</p><WalletControl variant="panel" /></div>
        )}

        <div ref={says} role="status" aria-live="polite" className={s.tradeSays}>
          {STAGE_TEXT[status] ? <p>{STAGE_TEXT[status]}</p> : null}
          {status === "ready" && !note ? <p>Built and simulated. Nothing is signed yet. Press again to open your wallet.</p> : null}
          {note ? <p>{note}</p> : null}
          {/* Under the button, so the button does not move between the two presses. */}
          {held && (creates || held.simulated) ? <p className={s.tradeNote} data-built="">{creates ? `${creates} ` : ""}{held.simulated ? simulatedLine(held.simulated, symbol, unit, decimals, quoteIsSol) : ""}</p> : null}
          {receiptFirst ? null : receipt}
        </div>
      </div>
      <SlippageDialog
        ref={slip} unit={unit} decimals={decimals} worstCase={worstCase}
        onDone={(bps, ok) => {
          const worst = ok ? worstCase(bps) : null;
          setPicked(bps);
          setAccepted(worst !== null && address ? { side, wallet: address, bps, worst } : null);
          edit();
        }}
      />
    </section>
  );
}

/** pump.fun's migration, sent by whoever wants the pool open. Two presses, like a trade: check with the wallet closed, then sign. */
function Migrate({ mint, address, chainMod, onDone }: { mint: string; address: string; chainMod: ChainTrade | null; onDone: () => void }) {
  const [status, setStatus] = useState<Status>("quoted");
  const [built, setBuilt] = useState<Awaited<ReturnType<ChainTrade["prepareMigrate"]>> | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [signature, setSignature] = useState<string | null>(null);
  const go = (event: TradeEvent) => setStatus((now) => step(now, event));

  const press = async () => {
    if (!chainMod || busy(status) || status === "done") return;
    setSaid(null);
    if (status === "unknown" && pending) {
      const checked = await chainMod.checkTrade(pending);
      if (checked.state === "landed") { setSignature(pending.signature); go({ type: "landed" }); onDone(); return; }
      if (checked.state === "unknown") { setSaid(checked.reason); return; }
      setSaid(checked.state === "failed" ? "The migration reached the chain and failed there. Only the network fee was spent." : "The migration was not put in a block in time. It can no longer land, and nothing left your wallet.");
      go({ type: checked.state === "failed" ? "failed" : "gone" });
      return;
    }
    if (status === "ready" && built?.ok && Date.now() - built.at < 45_000) {
      const signer = getSigner();
      if (!signer || signer.address !== address) { setSaid("Connect the wallet the migration was checked for. Nothing was signed."); return; }
      go({ type: "sign" });
      const sent = await chainMod.sendMigrate(built.built, signer, (stage) => go({ type: "stage", stage }));
      if (sent.ok) { setSignature(sent.signature); go({ type: "landed" }); onDone(); return; }
      if (sent.sent) { setPending(sent.sent); setSaid(sent.reason); go({ type: "lost" }); return; }
      setSaid(sent.reason);
      go({ type: "failed" });
      return;
    }
    go({ type: "check" });
    const made = await chainMod.prepareMigrate(mint, address);
    setBuilt(made);
    if (!made.ok) { setSaid(made.reason); go({ type: "refused" }); if (/not waiting/.test(made.reason)) onDone(); return; }
    go({ type: "built" });
  };
  const label = status === "ready" ? "sign in wallet" : status === "unknown" ? "check again" : status === "checking" ? "checking" : busy(status) ? BUTTON[status] : "send the migration";
  return (
    <div className={s.stack}>
      <p className={s.faint}>{MIGRATE_TEXT}</p>
      {status === "done" ? null : <div><Button tone="soft" size="s" onClick={press} aria-disabled={busy(status) || !chainMod || undefined} data-press="migrate">{label}</Button></div>}
      <div role="status" aria-live="polite" className={s.tradeSays}>
        {status === "ready" ? <p>Built and simulated. Nothing is signed yet. Press again to open your wallet.</p> : null}
        {STAGE_TEXT[status] && status !== "checking" ? <p>{STAGE_TEXT[status]?.replace("the trade", "the migration")}</p> : null}
        {status === "done" && signature ? <p className={s.strong}>The migration landed. The PumpSwap pool is open. <TxLink signature={signature} /></p> : null}
      </div>
      {said ? <p className={s.error} role="alert">{status === "unknown" ? `We do not know yet if the migration went through. ${said}` : said}</p> : null}
    </div>
  );
}
