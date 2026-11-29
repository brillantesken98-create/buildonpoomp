"use client";
import { useId, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog, type DialogHandle } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { SLIPPAGE_PRESETS_BPS, SLIPPAGE_RULE, ackSentence, needsAck, parseSlippage, slippagePercent, unitsShortUp } from "@/lib/trade";
import s from "./dialog.module.css";

export type SlippageHandle = { open: (from: Element | { currentTarget: EventTarget | null } | null, current: number) => void };
type Props = {
  ref: Ref<SlippageHandle>;
  unit: string; decimals: number;
  /** What a limit of `bps` can cost on the amount typed in the tab, in quote units; null while there is no amount. */
  worstCase: (bps: number) => bigint | null;
  /** Called with the chosen limit. `accepted` is true only when the limit is above 10% and the box was ticked. */
  onDone: (bps: number, accepted: boolean) => void;
};

/**
 * The slippage limit of the trade tab: three presets or a typed percent, 0.1 to 25. Above 10% the visitor must tick a
 * box that names what the limit can cost on the amount they typed; only then does `done` work. Kept for the page's
 * life only: nothing is stored.
 */
export function SlippageDialog({ ref, unit, decimals, worstCase, onDone }: Props) {
  const dialog = useRef<DialogHandle>(null);
  const group = useRef<HTMLDivElement>(null);
  const boxId = useId();
  const [preset, setPreset] = useState<number | "custom">(300);
  const [text, setText] = useState("");
  const [ticked, setTicked] = useState(false);
  const [pressed, setPressed] = useState(false);

  useImperativeHandle(ref, () => ({
    open: (from, current) => {
      const known = (SLIPPAGE_PRESETS_BPS as readonly number[]).includes(current);
      setPreset(known ? current : "custom");
      setText(known ? "" : String(current / 100));
      setTicked(false);
      setPressed(false);
      dialog.current?.open(from);
    },
  }), []);

  const parsed = preset === "custom" ? parseSlippage(text) : { ok: true as const, bps: preset };
  const bps = parsed.ok ? parsed.bps : null;
  const high = bps !== null && needsAck(bps);
  const cost = high ? worstCase(bps) : null;
  const ready = bps !== null && (!high || (ticked && cost !== null));
  const choices: (number | "custom")[] = [...SLIPPAGE_PRESETS_BPS, "custom"];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = choices.indexOf(preset);
    const to = event.key === "ArrowRight" || event.key === "ArrowDown" ? (at + 1) % choices.length : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (at - 1 + choices.length) % choices.length : -1;
    if (to < 0) return;
    event.preventDefault();
    setPreset(choices[to]);
    setTicked(false);
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[to]?.focus();
  };
  const done = () => {
    setPressed(true);
    if (!ready || bps === null) return;
    onDone(bps, high);
    dialog.current?.close();
  };

  // This dialog lives inside the coin's dialog, which is a route. React hands a dialog's close event on to the
  // elements around it, so without this the coin's dialog would take this one's closing for its own and leave the page.
  const stayHere = (event?: { stopPropagation: () => void }) => event?.stopPropagation();

  return (
    <Dialog ref={dialog} size="s" title="slippage limit" lede={SLIPPAGE_RULE} onClose={stayHere} footer={<Button onClick={done} aria-disabled={!ready || undefined} data-press="slippage-done">done</Button>}>
      <div className={s.slip}>
        <div ref={group} className={s.seg} data-count="4" role="radiogroup" aria-label="Slippage limit" onKeyDown={onKeyDown}>
          {choices.map((c) => (
            <button key={c} type="button" role="radio" className={s.segButton} aria-checked={preset === c} tabIndex={preset === c ? 0 : -1} onClick={() => { setPreset(c); setTicked(false); }}>
              {c === "custom" ? "other" : slippagePercent(c)}
            </button>
          ))}
        </div>
        {preset === "custom" ? (
          <Field label="Your own limit" inputMode="decimal" autoComplete="off" trailing="%" value={text} onChange={(e) => { setText(e.target.value); setTicked(false); }} error={parsed.ok ? null : parsed.error} showError={pressed} hint="From 0.1 to 25." hintAlways />
        ) : null}
        {high ? (
          cost === null ? (
            <p className={s.tradeNote} role="status">Type an amount in the trade tab first. A limit above 10% has to be accepted for that amount, and this pop-up then says what it can cost.</p>
          ) : (
            <label className={s.check} htmlFor={boxId}>
              <input id={boxId} type="checkbox" className={s.checkInput} checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
              <span>{ackSentence(unitsShortUp(cost, decimals), unit)}</span>
            </label>
          )
        ) : null}
        {pressed && high && cost !== null && !ticked ? <p className={s.error} role="alert">Tick the box to use a limit above 10%, or pick a lower one.</p> : null}
      </div>
    </Dialog>
  );
}
