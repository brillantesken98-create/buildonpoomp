// F3, the holders figures. A STUB ON PURPOSE (WP16): registered in the
// keeper's task list so its interval, heartbeat and /healthz row exist; the
// package that builds it (WP21) fills in the function below and needs no edit
// in `keeper.ts`.
//
// What the finished task does (design-f3.md 4.6 with its gates): per coin,
// oldest figures first and only when the coin traded since or the row is old,
// one token-account read, `holderBreakdown`, one overwritten `holder_stats`
// row. It sends nothing and signs nothing.
import type { TaskDeps } from "../keeper.js";

/** The `holders` task. Capped per tick, sends nothing. */
export async function holders(_deps: TaskDeps): Promise<void> {
  // WP21
}
