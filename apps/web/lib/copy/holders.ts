// Copy for the holders figures on a coin's vault tab (F3), the wallet lookup under them, and the two public file
// routes (/early/<mint> and /epoch-files/<mint>/<asset>/<epoch>).
// One file per package under lib/copy/. It exports its strings and `ALL`, the list of every sentence the file can
// print (every template called on sample values). test/copy-rules.test.ts walks every file here and holds each line
// to the house rules: no dashes, no banned words, no price talk, no advice, and holders never "earn".
// Every figure these templates print is one the keeper measured. With no measurement the page prints
// HOLDERS.notMeasured and nothing else: never a made-up figure.

const wallets = (n: number) => (n === 1 ? "1 wallet" : `${n.toLocaleString("en-US")} wallets`);
const slots = (n: number) => (n === 1 ? "slot" : `${n.toLocaleString("en-US")} slots`);

/** The fixed line both JSON routes carry, and the label a build that is not on mainnet carries with it. */
export const FILE_NOTICE = "Not affiliated with pump.fun";
export const FILE_PREVIEW = "devnet preview";

export const HOLDERS = {
  title: "who holds it",
  /** `slot` and `at` (a UTC stamp) are the keeper's own reading. */
  measured: (slot: string, at: string) => `Measured by this site's keeper at slot ${slot}, ${at} UTC. Shares are of the total supply.`,
  notMeasured: "Not measured yet.",
  example: "The example coin has no holders to measure.",

  holdersLabel: "Holders",
  holders: (n: number) => wallets(n),
  topLabel: "Ten largest holders",
  top: (share: string) => `${share} between them`,
  devLockLabel: "Dev lock",
  devLock: (share: string) => `${share} locked in the vault`,
  insidersLabel: "Launcher and team wallets",
  insiders: (share: string) => `${share} in the launching wallet, the creator payout wallet and the team wallets`,
  launchLabel: "Launch slot buyers",
  launch: (n: number, sameTx: number, bought: string, held: string) =>
    `${wallets(n)} bought in the slot the coin was created in${sameTx > 1 ? `, ${sameTx.toLocaleString("en-US")} of them in one transaction` : ""}. They received ${bought} then and hold ${held} now.`,
  launchNone: "No wallet bought in the slot the coin was created in.",
  nextLabel: "Wallets that first bought in the next 9 slots",
  next: (n: number, bought: string, held: string) => `${wallets(n)} first bought in the 9 slots after the creation slot. They received ${bought} then and hold ${held} now.`,
  nextNone: "No wallet first bought in the 9 slots after the creation slot.",
  /** Only on a coin whose launch set an early window. */
  windowLabel: "Early window buyers",
  window: (n: number, windowSlots: number, held: string) => `${wallets(n)} bought in this coin's early window (the first ${slots(windowSlots)}). They hold ${held} now.`,
  windowNone: "No wallet bought in this coin's early window.",

  howLabel: "how this is counted",
  how: "The bonding curve, the pool, the vault and burn addresses are not holders here. These are wallets, not people: one person can use many wallets. A slot is well under a second.",

  filesLabel: "The working, as files",
  windowFile: "the early window file",
  roundFile: (epoch: string) => `the latest round file (round ${epoch})`,
  newTab: " (opens in a new tab)",
  under: "under 0.1%",
} as const;

/** The wallet lookup: the browser reads the already published window file and finds the connected wallet in it. */
export const LOOKUP = {
  label: "Your wallet and the early window",
  connect: "Connect a wallet to see whether it bought in this coin's early window.",
  reading: "Reading the early window file.",
  notPublished: "The early window file is not published yet, so this page cannot say whether this wallet is in it.",
  failed: "The early window file could not be read. Check your connection and reload.",
  /** `coins` is printed from the file's own figure, in whole coins. */
  bought: (coins: string) => `This wallet bought ${coins} coins in this coin's early window. Those coins do not count for holder rewards here.`,
  /** The wallet is in the window, but the file does not give a figure for this coin's own window: no figure is printed. */
  boughtNoFigure: "This wallet bought in this coin's early window. Those coins do not count for holder rewards here.",
  clear: "This wallet did not buy in this coin's early window.",
  /** The published file covers fewer slots than this coin's window and the wallet is not in it. */
  cannotTell: "The published file does not cover this coin's whole early window, so this page cannot say whether this wallet is in it.",
  trust: "Our keeper works this out from the coin's trades and publishes the working. The program cannot check it.",
} as const;

/** What the two file routes say when they have no file to give. Plain text bodies and JSON `error` fields. */
export const FILES = {
  noWindowFile: "No early window file is published for this coin.",
  noRoundFile: "No round file is published under this address.",
  badAddress: "The address must be a coin's mint.",
  badRound: "The address must be a mint, then 0 (fee rounds) or 1 (dev coin rounds), then a round number.",
  down: "The file store did not answer. Try again in a moment.",
  tooMany: "Too many requests. Wait a minute.",
  /** How to check a file, carried in the JSON beside it. */
  verify: "The keccak256 hash of the body text, read as UTF-8 bytes, is the commitment.",
} as const;

export const ALL: string[] = [
  FILE_NOTICE, FILE_PREVIEW,
  HOLDERS.title, HOLDERS.measured("412345678", "2027-01-05 14:02"), HOLDERS.notMeasured, HOLDERS.example,
  HOLDERS.holdersLabel, HOLDERS.holders(1), HOLDERS.holders(1234), HOLDERS.topLabel, HOLDERS.top("41.2%"),
  HOLDERS.devLockLabel, HOLDERS.devLock("2.0%"), HOLDERS.insidersLabel, HOLDERS.insiders("0.4%"),
  HOLDERS.launchLabel, HOLDERS.launch(1, 0, "1.5%", "0.0%"), HOLDERS.launch(6, 4, "12.5%", "3.1%"), HOLDERS.launchNone,
  HOLDERS.nextLabel, HOLDERS.next(1, "0.3%", "0.3%"), HOLDERS.next(12, "4.0%", "under 0.1%"), HOLDERS.nextNone,
  HOLDERS.windowLabel, HOLDERS.window(1, 1, "0.0%"), HOLDERS.window(9, 50, "2.2%"), HOLDERS.windowNone,
  HOLDERS.howLabel, HOLDERS.how, HOLDERS.filesLabel, HOLDERS.windowFile, HOLDERS.roundFile("12"), HOLDERS.newTab, HOLDERS.under,
  LOOKUP.label, LOOKUP.connect, LOOKUP.reading, LOOKUP.notPublished, LOOKUP.failed, LOOKUP.bought("1,250,000"), LOOKUP.bought("0.5"), LOOKUP.boughtNoFigure, LOOKUP.clear, LOOKUP.cannotTell, LOOKUP.trust,
  FILES.noWindowFile, FILES.noRoundFile, FILES.badAddress, FILES.badRound, FILES.down, FILES.tooMany, FILES.verify,
];
