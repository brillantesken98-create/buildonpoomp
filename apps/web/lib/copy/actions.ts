// Copy for the wallet actions of the coin pop-up: the held fee share (collect it, walk away, settle a hold that ran
// out), a team share held for a claim link, and releasing unlocked dev tokens.
// One file per package under lib/copy/. Each exports its strings and `ALL`, the list of every sentence the file can
// print (every template called on sample values). test/copy-rules.test.ts walks every file here and holds each line
// to the house rules: no dashes, no banned words, no price talk, no advice.
// Voice: labels, facts and refusals are exact and spelled right. Only poomp's notes are his handwriting, and they are
// decoration: lowercase, in the `hand` class, aria-hidden.
// Dates are printed by the caller as "2027-01-31 14:05" and always followed by UTC here. Amounts are the vault's own
// figures in the coin's quote unit, never a price.

/** Words every action shares. */
export const ACT = {
  /** On a button while the wallet has the transaction. */
  working: "Check your wallet",
  seeTx: "See the transaction",
  newTab: " (opens in a new tab)",
  /** Something threw that no branch expected. Nothing is claimed about what happened on the chain. */
  unexpected: "That stopped with an error this page did not expect. Nothing new was confirmed.",
  noVault: "This coin has no vault on this network. Nothing was signed.",
} as const;

/** What a failed step is called at the start of its reason: "Collecting the held fees: you said no in the wallet...". */
export const STAGE = {
  collect: "Collecting the held fees",
  walk: "Walking away",
  settle: "Settling the hold",
  claim: "The claim",
  release: "The release",
} as const;

/** F5, "hold my fee share first": the creator's own buttons, and the one any wallet can press once a hold ran out. */
export const HOLD = {
  title: "Your held fee share",
  titleLapsed: "This hold ran out",
  titleDone: "Settled",
  /** poomp's scribble. Decoration: lowercase, in the `hand` class, aria-hidden. */
  note: "ur fees wait. til the date.",
  /** While the hold runs. `days` is the length of the collect window. */
  running: (date: string, days: number) => `Your fee share is held in this coin's vault until ${date} UTC. You can collect it in the ${days} days after that.`,
  /** Inside the collect window. */
  window: (date: string) => `The hold is over. Collect the held fees by ${date} UTC. After that they go to buy and burn and the rules lock.`,
  heldSoFar: (amount: string, unit: string) => `Held so far: ${amount} ${unit}.`,
  collect: "collect the held fees",
  collectHint: "Credits the held fees to the team wallets by their shares and ends the hold. Collecting is one signature and promises nothing after it.",
  walk: "walk away",
  walkHint: "Sends the held fees to buy and burn and locks the rules. You confirm it first.",
  confirmTitle: "walk away for good?",
  confirmBody: "This is final. The held fees and every later creator share go to buy and burn, and the rules lock for good. Your wallet receives nothing from this coin's fees again.",
  confirmYes: "yes, walk away",
  confirmNo: "keep the hold",
  lostKey: (days: number) => `A creator who cannot sign in the ${days} days is treated as having walked away.`,
  /** For any wallet, once the collect window has passed and nothing has settled the hold yet. */
  lapsed: (date: string) => `The creator did not collect by ${date} UTC. The held fees go to buy and burn and the rules lock. Any wallet can settle it, and the next fee collection settles it too.`,
  settle: "settle the hold",
  settleHint: "Pressing pays you nothing extra. Your wallet pays the network fee.",
  doneCollect: "Collected. The held fees are now owed to the team wallets and are paid out like every other creator share. The hold is over.",
  doneWalk: "Done. The held fees went to buy and burn and the rules are locked.",
  doneSettle: "Settled. The held fees went to buy and burn and the rules are locked.",
  // Refusals made before anything is built, from what the vault says right now.
  noHold: "This coin has no hold. Nothing was signed.",
  notAuthority: "Only the wallet that launched this coin can do this. Nothing was signed.",
  notStarted: "The hold has not started. It starts when the vault is bound. Nothing was signed.",
  alreadyCollected: "The creator already collected the held fees. Nothing was signed.",
  alreadyBurned: "This hold is already settled. The held fees went to buy and burn. Nothing was signed.",
  tooEarly: (date: string) => `The held fees cannot be collected before ${date} UTC. Nothing was signed.`,
  tooLate: (date: string) => `The time to collect ran out on ${date} UTC. The held fees go to buy and burn. Nothing was signed.`,
  notLapsed: (date: string) => `The creator can still collect until ${date} UTC, so there is nothing to settle yet. Nothing was signed.`,
} as const;

/** F7: a team share held for a claim link. Shown only in a browser that opened the link. */
export const HELD = {
  /** `n` counts from 1, as the team list does. */
  title: (n: number) => `Claim link for team share ${n}`,
  lede: "This link lets one wallet take over this team share of the coin's creator payout. It is set once.",
  /** The same when the share's size is known. `share` is printed by the caller, like "25%". */
  ledeShare: (share: string) => `This link lets one wallet take over ${share} of this coin's creator payout. It is set once.`,
  warn: "Anyone who has this link can claim. Nobody checks who claims.",
  /** The secret has left the address bar and lives in this tab's memory only. */
  gone: "The link is no longer in the address bar, and this page does not store it. Keep your own copy until the claim is confirmed.",
  deadline: (date: string) => `Claim by ${date} UTC. After that this share goes to buyback and burn.`,
  connect: "Connect the wallet this share will be paid to.",
  payTo: "This share will be paid to",
  claim: "claim to this wallet",
  forget: "forget this link",
  forgotten: "This page has forgotten the link. Open it again to claim.",
  done: (short: string) => `Done. This share now pays ${short}.`,
  used: "This link was already used.",
  expired: (date: string) => `The time to claim ran out on ${date} UTC.`,
  expiredPlain: "The time to claim ran out. This share goes to buyback and burn.",
  onTeam: "This wallet is already on the team list. Pick another wallet.",
  wrongLink: "This link does not open this share. Nothing was signed.",
  noShare: "This coin has no held share in that place on this network. Nothing was signed.",
  badWallet: "This share cannot be paid to that address. Pick a plain wallet. Nothing was signed.",
  broken: "This claim link is not complete. Open the full link again.",
} as const;

/** F6: sending the creator's unlocked dev tokens on their way. Any wallet can; they only ever go to the creator's wallet. */
export const DEV = {
  label: "Release unlocked tokens",
  lede: "Unlocked tokens go to the creator's wallet, whoever presses. Our keeper sends this too.",
  button: "release unlocked tokens",
  rent: "If the creator's wallet has no account for this coin yet, your wallet pays the rent to open one.",
  done: "Released. The unlocked tokens are in the creator's wallet.",
  noLock: "This coin has no dev lock on this network. Nothing was signed.",
  waiting: "Waiting for graduation. Nothing has unlocked. Nothing was signed.",
  cliff: (date: string) => `Nothing unlocks before ${date} UTC. Nothing was signed.`,
  allOut: "Everything unlocked so far is already released. Nothing was signed.",
} as const;

/** The plain sentences of a deck; its templates are called below, each on a sample. */
const plain = (deck: Record<string, unknown>): string[] => Object.values(deck).filter((v): v is string => typeof v === "string");

export const ALL: string[] = [
  ...Object.values(ACT),
  ...Object.values(STAGE),
  ...plain(HOLD),
  HOLD.running("2027-01-31 14:05", 14), HOLD.window("2027-02-14 14:05"), HOLD.heldSoFar("0.42", "SOL"), HOLD.lostKey(14),
  HOLD.lapsed("2027-02-14 14:05"), HOLD.tooEarly("2027-01-31 14:05"), HOLD.tooLate("2027-02-14 14:05"), HOLD.notLapsed("2027-02-14 14:05"),
  ...plain(HELD),
  HELD.title(2), HELD.ledeShare("25%"), HELD.deadline("2027-06-30 00:00"), HELD.done("2Dag…pnhW"), HELD.expired("2027-06-30 00:00"),
  ...plain(DEV),
  DEV.cliff("2027-03-01 00:00"),
];
