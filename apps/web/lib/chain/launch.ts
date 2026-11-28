// Everything the site sends to a chain: the launch, a retried or cancelled dev buy, and a holder's claim.
// Transactions are built by @bop/sdk, signed by the wallet (and, for a launch, by the fresh mint key made
// in this browser), sent, and confirmed. Every return value is either a real signature or a true reason.
// This file loads the chain libraries, so pages import it with import() only when someone presses a button.
import {
  type AddressLookupTableAccount, Connection, Keypair, PublicKey, SendTransactionError,
  TransactionExpiredBlockheightExceededError, VersionedTransaction,
} from "@solana/web3.js";
import {
  BOP_VAULT_IDL_JSON, PUMP_AMM_PROGRAM_ID, PUMP_FEE_PROGRAM_ID, PUMP_PROGRAM_ID,
  buildDevBuyTransaction, buildLaunchTransaction, buildUnsignedTransaction, cancelDevBuyInstruction, claimRewardInstruction,
  curveMarketCap, estimateLaunchCost, fetchPumpFees, fromHex, getCoinMarket, getLaunchLookupAddresses, getVaultState, minOutFloor, totalFeeBps,
} from "@bop/sdk";
import { base58Encode } from "@/lib/base58";
import { CONFIG, clusterMismatch } from "@/lib/config";
import { IMAGE_EXT, META, contentBytes, toHex, uploadMessage } from "@/lib/metadata-rules";
import { BUYBACK_LIMITS, devBuyUnlockLine, type LaunchInput } from "@/lib/launch";
import type { Signer } from "@/lib/wallet/store";
import { type Failure, type IdlError, errFromSendMessage, failureFromChain, failureFromThrown, isInsufficientFunds } from "./errors";

/** A dev buy fails instead of filling when it would get more than this much less than the quote. */
export const DEV_BUY_SLIPPAGE_BPS = 500;
const DAY = 86_400;
const SIGNATURE_FEE = 5_000;

export type QuoteLine = { label: string; lamports: number; note?: string };
export type Quote = {
  /** Address the coin will have: the public key of the mint key held in this browser. */
  mint: string;
  /** True when create and dev buy are one transaction. */
  atomic: boolean;
  transactions: { label: "launch" | "dev-buy"; bytes: number; does: string[] }[];
  /** True when the total comes from simulating the real transaction. False when the wallet is too empty to simulate. */
  exact: boolean;
  /**
   * True for a two-transaction launch: the total covers the launch transaction and the dev buy's deposit and fee,
   * but not the rent of the accounts the dev buy itself creates, which cannot be simulated before the coin exists.
   */
  devBuyRentUnpriced: boolean;
  totalLamports: number;
  lines: QuoteLine[];
  balanceLamports: number;
  enough: boolean;
  platformFeeBps: number | null;
  /** `minTokensBase` is the exact floor in base units, as a string: the launch that is signed must carry the same one. */
  devBuy: { lamports: number; minTokens: number; expectedTokens: number; minTokensBase: string } | null;
};
/** A priced launch. `tables` is the lookup table that was read and checked when it was priced; the launch is built with the same one. */
export type LaunchSession = { quote: Quote; mint: Keypair; launcher: string; tables: AddressLookupTableAccount[] };
export type Pending = NonNullable<Failure["sent"]>;
export type Stage = "message" | "upload" | "build" | "sign" | "send" | "confirm" | "dev-buy-sign" | "dev-buy-confirm";
export type Sent = { ok: true; signature: string } | ({ ok: false } & Failure);
export type LaunchOutcome =
  | { ok: true; mint: string; signature: string; devBuySignature: string | null }
  | ({ ok: false; partial?: { mint: string; signature: string } } & Failure);

export type Deps = {
  /** Sends the signed upload to the site's metadata route and returns the URI it will serve. */
  upload?: (form: FormData) => Promise<{ uri: string }>;
  /** Launch without the platform lookup table even if one is configured (used by the tests to force two transactions). */
  noLookupTable?: boolean;
};

const fail = (failure: Failure): { ok: false } & Failure => ({ ok: false, ...failure });
const VAULT_ERRORS: IdlError[] = ((BOP_VAULT_IDL_JSON as { errors?: IdlError[] }).errors ?? []).map((e) => ({ code: e.code, name: e.name, msg: e.msg }));

function need() {
  if (!CONFIG.chain || !CONFIG.rpcUrl || !CONFIG.programId || !CONFIG.cluster) throw new Error("No cluster is configured, so nothing can be sent.");
  return { rpcUrl: CONFIG.rpcUrl, programId: new PublicKey(CONFIG.programId), cluster: CONFIG.cluster, lookupTable: CONFIG.lookupTable };
}
const decodeOpts = () => ({
  vaultProgramId: CONFIG.programId ?? undefined,
  vaultErrors: VAULT_ERRORS,
  programNames: {
    [PUMP_PROGRAM_ID.toBase58()]: "pump.fun's program",
    [PUMP_AMM_PROGRAM_ID.toBase58()]: "pump.fun's swap program",
    [PUMP_FEE_PROGRAM_ID.toBase58()]: "pump.fun's fee program",
    "11111111111111111111111111111111": "the system program",
    ComputeBudget111111111111111111111111111111: "the compute budget program",
  },
});

let shared: { connection: Connection; checked: Promise<void> } | null = null;
/** One connection per page, and one check that its RPC is the network this build is set to. Nothing is signed before it passes. */
export async function chain(): Promise<{ connection: Connection; programId: PublicKey; tables: AddressLookupTableAccount[] }> {
  const cfg = need();
  if (!shared) {
    const connection = new Connection(cfg.rpcUrl, "confirmed");
    const checked = connection.getGenesisHash().then((hash) => {
      const wrong = clusterMismatch(cfg.cluster, hash);
      if (wrong) throw new Error(wrong);
    });
    shared = { connection, checked };
    checked.catch(() => { shared = null; });
  }
  await shared.checked;
  const { connection } = shared;
  let tables: AddressLookupTableAccount[] = [];
  if (cfg.lookupTable) {
    // A configured table that cannot be read is an error, never a quiet switch to "no table": that would turn a
    // one-transaction launch into two behind the reader's back.
    const table = (await connection.getAddressLookupTable(new PublicKey(cfg.lookupTable))).value;
    if (!table) throw new Error("The platform's lookup table could not be read from the network. Nothing was built. Try again in a moment.");
    const problem = lookupTableProblem(table.state, (await expectedTableAddresses(connection, cfg.programId)));
    if (problem) throw new Error(`The platform's lookup table failed its check (${problem}). Nothing was built or signed.`);
    tables = [table];
  }
  return { connection, programId: cfg.programId, tables };
}

let expected: Promise<Set<string>> | null = null;
/** The addresses a launch lookup table may hold: the ones every launch shares, worked out by the SDK from the programs themselves. */
function expectedTableAddresses(connection: Connection, programId: PublicKey): Promise<Set<string>> {
  expected ??= getLaunchLookupAddresses({ connection, programId }).then((list) => new Set(list.map((k) => k.toBase58())));
  expected.catch(() => { expected = null; });
  return expected;
}

/**
 * Checks what the RPC says the lookup table holds before any message is compiled against it. A transaction names
 * table entries by position, so a table reported with other contents would make the signed message point at other
 * accounts. Every entry must be an address the SDK expects a launch to use, and the table must be live.
 * (A live table can only grow at its end; entries already in it never move.)
 */
export function lookupTableProblem(state: { addresses: PublicKey[]; deactivationSlot: bigint }, allowed: Set<string>): string | null {
  if (state.deactivationSlot !== BigInt("18446744073709551615")) return "it is being closed";
  if (state.addresses.length === 0) return "it is empty";
  const seen = new Set<string>();
  for (const key of state.addresses) {
    const address = key.toBase58();
    if (!allowed.has(address)) return `it holds ${address}, which no launch uses`;
    if (seen.has(address)) return `it holds ${address} twice`;
    seen.add(address);
  }
  return null;
}

const lamportsOf = (sol: number) => BigInt(Math.round(sol * 1e9));
const wholeTokens = (base: bigint) => Number(base) / 1e6;

function launchParams(input: LaunchInput, launcher: PublicKey, mint: PublicKey, uri: string) {
  const dev = input.devBuy;
  return {
    launcher, mint, uri,
    name: input.name, symbol: input.symbol,
    mayhemMode: false, // the vault refuses mayhem-mode coins, so the site never offers it
    rules: { buybackBurnBps: input.split.buybackBurnBps, holderRewardsBps: input.split.holderRewardsBps, creatorPayoutBps: input.split.creatorPayoutBps, locked: input.locked },
    creatorPayoutWallet: new PublicKey(input.payoutWallet),
    // The site sets these three itself and the review shows them, so they are passed on purpose, not left to a default.
    buyback: { maxSpendLamports: BigInt(BUYBACK_LIMITS.maxSpendLamports), minIntervalSeconds: BUYBACK_LIMITS.minIntervalSeconds, maxSlippageBps: BUYBACK_LIMITS.maxSlippageBps },
    // The form counts vesting from launch with the cliff inside it; the program counts vesting after the cliff.
    devBuy: dev ? { solAmount: dev.sol, slippageBps: DEV_BUY_SLIPPAGE_BPS, cliffSeconds: dev.cliffDays * DAY, vestSeconds: (dev.vestDays - dev.cliffDays) * DAY } : undefined,
  };
}

function steps(label: "launch" | "dev-buy", input: LaunchInput, atomic: boolean, launcher: string): string[] {
  const where = devBuyUnlockLine(input.payoutWallet, launcher);
  if (label === "dev-buy") return [`Buys the coin with the ${input.devBuy?.sol ?? 0} SOL deposit and locks what it bought. The lock's clock starts when this transaction lands.`, where];
  const out = [
    `Creates ${input.name} (${input.symbol}) on pump.fun, with the vault's inbox as its creator.`,
    `Creates the coin's vault with your fee split${input.locked ? ", locked forever" : ", changeable by you"}, and ${input.payoutWallet} as the creator payout wallet.`,
  ];
  if (input.devBuy) out.push(...(atomic ? [`Buys the coin with ${input.devBuy.sol} SOL in the same transaction and locks what it bought.`, where] : [`Deposits ${input.devBuy.sol} SOL in the vault for the dev buy that follows.`]));
  return out;
}

/**
 * Why the transaction about to be signed is not the one that was priced and described, or null when it is.
 * Compared on everything the review promised: one transaction or two, the platform fee, and the dev buy's floor.
 */
export function planMismatch(quote: Quote, plan: { atomic: boolean; transactions: unknown[]; platformFeeBps: number; devBuy: { minTokensOut: bigint } | null }): string | null {
  if (plan.atomic !== quote.atomic || plan.transactions.length !== quote.transactions.length) {
    return `it was priced as ${quote.transactions.length === 1 ? "one transaction" : `${quote.transactions.length} transactions`} and would now be ${plan.transactions.length === 1 ? "one" : plan.transactions.length}`;
  }
  if (plan.platformFeeBps !== quote.platformFeeBps) return `the platform fee was ${(quote.platformFeeBps ?? 0) / 100}% when it was priced and is ${plan.platformFeeBps / 100}% now`;
  if ((plan.devBuy?.minTokensOut.toString() ?? null) !== (quote.devBuy?.minTokensBase ?? null)) return "the dev buy's quote moved since it was priced";
  return null;
}
const stale = (why: string) => fail({ kind: "invalid", reason: `This launch changed since it was priced: ${why}. Nothing was signed. Price it again.` });

/** A URI of exactly the length the real one will have, so the simulated rent matches the launch. */
const placeholderUri = () => `${CONFIG.siteUrl}/m/${"0".repeat(META.idChars)}.json`;

/**
 * Prices a launch before any wallet opens: builds the real transaction with a stand-in metadata address,
 * simulates it, and reads what leaves the wallet. Signs nothing, sends nothing.
 */
export async function prepareLaunch(input: LaunchInput, launcherAddress: string, deps: Deps = {}): Promise<{ ok: true; session: LaunchSession } | ({ ok: false } & Failure)> {
  try {
    const { connection, programId, tables } = await chain();
    const launcher = new PublicKey(launcherAddress);
    const mint = Keypair.generate();
    const devLamports = input.devBuy ? lamportsOf(input.devBuy.sol) : BigInt(0);
    const [balance, estimate] = await Promise.all([
      connection.getBalance(launcher, "confirmed"),
      estimateLaunchCost(connection, { programId, devBuyLamports: devLamports }),
    ]);
    const known = Number(estimate.vaultRent + estimate.inboxReserve + estimate.devBuy);
    const baseLines: QuoteLine[] = [
      ...(input.devBuy ? [{ label: "Dev buy", lamports: Number(estimate.devBuy), note: "spent on your own coin, then locked" }] : []),
      { label: "Vault rent", lamports: Number(estimate.vaultRent), note: "keeps the vault account alive" },
      { label: "Inbox reserve", lamports: Number(estimate.inboxReserve), note: "keeps the vault's inbox alive" },
    ];
    const short = (plan: { atomic: boolean; transactions: Quote["transactions"]; platformFeeBps: number | null; devBuy: Quote["devBuy"] } | null): LaunchSession => ({
      mint, launcher: launcherAddress, tables: deps.noLookupTable ? [] : tables,
      quote: {
        mint: mint.publicKey.toBase58(), atomic: plan?.atomic ?? true, transactions: plan?.transactions ?? [], exact: false, devBuyRentUnpriced: plan ? !plan.atomic : false,
        totalLamports: known + 2 * SIGNATURE_FEE, lines: [...baseLines, { label: "Network fee", lamports: 2 * SIGNATURE_FEE, note: "two signatures" }],
        balanceLamports: balance, enough: false, platformFeeBps: plan?.platformFeeBps ?? null, devBuy: plan?.devBuy ?? null,
      },
    });
    // Pricing pump.fun's side needs a simulation, and a simulation needs a wallet that can pay for it.
    if (balance < known + 2 * SIGNATURE_FEE) return { ok: true, session: short(null) };

    const plan = await buildLaunchTransaction({ connection, programId, lookupTables: deps.noLookupTable ? [] : tables, ...launchParams(input, launcher, mint.publicKey, placeholderUri()) });
    const transactions = plan.transactions.map((t) => ({ label: t.label, bytes: t.bytes, does: steps(t.label, input, plan.atomic, launcherAddress) }));
    const devBuy = plan.devBuy ? { lamports: Number(plan.devBuy.lamports), minTokens: wholeTokens(plan.devBuy.minTokensOut), expectedTokens: wholeTokens(plan.devBuy.expectedTokensBeforeFees), minTokensBase: plan.devBuy.minTokensOut.toString() } : null;
    const first = plan.transactions[0];
    const sim = await connection.simulateTransaction(first.transaction, { sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [launcherAddress] } });
    if (sim.value.err) {
      if (isInsufficientFunds(sim.value.err, sim.value.logs)) return { ok: true, session: short({ atomic: plan.atomic, transactions, platformFeeBps: plan.platformFeeBps, devBuy }) };
      return fail(failureFromChain(sim.value.err, sim.value.logs, { ...decodeOpts(), stage: "The launch did not pass its simulation, so no wallet was opened" }));
    }
    const after = sim.value.accounts?.[0]?.lamports;
    if (typeof after !== "number") return fail({ kind: "network", reason: "The RPC node simulated the launch but did not report the wallet's balance afterwards, so there is no exact cost to show." });
    const split = plan.transactions.length > 1;
    const fees = first.signers.length * SIGNATURE_FEE + (split ? SIGNATURE_FEE : 0);
    // What the simulation took from the wallet, network fee included (the end-to-end test checks this against a real launch).
    const total = balance - after + (split ? SIGNATURE_FEE : 0);
    const pump = total - known - fees;
    const lines: QuoteLine[] = [
      ...baseLines,
      ...(pump > 0 ? [{ label: "Other account rent", lamports: pump, note: input.devBuy ? "the coin's accounts on pump.fun, and the accounts the dev buy opens" : "the coin's accounts on pump.fun" }] : []),
      { label: "Network fee", lamports: fees, note: split ? "two transactions, three signatures" : "one transaction, two signatures" },
    ];
    return {
      ok: true,
      session: {
        mint, launcher: launcherAddress, tables: deps.noLookupTable ? [] : tables,
        quote: { mint: mint.publicKey.toBase58(), atomic: plan.atomic, transactions, exact: true, devBuyRentUnpriced: plan.transactions.length > 1, totalLamports: total, lines, balanceLamports: balance, enough: balance >= total + (input.devBuy ? 10_000_000 : 0), platformFeeBps: plan.platformFeeBps, devBuy },
      },
    };
  } catch (error) {
    return fail(failureFromThrown(error, "Pricing the launch"));
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * The wallet signs first, then any key held here (the mint) signs the same message, then it is sent and
 * watched until it is in a block or its blockhash has expired. Never reports success without a confirmed signature.
 */
async function signSendConfirm(
  connection: Connection, built: { transaction: VersionedTransaction; recentBlockhash: string; lastValidBlockHeight: number | null },
  signer: Signer, extra: Keypair[], what: string, on: (stage: "sign" | "send" | "confirm") => void,
): Promise<Sent> {
  on("sign");
  let signed: VersionedTransaction;
  try {
    signed = VersionedTransaction.deserialize(await signer.signTransaction(built.transaction.serialize()));
  } catch (error) {
    return fail(failureFromThrown(error, what));
  }
  const unchanged = sameBytes(signed.message.serialize(), built.transaction.message.serialize());
  if (extra.length) {
    // The mint key signs only the message the site built. A wallet that rewrote it gets nothing sent.
    if (!unchanged) return fail({ kind: "wallet", reason: `${what}: the wallet changed the transaction before signing it, so it was not sent. Nothing left your wallet.` });
    signed.sign(extra);
  }
  if (signed.signatures[0].every((b) => b === 0)) return fail({ kind: "wallet", reason: `${what}: the wallet gave the transaction back without its signature, so it was not sent.` });

  // The signature is known before anything is sent: it is the wallet's signature inside the signed transaction.
  const signature = base58Encode(signed.signatures[0]);
  // If the wallet rewrote a transaction only it signs, its blockhash is the wallet's; a fresh one, read before
  // sending, is a safe upper bound for how long it can still land.
  let bound: { blockhash: string; lastValidBlockHeight: number };
  try {
    bound = unchanged && built.lastValidBlockHeight !== null
      ? { blockhash: built.recentBlockhash, lastValidBlockHeight: built.lastValidBlockHeight }
      : await connection.getLatestBlockhash("confirmed");
  } catch (error) {
    return fail(failureFromThrown(error, `${what} was not sent`));
  }
  const pending: Pending = { signature, lastValidBlockHeight: bound.lastValidBlockHeight };
  const look = () => lookUp(connection, signature);
  const onChainFailure = async (err: unknown): Promise<Sent> => {
    const tx = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    return fail({ ...failureFromChain(err, tx?.meta?.logMessages, { ...decodeOpts(), stage: `${what} reached the chain and failed there. Only the network fee was spent` }), detail: `signature ${signature}` });
  };
  // From here on the transaction may be on its way. Nothing below may say "nothing happened" unless the network
  // itself said so: every other ending carries `sent`, and the page asks again instead of guessing.
  const unknown = (reason: string): Sent => fail({ kind: "unconfirmed", reason, detail: `signature ${signature}`, sent: pending });

  on("send");
  try {
    await connection.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed", maxRetries: 5 });
  } catch (error) {
    const refused = error instanceof SendTransactionError ? errFromSendMessage(error.message) ?? error.message : null;
    if (error instanceof SendTransactionError && refused !== "AlreadyProcessed") {
      // The node answered, and its answer was no: it simulated the transaction and did not pass it on.
      const logs = error.logs ?? (await error.getLogs(connection).catch(() => null)) ?? [];
      return fail(failureFromChain(refused, logs, { ...decodeOpts(), stage: `${what} was refused by the network before it was sent, so nothing left your wallet` }));
    }
    // No answer came back (the connection dropped), or the node says it has this transaction already.
    // Either way it may have landed: look once, and if that does not settle it, say that it is not known.
    const state = await look().catch(() => "unknown" as const);
    if (state === "ok") return { ok: true, signature };
    if (state === "failed") return onChainFailure("the transaction failed");
    return unknown(`${what} was handed to the network, and the connection dropped before the network answered. It may or may not have landed.`);
  }

  on("confirm");
  try {
    const result = await connection.confirmTransaction({ signature, ...bound }, "confirmed");
    if (result.value.err) return onChainFailure(result.value.err);
    return { ok: true, signature };
  } catch (error) {
    // One more look before saying anything: a confirmation that was missed must not become a second launch.
    const state = await look().catch(() => "unknown" as const);
    if (state === "ok") return { ok: true, signature };
    if (state === "failed") return onChainFailure("the transaction failed");
    // "It can no longer land" is only true when both halves are known: the blockhash has expired AND the
    // network, asked just now, has no record of the signature at all.
    if (error instanceof TransactionExpiredBlockheightExceededError && state === "absent") {
      return fail({ kind: "expired", reason: `${what}: it was sent, but the network did not put it in a block before its blockhash expired. It can no longer land, and nothing left your wallet.`, detail: `signature ${signature}` });
    }
    if (error instanceof TransactionExpiredBlockheightExceededError) {
      return unknown(`${what} was sent and its blockhash has since expired, but the network ${state === "pending" ? "has seen the transaction and not confirmed it yet" : "did not say whether it landed first"}. It may or may not have landed.`);
    }
    return unknown(`${what} was sent, but this page lost track of it before the network answered. It may or may not have landed.`);
  }
}

/** What the network says about one signature right now. Throws when the network does not answer. */
async function lookUp(connection: Connection, signature: string): Promise<"ok" | "failed" | "pending" | "absent"> {
  const status = (await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })).value[0];
  if (!status) return "absent";
  if (status.err) return "failed";
  return status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized" ? "ok" : "pending";
}

export type SentCheck = { state: "landed" } | { state: "failed" } | { state: "gone" } | { state: "unknown"; reason: string };
/**
 * Asks the network again about a transaction whose fate was not known. `gone` means it never landed and never
 * can: the network has no record of it and the finalized chain is past the last block it was valid for.
 */
export async function checkSent(pending: Pending): Promise<SentCheck> {
  try {
    const { connection } = await chain();
    const state = await lookUp(connection, pending.signature);
    if (state === "ok") return { state: "landed" };
    if (state === "failed") return { state: "failed" };
    if (state === "pending") return { state: "unknown", reason: "The network has seen the transaction and has not confirmed it yet. Check again in a few seconds." };
    if (pending.lastValidBlockHeight === null) return { state: "unknown", reason: "The network has no record of the transaction yet, and this page does not know when it stops being valid. Look for the signature in an explorer." };
    const height = await connection.getBlockHeight("finalized");
    if (height > pending.lastValidBlockHeight) return { state: "gone" };
    return { state: "unknown", reason: `The network has no record of the transaction yet, and it can still land for about ${Math.max(1, Math.ceil(((pending.lastValidBlockHeight - height) * 0.4) / 60))} more minute(s). Check again then.` };
  } catch (error) {
    return { state: "unknown", reason: failureFromThrown(error, "Checking the transaction").reason };
  }
}

/**
 * The follow-up to a launch whose first transaction ended as "not known". Says what is true now: launched (whole
 * or with its dev buy still waiting), failed, never landed, or still not known. Only "never landed" and "failed"
 * free the page to price a new launch.
 */
export async function checkLaunch(session: LaunchSession, pending: Pending): Promise<LaunchOutcome> {
  const mint = session.mint.publicKey.toBase58();
  const checked = await checkSent(pending);
  if (checked.state === "unknown") return fail({ kind: "unconfirmed", reason: checked.reason, detail: `signature ${pending.signature}`, sent: pending });
  if (checked.state === "failed") return fail({ kind: "simulation", reason: "The launch reached the chain and failed there. Only the network fee was spent.", detail: `signature ${pending.signature}` });
  try {
    const { connection, programId } = await chain();
    if (checked.state === "gone") {
      // belt and braces: the coin's own account must be absent too
      if (await connection.getAccountInfo(session.mint.publicKey, "confirmed")) return fail({ kind: "unconfirmed", reason: "The network has no record of the launch transaction, but the coin's address is in use. Look it up in an explorer before doing anything else.", detail: `mint ${mint}`, sent: pending });
      return fail({ kind: "expired", reason: "The launch never landed, and its blockhash has expired, so it can no longer land. Nothing left your wallet.", detail: `signature ${pending.signature}` });
    }
    const vault = await getVaultState(connection, session.mint.publicKey, { programId });
    if (vault && !vault.devBuyDone && vault.devBuyPendingLamports > BigInt(0)) {
      return { ...fail({ kind: "unconfirmed", reason: "The launch landed. The dev buy after it has not happened yet." }), partial: { mint, signature: pending.signature } };
    }
    return { ok: true, mint, signature: pending.signature, devBuySignature: null };
  } catch (error) {
    return fail({ ...failureFromThrown(error, "The launch landed, but reading its vault"), sent: pending });
  }
}

/** The dev buy deposit waiting in a coin's vault, if `wallet` is the vault's authority (the only wallet that can move it). Null otherwise. */
export async function pendingDevBuy(mintAddress: string, wallet: string): Promise<{ lamports: number } | null> {
  const { connection, programId } = await chain();
  const vault = await getVaultState(connection, new PublicKey(mintAddress), { programId });
  if (!vault || vault.devBuyDone || vault.devBuyPendingLamports === BigInt(0) || vault.authority.toBase58() !== wallet) return null;
  return { lamports: Number(vault.devBuyPendingLamports) };
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
}
const base64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));

async function defaultUpload(form: FormData): Promise<{ uri: string }> {
  const response = await fetch("/api/metadata", { method: "POST", body: form });
  const body = (await response.json().catch(() => null)) as { uri?: string; error?: string } | null;
  if (!response.ok || !body?.uri) throw new UploadError(body?.error ?? `The site answered ${response.status} to the upload.`);
  return { uri: body.uri };
}
export class UploadError extends Error {}

/** Has the wallet sign the upload message, then stores the picture and description on the platform. */
async function uploadMetadata(input: LaunchInput, signer: Signer, deps: Deps, on: (stage: Stage) => void): Promise<{ ok: true; uri: string } | ({ ok: false } & Failure)> {
  if (!input.image) return fail({ kind: "invalid", reason: "Image: pick a picture for the coin first." });
  const image = new Uint8Array(await input.image.arrayBuffer());
  // Line breaks are sent as LF: it is what the server hashes, whatever the form encoding does to them on the way.
  const fields = { name: input.name, symbol: input.symbol, description: input.description.replace(/\r\n?/g, "\n") };
  const message = uploadMessage(signer.address, toHex(await sha256(contentBytes(fields, image))), new Date().toISOString(), CONFIG.siteUrl, CONFIG.cluster ?? "");
  on("message");
  let signature: Uint8Array;
  try {
    signature = await signer.signMessage(new TextEncoder().encode(message));
  } catch (error) {
    return fail(failureFromThrown(error, "Signing the upload message"));
  }
  on("upload");
  const form = new FormData();
  form.set("name", fields.name);
  form.set("symbol", fields.symbol);
  form.set("description", fields.description);
  form.set("message", message);
  form.set("signature", base64(signature));
  form.set("image", new Blob([image as BlobPart], { type: input.image.type }), `image.${IMAGE_EXT[input.image.type] ?? "bin"}`);
  try {
    const { uri } = await (deps.upload ?? defaultUpload)(form);
    if (uri.length > META.uriChars) return fail({ kind: "upload", reason: `The metadata address is ${uri.length} characters and pump.fun stops at ${META.uriChars}, so the launch was not built.` });
    return { ok: true, uri };
  } catch (error) {
    if (error instanceof UploadError) return fail({ kind: "upload", reason: `The picture and description were not saved: ${error.message} Nothing was sent to the chain.` });
    return fail(failureFromThrown(error, "Saving the picture and description"));
  }
}

/** The launch itself. `session` comes from prepareLaunch, so the mint is the one that was shown and priced. */
export async function executeLaunch(input: LaunchInput, signer: Signer, session: LaunchSession, on: (stage: Stage) => void = () => {}, deps: Deps = {}): Promise<LaunchOutcome> {
  let connection: Connection, programId: PublicKey, plan: Awaited<ReturnType<typeof buildLaunchTransaction>>;
  const tables = deps.noLookupTable ? [] : session.tables;
  let sent: Sent;
  try {
    if (session.launcher !== signer.address) return fail({ kind: "wallet", reason: "The connected wallet changed after this launch was priced. Price it again." });
    if (!session.quote.exact || !session.quote.enough || session.quote.platformFeeBps === null) return fail({ kind: "invalid", reason: "This launch has no exact price yet. Price it again." });
    ({ connection, programId } = await chain());
    // A mint that already exists means this exact launch already landed: never send it twice.
    if (await connection.getAccountInfo(session.mint.publicKey, "confirmed")) return fail({ kind: "invalid", reason: "This launch's coin already exists on the chain. Price a new launch to make another." });

    // Built with the lookup table that was read when it was priced, and never for a higher platform fee than the
    // one that was shown. Built once before the wallet opens, so a launch that changed costs no signature.
    const launcher = new PublicKey(signer.address);
    const build = (uri: string) => buildLaunchTransaction({ connection, programId, lookupTables: tables, maxPlatformFeeBps: session.quote.platformFeeBps ?? undefined, ...launchParams(input, launcher, session.mint.publicKey, uri) });
    const changed = (error: unknown) => (error instanceof Error && /platform fee is \d+ bps, above/.test(error.message) ? stale("the platform fee went up") : null);
    try {
      const early = planMismatch(session.quote, await build(placeholderUri()));
      if (early) return stale(early);
    } catch (error) {
      return changed(error) ?? fail(failureFromThrown(error, "Building the launch"));
    }

    const uploaded = await uploadMetadata(input, signer, deps, on);
    if (!uploaded.ok) return uploaded;

    on("build");
    try {
      plan = await build(uploaded.uri);
    } catch (error) {
      return changed(error) ?? fail(failureFromThrown(error, "Building the launch"));
    }
    const late = planMismatch(session.quote, plan);
    if (late) return stale(late);
    const first = plan.transactions[0];
    sent = await signSendConfirm(connection, { transaction: first.transaction, recentBlockhash: plan.recentBlockhash, lastValidBlockHeight: plan.lastValidBlockHeight }, signer, [session.mint], "The launch", on);
  } catch (error) {
    // Everything in this block runs before the launch transaction is handed to the network.
    return fail(failureFromThrown(error, "The launch"));
  }
  if (!sent.ok) return sent;
  const mint = session.mint.publicKey.toBase58();
  if (plan.transactions.length === 1) return { ok: true, mint, signature: sent.signature, devBuySignature: null };

  // Two transactions: the coin and its vault exist now, whatever happens to the dev buy. From here on every
  // ending, a thrown error included, reports the coin and its launch signature.
  const partial = { mint, signature: sent.signature };
  try {
    const dev = await sendDevBuy(connection, programId, tables, session.mint.publicKey, signer, plan.devBuy?.minTokensOut ?? null, on);
    if (!dev.ok) return { ...dev, partial };
    return { ok: true, mint, signature: sent.signature, devBuySignature: dev.signature };
  } catch (error) {
    return { ...fail(failureFromThrown(error, "The dev buy")), partial };
  }
}

async function sendDevBuy(connection: Connection, programId: PublicKey, tables: AddressLookupTableAccount[], mint: PublicKey, signer: Signer, minTokensOut: bigint | null, on: (stage: Stage) => void): Promise<Sent> {
  try {
    const authority = new PublicKey(signer.address);
    let floor = minTokensOut;
    if (floor === null) {
      // A retry: someone may have bought since, so the floor is quoted from the curve as it is now.
      const [vault, market] = await Promise.all([getVaultState(connection, mint, { programId }), getCoinMarket(connection, mint, { programId })]);
      if (!vault) return fail({ kind: "invalid", reason: "This coin has no vault on this network." });
      if (vault.devBuyDone || vault.devBuyPendingLamports === BigInt(0)) return fail({ kind: "invalid", reason: "There is no dev buy waiting in this vault. It was already bought or already refunded." });
      if (!market.curve || market.curve.complete) return fail({ kind: "invalid", reason: "The coin has left the bonding curve, so the dev buy can only be refunded." });
      const fees = await fetchPumpFees(connection, { configProgram: PUMP_PROGRAM_ID, marketCap: curveMarketCap(market.curve), payer: authority });
      const quoted = minOutFloor(market.curve.virtualToken, market.curve.virtualQuote, vault.devBuyPendingLamports, totalFeeBps(fees), BigInt(DEV_BUY_SLIPPAGE_BPS));
      floor = quoted > BigInt(0) ? quoted : BigInt(1);
    }
    const built = await buildDevBuyTransaction({ connection, programId, mint, authority, minTokensOut: floor, lookupTables: tables });
    return await signSendConfirm(connection, built, signer, [], "The dev buy", (s) => on(s === "sign" ? "dev-buy-sign" : "dev-buy-confirm"));
  } catch (error) {
    // Nothing was signed if this is reached: signSendConfirm reports its own endings and does not throw.
    return fail(failureFromThrown(error, "The dev buy was not sent"));
  }
}

/** After a two-transaction launch whose dev buy failed: try the buy again at the current price. */
export async function retryDevBuy(mintAddress: string, signer: Signer, on: (stage: Stage) => void = () => {}): Promise<Sent> {
  try {
    const { connection, programId, tables } = await chain();
    return await sendDevBuy(connection, programId, tables, new PublicKey(mintAddress), signer, null, on);
  } catch (error) {
    return fail(failureFromThrown(error, "The dev buy"));
  }
}

/** After a two-transaction launch whose dev buy failed: take the deposit back out of the vault. */
export async function cancelDevBuy(mintAddress: string, signer: Signer, on: (stage: Stage) => void = () => {}): Promise<Sent> {
  try {
    const { connection, programId } = await chain();
    const authority = new PublicKey(signer.address);
    const ix = await cancelDevBuyInstruction({ connection, programId }, { mint: new PublicKey(mintAddress), authority });
    const built = await buildUnsignedTransaction({ connection, payer: authority, instructions: [ix], computeUnitLimit: 100_000 });
    return await signSendConfirm(connection, built, signer, [], "The refund", (s) => on(s === "sign" ? "dev-buy-sign" : "dev-buy-confirm"));
  } catch (error) {
    return fail(failureFromThrown(error, "The refund"));
  }
}

export type ClaimTicket = { mint: string; epochId: string; index: number; amountLamports: string; proof: string[] };

/** Sends one holder's claim for one epoch. The reward goes to the wallet in the leaf, whoever sends this. */
export async function claimReward(ticket: ClaimTicket, signer: Signer, on: (stage: Stage) => void = () => {}): Promise<Sent> {
  try {
    const { connection, programId } = await chain();
    const holder = new PublicKey(signer.address);
    const ix = await claimRewardInstruction({ connection, programId }, {
      mint: new PublicKey(ticket.mint), epochId: BigInt(ticket.epochId), index: ticket.index, holder,
      amount: BigInt(ticket.amountLamports), proof: ticket.proof.map((p) => fromHex(p)),
    });
    const built = await buildUnsignedTransaction({ connection, payer: holder, instructions: [ix], computeUnitLimit: 100_000 });
    return await signSendConfirm(connection, built, signer, [], "The claim", on);
  } catch (error) {
    return fail(failureFromThrown(error, "The claim"));
  }
}
