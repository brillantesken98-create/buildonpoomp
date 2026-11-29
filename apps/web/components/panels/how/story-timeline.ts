// The one seekable story: a single GSAP timeline (core only, no plugins) with a label at the end of each beat.
// Autoplay, next, previous, the dots and the arrow keys all just move its playhead. Seconds, every tween names its
// duration and ease; the house curves (app/globals.css) are written as ease functions because CustomEase is a plugin.
import { BRICK, CREATOR_AT, DROP_FALL, HOLDERS_AT, LANDING, LEVEL, PIVOT, STACKS, WALL_TOP } from "./StoryArt";

export type Gsap = typeof import("gsap").gsap;

/** Example figures, labelled as an example wherever they show. The supply itself is pump.fun's real 1,000,000,000. */
export const SUPPLY = 1_000_000_000;
export const EXAMPLE_BURN = 600_000;
export const formatSupply = (n: number) => Math.round(n).toLocaleString("en-US");

function bezier(x1: number, y1: number, x2: number, y2: number) {
  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let u = t;
    for (let i = 0; i < 8; i++) {
      const v = 1 - u;
      const x = 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u - t;
      const dx = 3 * v * v * x1 + 6 * v * u * (x2 - x1) + 3 * u * u * (1 - x2);
      if (Math.abs(x) < 1e-5 || dx === 0) break;
      u = Math.min(1, Math.max(0, u - x / dx));
    }
    const v = 1 - u;
    return 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u;
  };
}
const OUT = bezier(0.22, 1, 0.36, 1);        // --ease-out
const IN_OUT = bezier(0.76, 0, 0.24, 1);     // --ease-in-out
const SPRING = bezier(0.3, 1.45, 0.5, 1);    // --ease-spring: a brick landing, a coin popping (the owner asked for bounce)
const FALL = "power2.in";                    // a drop falling under its own weight, the one place something accelerates

export type Story = {
  /** Play the whole story once from the start, resting a moment after each beat. */
  auto: () => void;
  /** The visitor chose a beat: wind to its start (quickly, if it is not next) and play it. */
  go: (beat: number) => void;
  pause: () => void;
  resume: () => void;
  kill: () => void;
  /** True once anything has been played. */
  started: () => boolean;
};

const HOLD = 2.2;      // autoplay rests this long on a finished beat, so its caption can be read
const WIND = 0.35;     // winding to another beat

export function buildStory(gsap: Gsap, root: SVGSVGElement, counter: HTMLElement | null, onBeat: (beat: number) => void): Story {
  const q = gsap.utils.selector(root);
  const one = (sel: string) => q(sel)[0] as Element;
  const tl = gsap.timeline({ paused: true });
  const ends: number[] = [];

  // ---- Beat 1: three strokes of the handle, three drops out of the spout. ----
  const handle = one('[data-g="handle"]');
  q('[data-g="drop"]').forEach((drop, k) => {
    const t = k * 0.8;
    tl.to(handle, { rotation: -16, svgOrigin: PIVOT, duration: 0.3, ease: IN_OUT }, t)
      .to(handle, { rotation: 0, svgOrigin: PIVOT, duration: 0.45, ease: OUT }, t + 0.3)
      .to(drop, { opacity: 1, duration: 0.1, ease: "none" }, t + 0.28)
      .to(drop, { y: DROP_FALL, duration: 0.42, ease: FALL }, t + 0.36)
      .to(drop, { opacity: 0, duration: 0.08, ease: "none" }, t + 0.76);
  });
  ends.push(2.7);

  // ---- Beat 2: the fee runs down the pipe and the vault fills. ----
  const flow = one('[data-g="flow"]');
  const level = one('[data-g="level"]');
  const vault = one('[data-g="vault"]');
  let t = ends[0];
  tl.to(flow, { opacity: 1, duration: 0.1, ease: "none" }, t)
    .to(flow, { strokeDashoffset: 0, duration: 1.1, ease: IN_OUT }, t)
    .to(level, { y: LEVEL.full, duration: 0.9, ease: OUT }, t + 0.9)
    .to(vault, { scale: 1.035, transformOrigin: "50% 100%", duration: 0.16, ease: OUT }, t + 0.95)
    .to(vault, { scale: 1, transformOrigin: "50% 100%", duration: 0.34, ease: OUT }, t + 1.11);
  ends.push(t + 2);

  // ---- Beat 3: three streams leave the vault and stack as bricks. ----
  const streams = q('[data-g="stream"]');
  const brick = (id: string) => one(`[data-brick="${id}"]`);
  t = ends[1];
  streams.forEach((stream, k) => {
    tl.to(stream, { opacity: 1, duration: 0.1, ease: "none" }, t + k * 0.15)
      .to(stream.querySelectorAll("path"), { strokeDashoffset: 0, duration: 0.7, ease: OUT }, t + k * 0.15);
  });
  tl.to(level, { y: LEVEL.low, duration: 1.5, ease: IN_OUT }, t + 0.3);
  LANDING.forEach((id, i) => {
    const at = t + 0.8 + i * 0.16;
    tl.fromTo(brick(id), { y: -46 }, { y: 0, duration: 0.42, ease: SPRING, immediateRender: false }, at)
      .to(brick(id), { opacity: 1, duration: 0.1, ease: "none" }, at);
  });
  ends.push(t + 0.8 + (LANDING.length - 1) * 0.16 + 0.42 + 0.2);

  // ---- Beat 4: burn (bricks knock the top course off the supply wall, the counter ticks down) and pay out. ----
  const supply = { left: SUPPLY };
  const pops = q('[data-g="pop"]');
  t = ends[2];
  tl.to(streams, { opacity: 0.28, duration: 0.3, ease: "none" }, t)
    .to(level, { y: 0, duration: 1.2, ease: IN_OUT }, t);
  [...STACKS.burn.ys].reverse().forEach((y, i) => {
    const at = t + 0.15 + i * 0.42;
    const b = brick(`burn-${STACKS.burn.ys.length - 1 - i}`);
    const dx = WALL_TOP.xs[i] + WALL_TOP.w / 2 - (STACKS.burn.x + BRICK.w / 2);
    const dy = WALL_TOP.y + WALL_TOP.h / 2 - (y + BRICK.h / 2);
    const side = i - 1 || 0.4;
    tl.to(b, { x: dx, y: dy, scale: WALL_TOP.w / BRICK.w, transformOrigin: "50% 50%", duration: 0.5, ease: IN_OUT }, at)
      .to(b, { opacity: 0, duration: 0.14, ease: "none" }, at + 0.46)
      .to(pops[i], { x: side * 30, y: -38, rotation: side * 55, transformOrigin: "50% 50%", duration: 0.55, ease: OUT }, at + 0.48)
      .to(pops[i], { opacity: 0, duration: 0.25, ease: "none" }, at + 0.75)
      .to(supply, { left: SUPPLY - (EXAMPLE_BURN / 3) * (i + 1), duration: 0.4, ease: OUT }, at + 0.48);
  });
  const pay = t + 1.05;
  const hcoins = q('[data-g="hcoin"]');
  const holders = q('[data-g="holder"]');
  STACKS.holders.ys.forEach((y, i) => {
    const b = brick(`holders-${i}`);
    tl.to(b, { x: HOLDERS_AT.x - (STACKS.holders.x + BRICK.w / 2), y: HOLDERS_AT.y - (y + BRICK.h / 2), scale: 0.3, transformOrigin: "50% 50%", duration: 0.5, ease: IN_OUT }, pay + (1 - i) * 0.18)
      .to(b, { opacity: 0, duration: 0.14, ease: "none" }, pay + (1 - i) * 0.18 + 0.42);
  });
  hcoins.forEach((coin, k) => {
    const at = pay + 0.6 + k * 0.1;
    tl.to(coin, { opacity: 1, duration: 0.08, ease: "none" }, at)
      .fromTo(coin, { scale: 0.4 }, { scale: 1, transformOrigin: "50% 50%", duration: 0.32, ease: SPRING, immediateRender: false }, at)
      .to(holders[k], { y: -6, duration: 0.14, ease: OUT }, at)
      .to(holders[k], { y: 0, duration: 0.26, ease: OUT }, at + 0.14);
  });
  const mine = pay + 0.55;
  const creatorBrick = brick("creator-0");
  tl.to(creatorBrick, { x: CREATOR_AT.x - (STACKS.creator.x + BRICK.w / 2), y: CREATOR_AT.y - (STACKS.creator.ys[0] + BRICK.h / 2), scale: 0.3, transformOrigin: "50% 50%", duration: 0.5, ease: IN_OUT }, mine)
    .to(creatorBrick, { opacity: 0, duration: 0.14, ease: "none" }, mine + 0.42)
    .to(one('[data-g="ccoin"]'), { opacity: 1, duration: 0.08, ease: "none" }, mine + 0.5)
    .fromTo(one('[data-g="ccoin"]'), { scale: 0.4 }, { scale: 1, transformOrigin: "50% 50%", duration: 0.32, ease: SPRING, immediateRender: false }, mine + 0.5)
    .to(one('[data-g="hat"]'), { rotation: -14, transformOrigin: "50% 100%", duration: 0.16, ease: OUT }, mine + 0.5)
    .to(one('[data-g="hat"]'), { rotation: 0, transformOrigin: "50% 100%", duration: 0.3, ease: OUT }, mine + 0.66);
  ends.push(mine + 1.1);
  // The timeline is exactly as long as its last beat, so its last label is its end.
  tl.to({}, { duration: 0.001 }, ends[3] - 0.001);

  const start = (beat: number) => (beat === 0 ? 0 : ends[beat - 1]);
  const beatAt = (time: number) => {
    for (let n = 0; n < ends.length; n++) if (time <= ends[n] + 0.001) return n;
    return ends.length - 1;
  };

  let quiet = false;       // true while winding: the caption has already been set by the visitor's choice
  let shownBeat = -1;
  tl.eventCallback("onUpdate", () => {
    if (counter) {
      const text = formatSupply(Math.round(supply.left / 1000) * 1000);
      if (counter.textContent !== text) counter.textContent = text;
    }
    if (quiet) return;
    const now = beatAt(tl.time());
    if (now !== shownBeat) { shownBeat = now; onBeat(now); }
  });

  let head: gsap.core.Tween | gsap.core.Timeline | null = null;   // whatever is moving the playhead now
  let played = false;
  const stop = () => { head?.kill(); head = null; quiet = false; };

  return {
    auto() {
      stop();
      played = true;
      const run = gsap.timeline();
      ends.forEach((end, n) => run.add(tl.tweenFromTo(start(n), end), n === 0 ? 0 : `+=${HOLD}`));
      head = run;
    },
    go(beat) {
      stop();
      played = true;
      const from = start(beat);
      const end = ends[beat];
      const now = tl.time();
      const play = () => { quiet = false; shownBeat = beat; head = tl.tweenTo(end); };
      // Already inside this beat, or standing at its start: just play on.
      if (now >= from - 0.01 && now < end - 0.01) { play(); return; }
      quiet = true;
      shownBeat = beat;
      head = tl.tweenTo(from, { duration: WIND, ease: IN_OUT, onComplete: play });
    },
    pause() { head?.pause(); },
    resume() { head?.resume(); },
    kill() { stop(); tl.kill(); },
    started: () => played,
  };
}
