// F2 on chain: sampling periods (commit, reveal, roll, abandon). V2 spec 7.2.
// Local validator only.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram } from "@solana/web3.js";
import { epochPda, expectFail, mustSend, platformPda, vaultPda } from "./helpers";
import { big, bn, conn, eventOf, fetchVault, guardian, launch, m, revealOnePeriod, rewardsAuthority, sampleCommitment, samplesAccounts, setupPlatform, cranker, waitPeriodEnd } from "./v2-helpers";

before(setupPlatform);

test("sampling periods: commit, reveal, roll; abandon by the guardian at once, by the rewards authority only after the grace", async () => {
  const { mint } = await launch();
  const vault = vaultPda(mint);
  const seed1 = Buffer.alloc(32, 1);
  const commit = (c: number[], slots: number, signer = rewardsAuthority.publicKey) =>
    m.commitSamples(c, bn(slots)).accountsPartial({ ...samplesAccounts(mint), rewardsAuthority: signer }).instruction();
  const reveal = (s: Buffer) => m.revealSamples([...s]).accountsPartial(samplesAccounts(mint)).instruction();
  const abandon = (signer: Keypair) => m.abandonSamples().accountsPartial({ signer: signer.publicKey, platform: platformPda(), vault }).instruction();

  await expectFail(conn, "commit by a stranger", [await commit(sampleCommitment(seed1, vault, 1n), 20, cranker.publicKey)], [cranker], /NotRewardsAuthority/);
  await expectFail(conn, "period below the floor", [await commit(sampleCommitment(seed1, vault, 1n), 3)], [rewardsAuthority], /InvalidEpochParams/);
  await expectFail(conn, "period above the ceiling", [await commit(sampleCommitment(seed1, vault, 1n), 432_001)], [rewardsAuthority], /InvalidEpochParams/);
  await expectFail(conn, "reveal with nothing open", [await reveal(seed1)], [rewardsAuthority], /NoSampleCommitment/);
  await expectFail(conn, "abandon with nothing open", [await abandon(guardian)], [guardian], /NoSampleCommitment/);
  const c1 = await mustSend(conn, "commit_samples", [await commit(sampleCommitment(seed1, vault, 1n), 20)], [rewardsAuthority]);
  const ev = eventOf(c1.logs, "samplescommitted");
  assert.equal(big(ev.data.index), 1n);
  await expectFail(conn, "second commit while one is open", [await commit(sampleCommitment(seed1, vault, 2n), 20)], [rewardsAuthority], /SampleCommitmentOpen/);
  await expectFail(conn, "reveal before the period is over", [await reveal(seed1)], [rewardsAuthority], /SamplePeriodNotOver/);
  await expectFail(conn, "abandon by the rewards authority before the grace", [await abandon(rewardsAuthority)], [rewardsAuthority], /AbandonTooEarly/);
  await expectFail(conn, "abandon by a stranger", [await abandon(cranker)], [cranker], /NotGuardian/);
  await waitPeriodEnd(mint);
  await expectFail(conn, "reveal with the wrong seed", [await reveal(Buffer.alloc(32, 9))], [rewardsAuthority], /InvalidSampleSeed/);
  // roll: reveal period 1 and commit period 2 in one instruction
  const seed2 = Buffer.alloc(32, 2);
  const roll = await mustSend(conn, "roll_samples", [await m.rollSamples([...seed1], sampleCommitment(seed2, vault, 2n), bn(6)).accountsPartial(samplesAccounts(mint)).instruction()], [rewardsAuthority]);
  assert.ok(eventOf(roll.logs, "samplesrevealed") && eventOf(roll.logs, "samplescommitted"));
  let v = await fetchVault(mint);
  assert.equal(big(v.samplePeriodsRevealed), 1n);
  assert.equal(big(v.samplePeriodIndex), 2n);
  assert.equal(big(v.lastRevealedEndSlot), big(ev.data.startSlot) + 20n);
  // the guardian abandons period 2 at once; nothing counts as revealed
  const ab = await mustSend(conn, "abandon_samples (guardian)", [await abandon(guardian)], [guardian]);
  assert.equal(eventOf(ab.logs, "samplesabandoned").data.by.toBase58(), guardian.publicKey.toBase58());
  v = await fetchVault(mint);
  assert.equal(big(v.samplePeriodsRevealed), 1n, "an abandoned period is not a revealed one");
  assert.deepEqual([...v.sampleCommitment], Array(32).fill(0));
  await expectFail(conn, "the abandoned period's seed cannot be revealed afterwards", [await reveal(seed2)], [rewardsAuthority], /NoSampleCommitment/);
  // a new period starts; its index moved on, so the old commitment cannot be replayed
  const seed3 = Buffer.alloc(32, 3);
  await mustSend(conn, "commit after an abandon", [await commit(sampleCommitment(seed3, vault, 3n), 4)], [rewardsAuthority]);
  await waitPeriodEnd(mint, 2n); // the rewards authority's grace (one extra period) has passed
  await mustSend(conn, "abandon_samples (rewards authority, after the grace)", [await abandon(rewardsAuthority)], [rewardsAuthority]);
  assert.equal(big((await fetchVault(mint)).samplePeriodsRevealed), 1n);
  // and a normal commit + reveal still works
  const seed4 = Buffer.alloc(32, 4);
  await mustSend(conn, "commit period 4", [await commit(sampleCommitment(seed4, vault, 4n), 4)], [rewardsAuthority]);
  await waitPeriodEnd(mint);
  await mustSend(conn, "reveal period 4", [await reveal(seed4)], [rewardsAuthority]);
  assert.equal(big((await fetchVault(mint)).samplePeriodsRevealed), 2n);
});

test("a loyalty-weighted vault cannot have a rewards epoch posted before one sampling period has been revealed", async () => {
  const { mint } = await launch({ rules: { loyaltyMode: 1, loyaltyBoostBps: 5000, loyaltyLookbackSecs: 86_400, minEligibleBalance: 10_000_000_000n } });
  const vault = vaultPda(mint);
  const post = () =>
    m
      .postRewardsEpoch([...Buffer.alloc(32, 9)], bn(1_000_000), 1, bn(8), [...Buffer.alloc(32, 5)], bn(0))
      .accountsPartial({ rewardsAuthority: rewardsAuthority.publicKey, platform: platformPda(), vault, epoch: epochPda(vault, 0), systemProgram: SystemProgram.programId })
      .instruction();
  assert.equal(big((await fetchVault(mint)).samplePeriodsRevealed), 0n);
  await expectFail(conn, "loyalty epoch with no revealed period", [await post()], [rewardsAuthority], /SamplesNotRevealed/);
  await revealOnePeriod(mint);
  // the gate is passed now; the epoch is refused for the next reason only (the bucket is empty)
  await expectFail(conn, "loyalty epoch after a revealed period, empty bucket", [await post()], [rewardsAuthority], /EpochAboveBucket/);
});
