"use client";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { FeeSplitter } from "@/components/FeeSplitter";
import { Panel } from "@/components/coin/Panel";
import ui from "@/components/coin/ui.module.css";
import {
  IMAGE_ACCEPT, IMAGE_TYPE_NAMES, LAUNCH_ENABLED, LIMITS,
  errorCount, firstError, length, megabytes, quoteLaunch, submitLaunch, toInput, validateValues, validatedFacts,
  type Errors, type FieldKey, type FormValues, type LaunchResult, type LaunchSession,
} from "@/lib/launch";
import { isBusy, statusAfterEdit, submitAction, type Status } from "@/lib/launch-status";
import { short } from "@/lib/platform-shared";
import { getSigner } from "@/lib/wallet/store";
import { useWallet } from "@/lib/wallet/useWallet";
import { FieldError, Switch, TextField } from "./Fields";
import { Review } from "./Review";
import s from "./launch.module.css";

/** The id of the control that takes focus for each field's error. */
export const FIELD_ID: Record<FieldKey, string> = {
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

// Fields whose rules read each other, so they are checked together.
const LINKED: Partial<Record<FieldKey, FieldKey[]>> = { cliffDays: ["cliffDays", "vestDays"], vestDays: ["cliffDays", "vestDays"] };

// Whether a pointer is held down right now, and the check that waits for its release. One form per page, so one record.
const press: { down: boolean; after: (() => void) | null } = { down: false, after: null };

type Props = {
  initial: FormValues;
  /** The request's time in ISO form, so the server and the browser print the same unlock dates. */
  today: string;
  /** The boundary to the chain. Swappable so the pricing, submitting, success and failure states can be exercised. */
  quote?: typeof quoteLaunch;
  submit?: typeof submitLaunch;
  enabled?: boolean;
};

/** The id of the wallet control inside the review, so focus can go there when a launch needs a wallet. */
export const WALLET_ID = "launch-connect";

// Screen question: what exactly will this launch sign, and does every part of it pass?
export function LaunchForm({ initial, today, quote = quoteLaunch, submit = submitLaunch, enabled = LAUNCH_ENABLED }: Props) {
  const wallet = useWallet();
  const connectedWallet = enabled ? wallet.address : null;
  const [typed, setValues] = useState<FormValues>(initial);
  // The payout wallet is the connected wallet until the field is edited; after that it is whatever was typed.
  const [payoutEdited, setPayoutEdited] = useState(Boolean(initial.payoutWallet));
  const values: FormValues = !payoutEdited && connectedWallet ? { ...typed, payoutWallet: connectedWallet } : typed;
  const [errors, setErrors] = useState<Errors>({});
  const [held, setStatus] = useState<Status>({ kind: "idle" });
  const [preview, setPreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // The priced launch: its mint key lives here, in memory, until the launch is signed or the form changes.
  const session = useRef<LaunchSession | null>(null);
  // A price belongs to the wallet it was simulated for. If the wallet changes or leaves, the price is gone.
  const status: Status = held.kind === "quoted" && held.wallet !== connectedWallet ? { kind: "idle" } : held;
  const busy = isBusy(status);
  const rules = { forLaunch: enabled };
  // False in the server's HTML, true once this component runs in the browser. Until then the button is off,
  // so a press before the script loads cannot send the form to the address bar as a plain GET.
  const ready = useSyncExternalStore(() => () => {}, () => true, () => false);

  // The preview is a blob URL made when a file is picked and released when it is replaced or the form goes away.
  const previewUrl = useRef<string | null>(null);
  useEffect(() => () => { if (previewUrl.current) URL.revokeObjectURL(previewUrl.current); }, []);
  const pickImage = (file: File | null) => {
    if (busy) return;
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = file && LIMITS.imageTypes.includes(file.type) ? URL.createObjectURL(file) : null;
    setPreview(previewUrl.current);
    change({ image: file }, ["image"]);
  };

  /** Change values. A field that already shows an error is rechecked as it is typed, so the error leaves when it is fixed. */
  const change = (patch: Partial<FormValues>, check: FieldKey[] = []) => {
    if (busy) return;
    const next = { ...values, ...patch };
    setValues(next);
    // A list of things to fix stays up while they are fixed. A half-done, unknown or finished launch stays too: it is
    // the record of what is on the chain. Any other result is stale once a value changes. (lib/launch-status.ts)
    const after = statusAfterEdit(status);
    if (after !== status) setStatus(after);
    const fresh = validateValues(next, rules);
    setErrors((shown) => {
      const kept: Errors = {};
      for (const key of Object.keys(shown) as FieldKey[]) if (fresh[key]) kept[key] = fresh[key];
      for (const key of check) if (fresh[key]) kept[key] = fresh[key];
      return kept;
    });
  };

  // A field's own error line appears when the field is left. If it is left by pressing something (the check button,
  // a switch), that line would move the page under the pointer and the press would miss, so it waits for the release.
  useEffect(() => {
    const down = () => { press.down = true; };
    const up = () => {
      press.down = false;
      const run = press.after;
      press.after = null;
      if (run) window.setTimeout(run, 0);
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      press.after = null;
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  }, []);

  const blur = (key: FieldKey) => () => {
    const recheck = () => {
      const fresh = validateValues(values, { forLaunch: false });
      setErrors((shown) => {
        const next = { ...shown };
        for (const k of LINKED[key] ?? [key]) {
          if (fresh[k]) next[k] = fresh[k];
          else delete next[k];
        }
        return next;
      });
    };
    if (press.down) press.after = recheck;
    else recheck();
  };

  /** Puts the answer to a launch, or to a later check on it, on screen. Never drops the session while its fate is unknown. */
  const show = (result: LaunchResult, mint: string) => {
    if (result.ok) {
      session.current = null;
      setStatus({ kind: "success", mint: result.mint, signature: result.signature, devBuySignature: result.devBuySignature ?? null });
    } else if (result.partial) {
      session.current = null;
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
    if (busy) return;
    const action = submitAction(status);
    // A half-done launch is settled with its own two buttons first: its deposit is in the vault.
    if (action === "settle-first") return;
    if (action === "check" && status.kind === "unknown") {
      const waiting = status;
      const priced = session.current;
      if (!priced) return;
      setStatus({ ...waiting, checking: true });
      try {
        const { checkLaunch } = await import("@/lib/chain/launch");
        show(await checkLaunch(priced, waiting.pending), waiting.mint);
      } catch {
        setStatus({ ...waiting, checking: false, reason: "Asking the network stopped with an error this page did not expect. Nothing new is known." });
      }
      return;
    }
    const found = validateValues(values, rules);
    setErrors(found);
    const first = firstError(found);
    if (first) {
      setStatus({ kind: "invalid", count: errorCount(found) });
      document.getElementById(FIELD_ID[first])?.focus();
      return;
    }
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
      show(await submit(input, { signer, session: priced, onStage: (stage) => setStatus({ kind: "submitting", stage }) }), priced.quote.mint);
    } catch {
      setStatus({ kind: "failure", reason: "The launch stopped with an error this page did not expect.", certain: false });
    }
  };

  /** After a launch whose separate dev buy failed: buy again at the current price, or take the deposit back. */
  const settleDevBuy = async (what: "retry" | "refund") => {
    if (status.kind !== "partial" || status.working) return;
    const signer = getSigner();
    if (!signer) return setStatus({ ...status, reason: "Connect the wallet that launched this coin first." });
    setStatus({ ...status, working: what });
    try {
      const { retryDevBuy, cancelDevBuy } = await import("@/lib/chain/launch");
      const result = await (what === "retry" ? retryDevBuy(status.mint, signer) : cancelDevBuy(status.mint, signer));
      setStatus(result.ok ? { ...status, working: null, done: { what, signature: result.signature } } : { ...status, working: null, reason: result.reason });
    } catch {
      setStatus({ ...status, working: null, reason: "That stopped with an error this page did not expect. Nothing new was confirmed." });
    }
  };

  const removeImage = () => {
    if (fileRef.current) fileRef.current.value = "";
    pickImage(null);
    fileRef.current?.focus();
  };

  const imageDescribedBy = `${FIELD_ID.image}-hint${errors.image ? ` ${FIELD_ID.image}-error` : ""}`;

  return (
    <form className={ui.grid} noValidate onSubmit={onSubmit} aria-label="Launch a coin">
      <div className={`${ui.span8} ${ui.stack}`}>
        <Panel id="coin-title" title="The coin" note="what shows up on pump.fun">
          <div className={s.fields}>
            <TextField
              id={FIELD_ID.name} className={s.wide} label="Name" value={values.name}
              onChange={(name) => change({ name })} onBlur={blur("name")} error={errors.name}
              limit={LIMITS.name} count={length(values.name.trim())}
              hint={`Up to ${LIMITS.name} characters. pump.fun sets that limit.`}
            />
            <TextField
              id={FIELD_ID.symbol} className={s.narrow} label="Ticker" value={values.symbol}
              onChange={(symbol) => change({ symbol })} onBlur={blur("symbol")} error={errors.symbol}
              limit={LIMITS.symbol} count={length(values.symbol.trim())}
              hint={`Up to ${LIMITS.symbol} characters, no $ needed.`}
            />
            <TextField
              id={FIELD_ID.description} className={s.full} label="Description" optional multiline value={values.description}
              onChange={(description) => change({ description })} onBlur={blur("description")} error={errors.description}
              limit={LIMITS.description} count={length(values.description.trim())}
              hint={`Up to ${LIMITS.description} characters on this form. Say what the coin is. Lying is extra work.`}
            />

            <div className={`${s.field} ${s.full}`}>
              <label className={s.label} htmlFor={FIELD_ID.image}>Image{enabled ? null : <span className={s.optional}> (optional)</span>}</label>
              <div className={s.imageRow}>
                <div className={s.preview} data-empty={preview ? undefined : ""}>
                  {preview ? (
                    // A local blob preview: there is no URL for the image optimiser to fetch.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={preview} width={96} height={96} alt="Preview of the image you picked" />
                  ) : (
                    <span aria-hidden="true">no pic</span>
                  )}
                </div>
                <div className={s.imageSide}>
                  <input
                    ref={fileRef} className={s.file} id={FIELD_ID.image} name={FIELD_ID.image} type="file" accept={IMAGE_ACCEPT}
                    aria-invalid={errors.image ? true : undefined} aria-describedby={imageDescribedBy}
                    onChange={(e) => pickImage(e.target.files?.[0] ?? null)}
                  />
                  <p className={s.hint} id={`${FIELD_ID.image}-hint`}>
                    {IMAGE_TYPE_NAMES}, up to {megabytes(LIMITS.imageBytes)}. Square looks best.
                    {enabled ? " We store both files on this site. Their address is written into the coin at launch and can never be changed. The files themselves live here, and this site does not change them." : null}
                  </p>
                  {values.image ? (
                    <p className={s.fileLine}>
                      <span className={ui.muted}>{megabytes(values.image.size)}</span>
                      <button type="button" className={ui.textLink} onClick={removeImage}>Remove image</button>
                    </p>
                  ) : null}
                  <FieldError id={FIELD_ID.image}>{errors.image}</FieldError>
                </div>
              </div>
            </div>
          </div>
          <p className={s.fixed}>
            Supply is 1,000,000,000 and decimals are 6. pump.fun fixes both for every coin, so there is no box for them here.
          </p>
        </Panel>

        <Panel id="rules-title" title="The rules" note="the part pump.fun does not have">
          <div className={s.block}>
            <p className={ui.muted}>
              Every creator fee your coin earns goes to its vault in SOL, and the vault splits it this way. The fee itself is set by pump.fun.
            </p>
            <div className={s.splitter} id={FIELD_ID.split} tabIndex={-1} aria-describedby={errors.split ? `${FIELD_ID.split}-error` : undefined}>
              <FeeSplitter value={values.split} onChange={(split) => change({ split }, ["split"])} showOutcome />
            </div>
            <FieldError id={FIELD_ID.split}>{errors.split}</FieldError>
          </div>

          <div className={s.divided}>
            <Switch id="launch-locked" label="Lock these rules forever" checked={values.locked} onChange={(locked) => change({ locked })} on="Locked" off="Not locked">
              <p>
                On: the split above is written into the vault and can never be changed. Not by you, not by us, not by anyone who asks nicely.
              </p>
              <p>Off: you can change the split later, and your coin page says so to every holder.</p>
            </Switch>
          </div>

          <div className={s.divided}>
            <TextField
              id={FIELD_ID.payoutWallet} label="Creator payout wallet" value={values.payoutWallet}
              onChange={(payoutWallet) => { if (!busy) setPayoutEdited(true); change({ payoutWallet }); }} onBlur={blur("payoutWallet")} error={errors.payoutWallet}
              hint={
                !enabled
                  ? "A Solana address, 32 to 44 characters. Wallet connect is not wired into this preview yet, so paste it. Later this starts as your connected wallet."
                  : !connectedWallet
                    ? "A Solana address, 32 to 44 characters. Connect a wallet and this fills in with it."
                    : values.payoutWallet === connectedWallet
                      ? "Filled in from your connected wallet. Change it if the creator share should go somewhere else. A locked dev buy unlocks to this address too."
                      : `Not your connected wallet (${short(connectedWallet)}). The creator share goes to the address typed here${values.devBuyOn ? ", and so do the dev buy tokens when their lock opens, even though your wallet pays for them" : ", and so would a locked dev buy"}.`
              }
            />
          </div>
        </Panel>

        <Panel id="dev-title" title="Dev buy" note="optional, and off until you turn it on">
          <Switch id="launch-dev-on" label="Buy some of my own coin at launch, and lock it" checked={values.devBuyOn} onChange={(devBuyOn) => change({ devBuyOn })} on="On" off="Off">
            <p>
              The launch transaction buys the coin with your SOL and puts what it bought into a lock, so nobody has to take your word that you will not dump it.
            </p>
            <p>When the lock opens, the tokens go to the creator payout wallet above. That is the wallet paying for them only if you left that field alone.</p>
          </Switch>
          {values.devBuyOn ? (
            <div className={`${s.fields} ${s.devFields}`}>
              <TextField
                id={FIELD_ID.devSol} className={s.third} label="Amount" unit="SOL" inputMode="decimal" value={values.devSol}
                onChange={(devSol) => change({ devSol })} onBlur={blur("devSol")} error={errors.devSol}
                hint="How much SOL the launch spends on your own coin."
              />
              <TextField
                id={FIELD_ID.cliffDays} className={s.third} label="Cliff" unit="days" inputMode="numeric" value={values.cliffDays}
                onChange={(cliffDays) => change({ cliffDays })} onBlur={blur("cliffDays")} error={errors.cliffDays}
                hint="Nothing unlocks until this many days after the buy."
              />
              <TextField
                id={FIELD_ID.vestDays} className={s.third} label="Vesting" unit="days" inputMode="numeric" value={values.vestDays}
                onChange={(vestDays) => change({ vestDays })} onBlur={blur("vestDays")} error={errors.vestDays}
                hint="The day the last token unlocks, counted from the buy. Unlocking runs evenly from the end of the cliff to this day."
              />
            </div>
          ) : (
            <p className={`${ui.muted} ${s.devOff}`}>No dev buy. The launch creates the coin and its vault, and buys nothing.</p>
          )}
        </Panel>
      </div>

      <Review
        className={ui.span4} values={values} errors={errors} status={status} today={today} enabled={enabled} ready={ready} fieldId={FIELD_ID}
        walletId={WALLET_ID} launcher={connectedWallet} onRetry={() => settleDevBuy("retry")} onRefund={() => settleDevBuy("refund")}
      />
    </form>
  );
}
