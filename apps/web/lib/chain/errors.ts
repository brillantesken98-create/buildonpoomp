// Turning what a wallet, an RPC node or a program said into one true sentence. Pure: no chain library,
// so every branch has a test. Nothing here guesses: when the cause is not known, the raw error is quoted.

export type FailureKind = "rejected" | "simulation" | "expired" | "insufficient" | "wallet" | "network" | "cluster" | "upload" | "invalid" | "unconfirmed" | "unknown";
export type Failure = {
  kind: FailureKind; reason: string; detail?: string;
  /**
   * Set when a transaction left this page and nobody knows yet whether it landed. Whoever shows this failure must
   * not say that nothing happened, and must not build a new transaction for the same thing until checkSent() has
   * an answer. `lastValidBlockHeight` is the block height after which it can no longer land.
   */
  sent?: { signature: string; lastValidBlockHeight: number | null };
  /**
   * What the node actually said, when a program was involved: its error value and its logs, unread. Kept so a caller
   * that knows more than this file (the trade tab knows which venue it traded) can classify the failure from the real
   * logs instead of reading this file's own prose back with regexes. Never printed: the page shows `reason` and
   * `detail` only, and `detail` is already cut to a few lines.
   */
  raw?: { err: unknown; logs: readonly string[] | null };
};

export type IdlError = { code: number; name: string; msg?: string };
export type ProgramNames = Record<string, string>;

/** True when the person said no in their wallet. Wallets do not agree on one shape, so this reads all the common ones. */
export function isUserRejection(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
  if (e.code === 4001 || e.code === "ACTION_REJECTED") return true;
  const text = `${typeof e.name === "string" ? e.name : ""} ${typeof e.message === "string" ? e.message : ""}`;
  if (/user (rejected|denied|declined|cancell?ed)|rejected (the|by the) (request|user)|request rejected|transaction (was )?(rejected|cancell?ed)|approval denied|plugin closed/i.test(text)) return true;
  return e.cause !== undefined && e.cause !== error ? isUserRejection(e.cause) : false;
}

export type DecodedProgramError = {
  /** Program that failed, base58, when the logs say. */
  programId: string | null;
  program: string | null;
  instructionIndex: number | null;
  code: number | null;
  name: string | null;
  message: string | null;
};

const hex = (code: number) => `0x${code.toString(16)}`;

/**
 * Reads a failed simulation or transaction: the RPC's `err` value plus the program logs.
 * Anchor programs (the vault and pump.fun both) print the error's name and message in the logs; that line wins.
 * Without it, a vault error code is looked up in the vault's IDL, and anything else is reported by number.
 */
export function decodeProgramError(err: unknown, logs: readonly string[] | null | undefined, opts: { vaultProgramId?: string; vaultErrors?: readonly IdlError[]; programNames?: ProgramNames } = {}): DecodedProgramError | null {
  const lines = logs ?? [];
  let instructionIndex: number | null = null;
  let code: number | null = null;
  let builtin: string | null = null;
  if (err && typeof err === "object" && "InstructionError" in err) {
    const [index, inner] = (err as { InstructionError: [number, unknown] }).InstructionError;
    instructionIndex = typeof index === "number" ? index : null;
    if (inner && typeof inner === "object" && "Custom" in inner) code = Number((inner as { Custom: number }).Custom);
    else if (typeof inner === "string") builtin = inner;
  }
  // The first "failed" line is the innermost program: the one that actually refused. The programs that called it
  // fail after it, with the same code, and are not the cause.
  let programId: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const failed = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) failed: (.*)$/.exec(lines[i]);
    if (!failed) continue;
    programId = failed[1];
    const custom = /custom program error: 0x([0-9a-f]+)/i.exec(failed[2]);
    if (custom && code === null) code = parseInt(custom[1], 16);
    if (!custom && !builtin) builtin = failed[2];
    break;
  }
  let name: string | null = null;
  let message: string | null = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const anchor = /AnchorError.*Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*?)\.?$/.exec(lines[i]);
    if (!anchor) continue;
    if (code === null || Number(anchor[2]) === code) {
      name = anchor[1];
      code = Number(anchor[2]);
      message = anchor[3];
    }
    break;
  }
  if (!name && code !== null && programId && programId === opts.vaultProgramId) {
    const known = opts.vaultErrors?.find((e) => e.code === code);
    if (known) {
      name = known.name;
      message = known.msg ?? null;
    }
  }
  if (!name && builtin) {
    name = builtin;
    message = BUILTIN[builtin] ?? null;
  }
  if (!name && code !== null && programId === SYSTEM_PROGRAM && SYSTEM[code]) {
    name = SYSTEM[code][0];
    message = SYSTEM[code][1];
  }
  if (instructionIndex === null && code === null && !name && !programId) return null;
  const program = programId ? (programId === opts.vaultProgramId ? "the vault program" : opts.programNames?.[programId] ?? `program ${programId}`) : null;
  return { programId, program, instructionIndex, code, name, message };
}

const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const SYSTEM: Record<number, [string, string]> = {
  0: ["AccountAlreadyInUse", "an account this creates already exists"],
  1: ["ResultWithNegativeLamports", "an account does not hold enough SOL for a transfer"],
};
const BUILTIN: Record<string, string> = {
  ComputationalBudgetExceeded: "it ran out of compute units",
  ProgramFailedToComplete: "it ran out of compute units or crashed",
  InsufficientFunds: "an account did not hold enough for a transfer",
  AccountAlreadyInitialized: "an account it creates already exists",
  MissingRequiredSignature: "a required signature was missing",
};

/** One sentence for a decoded program error, e.g. `the vault program refused it: SlippageExceeded (6021), "Too few tokens".` */
export function describeProgramError(d: DecodedProgramError): string {
  const who = d.program ?? "a program";
  const what = d.name ? `${d.name}${d.code !== null ? ` (${d.code}, ${hex(d.code)})` : ""}` : d.code !== null ? `error ${d.code} (${hex(d.code)})` : "an error it did not name";
  const said = d.message ? `: ${d.message.replace(/\.$/, "")}` : "";
  const where = d.instructionIndex !== null ? ` in instruction ${d.instructionIndex + 1}` : "";
  return `${who} refused it${where}. ${what}${said}.`;
}

/** Top-level transaction errors that never reach a program. */
export function describeTransactionError(err: unknown): string | null {
  const key = typeof err === "string" ? err : err && typeof err === "object" ? Object.keys(err)[0] : null;
  switch (key) {
    case "BlockhashNotFound": return "the network no longer accepts this transaction's blockhash";
    case "InsufficientFundsForFee": return "the wallet cannot pay the network fee";
    case "InsufficientFundsForRent": return "the wallet does not hold enough SOL for the rent of the accounts this creates";
    case "AccountNotFound": return "the wallet has no SOL on this network";
    case "AlreadyProcessed": return "this exact transaction was already processed";
    default: return null;
  }
}

/** True for the errors that mean the wallet is short of SOL, whichever layer noticed. */
export function isInsufficientFunds(err: unknown, logs: readonly string[] | null | undefined): boolean {
  const key = typeof err === "string" ? err : err && typeof err === "object" ? Object.keys(err)[0] : null;
  if (key === "InsufficientFundsForFee" || key === "InsufficientFundsForRent" || key === "AccountNotFound") return true;
  return (logs ?? []).some((l) => /insufficient lamports|insufficient funds/i.test(l));
}

/**
 * A failed simulation or a failed, confirmed transaction, as one Failure. Every answer carries `raw` (the node's own
 * error value and logs) so a caller with more context can classify the failure itself; nothing in `raw` is printed.
 */
export function failureFromChain(err: unknown, logs: readonly string[] | null | undefined, opts: Parameters<typeof decodeProgramError>[2] & { stage: string }): Failure {
  const tail = (logs ?? []).filter((l) => !/^Program (\w+) (invoke|success|consumed)|^Program return|^Program data/.test(l)).slice(-4).join(" | ");
  const raw = { err, logs: logs ?? null };
  if (isInsufficientFunds(err, logs)) {
    return { kind: "insufficient", reason: `${opts.stage}: the wallet does not hold enough SOL for this. Nothing was sent.`, detail: tail || undefined, raw };
  }
  const top = describeTransactionError(err);
  if (top) {
    const expired = err === "BlockhashNotFound";
    return { kind: expired ? "expired" : "simulation", reason: `${opts.stage}: ${top}${expired ? ", because too much time passed between pricing and signing. Price it again" : ""}.`, detail: tail || undefined, raw };
  }
  const decoded = decodeProgramError(err, logs, opts);
  if (decoded) return { kind: "simulation", reason: `${opts.stage}: ${describeProgramError(decoded)}`, detail: tail || undefined, raw };
  return { kind: "simulation", reason: `${opts.stage}: the network refused it and gave this reason: ${safeJson(err)}.`, detail: tail || undefined, raw };
}

export function safeJson(value: unknown): string {
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return (text ?? String(value)).slice(0, 300);
  } catch {
    return String(value).slice(0, 300);
  }
}

/** Anything thrown that is not a program error: a wallet that said no, a wallet that broke, a network that did not answer. */
export function failureFromThrown(error: unknown, stage: string): Failure {
  if (isUserRejection(error)) return { kind: "rejected", reason: `${stage}: you said no in the wallet, so nothing was signed and nothing was sent.` };
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : safeJson(error);
  if (/failed to fetch|networkerror|load failed|econnrefused|fetch failed|timed? ?out/i.test(message)) {
    return { kind: "network", reason: `${stage}: the network did not answer. Check your connection and try again.`, detail: message.slice(0, 300) };
  }
  return { kind: "unknown", reason: `${stage}: it stopped with this error: ${message.slice(0, 300)}` };
}

/**
 * An RPC node that refuses a transaction before sending it answers with a sentence, not a structure.
 * This reads the sentence back into the structure decodeProgramError takes. Null when it says nothing known.
 */
export function errFromSendMessage(message: string): unknown {
  const custom = /Error processing Instruction (\d+): custom program error: 0x([0-9a-f]+)/i.exec(message);
  if (custom) return { InstructionError: [Number(custom[1]), { Custom: parseInt(custom[2], 16) }] };
  const other = /Error processing Instruction (\d+): (.+?)(?:\.|$)/i.exec(message);
  if (other) return { InstructionError: [Number(other[1]), other[2].trim()] };
  if (/blockhash not found/i.test(message)) return "BlockhashNotFound";
  if (/no record of a prior credit/i.test(message)) return "AccountNotFound";
  if (/insufficient funds for fee/i.test(message)) return "InsufficientFundsForFee";
  if (/insufficient funds for rent/i.test(message)) return { InsufficientFundsForRent: {} };
  if (/already been processed/i.test(message)) return "AlreadyProcessed";
  return null;
}
