// What the launch form's result area is showing, and the two rules about it that must never break:
// a result that is the only record of money on the chain stays on screen through edits, and the main button
// never starts a new launch while an earlier one is half done or not yet known. No React here, so both have tests.
import type { Failure } from "./chain/errors";
import type { Quote, Stage } from "./chain/launch";

export type Pending = NonNullable<Failure["sent"]>;

export type Status =
  | { kind: "idle" }
  | { kind: "invalid"; count: number }
  | { kind: "preview"; facts: string[] }
  | { kind: "needWallet" }
  | { kind: "pricing" }
  | { kind: "quoted"; quote: Quote; wallet: string }
  | { kind: "submitting"; stage: Stage }
  /** `signature` created the coin. `vaultSignature` is the vault's own transaction when the launch took two. */
  | { kind: "success"; mint: string; signature: string; vaultSignature: string | null }
  /** Nothing was created. `certain` is false only when the page itself broke and cannot vouch for that. */
  | { kind: "failure"; reason: string; detail?: string; certain: boolean }
  /** The launch transaction was sent and nobody knows yet whether it landed. The priced session is kept so it can be asked about. */
  | { kind: "unknown"; mint: string; pending: Pending; reason: string; checking: boolean }
  /**
   * A two-transaction launch stopped between the two: the vault exists (`signature` made it) and holds what the launch
   * put in, and no coin exists. "retry" sends the coin's transaction again; "refund" closes the vault and returns everything.
   * `restored`: found again after a reload, from the note this browser kept (lib/launch-memory.ts) and a read of the
   * chain. The coin's key is gone with the old page, so only "refund" is left, and `signature` may not be known.
   */
  | { kind: "partial"; mint: string; signature: string | null; reason: string; working: "retry" | "refund" | null; done: { what: "retry" | "refund"; signature: string } | null; restored?: boolean };

export const isBusy = (status: Status) =>
  status.kind === "submitting" || status.kind === "pricing" || (status.kind === "partial" && status.working !== null) || (status.kind === "unknown" && status.checking);

/**
 * What an edit to the form does to the result on screen. A list of things to fix stays while they are fixed.
 * A half-done launch, a launch whose fate is not known and a finished launch stay too: they hold the coin's
 * address, the signature and (for a half-done one) the buttons that finish it or empty its vault. Everything else
 * described the old values and is cleared.
 */
export function statusAfterEdit(status: Status): Status {
  switch (status.kind) {
    case "idle": case "invalid": case "partial": case "unknown": case "success": return status;
    default: return { kind: "idle" };
  }
}

export type SubmitAction = "price" | "sign" | "check" | "settle-first";
/** What the main button does in each state. It never prices a new launch over a half-done or unknown one. */
export function submitAction(status: Status): SubmitAction {
  if (status.kind === "partial" && !status.done) return "settle-first";
  if (status.kind === "unknown") return "check";
  if (status.kind === "quoted" && status.quote.enough) return "sign";
  return "price";
}
