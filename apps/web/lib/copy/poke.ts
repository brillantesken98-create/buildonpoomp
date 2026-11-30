// Copy for "Poke the vault" (F1): the section of a coin's vault tab where any wallet can send the steps the keeper
// sends, and the two answers about the keeper that depend on whether those buttons are switched on in this build.
// One file per package under lib/copy/. It exports its strings and `ALL`, the list of every sentence the file can
// print (every template called on sample values). test/copy-rules.test.ts walks every file here and holds each line
// to the house rules: no dashes, no banned words, no price talk, no advice.
// Voice: labels, facts and refusals are exact and spelled right. Only poomp's notes are his handwriting, and they are
// decoration: lowercase, in the `hand` class, aria-hidden. The questions panel speaks in his lowercase too.
// Amounts are the vault's own figures in the coin's quote unit or in the coin itself, never a price. Nothing here
// promises a wallet anything: a press pays its sender nothing.

/** The section itself. */
export const POKE = {
  /** poomp's scribble. Decoration: lowercase, in the `hand` class, aria-hidden. */
  note: "go on. poke it.",
  title: "Poke the vault",
  /** With the buttons switched on (NEXT_PUBLIC_CRANK_ENABLED). */
  ledeOn: "Anyone can press these. The money goes where this vault's rules say, never to the wallet that pressed. Pressing pays you nothing extra. You pay the network fee, and now and then the rent of an account a step has to open. Each row shows its cost first.",
  /** With them off, which is the default. No button is drawn under it. */
  ledeOff: "The buttons are not switched on in this build. On chain, every step is already open to any wallet, and the bop-crank tool sends them.",
  noWallet: "Connect a wallet to press these. Reading is free.",
  read: "See what is ready",
  readAgain: "Check again",
  reading: "Reading the chain",
  /** `time` is printed by the caller as "14:05 UTC". */
  nothing: (time: string) => `Nothing to poke right now. Checked ${time}.`,
  checked: (time: string) => `Checked ${time}.`,
  /** The planner left some steps out (a node error, a round file that failed its check, a step this wallet cannot send). Never guessed. */
  partial: "Some steps are left out: they could not be checked just now, or this wallet cannot send them.",
  /** The row's own button, and its spoken name: the visible word alone would be the same on every row. */
  send: "poke",
  sendNamed: (label: string) => `Poke: ${label}`,
  working: "Check your wallet",
  /** From the simulation made when the list was read. `fee` is SOL, every digit that matters. */
  cost: (fee: string) => `This will cost your wallet about ${fee} SOL. Nothing is paid to you.`,
  /** A claim pays the wallet the round names, which can be the pressing wallet's own claim: so this one makes no "nothing" promise. */
  costClaim: (fee: string) => `This will cost your wallet about ${fee} SOL. Each claim goes to the wallet the round names.`,
  /** The simulation showed no drop (the wallet's own claim more than covers the fee). */
  costNone: "Your wallet's SOL does not go down in this step.",
  /** The simulation did not report the wallet's balance, so no figure is printed. */
  costUnknown: "Your wallet pays the network fee for this step.",
  notReady: "Not ready any more. Someone else may have done it.",
  sent: "Sent.",
  receipt: "See the receipt",
  newTab: " (opens in a new tab)",
  /** After a send the other rows are older than the chain. */
  stale: "This list was read before that step. Check again to see what is ready now.",
  // Refusals made before a wallet opens.
  off: "The poke buttons are not switched on in this build. Nothing was signed.",
  noVault: "This coin has no vault on this network. Nothing was signed.",
  otherWallet: "This list was read for another wallet. Check again with this one. Nothing was signed.",
  noSol: "This wallet has no SOL to pay a network fee with, so nothing can be checked for it.",
  readFailed: "The chain could not be read just now. Nothing was signed. Try again in a moment.",
  unexpected: "That stopped with an error this page did not expect. Nothing new was confirmed.",
  /** What a failed send is called at the start of its reason: "The poke: you said no in the wallet...". */
  stage: "The poke",
} as const;

/**
 * One row per step the planner can offer: a label, then the sub line under it. Amounts are printed by the caller
 * ("0.42", then the unit). `n` always counts from 1, as the team list and the milestone list do.
 */
export const ROW = {
  activate: { label: "Switch the vault on", sub: "The coin exists and its vault is not bound to it yet. This binds them, so the vault's rules take hold." },
  check_binding: { label: "Record a redirect", sub: "pump.fun now pays this coin's creator fees somewhere else. This writes that into the vault. What the vault already holds is still paid out under its rules." },
  collect: {
    label: "Collect creator fees",
    sub: (amount: string, unit: string) => `${amount} ${unit} waiting at pump.fun for this vault`,
    subPlain: "Creator fees waiting at pump.fun for this vault",
  },
  collect_amm: {
    label: "Collect creator fees from the pool",
    sub: (amount: string, unit: string) => `${amount} ${unit} waiting at pump.fun's pool for this vault`,
    subPlain: "Creator fees waiting at pump.fun's pool for this vault",
    /** The first collection from a SOL pool opens pump.fun's account for it, and the sender pays that rent once. */
    rent: (sol: string) => `This is the first collection from the pool. Your wallet pays ${sol} SOL of rent for pump.fun's account, once, and does not get it back. It is inside the cost below.`,
  },
  collect_amm_fallback: {
    label: "Collect creator fees the long way",
    sub: (amount: string, unit: string) => `pump.fun's pool refused the usual step. This takes pump.fun's own documented route, and ${amount} ${unit} lands in the same vault.`,
    subPlain: "pump.fun's pool refused the usual step. This takes pump.fun's own documented route to the same vault.",
    rent: (sol: string) => `Your wallet pays ${sol} SOL of rent for the vault's wrapped SOL account. That rent stays with the vault. It is inside the cost below.`,
  },
  unwrap_quote: { label: "Unwrap the vault's SOL", sub: "Wrapped SOL is sitting on the vault's token account. This unwraps it so the vault can count it." },
  note_completion: { label: "Note that the curve is complete", sub: "The bonding curve is complete and the usual collection is failing. This starts the wait before the vault can be marked graduated without it." },
  latch_graduation: { label: "Mark the vault graduated", sub: "The coin has left the bonding curve. From here the vault splits new fees by its split for after graduation." },
  migrate: { label: "Open the pool", sub: "The bonding curve is complete. This is pump.fun's own step that moves the coin to its pool. Any wallet can send it." },
  release_reserve: {
    label: "Release the burn reserve",
    deadline: (amount: string, unit: string) => `Its deadline has passed. ${amount} ${unit} goes from the burn reserve to the buyback bucket.`,
    detached: (amount: string, unit: string) => `pump.fun redirected this coin's fees, so the reserve is let go. ${amount} ${unit} goes to the buyback bucket.`,
  },
  settle_trial: {
    label: "Settle the hold",
    sub: (amount: string, unit: string) => `The creator did not collect the held fees in time. ${amount} ${unit} goes to buy and burn and the rules lock.`,
  },
  expire_held_share: {
    label: "Close an expired claim link",
    sub: (n: number, amount: string, unit: string) => `The claim link for team share ${n} ran out. The ${amount} ${unit} it is owed goes to buy and burn, and so does this share from now on.`,
  },
  buyback: {
    label: "Buy back and burn",
    /** `lend` is the SOL the sender's wallet lends and gets back inside the same instruction. */
    sub: (amount: string, unit: string, lend: string) => `${amount} ${unit} from the buyback bucket, inside the vault's limits. Your wallet lends ${lend} SOL for rent and gets it back in the same step.`,
  },
  pay_team_member: {
    label: "Pay the team",
    sub: (amount: string, unit: string, n: number) => `${amount} ${unit} to the wallet stored in team slot ${n}`,
  },
  pay_platform: {
    label: "Pay the platform fee",
    sub: (amount: string, unit: string) => `${amount} ${unit} to the platform treasury stored on chain`,
  },
  release_dev_tokens: {
    label: "Release the creator's vested coins",
    sub: (amount: string, symbol: string) => `${amount} ${symbol} to the creator wallet stored in the vault`,
  },
  fire_milestone: { label: "Confirm the milestone", sub: "The window passed. This releases its share." },
  observe_market: {
    label: "Send a milestone reading",
    open: "One reading of the vault's own measure. A window is open.",
    closed: "One reading of the vault's own measure. It can open a window.",
  },
  release_stalled_rewards: {
    label: "Send stalled rewards to buy and burn",
    sub: (days: number, amount: string, unit: string) => `No reward round has moved for ${days} ${days === 1 ? "day" : "days"}. ${amount} ${unit} goes to the buyback bucket.`,
    /** When the vault's own number of days was not read. */
    subPlain: (amount: string, unit: string) => `No reward round has moved for the time stored in the vault. ${amount} ${unit} goes to the buyback bucket.`,
  },
  burn_stalled_dev_tokens: {
    label: "Burn stalled milestone coins",
    sub: (n: number, amount: string, symbol: string) => `Milestone ${n} released ${amount} ${symbol} from the dev lock, and no round has handed them out in the time stored in the vault. This burns them.`,
  },
  expire_epoch: {
    label: "Close an expired round",
    rewards: (id: string) => `Round ${id} is past its last day. Unclaimed rewards go back to the holder bucket.`,
    dev: (id: string) => `Coin round ${id} is past its last day. Unclaimed coins go back to wait for a later round.`,
  },
  claim: {
    label: "Send open reward claims",
    sub: (count: number, id: string) => `${count} ${count === 1 ? "claim" : "claims"} from round ${id}, each to the wallet named in the round`,
  },
} as const;

/**
 * The questions panel's answer to "what if the keeper stops?", in poomp's lowercase. `on` is what a build with the
 * buttons switched on says; `off` is every other build, where the steps are just as open on chain and the site
 * names the tool that sends them.
 */
export const KEEPER = {
  q: "what if the keeper stops?",
  on: {
    verdict: "you can poke it.",
    a: "the money stays in the vault under the same rules. nothing gets redirected. collecting, buying back, burning and paying out do not need us: any wallet can send them, from the coin's vault tab. one job is still ours: working out who gets which share of the holder rewards.",
  },
  off: {
    verdict: "money stays put.",
    a: "the money stays in the vault under the same rules. nothing gets redirected. collecting, buying back, burning and paying out do not need us: any wallet can send them with the bop-crank tool. the buttons on this site are not switched on in this build. one job is still ours: working out who gets which share of the holder rewards.",
  },
  helpLabel: "holder reward rounds",
  help: "One key of ours posts each round's list. If the creator switched the fallback on and no round moves for the number of days stored in the vault, anyone can send the waiting rewards to buy and burn instead.",
  /** The how panel's note on who presses the buttons. True with the buttons on or off: it speaks of the chain. */
  how: "Our keeper triggers each step on a timer. Any wallet can trigger the same steps. The rules are automatic. The button pressing is not.",
} as const;

const R = ROW;
export const ALL: string[] = [
  POKE.note, POKE.title, POKE.ledeOn, POKE.ledeOff, POKE.noWallet, POKE.read, POKE.readAgain, POKE.reading,
  POKE.nothing("14:05 UTC"), POKE.checked("14:05 UTC"), POKE.partial, POKE.send, POKE.sendNamed(R.collect.label), POKE.working,
  POKE.cost("0.000005"), POKE.costClaim("0.000005"), POKE.costNone, POKE.costUnknown, POKE.notReady, POKE.sent, POKE.receipt, POKE.newTab, POKE.stale,
  POKE.off, POKE.noVault, POKE.otherWallet, POKE.noSol, POKE.readFailed, POKE.unexpected, POKE.stage,
  R.activate.label, R.activate.sub,
  R.check_binding.label, R.check_binding.sub,
  R.collect.label, R.collect.sub("0.42", "SOL"), R.collect.subPlain,
  R.collect_amm.label, R.collect_amm.sub("12.5", "USDC"), R.collect_amm.subPlain, R.collect_amm.rent("0.00203928"),
  R.collect_amm_fallback.label, R.collect_amm_fallback.sub("0.42", "SOL"), R.collect_amm_fallback.subPlain, R.collect_amm_fallback.rent("0.00203928"),
  R.unwrap_quote.label, R.unwrap_quote.sub,
  R.note_completion.label, R.note_completion.sub,
  R.latch_graduation.label, R.latch_graduation.sub,
  R.migrate.label, R.migrate.sub,
  R.release_reserve.label, R.release_reserve.deadline("1.5", "SOL"), R.release_reserve.detached("1.5", "SOL"),
  R.settle_trial.label, R.settle_trial.sub("0.42", "SOL"),
  R.expire_held_share.label, R.expire_held_share.sub(2, "0.1", "SOL"),
  R.buyback.label, R.buyback.sub("0.3", "SOL", "0.01"),
  R.pay_team_member.label, R.pay_team_member.sub("0.2", "SOL", 1),
  R.pay_platform.label, R.pay_platform.sub("0.05", "SOL"),
  R.release_dev_tokens.label, R.release_dev_tokens.sub("1,250,000", "BRICK"),
  R.fire_milestone.label, R.fire_milestone.sub,
  R.observe_market.label, R.observe_market.open, R.observe_market.closed,
  R.release_stalled_rewards.label, R.release_stalled_rewards.sub(30, "0.8", "SOL"), R.release_stalled_rewards.sub(1, "0.8", "SOL"), R.release_stalled_rewards.subPlain("0.8", "SOL"),
  R.burn_stalled_dev_tokens.label, R.burn_stalled_dev_tokens.sub(1, "2,500,000", "BRICK"),
  R.expire_epoch.label, R.expire_epoch.rewards("7"), R.expire_epoch.dev("3"),
  R.claim.label, R.claim.sub(4, "7"), R.claim.sub(1, "7"),
  KEEPER.q, KEEPER.on.verdict, KEEPER.on.a, KEEPER.off.verdict, KEEPER.off.a, KEEPER.helpLabel, KEEPER.help, KEEPER.how,
];
