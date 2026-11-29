import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeProgramError, describeProgramError, errFromSendMessage, failureFromChain, failureFromThrown, isInsufficientFunds, isUserRejection } from "../lib/chain/errors";

const VAULT = "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW";
const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const opts = { vaultProgramId: VAULT, vaultErrors: [{ code: 6000, name: "PlatformFeeTooHigh", msg: "Platform fee is above the hard-coded maximum" }], programNames: { [PUMP]: "pump.fun's program" } };

test("a wallet that says no is recognised in every common shape", () => {
  assert.equal(isUserRejection({ code: 4001, message: "x" }), true);
  assert.equal(isUserRejection(new Error("User rejected the request.")), true);
  assert.equal(isUserRejection(new Error("Transaction cancelled")), true);
  assert.equal(isUserRejection({ name: "WalletSignTransactionError", message: "Approval denied" }), true);
  assert.equal(isUserRejection(Object.assign(new Error("wrapped"), { cause: { code: 4001 } })), true);
  assert.equal(isUserRejection(new Error("Failed to fetch")), false);
  assert.equal(isUserRejection(null), false);
  assert.equal(failureFromThrown({ code: 4001 }, "The launch").kind, "rejected");
  assert.match(failureFromThrown({ code: 4001 }, "The launch").reason, /nothing was signed and nothing was sent/);
});

test("an Anchor error is read from the logs: name, number, message, program", () => {
  const logs = [
    `Program ${VAULT} invoke [1]`,
    "Program log: Instruction: InitVault",
    "Program log: AnchorError thrown in programs/vault/src/lib.rs:120. Error Code: SplitMustSumTo10000. Error Number: 6007. Error Message: The three shares must sum to 10000.",
    `Program ${VAULT} consumed 9000 of 400000 compute units`,
    `Program ${VAULT} failed: custom program error: 0x1777`,
  ];
  const d = decodeProgramError({ InstructionError: [2, { Custom: 6007 }] }, logs, opts);
  assert.deepEqual(d, { programId: VAULT, program: "the vault program", instructionIndex: 2, code: 6007, name: "SplitMustSumTo10000", message: "The three shares must sum to 10000" });
  assert.equal(describeProgramError(d!), "the vault program refused it in instruction 3. SplitMustSumTo10000 (6007, 0x1777): The three shares must sum to 10000.");
});

test("without the Anchor line, a vault code is looked up in the IDL and a pump.fun code is reported by number", () => {
  const vault = decodeProgramError({ InstructionError: [0, { Custom: 6000 }] }, [`Program ${VAULT} failed: custom program error: 0x1770`], opts);
  assert.deepEqual([vault?.name, vault?.message, vault?.program], ["PlatformFeeTooHigh", "Platform fee is above the hard-coded maximum", "the vault program"]);
  const pump = decodeProgramError({ InstructionError: [1, { Custom: 6002 }] }, [`Program ${PUMP} failed: custom program error: 0x1772`], opts);
  assert.deepEqual([pump?.name, pump?.code, pump?.program], [null, 6002, "pump.fun's program"]);
  assert.equal(describeProgramError(pump!), "pump.fun's program refused it in instruction 2. error 6002 (0x1772).");
  const unknownCode = decodeProgramError({ InstructionError: [0, { Custom: 6999 }] }, [`Program ${VAULT} failed: custom program error: 0x1b57`], opts);
  assert.deepEqual([unknownCode?.name, unknownCode?.code], [null, 6999]);
});

test("a built-in failure and an empty error", () => {
  const d = decodeProgramError({ InstructionError: [0, "ComputationalBudgetExceeded"] }, [`Program ${PUMP} failed: Computational budget exceeded`], opts);
  assert.deepEqual([d?.name, d?.message], ["ComputationalBudgetExceeded", "it ran out of compute units"]);
  assert.equal(decodeProgramError(null, [], opts), null);
});

test("insufficient SOL is one kind, whoever noticed", () => {
  assert.equal(isInsufficientFunds("InsufficientFundsForFee", []), true);
  assert.equal(isInsufficientFunds({ InsufficientFundsForRent: { account_index: 0 } }, []), true);
  assert.equal(isInsufficientFunds("AccountNotFound", null), true);
  assert.equal(isInsufficientFunds({ InstructionError: [1, { Custom: 1 }] }, ["Transfer: insufficient lamports 5, need 10"]), true);
  assert.equal(isInsufficientFunds({ InstructionError: [1, { Custom: 6007 }] }, ["Program log: nope"]), false);
  const f = failureFromChain({ InstructionError: [1, { Custom: 1 }] }, ["Transfer: insufficient lamports 5, need 10"], { ...opts, stage: "The launch" });
  assert.equal(f.kind, "insufficient");
  assert.match(f.reason, /does not hold enough SOL/);
});

test("failureFromChain: program error, top-level error, and the unknown case quotes the raw reason", () => {
  const f = failureFromChain({ InstructionError: [0, { Custom: 6000 }] }, [`Program ${VAULT} failed: custom program error: 0x1770`], { ...opts, stage: "The launch did not pass its simulation" });
  assert.equal(f.kind, "simulation");
  assert.equal(f.reason, "The launch did not pass its simulation: the vault program refused it in instruction 1. PlatformFeeTooHigh (6000, 0x1770): Platform fee is above the hard-coded maximum.");
  const old = failureFromChain("BlockhashNotFound", [], { ...opts, stage: "The launch" });
  assert.equal(old.kind, "expired");
  assert.match(old.reason, /no longer accepts this transaction's blockhash, because too much time passed/);
  // a program called by another program: the inner one is the cause
  const inner = decodeProgramError({ InstructionError: [1, { Custom: 0 }] }, ["Program 11111111111111111111111111111111 failed: custom program error: 0x0", `Program ${VAULT} failed: custom program error: 0x0`], { ...opts, programNames: { "11111111111111111111111111111111": "the system program" } });
  assert.deepEqual([inner?.program, inner?.name], ["the system program", "AccountAlreadyInUse"]);
  assert.match(failureFromChain("SomethingNew", [], { ...opts, stage: "The launch" }).reason, /gave this reason: SomethingNew/);
});

// P0.6: the trade tab decides which class of pump.fun failure a trade met, and the same error number means different
// things on the two pump.fun programs. It cannot do that from this file's prose, so every chain failure keeps what
// the node actually said. The page never prints it: only `reason`, and `detail`, which is cut to a few lines.
test("failureFromChain keeps the node's own error and logs for a caller that can classify them", async () => {
  const logs = [`Program ${PUMP} invoke [1]`, "Program log: AnchorError occurred. Error Code: TooMuchSolRequired. Error Number: 6002.", `Program ${PUMP} failed: custom program error: 0x1772`];
  const err = { InstructionError: [2, { Custom: 6002 }] };
  // Every branch of the function keeps it: a program error, a top-level error, a short wallet, an unknown reason.
  for (const [which, raw] of [
    ["program error", { err, logs }],
    ["top-level", { err: "BlockhashNotFound", logs }],
    ["short wallet", { err: { InstructionError: [1, { Custom: 1 }] }, logs: ["Transfer: insufficient lamports 5, need 10"] }],
    ["unknown", { err: "SomethingNew", logs }],
  ] as [string, { err: unknown; logs: string[] }][]) {
    const f = failureFromChain(raw.err, raw.logs, { ...opts, stage: "The trade" });
    assert.deepEqual(f.raw, raw, which);
  }
  const kept = failureFromChain(err, logs, { ...opts, stage: "The trade" });
  assert.deepEqual(kept.raw, { err, logs });
  // What the kept logs are for: the SDK reads the class out of them, and the class decides the sentence.
  const sdk = await import("@bop/sdk");
  const text = `${JSON.stringify(kept.raw?.err)}\n${(kept.raw?.logs ?? []).join("\n")}`;
  assert.equal(sdk.tradeFailureOf(text, "curve"), "slippage");
  // Nothing from the logs reaches the two fields a page prints.
  assert.ok(!/AnchorError|invoke \[1\]/.test(kept.reason));
  assert.ok((kept.detail ?? "").length <= 400);
  // Logs the node did not give are null, not an invented empty list.
  assert.deepEqual(failureFromChain(err, null, { ...opts, stage: "The trade" }).raw, { err, logs: null });
});

test("an RPC node's refusal sentence is read back into a structure", () => {
  assert.deepEqual(errFromSendMessage("Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1777"), { InstructionError: [2, { Custom: 6007 }] });
  assert.equal(errFromSendMessage("Transaction simulation failed: Blockhash not found"), "BlockhashNotFound");
  assert.equal(errFromSendMessage("Transaction simulation failed: Attempt to debit an account but found no record of a prior credit."), "AccountNotFound");
  assert.equal(errFromSendMessage("something else entirely"), null);
});

test("a network that does not answer is not blamed on the wallet", () => {
  const f = failureFromThrown(new TypeError("Failed to fetch"), "Pricing the launch");
  assert.equal(f.kind, "network");
  const u = failureFromThrown(new Error("platform config does not exist"), "Pricing the launch");
  assert.equal(u.kind, "unknown");
  assert.match(u.reason, /platform config does not exist/);
});
