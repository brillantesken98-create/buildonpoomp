"use client";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { FeeSplitter } from "@/components/FeeSplitter";
import { Poomp, type Pose } from "@/components/Logo";
import { Doodle } from "@/components/decor/Doodle";
import { pointPoompAtElement } from "@/components/poomp-look";
import { titleId } from "@/components/shell/panels";
import { Button } from "@/components/ui/Button";
import { Dialog, type DialogHandle } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { HelpDot } from "@/components/ui/HelpDot";
import { SplitBar } from "@/components/ui/SplitBar";
import { Step, StepShell } from "@/components/ui/StepShell";
import { Switch } from "@/components/ui/Switch";
import { AlertIcon, ArrowLeftIcon, ArrowRightIcon, CheckIcon, PlusIcon } from "@/components/ui/icons";
import { WalletControl } from "@/components/wallet/WalletControl";
import {
  IMAGE_ACCEPT, IMAGE_TYPE_NAMES, LIMITS, NOT_ENABLED_MESSAGE,
  bytes, errorCount, firstError, initialValues, length, megabytes, parseAmount, quoteLaunch, solAmount, submitLaunch, toInput, validateValues, validatedFacts,
  type FieldKey, type FormValues, type LaunchResult, type LaunchSession,
} from "@/lib/launch";
import { fromLaunchQuery, type Query } from "@/lib/launch-link";
import { GRAD, PRESETS } from "@/lib/copy/form";
import { LINKS } from "@/lib/copy/links";
import { EXTRAS_KEYS, EXTRA_LIMITS, PAIR_UNIT, SAY, devHolderBps, extrasOn, isOn, moreIsOn, moreOn, reserveShown, type LaunchFacts } from "@/lib/launch-extras";
import { PRESET_IDS, PRESET_LABEL, presetOf, presetValues } from "@/lib/presets";
import { isBusy, statusAfterEdit, submitAction, type Status } from "@/lib/launch-status";
import { estimateLamports, estimateLine, readingLine } from "@/lib/block0";
import { CONFIG } from "@/lib/config";
import { HALF_LAUNCH_GRACE_MS, forgetHalfLaunch, readHalfLaunches } from "@/lib/launch-memory";
import { unitsExact } from "@/lib/sol";
import { short } from "@/lib/platform-shared";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { CoinPreview, CoinStrip, LockArt, PresetsIcon, Wall } from "./art";
import { ClaimLinks, type ClaimLinkShown } from "./ClaimLinks";
import { EXTRAS_TEXT, FIRST_BLOCK, HELP, PAYOUT_WITH_TEAM, PRETEND_WALLET, STEP, STEP_IDS, type StepId } from "./copy";
import { Extras, extraRowId, isExtrasKey, optionOf, type ExtrasHandle, type FactsState } from "./Extras";
import { useFirstBlockFee } from "./useFirstBlockFee";
import { ReviewDialog } from "./ReviewDialog";
import s from "./launch.module.css";

/** The id of the control that takes focus for each field's error. The extras have none here: focus goes to the option's row, and its pop-up opens on the field. */
export const FIELD_ID: Record<Exclude<FieldKey, (typeof EXTRAS_KEYS)[number]>, string> = {
  name: "launch-name",
  symbol: "launch-symbol",
  description: "launch-description",
  image: "launch-image",
  split: "launch-split",
  payoutWallet: "launch-wallet",
  devSol: "launch-dev-sol",
  cliffDays: "launch-dev-cliff",
  vestDays: "launch-dev-vest",
};
/** The id of the wallet control inside the review, so focus can go there when a launch needs a wallet. */
export const WALLET_ID = "launch-connect";
/** The button that opens the picture and description. Their errors are tied to it, and focus goes to it for them. */
const PICTURE_ID = "launch-picture";

// Which step asks for which fields. The picture and the description sit behind the name step's "add a picture".
const STEP_FIELDS: Record<StepId, FieldKey[]> = {
  name: ["name", "image", "description"],
  ticker: ["symbol"],
  split: ["split"],
  payout: ["payoutWallet"],
  lock: [],
  devbuy: ["devSol", "cliffDays", "vestDays"],
  extras: [...EXTRAS_KEYS],
  review: [],
};
const stepOf = (key: FieldKey): StepId => STEP_IDS.find((id) => STEP_FIELDS[id].includes(key)) ?? "name";
/** The query string as lib/launch-link.ts reads it: every value of every key, so a repeated key still counts toward the length cap. */
const queryOf = (query: { keys(): Iterable<string>; getAll(key: string): string[] }): Query => Object.fromEntries([...new Set(query.keys())].map((key) => [key, query.getAll(key)]));
const POSE_MS = 1400;

// A press that began on a step's button. Leaving a field can change the height of what is above the buttons (a hint
// closes, a message appears) between pointer down and pointer up; the browser then sends no click, because the button
// is no longer under the pointer. One form per page, so one record: if the pointer comes up where it went down and no
// click arrived, the press still counts.
const press: { name: string | null; from: Element | null; x: number; y: number } = { name: null, from: null, x: 0, y: 0 };
const SLIP = 10;
/** Pointer down on a step button (it names its action in data-press). */
const arm = (e: PointerEvent<HTMLButtonElement>) => {
  press.name = e.currentTarget.dataset.press ?? null;
  press.from = e.currentTarget;
  press.x = e.clientX;
  press.y = e.clientY;
};

type Props = {
  /** The request's time in ISO form, so the server and the browser print the same unlock dates. */
  today: string;
  enabled: boolean;
  /** The boundary to the chain. Swappable so the pricing, submitting, success and failure states can be exercised. */
  quote?: typeof quoteLaunch;
  submit?: typeof submitLaunch;
};

// Screen question: what exactly will this launch sign, and does every part of it pass?
export function LaunchFlow({ today, enabled, quote = quoteLaunch, submit = submitLaunch }: Props) {
  const query = useSearchParams();
  const wallet = useWallet();
  const connectedWallet = enabled ? wallet.address : null;
  // The query string prefills the form once: a launch link (lib/launch-link.ts). It is read and checked there, it
  // never sets a wallet, and it never opens the review. `link` says which fields it set, or why it was not read.
  const [link] = useState(() => fromLaunchQuery(queryOf(query)));
  const [typed, setValues] = useState<FormValues>(() => initialValues(queryOf(query)));
  const fromLink = link.touched.length > 0 || link.values.locked === true;
  // The payout wallet is the connected wallet until the field is edited; after that it is whatever was typed.
  const [payoutEdited, setPayoutEdited] = useState(false);
  const values: FormValues = !payoutEdited && connectedWallet ? { ...typed, payoutWallet: connectedWallet } : typed;
  const [held, setStatus] = useState<Status>({ kind: "idle" });
  const [preview, setPreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // The priced launch: its mint key lives here, in memory, until the launch is signed or the form changes.
  const session = useRef<LaunchSession | null>(null);
  // The claim links of held team shares, once the network has confirmed the launch: shown once (ClaimLinks), then
  // dropped. `shown` is how many there were, so the receipt can say they are gone. Memory only, never stored.
  const [claims, setClaims] = useState<{ links: ClaimLinkShown[]; shown: number }>({ links: [], shown: 0 });
  /** Takes the claim links out of the priced session as it is let go. */
  const takeClaims = () => {
    const keys = session.current?.held?.keys ?? [];
    if (keys.length) setClaims({ links: keys.map((k) => ({ slot: k.slot, link: k.link })), shown: keys.length });
  };
  // A price belongs to the wallet it was simulated for. If the wallet changes or leaves, the price is gone.
  const status: Status = held.kind === "quoted" && held.wallet !== connectedWallet ? { kind: "idle" } : held;
  const busy = isBusy(status);
  /** A launch that is half done (and can still be finished from this page) or whose fate is not known: the form cannot be edited until it is settled. */
  const formHeld = status.kind === "unknown" || (status.kind === "partial" && !status.done && !status.restored);
  // What the chain says about pump.fun's starting figures and whether USDC is on (see the effect under `step`).
  const [facts, setFacts] = useState<{ value: LaunchFacts | null; state: FactsState }>({ value: null, state: "off" });
  const rules = { forLaunch: enabled, facts: facts.value };
  // False in the server's HTML, true once this component runs in the browser. Until then the launch button is off,
  // so a press of Enter before the script loads cannot send the form to the address bar as a plain GET.
  const ready = useSyncExternalStore(() => () => {}, () => true, () => false);

  // Every rule, checked against what is typed right now. A field shows its own message once it has been left
  // (components/ui/Field) or once its step was tried; `tried` holds the fields whose message must show now.
  const errors = validateValues(values, rules);
  const [tried, setTried] = useState<ReadonlySet<FieldKey>>(new Set());
  const show = (key: FieldKey) => tried.has(key);

  // One step is open. `reach` is the furthest step opened so far: after editing an earlier one, "done" goes back there.
  const [step, setStep] = useState<StepId>("name");
  // A link marks the furthest step it filled in as reached, so the chips of every step it set are on screen from the
  // start. The open step is still the first one.
  const [reach, setReach] = useState(() => Math.max(0, link.values.locked ? STEP_IDS.indexOf("lock") : 0, ...link.touched.map((key) => STEP_IDS.indexOf(stepOf(key)))));
  const at = STEP_IDS.indexOf(step);
  // After a link, "next" walks every step in order up to the furthest one it set: nothing it filled in is skipped.
  const [walking, setWalking] = useState(fromLink);
  const editing = at < reach && !walking;
  const open = (id: StepId) => {
    setStep(id);
    setReach((r) => Math.max(r, STEP_IDS.indexOf(id)));
  };

  // Focus asked for by the form (the first field with an error). It runs after StepShell has opened the step.
  const [focusAsk, setFocusAsk] = useState<{ key: FieldKey; n: number } | null>(null);
  const extras = useRef<ExtrasHandle>(null);
  const valuesNow = useRef(values);
  useEffect(() => { valuesNow.current = values; });
  useEffect(() => {
    if (!focusAsk) return;
    const { key } = focusAsk;
    if (isExtrasKey(key)) {
      // An extra's field lives in a pop-up: focus its row (so closing the pop-up returns there), then open it on the field.
      document.getElementById(extraRowId(optionOf(key, valuesNow.current)))?.focus();
      extras.current?.openField(key);
      return;
    }
    document.getElementById(key === "image" || key === "description" ? PICTURE_ID : FIELD_ID[key])?.focus();
  }, [focusAsk]);
  // A launch link opens the page on this panel (the coin pop-up's "launch with these rules" loads the page anew). A
  // first paint is no panel switch, so the shell leaves focus on the page: hand it to the panel's title, which is read
  // just before the line that says a link filled the form. Never away from something the visitor already focused.
  // The browser applies the address's #launch itself when it draws its first frame, or when a page still arriving
  // finishes parsing, and as section#launch cannot take focus it puts focus back on the page. Slow fonts hold that
  // frame back until after this effect: so ask again two frames on (Chrome applies the hash before the first frame's
  // callbacks; the second frame is for a browser that applies it after them) and once at load.
  useEffect(() => {
    if (!fromLink && !link.problem) return;
    const focusTitle = () => {
      if (document.documentElement.dataset.panel !== "launch" || document.activeElement !== document.body) return;
      document.getElementById(titleId("launch"))?.focus({ preventScroll: true });
    };
    focusTitle();
    let frame = window.requestAnimationFrame(() => { frame = window.requestAnimationFrame(focusTitle); });
    if (document.readyState !== "complete") window.addEventListener("load", focusTitle);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("load", focusTitle);
    };
  }, [fromLink, link.problem]);

  // pump.fun's starting figures (where a new coin's price starts, the reading at graduation) and whether USDC is
  // switched on: read when the extras step or the review opens, never before, and only when a chain is configured.
  // Until they are read the form checks everything else; the chain checks the rest when the launch is priced.
  const wantFacts = enabled && (step === "extras" || step === "review");
  useEffect(() => {
    if (!wantFacts) return;
    let live = true;
    (async () => {
      setFacts((was) => (was.state === "ok" ? was : { value: was.value, state: "reading" }));
      try {
        const { readLaunchFacts } = await import("@/lib/chain/launch");
        const value = await readLaunchFacts();
        if (live) setFacts({ value, state: "ok" });
      } catch {
        if (live) setFacts((was) => ({ value: was.value, state: was.value ? "ok" : "failed" }));
      }
    })();
    return () => { live = false; };
  }, [wantFacts, step]);
  const focusField = (key: FieldKey) => {
    open(stepOf(key));
    setFocusAsk((was) => ({ key, n: (was?.n ?? 0) + 1 }));
  };

  // Poomp watches the field being typed in, cheers a finished step and winces at a miss. Then he looks again.
  const poomp = useRef<SVGSVGElement>(null);
  const [pose, setPose] = useState<Pose>("looking");
  const poseTimer = useRef(0);
  const react = (next: Pose) => {
    window.clearTimeout(poseTimer.current);
    setPose(next);
    poseTimer.current = window.setTimeout(() => setPose("looking"), POSE_MS);
  };
  useEffect(() => () => window.clearTimeout(poseTimer.current), []);

  // The preview is a blob URL made when a file is picked and released when it is replaced or the form goes away.
  const previewUrl = useRef<string | null>(null);
  useEffect(() => () => { if (previewUrl.current) URL.revokeObjectURL(previewUrl.current); }, []);

  /** Change values. A result that described the old values is cleared; a record of something on the chain stays. (lib/launch-status.ts) */
  const change = (patch: Partial<FormValues>) => {
    // While a launch is half done or its fate is not known, what will be sent is what was priced: the form is held as it was.
    if (busy || formHeld) return;
    setValues({ ...values, ...patch });
    const after = statusAfterEdit(status);
    if (after !== status) setStatus(after);
  };
  const pickImage = (file: File | null) => {
    if (busy || formHeld) return;
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = file && LIMITS.imageTypes.includes(file.type) ? URL.createObjectURL(file) : null;
    setPreview(previewUrl.current);
    change({ image: file });
  };
  const removeImage = () => {
    if (fileRef.current) fileRef.current.value = "";
    pickImage(null);
    fileRef.current?.focus();
  };

  /** Leave the open step forward: only when everything it asks for passes. Otherwise its messages show and focus goes to the first. */
  const next = () => {
    const failing = STEP_FIELDS[step].filter((key) => errors[key]);
    if (failing.length) {
      setTried((was) => new Set([...was, ...STEP_FIELDS[step]]));
      setFocusAsk((was) => ({ key: failing[0], n: (was?.n ?? 0) + 1 }));
      react("oops");
      return;
    }
    const to = editing ? STEP_IDS[reach] : STEP_IDS[Math.min(at + 1, STEP_IDS.length - 1)];
    if (walking && STEP_IDS.indexOf(to) >= reach) setWalking(false);
    open(to);
    react("happy");
  };
  const back = () => setStep(STEP_IDS[Math.max(at - 1, 0)]);

  // The review dialog. It only opens once every rule passes, and it holds the form's one submit button.
  const review = useRef<DialogHandle>(null);
  const picture = useRef<DialogHandle>(null);
  const presets = useRef<DialogHandle>(null);
  const reviewOpen = useRef(false);
  /** Counts the times the review dialog was opened: each one asks for pump.fun's first-block fee rate again. */
  const [reviewOpens, setReviewOpens] = useState(0);
  /** Sends the visitor to the first thing that fails. Returns true when nothing does. */
  const passes = () => {
    const first = firstError(errors);
    if (!first) return true;
    setTried(new Set(Object.keys(errors) as FieldKey[]));
    setStatus({ kind: "invalid", count: errorCount(errors) });
    review.current?.close();
    focusField(first);
    react("oops");
    return false;
  };
  const openReview = (from: Element) => {
    // A record of something on the chain (a half-done launch, one whose fate is not known, a finished one) is always
    // reachable, whatever the form holds: its box is the only place its buttons are.
    const record = status.kind === "partial" || status.kind === "unknown" || status.kind === "success";
    if (!record && !passes()) return;
    if (status.kind === "invalid") setStatus({ kind: "idle" });
    reviewOpen.current = true;
    setReviewOpens((n) => n + 1);
    review.current?.open(from);
  };

  // A launch from this wallet that stopped between its two transactions and was then lost to a reload or a closed
  // tab. This browser kept its address (lib/launch-memory.ts); the chain, not our database, says whether its vault is
  // still waiting. If it is, the review opens on the box that closes the vault. Nothing is loaded when no note exists.
  const heldNow = useRef(held);
  useEffect(() => { heldNow.current = held; });
  useEffect(() => {
    if (!enabled || !connectedWallet) return;
    const wallet = connectedWallet;
    const notes = readHalfLaunches().filter((n) => n.launcher === wallet).reverse();
    if (notes.length === 0) return;
    let live = true;
    (async () => {
      const { vaultRecovery } = await import("@/lib/chain/launch");
      for (const note of notes) {
        // A chain that cannot be read says nothing: the note stays for the next visit.
        const found = await vaultRecovery(note.mint, wallet).catch(() => "unread" as const);
        if (!live) return;
        if (found === "unread") continue;
        if (found?.kind !== "unbound") {
          // No vault of this wallet is waiting there. Kept a while in case its transaction is still on its way.
          if (Date.now() - note.at > HALF_LAUNCH_GRACE_MS) forgetHalfLaunch(note.mint);
          continue;
        }
        const now = heldNow.current.kind;
        if (now !== "idle" && now !== "invalid") return;
        const holds = found.amount > 0 ? `, and it holds a dev buy deposit of ${unitsExact(found.amount, found.decimals)} ${found.unit}` : "";
        setStatus({
          kind: "partial", mint: note.mint, signature: note.vaultSignature, working: null, done: null, restored: true,
          reason: `This browser kept a note of a launch from this wallet that stopped between its two transactions. The chain shows its vault is still there, bound to nothing${holds}. No coin was created.`,
        });
        reviewOpen.current = true;
        review.current?.open(null);
        return;
      }
    })();
    return () => { live = false; };
  }, [enabled, connectedWallet]);

  /** Puts the answer to a launch, or to a later check on it, on screen. Never drops the session while its fate is unknown. */
  const showResult = (result: LaunchResult, mint: string) => {
    if (result.ok) {
      takeClaims();
      session.current = null;
      setStatus({ kind: "success", mint: result.mint, signature: result.signature, vaultSignature: result.vaultSignature ?? null });
      react("happy");
    } else if (result.partial) {
      // The vault exists and the coin does not. The session stays: finishing the launch needs the mint key in it.
      setStatus({ kind: "partial", mint: result.partial.mint, signature: result.partial.signature, reason: result.reason, working: null, done: null });
    } else if (result.sent) {
      // Sent, fate unknown. The session stays so the button can ask the network again instead of pricing a second coin.
      setStatus({ kind: "unknown", mint, pending: result.sent, reason: result.reason, checking: false });
    } else {
      setStatus({ kind: "failure", reason: result.reason, detail: result.detail, certain: true });
    }
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The launch button is inside the review. A submit from anywhere else (Enter in a field) is "next".
    if (!reviewOpen.current) return next();
    if (busy) return;
    const action = submitAction(status);
    // A half-done launch is settled with its own two buttons first: its vault is holding what the launch put in.
    if (action === "settle-first") return;
    if (action === "check" && status.kind === "unknown") {
      const waiting = status;
      const priced = session.current;
      if (!priced) return;
      setStatus({ ...waiting, checking: true });
      try {
        const { checkLaunch } = await import("@/lib/chain/launch");
        showResult(await checkLaunch(priced, waiting.pending), waiting.mint);
      } catch {
        setStatus({ ...waiting, checking: false, reason: "Asking the network stopped with an error this page did not expect. Nothing new is known." });
      }
      return;
    }
    if (!passes()) return;
    const input = toInput(values);
    if (!enabled) {
      setStatus({ kind: "preview", facts: validatedFacts(input) });
      return;
    }
    const signer = getSigner();
    if (!signer || !connectedWallet) {
      setStatus({ kind: "needWallet" });
      document.getElementById(WALLET_ID)?.focus();
      return;
    }
    // First press: price it, and show exactly what will be signed. Nothing opens the wallet yet.
    if (action !== "sign" || !session.current) {
      setStatus({ kind: "pricing" });
      try {
        const priced = await quote(input, connectedWallet);
        if (!priced.ok) return setStatus({ kind: "failure", reason: priced.reason, detail: priced.detail, certain: true });
        session.current = priced.session;
        setStatus({ kind: "quoted", quote: priced.session.quote, wallet: connectedWallet });
      } catch {
        setStatus({ kind: "failure", reason: "Pricing the launch stopped before it finished. Nothing was signed or sent.", certain: true });
      }
      return;
    }
    // Second press, with the price on screen: sign and send.
    const priced = session.current;
    setStatus({ kind: "submitting", stage: "message" });
    try {
      showResult(await submit(input, { signer, session: priced, onStage: (stage) => setStatus({ kind: "submitting", stage }) }), priced.quote.mint);
    } catch {
      setStatus({ kind: "failure", reason: "The launch stopped with an error this page did not expect.", certain: false });
    }
  };

  /**
   * After a two-transaction launch whose second transaction did not land: send the coin's transaction again
   * ("retry"), or close the vault and take back everything the launch put in it ("refund").
   */
  const settleHalf = async (what: "retry" | "refund") => {
    if (status.kind !== "partial" || status.working || status.done) return;
    const signer = getSigner();
    if (!signer) return setStatus({ ...status, reason: "Connect the wallet that started this launch first." });
    const priced = session.current;
    setStatus({ ...status, working: what });
    try {
      const { finishLaunch, closeUnboundVault } = await import("@/lib/chain/launch");
      const result = what === "refund" ? await closeUnboundVault(status.mint, signer)
        : priced ? await finishLaunch(priced, signer)
          : { ok: false as const, reason: "This page no longer holds that launch, so it cannot finish it. Close the vault to take everything back.", sent: undefined };
      if (result.ok) {
        // Finished: its held shares can now be claimed, so their links are shown. Closed: the links mean nothing any more.
        if (what === "retry") takeClaims();
        session.current = null;
        return setStatus({ ...status, working: null, done: { what, signature: result.signature } });
      }
      // The coin's transaction was sent and its fate is not known: ask the network before offering either button again.
      if (what === "retry" && result.sent) return setStatus({ kind: "unknown", mint: status.mint, pending: result.sent, reason: result.reason, checking: false });
      setStatus({ ...status, working: null, reason: result.reason });
    } catch {
      setStatus({ ...status, working: null, reason: "That stopped with an error this page did not expect. Nothing new was confirmed." });
    }
  };

  // Enter in a one-line field means "next", never "launch".
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    const t = event.target;
    if (event.key !== "Enter" || reviewOpen.current || !(t instanceof HTMLInputElement)) return;
    if (t.type === "checkbox" || t.type === "file" || t.type === "range") return;
    event.preventDefault();
    next();
  };

  // A step button's action, by the name in its data-press. A click runs it; so does a pointer that comes up where it
  // went down when no click arrived (see `press` above).
  const act = (what: string | null | undefined, from: Element | null) => {
    if (what === "next") next();
    else if (what === "back") back();
    else if (what === "review" && from) openReview(from);
  };
  const onPress = (e: MouseEvent<HTMLButtonElement>) => {
    press.name = null;
    act(e.currentTarget.dataset.press, e.currentTarget);
  };
  useEffect(() => {
    const up = (e: globalThis.PointerEvent) => {
      const { x, y } = press;
      window.setTimeout(() => {
        const { name: what, from } = press;
        press.name = null;
        if (what && Math.hypot(e.clientX - x, e.clientY - y) <= SLIP) act(what, from);
      }, 0);
    };
    const cancel = () => { press.name = null; };
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    return () => {
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
    };
  });

  const name = values.name.trim();
  const symbol = values.symbol.trim();
  const { split } = values;
  const splitText = [split.buybackBurnBps, split.holderRewardsBps, split.creatorPayoutBps].map((bps) => bps / 100).join(" / ");
  const devSol = parseAmount(values.devSol);
  const unit = PAIR_UNIT[values.pair];
  const extrasCount = extrasOn(values).length + moreOn(values).length;
  const preset = presetOf(split);
  const fromGrad = moreIsOn("clock", values);
  // What two of the extras change about the earlier steps: a team takes the creator share from the payout wallet, and
  // dev-lock milestones take their share of the dev buy out of what unlocks by date.
  const teamOn = isOn("team", values);
  const inTeam = teamOn && values.team.some((t) => t.to !== "link" && t.wallet.trim() === values.payoutWallet.trim());
  const holderBps = devHolderBps(toInput(values).extras);
  const allToHolders = holderBps >= EXTRA_LIMITS.bps;
  const reserveBps = reserveShown(toInput(values).extras, split);
  const payoutRole = teamOn
    ? `${inTeam ? SAY.payoutInTeam : SAY.payoutNoFees}${allToHolders ? "" : values.devBuyOn ? ` ${holderBps > 0 ? "The creator's part of the dev buy" : "The dev buy"} unlocks to this address.` : " A locked dev buy would unlock to this address."}`
    : null;
  const splitOutcome = { ...(isOn("loyalty", values) ? { holders: "goes to eligible holders, weighted by time held" } : {}), ...(teamOn ? { creator: "goes to the team" } : {}) };
  // pump.fun's first-block fee rate: asked for while the dev buy step or the review is open, never before, and asked
  // again when the step changes, when the review dialog opens, and every few seconds in between.
  // The estimate is in lamports, so it is only worked out for a SOL dev buy; a USDC one keeps the facts and drops the figure.
  const devLamports = values.devBuyOn && !errors.devSol && values.pair === "sol" ? estimateLamports(devSol) : null;
  const firstBlock = useFirstBlockFee(step === "devbuy" || step === "review", devLamports, `${step} ${reviewOpens}`);
  const firstBlockNow = readingLine(firstBlock);
  const firstBlockCost = estimateLine(firstBlock, devLamports, solAmount(devSol));
  // The fee has its own short "?" on its own quiet line; the long version is the tenth question.
  const firstBlockLine = (
    <p className={s.firstBlock}>
      {values.devBuyOn ? FIRST_BLOCK.line : FIRST_BLOCK.lineOff}{"\u00a0"}
      <HelpDot label="pump.fun's first-block fee">
        <strong>{FIRST_BLOCK.title}</strong><br />
        {FIRST_BLOCK.who} {FIRST_BLOCK.here}<br /><br />
        {FIRST_BLOCK.rate}{CONFIG.chain && CONFIG.cluster ? ` ${FIRST_BLOCK.live(CONFIG.cluster)}` : null}{firstBlockNow ? <span data-first-block={firstBlock.state}> {firstBlockNow}</span> : null}
        {firstBlockCost ? <><br /><br /><span data-first-block-estimate="">{firstBlockCost}</span></> : null}
      </HelpDot>
    </p>
  );
  const valid = (id: StepId) => !STEP_FIELDS[id].some((key) => errors[key]);
  const pictureError = (show("image") || values.image ? errors.image : undefined) ?? (show("description") ? errors.description : undefined);
  const pretend = values.payoutWallet.trim() === PRETEND_WALLET;
  const hasExtras = Boolean(values.image || values.description.trim());

  const actions = (last?: boolean, between?: ReactNode) => (
    <>
      {at > 0 ? <Button tone="ghost" icon={<ArrowLeftIcon />} data-press="back" onPointerDown={arm} onClick={onPress}>back</Button> : <span />}
      {between}
      {last ? null : editing
        ? <Button icon={<CheckIcon />} data-press="next" onPointerDown={arm} onClick={onPress}>done</Button>
        : <Button iconEnd={<ArrowRightIcon />} data-press="next" onPointerDown={arm} onClick={onPress}>next</Button>}
    </>
  );

  // What the last press of the launch button came to, in one line, for when the review is closed.
  const outcome: { tone: string; text: string } | null =
    status.kind === "preview" ? { tone: "warning", text: `Checked: every rule passes. ${NOT_ENABLED_MESSAGE}` }
      : status.kind === "success" ? { tone: "positive", text: "Launched. The receipt is in the review." }
        : status.kind === "partial" ? { tone: "warning", text: status.done ? (status.done.what === "retry" ? "Launched. The receipt is in the review." : "Undone: the vault is closed and no coin was made. The receipt is in the review.") : status.restored ? "An earlier launch is half done: its vault exists, its coin does not. Close the vault in the review." : "Half done: the vault exists, the coin does not. Finish it or undo it in the review." }
          : status.kind === "unknown" ? { tone: "warning", text: "We do not know yet if the launch went through. Check again in the review." }
            : status.kind === "failure" ? { tone: "negative", text: status.certain ? "The launch did not go through. The reason is in the review." : "We do not know if the launch went through. Read the review before trying again." }
              : busy || status.kind === "quoted" ? { tone: "neutral", text: "This launch is open in the review." }
                : null;

  return (
    <>
      <div className={s.scene} aria-hidden="true">
        <p className={`hand ${s.note}`} key={step}>{fromLink && walking && step === "name" ? LINKS.note : STEP[step].note}</p>
        <Doodle kind="arrow" className={s.arrow} key={`${step}-arrow`} />
        <CoinPreview className={s.preview} picture={preview} name={name} symbol={symbol} split={reach >= 2 ? split : null} locked={values.locked} />
        <div className={s.poompBox} data-pose={pose}>
          <Poomp ref={poomp} pose={pose} className={s.poomp} />
          <Wall className={s.wall} />
        </div>
      </div>

      <form
        className={s.flow} noValidate onSubmit={onSubmit} onKeyDown={onKeyDown} aria-label="Launch a coin" data-reveal="settle"
        onFocusCapture={(e) => { if (poomp.current && e.target instanceof HTMLElement && e.target.matches("input, textarea")) pointPoompAtElement(poomp.current, e.target); }}
      >
        <StepShell current={step} reach={STEP_IDS[reach]} onEdit={(id) => setStep(id as StepId)} label="Launch a coin, one question at a time" className={s.steps}>
          <Step id="name" label={STEP.name.label} title={STEP.name.title} summary={valid("name") ? name : undefined} actions={actions()}>
            <div className={s.stepBody}>
              {/* A form that a link filled in says so before the first question. A link that was not read says that instead. */}
              {link.problem ? <p className={s.outcome} data-tone="warning" data-link-notice={link.problem}>{link.problem === "long" ? LINKS.tooLong : LINKS.unreadable}</p>
                : fromLink ? <p className={s.outcome} data-tone="warning" data-link-notice="filled">{LINKS.notice}</p> : null}
              <Field
                id={FIELD_ID.name} name={FIELD_ID.name} className={s.field} label="Name" value={values.name}
                onChange={(e) => change({ name: e.target.value })} error={errors.name ?? null} showError={show("name")}
                hint={`Up to ${LIMITS.name} bytes: ${LIMITS.name} plain letters. pump.fun sets that limit.`} trailing={`${bytes(name)}/${LIMITS.name}`}
                autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="next"
              />
              <div className={s.pictureRow}>
                <Button
                  id={PICTURE_ID} tone="soft" size="s" className={s.pictureButton}
                  icon={preview
                    // A local blob preview: there is no URL for the image optimiser to fetch.
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img className={s.thumb} src={preview} width={28} height={28} alt="" />
                    : hasExtras ? <CheckIcon /> : <PlusIcon />}
                  aria-describedby={pictureError ? `${PICTURE_ID}-error` : undefined}
                  onClick={(e) => picture.current?.open(e)}
                >
                  {values.image ? "change the picture" : values.description.trim() ? "description added" : "add a picture"}
                </Button>
                {enabled ? null : <span className={s.optional}>optional</span>}
              </div>
              {pictureError ? <p className={s.error} id={`${PICTURE_ID}-error`}><AlertIcon /><span>{pictureError}</span></p> : null}
            </div>
          </Step>

          <Step id="ticker" label={STEP.ticker.label} title={STEP.ticker.title} summary={valid("ticker") ? symbol : undefined} actions={actions()}>
            <div className={s.stepBody}>
              <Field
                id={FIELD_ID.symbol} name={FIELD_ID.symbol} className={s.field} label="Ticker" value={values.symbol}
                onChange={(e) => change({ symbol: e.target.value })} error={errors.symbol ?? null} showError={show("symbol")}
                hint={`Up to ${LIMITS.symbol} bytes: ${LIMITS.symbol} plain letters. No $ needed.`} trailing={`${bytes(symbol)}/${LIMITS.symbol}`}
                help={<HelpDot label="supply and decimals">{HELP.supply}</HelpDot>}
                autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="next"
              />
            </div>
          </Step>

          <Step id="split" label={STEP.split.label} title={<>{STEP.split.title} <HelpDot label="the split">{HELP.split(unit)}<br /><br />{HELP.splitParts}<br /><br />{HELP.splitWho(toInput(values).extras.minEligibleCoins !== null)}</HelpDot></>} summary={valid("split") ? splitText : undefined}
            // Three named rule sets, read as launch links (lib/presets.ts), or the splitter by hand. The chooser opens from
            // between "back" and "next", so the step is no taller than it was. A preset sets the split only.
            actions={actions(false, <Button tone="ghost" size="s" className={s.presetOpen} id="launch-preset" aria-haspopup="dialog" aria-label={PRESETS.group} icon={<PresetsIcon />} onClick={(e) => presets.current?.open(e)}><span className={s.wideOnly}>{PRESETS.label}</span></Button>)}
          >
            <div className={s.stepBody} id={FIELD_ID.split} tabIndex={-1} aria-describedby={errors.split && show("split") ? `${FIELD_ID.split}-error` : undefined}>
              <FeeSplitter value={split} onChange={(next) => change({ split: next })} showOutcome unit={unit} outcome={splitOutcome} />
              {errors.split && show("split") ? <p className={s.error} id={`${FIELD_ID.split}-error`}><AlertIcon /><span>{errors.split}</span></p> : null}
            </div>
          </Step>

          <Step id="payout" label={STEP.payout.label} title={teamOn ? PAYOUT_WITH_TEAM.title : STEP.payout.title} summary={valid("payout") ? (!enabled && pretend ? "pretend" : short(values.payoutWallet.trim())) : undefined} actions={actions()}>
            <div className={s.stepBody}>
              <Field
                id={FIELD_ID.payoutWallet} name={FIELD_ID.payoutWallet} className={s.field} label={teamOn ? PAYOUT_WITH_TEAM.label : "Creator payout wallet"} value={values.payoutWallet}
                onChange={(e) => { if (!busy) setPayoutEdited(true); change({ payoutWallet: e.target.value }); }}
                error={errors.payoutWallet ?? null} showError={show("payoutWallet")}
                hint={
                  !enabled
                    ? `A Solana address, 32 to 44 characters. ${payoutRole ?? "Wallet connect is not wired into this preview yet. Later this starts as your connected wallet."}`
                    : !connectedWallet
                      ? `A Solana address, 32 to 44 characters. ${payoutRole ?? "Connect a wallet and this fills in with it."}`
                      : payoutRole
                        ? `${values.payoutWallet === connectedWallet ? "Filled in from your connected wallet." : `Not your connected wallet (${short(connectedWallet)}).`} ${payoutRole}`
                        : values.payoutWallet === connectedWallet
                          ? `Filled in from your connected wallet. Change it if the creator share should go somewhere else.${allToHolders ? "" : ` ${holderBps > 0 ? "The creator's part of a locked dev buy" : "A locked dev buy"} unlocks to this address too.`}`
                          : `Not your connected wallet (${short(connectedWallet)}). The creator share goes to the address typed here${allToHolders ? "" : values.devBuyOn ? `, and so ${holderBps > 0 ? "does the creator's part of the dev buy when its lock opens, even though your wallet pays for it" : "do the dev buy tokens when their lock opens, even though your wallet pays for them"}` : ", and so would a locked dev buy"}.`
                }
                autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="next"
              />
              {enabled && !connectedWallet ? <WalletControl variant="panel" /> : null}
              {enabled || values.payoutWallet.trim() ? null : (
                <div className={s.pretendRow}>
                  {/* The press keeps focus where it is: leaving the field would fold its hint away and slide this button out from under the finger.
                      From the keyboard the button itself has focus, and it goes once the field is filled: focus moves to the field. */}
                  <Button tone="soft" size="s" icon={<PlusIcon />} onMouseDown={(e) => e.preventDefault()} onClick={(e) => { if (document.activeElement === e.currentTarget) document.getElementById(FIELD_ID.payoutWallet)?.focus(); setPayoutEdited(true); change({ payoutWallet: PRETEND_WALLET }); react("happy"); }}>use a pretend wallet</Button>
                  <span className={s.optional}>no wallet to hand? this preview signs nothing.</span>
                </div>
              )}
              {!enabled && pretend ? <p className={s.pretendNote}>A pretend address for this preview. Nobody owns it, and a real launch would never take it.</p> : null}
            </div>
          </Step>

          <Step id="lock" label={STEP.lock.label} title={STEP.lock.title} summary={values.locked ? "locked" : "not locked"} actions={actions()}>
            <div className={`${s.stepBody} ${s.lockRow}`}>
              <LockArt locked={values.locked} className={s.lockArt} />
              <div className={s.switchLine}>
                <Switch
                  id="launch-locked" name="launch-locked" label="Lock these rules forever" checked={values.locked}
                  onChange={(e) => change({ locked: e.target.checked })}
                  hint={values.locked ? "Locked: nobody can change the split. Not you, not us." : "Not locked: you can change the split later, and buybacks are smaller."}
                />
                <HelpDot label="the lock">{HELP.lockOn}<br /><br />{HELP.lockOff}</HelpDot>
              </div>
            </div>
          </Step>

          <Step id="devbuy" label={STEP.devbuy.label} title={STEP.devbuy.title} summary={valid("devbuy") ? (values.devBuyOn ? `${solAmount(devSol)} ${unit}` : "none") : undefined} actions={actions()}>
            <div className={s.stepBody}>
              <div className={s.switchLine}>
                <Switch
                  id="launch-dev-on" name="launch-dev-on" label="Buy some at launch, and lock it" checked={values.devBuyOn}
                  onChange={(e) => change({ devBuyOn: e.target.checked })}
                  hint={values.devBuyOn ? undefined : values.devMsOn ? EXTRAS_TEXT.devNeedsBuy : "No dev buy. The launch creates the coin and its vault, and buys nothing."}
                />
                <HelpDot label="the locked dev buy">{HELP.devBuy(unit)}<br /><br />{HELP.devBuyTo}{holderBps > 0 ? <><br /><br />{HELP.devBuyToPart}</> : null}</HelpDot>
              </div>
              {values.devBuyOn ? (
                <div className={s.devFields}>
                  <Field
                    id={FIELD_ID.devSol} name={FIELD_ID.devSol} className={`${s.field} ${s.devAmount}`} label="Amount" trailing={unit} inputMode="decimal" value={values.devSol}
                    onChange={(e) => change({ devSol: e.target.value })} error={errors.devSol ?? null} showError={show("devSol")}
                    hint={`${unit} the launch spends on your own coin.`} autoComplete="off" enterKeyHint="next"
                  />
                  <Field
                    id={FIELD_ID.cliffDays} name={FIELD_ID.cliffDays} className={s.field} label="Cliff" trailing="days" inputMode="numeric" value={values.cliffDays}
                    onChange={(e) => change({ cliffDays: e.target.value })} error={errors.cliffDays ?? null} showError={show("cliffDays") || show("vestDays")}
                    hint={fromGrad ? GRAD.cliffHint : "Nothing unlocks until this many days after the buy."} autoComplete="off" enterKeyHint="next"
                  />
                  <Field
                    id={FIELD_ID.vestDays} name={FIELD_ID.vestDays} className={s.field} label="Vesting" trailing="days" inputMode="numeric" value={values.vestDays}
                    onChange={(e) => change({ vestDays: e.target.value })} error={errors.vestDays ?? null} showError={show("vestDays")}
                    hint={fromGrad ? GRAD.vestHint : "The day the last token unlocks, counted from the buy. Unlocking runs evenly from the end of the cliff to this day."} autoComplete="off" enterKeyHint="next"
                  />
                </div>
              ) : null}
              {/* The quiet line about pump.fun's fee sits under the fields. On a phone it steps aside while one of them is being typed in. */}
              {firstBlockLine}
            </div>
          </Step>

          <Step id="extras" label={STEP.extras.label} title={STEP.extras.title} summary={valid("extras") ? (extrasCount ? `${extrasCount} on` : "none") : undefined} actions={actions()}>
            <div className={s.stepBody}>
              <Extras
                ref={extras} values={values} errors={errors} show={show} change={change} enabled={enabled} facts={facts.value} factsState={facts.state}
                onNeedDevBuy={() => setStep("devbuy")}
              />
            </div>
          </Step>

          <Step
            id="review" label={STEP.review.label} title={STEP.review.title}
            actions={<>{actions(true)}<Button iconEnd={<ArrowRightIcon />} data-autofocus="" data-press="review" onPointerDown={arm} onClick={onPress} aria-label={status.kind === "idle" || status.kind === "invalid" ? "read the review" : "open the review"}><span className={s.wideOnly}>{status.kind === "idle" || status.kind === "invalid" ? "read the " : "open the "}</span>review</Button></>}
          >
            <div className={s.stepBody}>
              <SplitBar burnBps={split.buybackBurnBps - reserveBps} holdersBps={split.holderRewardsBps} creatorBps={split.creatorPayoutBps} reserveBps={reserveBps} locked={values.locked} size="l" />
              <p className={s.reviewLine}>
                One list of exactly what this launch does{enabled ? ", then its price. Your wallet stays closed until you say so." : ". Launching is off in this preview, so nothing gets signed."} Platform fee: {enabled ? "read from the chain when you price it" : "Fee to confirm"}.
              </p>
              {outcome ? <p className={s.outcome} data-tone={outcome.tone}>{outcome.text}</p> : null}
            </div>
          </Step>
        </StepShell>

        {/* A launch that is half done, or sent and not yet known, holds the form as it was priced: said on every step, one press from its box. */}
        {formHeld ? (
          <p className={`${s.outcome} ${s.found}`} data-tone="warning" role="status">
            {status.kind === "unknown" ? "This launch was sent and its fate is not known yet, so the form is held as it was priced." : "This launch is half done, so the form is held as it was priced."}{" "}
            <button type="button" className={`link ${s.act}`} onClick={(e) => { reviewOpen.current = true; review.current?.open(e); }}>Open it</button>
          </p>
        ) : null}

        {/* A launch found again after a reload has no step of its own: with an empty form the review step cannot be
            reached, so its box is one press away from wherever the form is. */}
        {status.kind === "partial" && status.restored && !status.done ? (
          <p className={`${s.outcome} ${s.found}`} data-tone="warning">
            An earlier launch from this wallet is half done.{" "}
            <button type="button" className={`link ${s.act}`} onClick={(e) => { reviewOpen.current = true; review.current?.open(e); }}>Open it</button>
          </p>
        ) : null}

        <CoinStrip className={s.strip} picture={preview} name={name} symbol={symbol} split={reach >= 2 ? split : null} locked={values.locked} />

        <p className="sr-only" role="status">{status.kind === "invalid" && errorCount(errors) > 0 ? `${errorCount(errors) === 1 ? "1 thing" : `${errorCount(errors)} things`} to fix first. Everything you typed is still there.` : ""}</p>
        <noscript><p className={s.reviewLine}>This form needs JavaScript to check anything, so its buttons are off without it.</p></noscript>

        <Dialog ref={picture} size="s" title="a picture and some words" lede="what shows up on pump.fun." footer={<Button onClick={() => picture.current?.close()}>done</Button>}>
          <div className={s.pictureForm}>
            <div className={s.field}>
              <label className={s.fileLabel} htmlFor={FIELD_ID.image}>Image{enabled ? null : <span className={s.optional}>optional</span>}</label>
              <div className={s.imageRow}>
                {/* The whole tile and the pill beside it open the file picker: both are part of the input's own label. */}
                <label className={s.imageSlot} htmlFor={FIELD_ID.image} data-empty={preview ? undefined : ""}>
                  {preview ? (
                    // A local blob preview: there is no URL for the image optimiser to fetch.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={preview} width={96} height={96} alt="Preview of the image you picked" />
                  ) : (
                    <span aria-hidden="true">no pic</span>
                  )}
                </label>
                <div className={s.imageSide}>
                  <label className={s.filePill} htmlFor={FIELD_ID.image} aria-hidden="true"><PlusIcon />{values.image ? "pick another" : "pick a pic"}</label>
                  <input
                    ref={fileRef} className={s.file} id={FIELD_ID.image} name={FIELD_ID.image} type="file" accept={IMAGE_ACCEPT}
                    aria-invalid={errors.image && (values.image || show("image")) ? true : undefined}
                    aria-describedby={`${FIELD_ID.image}-hint${errors.image && (values.image || show("image")) ? ` ${FIELD_ID.image}-error` : ""}`}
                    onChange={(e) => pickImage(e.target.files?.[0] ?? null)}
                  />
                  {values.image ? (
                    <p className={s.fileLine}>
                      <span className={s.fileName}>{values.image.name}</span>
                      <span>{megabytes(values.image.size)}</span>
                      <button type="button" className={`link ${s.act}`} onClick={removeImage}>Remove image</button>
                    </p>
                  ) : null}
                </div>
              </div>
              <p className={s.hint} id={`${FIELD_ID.image}-hint`}>
                {IMAGE_TYPE_NAMES}, up to {megabytes(LIMITS.imageBytes)}. Square looks best.
                {enabled ? " We store both files on this site. Their address is written into the coin at launch and can never be changed. The files themselves live here, and this site does not change them." : null}
              </p>
              {errors.image && (values.image || show("image")) ? <p className={s.error} id={`${FIELD_ID.image}-error`}><AlertIcon /><span>{errors.image}</span></p> : null}
            </div>
            <Field
              id={FIELD_ID.description} name={FIELD_ID.description} label="Description" optional multiline rows={3} value={values.description}
              onChange={(e) => change({ description: e.target.value })} error={errors.description ?? null} showError={show("description")}
              hint={`Up to ${LIMITS.description} characters on this form. Say what the coin is. Lying is extra work.`} hintAlways
              trailing={`${length(values.description.trim())}/${LIMITS.description}`}
            />
          </div>
        </Dialog>

        <Dialog
          ref={presets} size="s" title={PRESETS.title} lede={PRESETS.lede}
          footer={<Button tone={preset ? "soft" : "primary"} onClick={() => { presets.current?.close(); document.getElementById(FIELD_ID.split)?.focus(); }}>{PRESETS.own}</Button>}
        >
          <div className={s.presetList} role="radiogroup" aria-label={PRESETS.group}>
            {PRESET_IDS.map((id) => {
              const to = presetValues(id).split;
              return (
                <label className={s.choice} key={id}>
                  <input type="radio" name="launch-preset-choice" value={id} checked={preset === id} onChange={() => change(presetValues(id))} />
                  <span>{PRESET_LABEL[id]}</span>
                  <span className={s.presetFigures}>{to ? [to.buybackBurnBps, to.holderRewardsBps, to.creatorPayoutBps].map((bps) => bps / 100).join(" / ") : null}</span>
                </label>
              );
            })}
          </div>
          <p className={s.say}>{PRESETS.order}</p>
        </Dialog>

        <ReviewDialog
          ref={review} values={values} errors={errors} status={status} today={today} enabled={enabled} ready={ready} picture={preview}
          walletId={WALLET_ID} launcher={connectedWallet} firstBlock={firstBlock} facts={facts.value} fromLink={fromLink} heldShown={claims.shown}
          onFix={focusField} onRetry={() => settleHalf("retry")} onRefund={() => settleHalf("refund")}
          onClose={() => { reviewOpen.current = false; }} onDone={() => review.current?.close()}
        />
      </form>
      {/* Outside the form and the review: its own modal, on top, until every link is ticked as saved. */}
      <ClaimLinks links={claims.links} onSaved={() => setClaims((was) => ({ links: [], shown: was.shown }))} />
    </>
  );
}

/** The flow's frame while the request is read: the same tile, soft bars where the question will be. */
export function FlowSkeleton() {
  return (
    <div className={s.flow} aria-busy="true">
      <p className="sr-only" role="status">Loading the launch form.</p>
      <div className={s.skeleton} aria-hidden="true">
        <span data-size="short" />
        <span />
        <span data-size="short" />
      </div>
    </div>
  );
}
