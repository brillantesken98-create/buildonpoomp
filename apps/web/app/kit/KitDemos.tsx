"use client";
import { useRef, useState } from "react";
import { Poomp } from "@/components/Logo";
import { usePoompFollow } from "@/components/poomp-look";
import { Button } from "@/components/ui/Button";
import { Dialog, type DialogHandle } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Step, StepShell } from "@/components/ui/StepShell";
import { SplitBar } from "@/components/ui/SplitBar";
import { Burst } from "@/components/decor/Burst";
import s from "./kit.module.css";

export function KitLook() {
  const ref = useRef<SVGSVGElement>(null);
  usePoompFollow(ref);
  return (
    <div className={s.row}>
      <Poomp pose="looking" ref={ref} className={s.pose} />
      <p className="small muted">pose &quot;looking&quot; with usePoompFollow: the eyes follow the pointer (fine pointers, motion allowed). Or set --look-x and --look-y (each -1 to 1) yourself, or call pointPoompAtElement(poomp, field).</p>
      <Poomp pose="looking" className={s.pose} style={{ "--look-x": 1, "--look-y": -0.6 } as React.CSSProperties} />
    </div>
  );
}

export function KitFields() {
  const [name, setName] = useState("");
  const [ticker, setTicker] = useState("way too long ticker");
  return (
    <div className={s.formRow}>
      <Field label="Name" hint="Up to 32 characters." value={name} onChange={(e) => setName(e.target.value)} error={name.trim() ? null : "Give the coin a name."} maxLength={32} trailing={`${name.length}/32`} autoComplete="off" />
      <Field label="Ticker" hint="Up to 13 characters." value={ticker} onChange={(e) => setTicker(e.target.value)} error={ticker.length > 13 ? "The ticker can be at most 13 characters." : null} showError autoComplete="off" />
      <Field label="Dev buy" optional hint="How much SOL you buy at launch." hintAlways trailing="SOL" inputMode="decimal" placeholder="0.00" />
      <Field label="Description" optional multiline hint="Up to 500 characters." />
    </div>
  );
}

export function KitDialogs() {
  const small = useRef<DialogHandle>(null);
  const large = useRef<DialogHandle>(null);
  const [fire, setFire] = useState(0);
  return (
    <div className={s.row}>
      <Button tone="soft" onClick={(e) => small.current?.open(e)}>what will i sign</Button>
      <Button tone="soft" onClick={(e) => large.current?.open(e)}>a large dialog</Button>
      <span className={s.burstHome}><Button tone="soft" onClick={() => setFire((n) => n + 1)}>burst</Button><span className={s.burstAt}><Burst fire={fire} /></span></span>
      <Dialog ref={small} size="s" title="what will i sign" lede="One transaction. Read it before the wallet opens." footer={<Button onClick={() => small.current?.close()}>ok</Button>}>
        <p>It grows out of the button that opened it, closes with Escape, the close button or a click outside, and gives focus back to that button.</p>
      </Dialog>
      <Dialog ref={large} size="l" screen title="Brick Coin" lede="Example coin: this coin does not exist on any chain">
        <p>The large size is for a coin&apos;s details. Its body is the one place that may scroll.</p>
        <p style={{ marginBlock: "var(--space-4)" }}><SplitBar burnBps={6000} holdersBps={2500} creatorBps={1500} size="l" locked /></p>
        {Array.from({ length: 14 }, (_, i) => <p key={i}>Row {i + 1} of a long list, to show the body scrolling inside the dialog.</p>)}
      </Dialog>
    </div>
  );
}

const ORDER = ["name", "ticker", "split", "review"] as const;

export function KitSteps() {
  const [current, setCurrent] = useState<string>("name");
  const [name, setName] = useState("");
  const [ticker, setTicker] = useState("");
  const [tried, setTried] = useState(false);
  const nameError = name.trim() ? null : "Give the coin a name.";
  const tickerError = ticker.trim() ? null : "Give the coin a ticker.";
  const next = (ok: boolean) => {
    if (!ok) { setTried(true); return; }
    setTried(false);
    setCurrent(ORDER[Math.min(ORDER.indexOf(current as (typeof ORDER)[number]) + 1, ORDER.length - 1)]);
  };
  const back = () => setCurrent(ORDER[Math.max(ORDER.indexOf(current as (typeof ORDER)[number]) - 1, 0)]);
  return (
    <div className={s.steps} data-field="launch">
      <StepShell current={current} onEdit={setCurrent} label="Kit example, step by step">
        <Step id="name" label="name" title="what is it called?" summary={name.trim() || undefined} actions={<><span /><Button onClick={() => next(!nameError)}>next</Button></>}>
          <Field label="Name" hint="Up to 32 characters." value={name} onChange={(e) => setName(e.target.value)} error={nameError} showError={tried} maxLength={32} autoComplete="off" />
        </Step>
        <Step id="ticker" label="ticker" title="and its ticker?" summary={ticker.trim() || undefined} actions={<><Button tone="ghost" onClick={back}>back</Button><Button onClick={() => next(!tickerError)}>next</Button></>}>
          <Field label="Ticker" hint="Up to 13 characters." value={ticker} onChange={(e) => setTicker(e.target.value.toUpperCase())} error={tickerError} showError={tried} maxLength={13} autoComplete="off" />
        </Step>
        <Step id="split" label="split" title="where do the fees go?" summary="60 / 25 / 15" actions={<><Button tone="ghost" onClick={back}>back</Button><Button onClick={() => next(true)}>next</Button></>}>
          <SplitBar burnBps={6000} holdersBps={2500} creatorBps={1500} size="l" />
        </Step>
        <Step id="review" label="review" title="read it before you sign" actions={<><Button tone="ghost" onClick={back}>back</Button><Button disabled>launching is off</Button></>}>
          <p>Platform fee: Fee to confirm</p>
        </Step>
      </StepShell>
    </div>
  );
}
