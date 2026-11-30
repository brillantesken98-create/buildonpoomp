// The chain side of "Poke the vault" (F1): what a coin's vault needs done to it right now, and sending one of those
// steps from the connected wallet.
// Everything is planned and built by @bop/sdk's crank planner (`planCranks`, `buildCrankTransaction`,
// `simulateCrank`), the same code the keeper and the bop-crank tool run: this file adds no instruction of its own.
// It reads, simulates each step so the row can say what the press costs, and, on a press, simulates once more and
// then signs with the wallet, sends and confirms. Every return value is a real signature or a true reason.
// A step pays its sender nothing; the money goes where the vault's rules say.
// Loaded with import() when a button is pressed, never with the page, and never on a build with the flag off.
import { PublicKey } from "@solana/web3.js";
import { buildCrankTransaction, getVaultState, httpEpochFiles, planCranks, simulateCrank, type CrankAction, type CrankThresholds, type CrankTimelocks } from "@bop/sdk";
import { CONFIG } from "@/lib/config";
import { POKE } from "@/lib/copy/poke";
import { stepOf, type PokeStep } from "@/lib/crank";
import type { Signer } from "@/lib/wallet/store";
import { type Failure, failureFromThrown } from "./errors";
import { type Sent, chain, signSendConfirm } from "./launch";

type On = (stage: "sign" | "send" | "confirm") => void;
const fail = (failure: Failure): { ok: false } & Failure => ({ ok: false, ...failure });
const refuse = (reason: string) => fail({ kind: "invalid", reason });
const DAY = 86_400;

/** One step that was ready when the list was read, with what the simulation said it costs the wallet. */
export type ReadyCrank = {
  /** Stable inside one read: the row's key. */
  id: string;
  /** The wallet the step was planned for. Its instructions name that wallet as the sender. */
  wallet: string;
  step: PokeStep;
  /** The planner's own action. Opaque to the page: it is handed back to sendCrank as it is. */
  action: CrankAction;
  /** False when the step failed its simulation: the row then says so and draws no button. */
  ready: boolean;
  /** What the wallet's lamports would change by, fee and any rent included, as text (negative when it costs). */
  payerDelta: string;
};
export type CranksRead =
  | { ok: true; at: number; stallDays: number | null; partial: boolean; items: ReadyCrank[] }
  | ({ ok: false } & Failure);

/** Only ever passed by a test: the short waits of the local test build, and thresholds a test coin can reach. */
export type CrankTestOpts = { thresholds?: Partial<CrankThresholds>; timelocks?: Partial<CrankTimelocks> };

/** Where the planner asks for reward round files: this site's own route. Each file is checked against the chain before a proof is taken from it. */
const filesOrigin = () => (typeof window !== "undefined" && window.location?.origin ? window.location.origin : CONFIG.siteUrl);

/**
 * What this coin's vault needs done to it right now, as steps the given wallet could send. Reads the chain only and
 * signs nothing. Each step is built and simulated once, so its row can print the cost before a wallet opens.
 * `partial` is true when the planner had to leave a part of the plan out (a node error, a round file that failed its
 * check, a step this wallet cannot send): the list is then true as far as it goes, and the page says it is not whole.
 */
export async function readCranks(mintAddress: string, walletAddress: string, test: CrankTestOpts = {}): Promise<CranksRead> {
  if (!CONFIG.crank) return refuse(POKE.off);
  try {
    const { connection, programId } = await chain();
    const mint = new PublicKey(mintAddress);
    const cranker = new PublicKey(walletAddress);
    const [vault, balance] = await Promise.all([getVaultState(connection, mint, { programId }), connection.getBalance(cranker, "confirmed")]);
    if (!vault) return refuse(POKE.noVault);
    // A wallet with no SOL cannot be simulated as a sender, so the plan for it would be missing steps and say nothing of it.
    if (balance <= 0) return refuse(POKE.noSol);
    let partial = false;
    const actions = await planCranks(connection, {
      programId, mint, cranker, epochFiles: httpEpochFiles(filesOrigin()), onSkip: () => { partial = true; },
      ...(test.thresholds ? { thresholds: test.thresholds } : {}), ...(test.timelocks ? { timelocks: test.timelocks } : {}),
    });
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const items: ReadyCrank[] = [];
    for (const [i, action] of actions.entries()) {
      const step = stepOf(action);
      if (!step) { partial = true; continue; }
      try {
        const tx = await buildCrankTransaction(connection, { payer: cranker, action, recentBlockhash: blockhash });
        const sim = await simulateCrank(connection, tx, cranker, programId);
        items.push({ id: `${i}-${action.kind}`, wallet: walletAddress, step, action, ready: sim.ok, payerDelta: sim.payerDelta.toString() });
      } catch {
        // A step that cannot be built into one transaction is not offered.
        partial = true;
      }
    }
    const stallDays = vault.rewardsStallSecs > 0 ? Math.floor(vault.rewardsStallSecs / DAY) : null;
    return { ok: true, at: Date.now(), stallDays, partial, items };
  } catch (error) {
    const failure = failureFromThrown(error, POKE.stage);
    return fail(failure.kind === "unknown" ? { ...failure, reason: POKE.readFailed } : failure);
  }
}

/**
 * Sends one step that readCranks offered. It is built again on a fresh blockhash and simulated again first: if the
 * chain has moved on (the keeper or another wallet did it), the answer is "not ready any more" and the wallet never
 * opens. The wallet is the only signer. Nothing is paid to it.
 */
export async function sendCrank(item: Pick<ReadyCrank, "wallet" | "action">, signer: Signer, on: On = () => {}): Promise<Sent> {
  if (!CONFIG.crank) return refuse(POKE.off);
  try {
    // The step was planned for one wallet: its instructions name that wallet. Another wallet reads its own list.
    if (item.wallet !== signer.address) return refuse(POKE.otherWallet);
    const { connection, programId } = await chain();
    const payer = new PublicKey(signer.address);
    // The planner never returns a step that needs another signer. Held here too, because this is where a wallet opens.
    for (const ix of item.action.instructions) for (const key of ix.keys) if (key.isSigner && !key.pubkey.equals(payer)) return refuse(POKE.notReady);
    const latest = await connection.getLatestBlockhash("confirmed");
    const transaction = await buildCrankTransaction(connection, { payer, action: item.action, recentBlockhash: latest.blockhash });
    const sim = await simulateCrank(connection, transaction, payer, programId);
    if (!sim.ok) return fail({ kind: "simulation", reason: POKE.notReady, detail: sim.error?.slice(0, 400) });
    return await signSendConfirm(connection, { transaction, recentBlockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight }, signer, [], POKE.stage, on);
  } catch (error) {
    return fail(failureFromThrown(error, POKE.stage));
  }
}
