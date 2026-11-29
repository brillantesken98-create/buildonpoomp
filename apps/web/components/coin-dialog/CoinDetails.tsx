import type { ReactNode } from "react";
import { CONFIG } from "@/lib/config";
import { WAITING } from "@/lib/copy/p0";
import { TOKEN_DECIMALS, TOTAL_SUPPLY, pct, totals, twoSplits, type Coin, type VaultEvent } from "@/lib/platform-shared";
import { Button } from "@/components/ui/Button";
import { HelpDot } from "@/components/ui/HelpDot";
import { SplitBar } from "@/components/ui/SplitBar";
import { Tag } from "@/components/ui/Tag";
import { ExternalIcon, LockIcon } from "@/components/ui/icons";
import { CoinPicture } from "@/components/coin-showcase/CoinPicture";
import { Activity, activityRows } from "./Activity";
import { BurnChart, hasBurnChart } from "./BurnChart";
import { Claim } from "./Claim";
import { CopyButton } from "./CopyButton";
import { DevBuyRecovery } from "./DevBuyRecovery";
import { DevLock } from "./DevLock";
import { EligibleHelp, LoyaltyRules, MilestoneRules, TeamRules } from "./Extras";
import { Tabs, type TabItem } from "./Tabs";
import { Trade } from "./Trade";
import { CLUSTER_NAME, DETACHED, PUMP_SITE_HAS_COIN, compact, count, explorerAddress, explorerName, isoDate, isoStamp, pumpCoinUrl, quoteAmount, ruleParts, splitWords, supplyShare } from "./format";
import type { CoinExtras } from "@/lib/coin-extras";
import type { Round } from "./rounds";
import s from "./dialog.module.css";

/** A real coin's totals are the vault's own lifetime counters; the example coin's are summed from its example events. */
function sumsOf(coin: Coin, events: VaultEvent[]) {
  const sums = coin.totals ?? totals(events);
  const boughtTokens = coin.totals?.boughtTokens ?? events.filter((e) => e.kind === "buyback").reduce((a, e) => a + (e.tokens ?? 0), 0);
  return { ...sums, boughtTokens };
}

/** What goes around the coin's details: the dialog's title, the line under it and the links out. Shared by the route's dialog and the preview's. */
export function coinDialogFrame(coin: Coin): { title: ReactNode; lede: ReactNode; footer: ReactNode } {
  return {
    // A vault with no coin behind it has no ticker to print beside its name.
    title: coin.noCoin ? coin.name : <>{coin.name} <span className={s.titleTicker}>{coin.symbol}</span></>,
    lede: coin.isExample ? <span className={s.exampleNotice}><Tag tone="butter">example</Tag> Example coin: this coin does not exist on any chain</span> : undefined,
    footer: coin.isExample ? undefined : (
      <>
        {PUMP_SITE_HAS_COIN ? (
          <Button tone="soft" size="s" href={pumpCoinUrl(coin.mint)} target="_blank" rel="noopener noreferrer" iconEnd={<ExternalIcon />}>View on pump.fun<span className="sr-only"> (opens in a new tab)</span></Button>
        ) : null}
        <Button tone="soft" size="s" href={explorerAddress(coin.mint)} target="_blank" rel="noopener noreferrer" iconEnd={<ExternalIcon />}>View on explorer<span className="sr-only"> (opens {explorerName} in a new tab)</span></Button>
      </>
    ),
  };
}

/**
 * Everything the old coin page held, inside the coin's dialog. The first view is the picture, three figures and
 * the split bar; the rest is one tab away: rules, vault totals and the burn chart, the dev lock, the activity with
 * its receipts, a connected wallet's claim, and the coin's own facts.
 * Screen question, as before: what has this coin's vault done with its creator fees?
 */
/** `extras`: what a version 2 vault adds (team, milestones, loyalty), or null when it was not read. Nothing about them is printed then. */
export function CoinDetails({ coin, events, rounds, extras = null }: { coin: Coin; events: VaultEvent[]; rounds: Round[]; extras?: CoinExtras | null }) {
  const sums = sumsOf(coin, events);
  const rows = activityRows(events, rounds);
  // Every amount the vault holds or pays is in the coin's quote token: SOL on a coin launched here.
  const { unit, decimals } = coin.quote;
  const solAmount = (units: number) => quoteAmount(units, decimals);
  const team = (coin.teamSize ?? 1) > 1;
  const parts = ruleParts(coin.rules, unit, { loyalty: coin.loyalty, teamSize: coin.teamSize });
  // A vault with no coin behind it: nothing was created on pump.fun, so no fact about a coin is printed for it.
  const noCoin = Boolean(coin.noCoin);
  // pump.fun has pointed this coin's creator fees somewhere else: the vault earns nothing from now on.
  const detached = Boolean(coin.detachedAt);
  const phases = twoSplits(coin.rules) ? coin.rules.phases : undefined;
  const reserveBps = coin.rules.burnReserveBps ?? 0;
  const live = !coin.isExample && CONFIG.chain;
  // A vault that is not bound to its coin enforces nothing: its split is what the launcher set, never "locked" or "in force".
  const bound = coin.active;
  const ruleTag = !bound ? <Tag tone="butter">Not bound</Tag>
    : <Tag tone={coin.rules.locked ? "green" : "mint"} icon={coin.rules.locked ? <LockIcon /> : undefined}>{coin.rules.locked ? "Locked forever" : "Creator can change"}</Tag>;

  const overview = (
    <div className={s.first}>
      <CoinPicture src={coin.imageUrl ?? coin.thumbUrl ?? null} symbol={coin.symbol} mint={coin.mint} example={coin.isExample} eager className={s.hero} />
      <div className={s.firstText}>
        <p className={s.finding}>
          {noCoin ? (
            "No coin was created here. This is a vault a launch made before the transaction that creates its coin, and that one never landed. It is bound to nothing, collects nothing and enforces nothing."
          ) : detached ? (
            DETACHED
          ) : sums.burnedTokens > 0 ? (
            <><strong>{count(sums.burnedTokens)} {coin.symbol} burned by this vault</strong> so far, {supplyShare(sums.burnedTokens)} of the fixed supply.</>
          ) : sums.collectedLamports > 0 ? (
            <><strong>{solAmount(sums.collectedLamports)} {unit} collected</strong> by the vault. Nothing burned yet.</>
          ) : !bound ? (
            "This vault is not bound to its coin, so it collects nothing and enforces nothing."
          ) : (
            "The vault has not collected any creator fees yet."
          )}
        </p>
        {noCoin ? null : (
        <dl className={s.figures}>
          <div className={s.figure3} data-part="burn">
            <dt>Vault burned{coin.isExample ? <span className={s.exTag}> example</span> : null}</dt>
            <dd><span className={`${s.figureValue} nums`}>{compact(sums.burnedTokens)}</span> <span className={s.figureUnit}>{coin.symbol}</span></dd>
          </div>
          <div className={s.figure3} data-part="holders">
            <dt>Holder rewards{coin.isExample ? <span className={s.exTag}> example</span> : null}</dt>
            <dd><span className={`${s.figureValue} nums`}>{solAmount(sums.toHoldersLamports)}</span> <span className={s.figureUnit}>{unit}</span></dd>
          </div>
          <div className={s.figure3} data-part="creator">
            <dt>{team ? "To team" : "To creator"}{coin.isExample ? <span className={s.exTag}> example</span> : null}</dt>
            <dd><span className={`${s.figureValue} nums`}>{solAmount(sums.toCreatorLamports)}</span> <span className={s.figureUnit}>{unit}</span></dd>
          </div>
        </dl>
        )}
      </div>
      <div className={s.firstSplit}>
        <SplitBar burnBps={coin.rules.buybackBurnBps} holdersBps={coin.rules.holderRewardsBps} creatorBps={coin.rules.creatorPayoutBps} reserveBps={reserveBps} inForce={bound} size="l" className={s.bigBar} />
        <p className={s.splitLine}>
          {parts.filter((p) => p.bps > 0).map((p) => <span key={p.key} className={s.splitPart}><span className={s.swatch} data-part={p.key} aria-hidden="true" />{pct(p.bps)} {p.label.toLowerCase()}</span>)}
          {ruleTag}
        </p>
      </div>
    </div>
  );

  const rules = (
    <div className={s.stack}>
      <SplitBar burnBps={coin.rules.buybackBurnBps} holdersBps={coin.rules.holderRewardsBps} creatorBps={coin.rules.creatorPayoutBps} reserveBps={reserveBps} locked={coin.rules.locked} inForce={bound} size="l" />
      {detached && !noCoin ? <p className={s.strong} data-detached="">{DETACHED}</p> : null}
      <p className={s.strong}>
        {!bound ? "This vault is not bound to its coin, so this split is not in force. It is what the launcher set, and nothing enforces it yet."
          : phases
            ? (coin.rules.locked
              ? "This vault keeps two splits, and both are locked forever. Fees earned on the curve are split by the first column, even if they are collected later."
              : "This vault keeps two splits, and neither is locked. The creator can still change both columns. A change applies to every fee not yet collected.")
            : coin.rules.locked ? "This split is locked forever. It cannot be changed." : "This split is not locked. The creator can still change it."}
      </p>
      {phases ? (
        <dl className={s.kv} data-splits="">
          <div className={s.kvRow}>
            <dt>First column</dt>
            <dd>{splitWords(phases.bonding)}<span className={s.sub}>fees earned while on the bonding curve{bound && !phases.graduatedInForce ? ". In force now, and shown in the bar" : ""}</span></dd>
          </div>
          <div className={s.kvRow}>
            <dt>Second column</dt>
            <dd>{splitWords(phases.graduated)}<span className={s.sub}>fees earned after graduation to PumpSwap{bound && phases.graduatedInForce ? ". In force now, and shown in the bar" : ""}</span></dd>
          </div>
        </dl>
      ) : null}
      <ul className={s.legend}>
        {parts.map((p) => (
          <li key={p.key} className={s.legendItem}>
            <span className={s.swatch} data-part={p.key} aria-hidden="true" />
            <span className={s.legendWhat}><span className={s.strong}>{p.label}{p.key === "holders" ? <EligibleHelp minCoins={extras?.minEligibleCoins ?? 0} /> : null}</span><span className={s.sub}>{p.does}</span></span>
            <span className={`${s.legendShare} nums`}>{pct(p.bps)}</span>
          </li>
        ))}
      </ul>
      {extras && !noCoin ? (
        <>
          <LoyaltyRules extras={extras} locked={coin.rules.locked} />
          <TeamRules extras={extras} unit={unit} decimals={decimals} locked={coin.rules.locked} tokenQuote={coin.quote.kind !== 0} />
          <MilestoneRules extras={extras} unit={unit} decimals={decimals} locked={coin.rules.locked} bound={bound} detached={detached} />
        </>
      ) : null}
      <dl className={s.kv}>
        <div className={s.kvRow}>
          <dt>Platform fee</dt>
          <dd>{coin.platformFeeBps === null ? "Fee to confirm" : <>{pct(coin.platformFeeBps)}<span className={s.sub}>of creator fees, before the split</span></>}</dd>
        </div>
        {/* pump.fun's schedule for a coin priced in SOL. A coin on another pair has its own rates, which this page does not read, so it prints none. */}
        {coin.quote.kind === 0 ? (
          <>
            <div className={s.kvRow}>
              <dt>Creator fee rate</dt>
              <dd>0.30% on the bonding curve<span className={s.sub}>set by pump.fun, paid in SOL</span></dd>
            </div>
            <div className={s.kvRow}>
              <dt>After graduation</dt>
              <dd>0.95% down to 0.05%<span className={s.sub}>creator fee on PumpSwap, falling as market cap grows</span></dd>
            </div>
          </>
        ) : (
          <div className={s.kvRow}>
            <dt>Paid in</dt>
            <dd>{unit}<span className={s.sub}>this coin is priced in {unit} on pump.fun, so its vault collects and pays out {unit}</span></dd>
          </div>
        )}
      </dl>
    </div>
  );

  const vault = noCoin ? (
    <div className={s.stack}>
      <p className={s.strong}>Nothing in, nothing out.</p>
      <p className={s.faint}>No coin was created, so this vault has collected no fees, bought nothing, burned nothing and paid nothing.</p>
    </div>
  ) : (
    <div className={s.stack}>
      <p className={s.faint}>{coin.totals ? "The vault's own lifetime counters" : "Summed from the activity tab"}</p>
      <dl className={s.totals}>
        <div className={s.totalLead}>
          <dt>Tokens burned by the vault</dt>
          <dd><span className="nums">{count(sums.burnedTokens)}</span> <span className={s.unit}>{coin.symbol}</span><span className={s.sub}>{supplyShare(sums.burnedTokens)} of the fixed {count(TOTAL_SUPPLY)} supply. Burns pump.fun makes itself are not in this counter</span></dd>
        </div>
        <div>
          <dt>Collected</dt>
          <dd><span className="nums">{solAmount(sums.collectedLamports)}</span> <span className={s.unit}>{unit}</span><span className={s.sub}>creator fees into the vault</span></dd>
        </div>
        <div>
          <dt>Spent on buybacks</dt>
          <dd><span className="nums">{solAmount(sums.boughtBackLamports)}</span> <span className={s.unit}>{unit}</span><span className={s.sub}>bought {count(sums.boughtTokens)} {coin.symbol}</span></dd>
        </div>
        <div>
          <dt>Holder rewards{coin.isExample ? <span className={s.exTag}> example</span> : null}</dt>
          <dd><span className="nums">{solAmount(sums.toHoldersLamports)}</span> <span className={s.unit}>{unit}</span><span className={s.sub}>{coin.loyalty ? "rewards weighted over time, claimed so far" : coin.totals ? "pro rata rewards, claimed so far" : "pro rata rewards"}</span></dd>
        </div>
        <div>
          <dt>{team ? "To the team" : "To creator"}{coin.isExample ? <span className={s.exTag}> example</span> : null}</dt>
          <dd><span className="nums">{solAmount(sums.toCreatorLamports)}</span> <span className={s.unit}>{unit}</span><span className={s.sub}>{team ? `creator payout, shared by ${coin.teamSize} wallets` : "creator payout"}</span></dd>
        </div>
      </dl>
      {/* P0: what pump.fun is still holding for this coin, which the vault has not collected yet. 0 is a reading and
          not nothing, so the row shows either way. It sits in a row of its own rather than in the grid of five
          figures above, because it is not one of the vault's own lifetime counters. */}
      <dl className={s.kv}>
        <div className={s.kvRow} data-waiting="">
          <dt>{WAITING.row}<HelpDot label={WAITING.helpLabel}>{WAITING.help}</HelpDot>{coin.isExample ? <span className={s.exTag}> example</span> : null}</dt>
          <dd><span className="nums">{solAmount(coin.pendingCreatorFee ?? 0)}</span> <span className={s.unit}>{unit}</span><span className={s.sub}>{WAITING.sub}</span></dd>
        </div>
      </dl>
      {hasBurnChart(events) ? <BurnChart coin={coin} events={events} /> : <p className={s.faint}>A chart of the burns appears here after the second burn.</p>}
    </div>
  );

  const activity = (
    <div className={s.stack}>
      <p className={s.faint}>{coin.isExample ? <><Tag tone="butter">example</Tag>{" "}Made-up activity. None of it happened on any chain. </> : null}{rows.length === 1 ? "1 event" : `${count(rows.length)} ${coin.totals ? "newest " : ""}events, newest first`}</p>
      <Activity coin={coin} rows={rows} />
    </div>
  );

  const about = (
    <div className={s.stack}>
      {coin.description ? <p className={s.about}>{coin.description}</p> : null}
      <dl className={s.kv}>
        <div className={`${s.kvRow} ${s.mintRow}`}>
          <dt>{noCoin ? "Address" : "Mint"}</dt>
          <dd><span className={s.address}>{coin.mint}</span><CopyButton value={coin.mint} label={`Copy the mint address of ${coin.name}`} /></dd>
        </div>
        <div className={s.kvRow}>
          <dt>Launcher</dt>
          <dd><span className={s.address}>{coin.launcher}</span></dd>
        </div>
        <div className={s.kvRow}>
          <dt>{noCoin ? "Vault created" : "Launched"}</dt>
          <dd><time dateTime={coin.createdAt}>{isoStamp(coin.createdAt)}</time> <span className={s.unit}>UTC</span></dd>
        </div>
        {noCoin ? null : (
          <div className={s.kvRow}>
            <dt>Supply</dt>
            <dd>{count(TOTAL_SUPPLY)}<span className={s.sub}>fixed by pump.fun, {TOKEN_DECIMALS} decimals</span></dd>
          </div>
        )}
        <div className={s.kvRow}>
          <dt>Stage</dt>
          <dd>{noCoin ? "No coin was created" : coin.graduated ? "Graduated to PumpSwap" : "On the bonding curve"}</dd>
        </div>
        {detached && coin.detachedAt && !noCoin ? (
          <div className={s.kvRow}>
            <dt>Creator fees</dt>
            <dd>Redirected by pump.fun<span className={s.sub}>seen <time dateTime={coin.detachedAt}>{isoDate(coin.detachedAt)}</time>. This vault no longer receives income</span></dd>
          </div>
        ) : null}
      </dl>
      {coin.isExample || PUMP_SITE_HAS_COIN ? null : <p className={s.faint}>On {CLUSTER_NAME}. pump.fun&apos;s own site lists mainnet coins only, so there is no pump.fun page to link.</p>}
    </div>
  );

  const tabs: TabItem[] = [
    { id: "coin", label: "coin", content: overview },
    { id: "trade", label: "trade", content: <Trade mint={coin.mint} symbol={coin.symbol} unit={unit} decimals={decimals} quoteKind={coin.quote.kind} quoteMint={coin.quote.mint} isExample={coin.isExample} noCoin={noCoin} detached={detached} /> },
    { id: "rules", label: "rules", content: rules },
    { id: "vault", label: "vault", content: vault },
    { id: "devlock", label: "dev lock", content: <DevLock lock={coin.devLock} symbol={coin.symbol} unit={unit} decimals={decimals} milestones={extras?.milestones.filter((m) => m.devReleaseBps > 0) ?? []} minCoins={extras?.minEligibleCoins ?? 0} pending={coin.devBuyPending ? { amount: solAmount(coin.devBuyPending), unit, bound } : null} noCoin={noCoin} /> },
    { id: "activity", label: "activity", content: activity },
    ...(live ? [{ id: "claim", label: "claim", content: <div className={s.stack}><DevBuyRecovery mint={coin.mint} launcher={coin.launcher} /><Claim mint={coin.mint} unit={unit} decimals={decimals} /></div> }] : []),
    { id: "about", label: "about", content: about },
  ];

  return <Tabs tabs={tabs} label={`${coin.name}: details`} />;
}
