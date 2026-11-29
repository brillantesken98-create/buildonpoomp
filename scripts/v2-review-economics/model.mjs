// Pure arithmetic model (no chain access). Constant-product pool, pump.fun-style fees.
// Reviewer experiment for docs/V2_SPEC.md; numbers are a model, not a run against pump.fun.
const bps = (x) => x / 10_000;

// buy: gross quote in -> tokens out. Fee is charged on the net amount entering the pool.
function buy(pool, gross, fee) {
  const net = gross / (1 + fee.lp + fee.protocol + fee.creator);
  const out = (pool.t * net) / (pool.q + net);
  pool.q += net + net * fee.lp; // lp fee stays in the pool
  pool.t -= out;
  return { out, paid: { lp: net * fee.lp, protocol: net * fee.protocol, creator: net * fee.creator } };
}
function sell(pool, tokens, fee) {
  const grossOut = (pool.q * tokens) / (pool.t + tokens);
  pool.q -= grossOut; pool.t += tokens;
  const paid = { lp: grossOut * fee.lp, protocol: grossOut * fee.protocol, creator: grossOut * fee.creator };
  pool.q += paid.lp;
  return { out: grossOut - paid.lp - paid.protocol - paid.creator, paid };
}

// 1. Sandwich of a pool buyback by an insider who gets part of the creator fee and LP fee back.
function sandwich({ R, fee, capBps, front, lpShare, creatorRebate }) {
  const pool = { q: R, t: 1e9 };
  const victim = R * bps(capBps);
  const a = buy(pool, front, fee);
  buy(pool, victim, fee);
  const b = sell(pool, a.out, fee);
  const rebate = (a.paid.lp + b.paid.lp) * lpShare + (a.paid.creator + b.paid.creator) * creatorRebate;
  return { victim, profit: b.out - front + rebate };
}
function best(args) {
  let top = { profit: -Infinity };
  for (let f = 0.01; f <= 3; f += 0.01) {
    const r = sandwich({ ...args, front: args.R * f });
    if (r.profit > top.profit) top = { ...r, frontOverR: f };
  }
  return top;
}
const R = 100; // SOL of effective quote reserves
const solTier1 = { lp: bps(20), protocol: bps(5), creator: bps(95) };
console.log('--- 1. pool buyback sandwich, SOL coin, tier lp20/protocol5/creator95, cap 25 bps of reserves ---');
for (const [label, lpShare, creatorRebate] of [
  ['outsider', 0, 0],
  ['outsider who is 90% of LP', 0.9, 0],
  ['creator, 50% creator share, 5% platform fee', 0, 0.5 * 0.95],
  ['creator, 100% creator share, 5% platform fee', 0, 0.95],
  ['creator 100% share + 90% of LP', 0.9, 0.95],
]) {
  const r = best({ R, fee: solTier1, capBps: 25, lpShare, creatorRebate });
  console.log(label.padEnd(46), 'best front', (r.frontOverR * 100).toFixed(0) + '% of R', 'profit', r.profit.toFixed(5), 'SOL =', ((r.profit / r.victim) * 100).toFixed(1) + '% of the buyback spend');
}
console.log('--- same, custom pair pool lp20/protocol5/creator100, cap 5 bps ---');
for (const [label, lpShare, creatorRebate] of [['creator 100% share + 90% of LP', 0.9, 0.95]]) {
  const r = best({ R, fee: { lp: bps(20), protocol: bps(5), creator: bps(100) }, capBps: 5, lpShare, creatorRebate });
  console.log(label.padEnd(46), 'profit', r.profit.toFixed(6), '=', ((r.profit / r.victim) * 100).toFixed(1) + '% of spend');
}

// 2. Cost of a one-reading 2x market-cap fake on the pool, outsider vs insider.
function spike({ R, fee, lift, lpShare, creatorRebate }) {
  const pool = { q: R, t: 1e9 };
  // price ~ q/t ; need q/t * lift. binary search gross
  let lo = 0, hi = 10 * R;
  for (let i = 0; i < 80; i++) {
    const g = (lo + hi) / 2, p = { ...pool };
    buy(p, g, fee);
    (p.q / p.t >= lift * R / 1e9) ? (hi = g) : (lo = g);
  }
  const a = buy(pool, hi, fee);
  const b = sell(pool, a.out, fee);
  const rebate = (a.paid.lp + b.paid.lp) * lpShare + (a.paid.creator + b.paid.creator) * creatorRebate;
  return { capital: hi, loss: hi - b.out - rebate };
}
console.log('--- 2. one sandwiched 2x reading on a 100 SOL pool ---');
for (const [label, lpShare, creatorRebate] of [['outsider', 0, 0], ['creator 100% share', 0, 0.95], ['creator 100% share + 90% of LP', 0.9, 0.95]]) {
  const s = spike({ R, fee: solTier1, lift: 2, lpShare, creatorRebate });
  console.log(label.padEnd(34), 'capital', s.capital.toFixed(2), 'loss/reading', s.loss.toFixed(3), 'x8 =', (8 * s.loss).toFixed(2), 'SOL');
}

// 3. Insider capture of the first dev-token milestone on the curve.
// Curve: 30 SOL virtual quote, 1073M virtual tokens, 1e9 supply. Fee 1.25% (95 protocol + 30 creator).
{
  const vq0 = 30, vt0 = 1073, k = vq0 * vt0;
  const cap = (vq) => (vq * vq / k) * 1000; // SOL, supply 1000M
  const devBuySol = 2;                       // creator's locked dev buy
  const vq1 = vq0 + devBuySol / 1.0125, devTokens = vt0 - k / vq1;
  // sybils buy until cap >= 2*seed (60 SOL)
  let vq2 = vq1; while (cap(vq2) < 60) vq2 += 0.001;
  const sybilSol = (vq2 - vq1) * 1.0125, sybilTokens = k / vq1 - k / vq2;
  // sell back after the window
  const backSol = (vq2 - k / (k / vq2 + sybilTokens)) * (1 - 0.0125);
  console.log('--- 3. first dev milestone at 2x seed, creator sybils are the only holders ---');
  console.log('launch cap', cap(vq0).toFixed(2), 'SOL; dev buy', devBuySol, 'SOL locks', devTokens.toFixed(1), 'M tokens');
  console.log('sybil buys', sybilSol.toFixed(2), 'SOL ->', sybilTokens.toFixed(1), 'M tokens; cap', cap(vq2).toFixed(1), 'SOL');
  console.log('round trip loss if nobody else trades', (sybilSol - backSol).toFixed(3), 'SOL (', (0.30 / 1.25 * 100).toFixed(0) + '% of the fee returns to the vault as creator fee)');
  console.log('dev tokens then liquid to the sybils after 1 h window + 24 h delay, value at 60 SOL cap:', (devTokens / 1000 * 60).toFixed(3), 'SOL per 100% of dev lock');
}
