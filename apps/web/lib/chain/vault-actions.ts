// The chain side of the coin pop-up's wallet actions: collect a held fee share, walk away from it, settle a hold that
// ran out (F5); point a team share held for a claim link at a wallet (F7); send the creator's unlocked dev tokens to
// the creator's wallet (F6).
// Every instruction is built by @bop/sdk; this file reads the vault first so that a press the program would refuse is
// answered in a sentence before the wallet opens, then signs with the wallet (and, for a claim, with the link's own
// one-off key, which never leaves this tab), sends and confirms. Every return value is a real signature or a true
// reason. Loaded with import() when a button is pressed, never with the page.
import { PublicKey, type Connection } from "@solana/web3.js";
import {
  HELD_STATUS, TRIAL_STATE,
  buildUnsignedTransaction, claimHeldShareInstruction, claimKeyFromSecret, commitTrialInstruction, createTokenAccountInstruction, devLockStatus,
  getHeldShare, getVaultState, heldSharePda, releaseDevTokensInstruction, settleTrialInstruction, trialStatus, walkAwayInstruction,
  type TrialStatus, type VaultState,
} from "@bop/sdk";
import { ACT, DEV, HELD, HOLD, STAGE } from "@/lib/copy/actions";
import type { Signer } from "@/lib/wallet/store";
import { type Failure, failureFromThrown } from "./errors";
import { type Sent, chain, signSendConfirm } from "./launch";

type On = (stage: "sign" | "send" | "confirm") => void;
const fail = (failure: Failure): { ok: false } & Failure => ({ ok: false, ...failure });
const refuse = (reason: string) => fail({ kind: "invalid", reason });
/** "2027-01-31 14:05", in UTC, from unix seconds: the same shape the pop-up prints every other date in. */
const stamp = (unix: bigint | number) => new Date(Number(unix) * 1000).toISOString().slice(0, 16).replace("T", " ");

/**
 * The cluster's own clock, in unix seconds: the program compares against it, not against this computer's. When the
 * node cannot say, this computer's clock stands in; the program still has the last word.
 */
async function clusterNow(connection: Connection): Promise<bigint> {
  try {
    const time = await connection.getBlockTime(await connection.getSlot("confirmed"));
    if (time) return BigInt(time);
  } catch { /* fall through to the local clock */ }
  return BigInt(Math.floor(Date.now() / 1000));
}

async function holdOf(mintAddress: string): Promise<{ connection: Connection; programId: PublicKey; mint: PublicKey; vault: VaultState; status: TrialStatus } | ({ ok: false } & Failure)> {
  const { connection, programId } = await chain();
  const mint = new PublicKey(mintAddress);
  const vault = await getVaultState(connection, mint, { programId });
  if (!vault) return refuse(ACT.noVault);
  const status = trialStatus(vault, await clusterNow(connection));
  if (status.phase === "off") return refuse(HOLD.noHold);
  return { connection, programId, mint, vault, status };
}
/** Why a hold that is not running cannot be acted on, or null while it runs. */
function settledAlready(status: TrialStatus): string | null {
  if (status.phase === "not-started") return HOLD.notStarted;
  if (status.phase === "committed") return HOLD.alreadyCollected;
  if (status.phase === "walked" || status.phase === "lapsed") return HOLD.alreadyBurned;
  return null;
}

/**
 * F5: the creator collects the held fee share. It is credited to the team wallets by their shares (a slot whose claim
 * link expired books to buy and burn) and the hold ends. Only the vault authority, only between the hold's end and
 * the end of the collect window. It does not lock the rules.
 */
export async function collectHold(mintAddress: string, signer: Signer, on: On = () => {}): Promise<Sent> {
  try {
    const read = await holdOf(mintAddress);
    if ("ok" in read) return read;
    const { connection, programId, mint, vault, status } = read;
    if (vault.authority.toBase58() !== signer.address) return refuse(HOLD.notAuthority);
    const done = settledAlready(status);
    if (done) return refuse(done);
    if (status.phase === "running") return refuse(HOLD.tooEarly(stamp(status.endTs ?? 0)));
    if (status.phase === "lapsed-unsettled") return refuse(HOLD.tooLate(stamp(status.commitByTs ?? 0)));
    const authority = new PublicKey(signer.address);
    const ix = await commitTrialInstruction({ connection, programId }, { mint, authority });
    const tx = await buildUnsignedTransaction({ connection, payer: authority, instructions: [ix], computeUnitLimit: 100_000 });
    return await signSendConfirm(connection, tx, signer, [], STAGE.collect, on);
  } catch (error) {
    return fail(failureFromThrown(error, STAGE.collect));
  }
}

/**
 * F5: the creator gives the held fee share up. It goes to buy and burn, so does every later creator share, and the
 * rules lock for good. Only the vault authority, at any time before the collect window closes. There is no undo; the
 * page asks twice before this is called.
 */
export async function walkAwayFromHold(mintAddress: string, signer: Signer, on: On = () => {}): Promise<Sent> {
  try {
    const read = await holdOf(mintAddress);
    if ("ok" in read) return read;
    const { connection, programId, mint, vault, status } = read;
    if (vault.authority.toBase58() !== signer.address) return refuse(HOLD.notAuthority);
    const done = settledAlready(status);
    if (done) return refuse(done);
    if (status.phase === "lapsed-unsettled") return refuse(HOLD.tooLate(stamp(status.commitByTs ?? 0)));
    const authority = new PublicKey(signer.address);
    const ix = await walkAwayInstruction({ connection, programId }, { mint, authority });
    const tx = await buildUnsignedTransaction({ connection, payer: authority, instructions: [ix], computeUnitLimit: 100_000 });
    return await signSendConfirm(connection, tx, signer, [], STAGE.walk, on);
  } catch (error) {
    return fail(failureFromThrown(error, STAGE.walk));
  }
}

/**
 * F5: settles a hold whose collect window has passed: the held share goes to buy and burn and the rules lock. Any
 * wallet may send it and it pays the sender nothing. The next fee collection would settle the hold by itself.
 */
export async function settleHold(mintAddress: string, signer: Signer, on: On = () => {}): Promise<Sent> {
  try {
    const read = await holdOf(mintAddress);
    if ("ok" in read) return read;
    const { connection, programId, mint, vault, status } = read;
    const done = settledAlready(status);
    if (done) return refuse(done);
    if (vault.trialState !== TRIAL_STATE.running || status.phase !== "lapsed-unsettled") return refuse(HOLD.notLapsed(stamp(status.commitByTs ?? 0)));
    const ix = await settleTrialInstruction({ connection, programId }, { mint });
    const tx = await buildUnsignedTransaction({ connection, payer: new PublicKey(signer.address), instructions: [ix], computeUnitLimit: 100_000 });
    return await signSendConfirm(connection, tx, signer, [], STAGE.settle, on);
  } catch (error) {
    return fail(failureFromThrown(error, STAGE.settle));
  }
}

/** A claim link's two parts, as lib/vault-actions.ts keeps them in memory. */
export type ClaimTicket = { mint: string; slot: number; secret: string };

/**
 * F7: the claim link points its team slot at the connected wallet, once. The wallet pays the network fee and signs;
 * the link's own key signs the same message beside it. That key is rebuilt from the secret here, used for this one
 * signature and dropped: it is never stored and never sent anywhere but inside the signed transaction.
 * The program refuses a wallet that is already on the team, an address owned by a program, a used link and a link
 * past its deadline; the same checks are made here first so the refusal comes as a sentence and nothing is signed.
 */
export async function claimHeldShare(ticket: ClaimTicket, signer: Signer, on: On = () => {}): Promise<Sent> {
  try {
    const { connection, programId } = await chain();
    const mint = new PublicKey(ticket.mint);
    const wallet = new PublicKey(signer.address);
    let key: ReturnType<typeof claimKeyFromSecret>;
    try {
      key = claimKeyFromSecret(ticket.secret);
    } catch {
      return refuse(HELD.broken);
    }
    const [vault, held] = await Promise.all([getVaultState(connection, mint, { programId }), getHeldShare(connection, mint, ticket.slot, { programId })]);
    if (!vault) return refuse(ACT.noVault);
    if (!held || ticket.slot >= vault.team.length) return refuse(HELD.noShare);
    if (held.status === HELD_STATUS.claimed) return refuse(HELD.used);
    if (held.status === HELD_STATUS.expired) return refuse(HELD.expired(stamp(held.deadlineTs)));
    // The slot must still be the held one: its team wallet is the HeldShare address itself until a claim sets a wallet.
    if (!vault.team[ticket.slot].wallet.equals(heldSharePda(programId, mint, ticket.slot))) return refuse(HELD.used);
    if (!held.claimKey.equals(key.publicKey)) return refuse(HELD.wrongLink);
    if ((await clusterNow(connection)) >= held.deadlineTs) return refuse(HELD.expired(stamp(held.deadlineTs)));
    if (vault.team.some((member) => member.wallet.equals(wallet))) return refuse(HELD.onTeam);
    // A plain wallet only: the program refuses an address a program owns, and the vault's own addresses.
    const owner = await connection.getAccountInfo(wallet, "confirmed");
    if (owner && owner.owner.toBase58() !== "11111111111111111111111111111111") return refuse(HELD.badWallet);
    const ix = await claimHeldShareInstruction({ connection, programId }, { mint, slot: ticket.slot, claimKey: key.publicKey, newWallet: wallet });
    const tx = await buildUnsignedTransaction({ connection, payer: wallet, instructions: [ix], computeUnitLimit: 200_000 });
    return await signSendConfirm(connection, tx, signer, [key], STAGE.claim, on);
  } catch (error) {
    return fail(failureFromThrown(error, STAGE.claim));
  }
}

/**
 * F6: sends what has unlocked of the creator's part of the dev lock to the creator's wallet. Anyone may send it; the
 * tokens go to the creator's wallet whoever does. When that wallet has no account for the coin yet, the sender's
 * wallet opens one in the same transaction and pays its rent. Nothing is built while nothing is releasable.
 */
export async function releaseDevTokens(mintAddress: string, signer: Signer, on: On = () => {}): Promise<Sent> {
  try {
    const { connection, programId } = await chain();
    const mint = new PublicKey(mintAddress);
    const payer = new PublicKey(signer.address);
    const vault = await getVaultState(connection, mint, { programId });
    if (!vault) return refuse(ACT.noVault);
    const status = devLockStatus(vault, await clusterNow(connection));
    if (status.phase === "none") return refuse(DEV.noLock);
    if (status.phase === "waiting-graduation") return refuse(DEV.waiting);
    if (status.phase === "cliff") return refuse(DEV.cliff(stamp(status.cliffEnd ?? 0)));
    if (status.releasable <= BigInt(0)) return refuse(DEV.allOut);
    // The coin's own token program, read from the coin (the program that owns its mint account), not assumed.
    const coin = await connection.getAccountInfo(mint, "confirmed");
    if (!coin) return refuse(ACT.noVault);
    const instructions = [
      createTokenAccountInstruction({ payer, owner: vault.creatorWallet, tokenMint: mint, tokenProgram: coin.owner }),
      await releaseDevTokensInstruction({ connection, programId }, { mint, creatorWallet: vault.creatorWallet }),
    ];
    const tx = await buildUnsignedTransaction({ connection, payer, instructions, computeUnitLimit: 200_000 });
    return await signSendConfirm(connection, tx, signer, [], STAGE.release, on);
  } catch (error) {
    return fail(failureFromThrown(error, STAGE.release));
  }
}
