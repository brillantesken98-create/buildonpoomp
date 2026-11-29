import type { Metadata } from "next";
import type { CSSProperties } from "react";
import { BrickMark, Poomp, POSES, Wordmark } from "@/components/Logo";
import { Button, IconButton } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import { HelpDot } from "@/components/ui/HelpDot";
import { Reveal } from "@/components/ui/Reveal";
import { SplitBar } from "@/components/ui/SplitBar";
import { Switch } from "@/components/ui/Switch";
import { Sticker, Tag, Tile } from "@/components/ui/Tag";
import * as Icons from "@/components/ui/icons";
import { ConfettiField } from "@/components/decor/ConfettiField";
import { Doodle, Doodled } from "@/components/decor/Doodle";
import { PanelEdge } from "@/components/decor/PanelEdge";
import { BananaPeel, Crane, Ground, HalfWall, HardHat, LadderMoon, LonelyDoor, PaintBucket, Place, Scene, ScenePoomp, WorkLamp } from "@/components/decor/Scene";
import { PresetSticker, STICKER_PRESETS, type StickerName } from "@/components/decor/stickers";
import { SiteCredit, StatusLine } from "@/components/shell/Status";
import { KitDialogs, KitFields, KitLook, KitSteps } from "./KitDemos";
import s from "./kit.module.css";

export const metadata: Metadata = {
  title: "kit",
  description: "Every token, primitive, pose and decoration of build on poomp, for the people building it.",
  robots: { index: false, follow: false },
};

const PALETTE = ["green", "mint-pale", "mint-soft", "leaf", "cream", "paper", "deep", "deep-2", "butter", "peach", "blush", "outline", "green-shade", "green-light", "mark-white", "mark-shade"];
const TEXT_COLOURS = ["deep", "muted-light", "muted-green", "muted-deep", "danger-light", "danger-deep", "warning-ink", "line-light", "doodle-light"];
const FIELDS = ["top", "launch", "how", "questions", "cream", "paper", "deep"];
const RADII = ["radius-panel", "radius-tile", "radius-inner", "radius-control", "radius-round"];
const SPACES = ["space-1", "space-2", "space-3", "space-4", "space-5", "space-6", "space-7", "space-8", "space-9"];
const MOTION = ["t-press 140ms", "t-hover 160ms", "t-fade 200ms", "t-ui 220ms", "t-pop 180ms / out 120ms", "t-dialog 280ms / out 180ms", "t-disclose 260ms", "t-spring 320ms", "t-step 360ms", "t-panel 380ms / out 200ms", "t-burst 480ms", "t-reveal 700ms", "t-draw 900ms", "t-drift 28s"];
const EASES = ["ease-out", "ease-expo", "ease-in-out", "ease-soft", "ease-drawer", "ease-swap", "ease-spring"];
const v = (name: string) => ({ "--v": `var(--${name})` }) as CSSProperties;

export default function Kit() {
  return (
    <main id="main" className={s.kit} tabIndex={-1}>
      <header className={s.top}>
        <Wordmark size={30} />
        <h1 className="head">the kit</h1>
        <p className="lead">Every token, primitive, pose and decoration. Not linked from the site and hidden from search.</p>
        <StatusLine />
      </header>

      <section className={s.block} aria-labelledby="k-colour">
        <h2 id="k-colour" className="title">Colour</h2>
        <ul className={s.swatches}>
          {PALETTE.map((name) => <li key={name}><span className={s.swatch} style={v(name)} /><code>--{name}</code></li>)}
        </ul>
        <h3 className={s.sub}>Text and line colours</h3>
        <ul className={s.swatches}>
          {TEXT_COLOURS.map((name) => <li key={name}><span className={s.swatch} style={v(name)} /><code>--{name}</code></li>)}
        </ul>
        <h3 className={s.sub}>Fields: set data-field and everything inside follows</h3>
        <div className={s.fields}>
          {FIELDS.map((f) => (
            <div key={f} data-field={f} className={s.field}>
              <p className="title">{f}</p>
              <p>the ink on this field</p>
              <p className="muted small">the second voice, small</p>
              <p className={`small ${s.danger}`}>an error line</p>
              <div className={s.row}><Button size="s">action</Button><Button size="s" tone="soft">soft</Button></div>
              <Tile pad="s"><span className="small">a tile, one tone step away</span></Tile>
            </div>
          ))}
        </div>
      </section>

      <section className={s.block} aria-labelledby="k-type">
        <h2 id="k-type" className="title">Type</h2>
        <p className="display">display 8rem max</p>
        <p className="head">head: a panel&apos;s title</p>
        <p className="title">title: a tile or dialog heading</p>
        <p className="lead">lead: one short sentence under a title.</p>
        <p>body: Figtree 400 at 17 to 19px. <strong>Figtree 600 for emphasis.</strong> Facts stay exact and correctly spelled.</p>
        <p className="small muted">small: 13 to 14px, the second voice.</p>
        <p className="hand">hand: poomp&apos;s own notes only. am brick. never smaller than 18px.</p>
        <p className={`nums ${s.mono}`}>nums: 0123456789 1.00 SOL 60 / 25 / 15</p>
      </section>

      <section className={s.block} aria-labelledby="k-shape">
        <h2 id="k-shape" className="title">Shape, space, motion</h2>
        <ul className={s.radii}>
          {RADII.map((name) => <li key={name}><span className={s.radius} style={v(name)} /><code>--{name}</code></li>)}
        </ul>
        <ul className={s.spaces}>
          {SPACES.map((name) => <li key={name}><span className={s.space} style={v(name)} /><code>--{name}</code></li>)}
        </ul>
        <p className="small">Layout: <code>--frame-gap</code> <code>--panel-pad</code> <code>--rail-w</code> <code>--tabbar-h</code> <code>--status-h</code> <code>--target</code> (44px) <code>--edge-h</code> <code>--stroke</code></p>
        <ul className={s.chips}>{MOTION.map((m) => <li key={m}><code>--{m}</code></li>)}</ul>
        <ul className={s.eases}>
          {EASES.map((name) => <li key={name}><span className={s.easeTrack}><span className={s.easeDot} style={v(name)} /></span><code>--{name}</code></li>)}
        </ul>
        <p className="small muted">Hover a track to run its curve. <code>--ease-spring</code> is for small feedback only (a press springing back, a tab landing, a sticker), never for travel.</p>
      </section>

      <section className={s.block} aria-labelledby="k-poomp">
        <h2 id="k-poomp" className="title">Poomp</h2>
        <div className={s.row}>
          <BrickMark size={96} title="build on poomp" />
          <BrickMark size={48} />
          <BrickMark size={24} />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" width={32} height={32} alt="" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" width={16} height={16} alt="" />
          <Wordmark size={36} />
        </div>
        <ul className={s.poses}>
          {POSES.map((pose) => <li key={pose}><Poomp pose={pose} className={s.pose} /><code>{pose}</code></li>)}
        </ul>
        <KitLook />
      </section>

      <section className={s.block} aria-labelledby="k-ui">
        <h2 id="k-ui" className="title">Primitives</h2>
        <h3 className={s.sub}>Button, IconButton</h3>
        <div className={s.row}>
          <Button size="l">launch a coin</Button>
          <Button>primary</Button>
          <Button tone="soft">soft</Button>
          <Button tone="ghost">ghost</Button>
          <Button size="s">small</Button>
          <Button iconEnd={<Icons.ArrowRightIcon />}>next</Button>
          <Button icon={<Icons.ArrowLeftIcon />} tone="soft">back</Button>
          <Button disabled>disabled</Button>
          <Button href="#k-colour" tone="soft">a link</Button>
          <IconButton label="Previous page"><Icons.ChevronLeftIcon /></IconButton>
          <IconButton label="Next page" tone="primary"><Icons.ChevronRightIcon /></IconButton>
          <IconButton label="Close" tone="ghost"><Icons.CloseIcon /></IconButton>
        </div>
        <h3 className={s.sub}>Field, Switch</h3>
        <KitFields />
        <div className={s.row}>
          <Switch label="Lock the rules forever" hint="Once locked, nobody can change the split." defaultChecked />
          <Switch label="Locked dev buy" />
          <Switch label="Not available" disabled />
        </div>
        <h3 className={s.sub}>Tag, Sticker, Tile</h3>
        <div className={s.row}>
          <Tag>mint</Tag><Tag tone="green">green</Tag><Tag tone="butter">example</Tag><Tag tone="peach">peach</Tag><Tag tone="blush">blush</Tag><Tag tone="cream">cream</Tag><Tag tone="deep">deep</Tag><Tag tone="green" icon={<Icons.LockIcon />}>locked</Tag>
        </div>
        <div className={`${s.row} ${s.roomy}`}>
          <Sticker>butter pill</Sticker><Sticker tone="peach" tilt={5}>peach</Sticker><Sticker tone="blush" tilt={-3} size="s">small blush</Sticker><Sticker tone="green" size="l" tilt={4}>large</Sticker><Sticker tone="cream" shape="round" tilt={8}>round one</Sticker>
        </div>
        <div className={s.tiles}>
          <Tile><p className="title">Tile</p><p className="small">one tone step from the field</p></Tile>
          <Tile tone="green"><p className="title">green</p></Tile>
          <Tile tone="butter"><p className="title">butter</p></Tile>
          <Tile tone="peach"><p className="title">peach</p></Tile>
          <Tile tone="blush"><p className="title">blush</p></Tile>
          <Tile tone="paper"><p className="title">paper</p></Tile>
          <Tile tone="slot"><p className="small">slot: an empty place</p></Tile>
        </div>
        <h3 className={s.sub}>SplitBar</h3>
        <div className={s.splits}>
          <SplitBar burnBps={6000} holdersBps={2500} creatorBps={1500} size="l" locked />
          <SplitBar burnBps={3400} holdersBps={3300} creatorBps={3300} />
          <SplitBar burnBps={10000} holdersBps={0} creatorBps={0} />
          <span className={s.tiny}><SplitBar burnBps={6000} holdersBps={2500} creatorBps={1500} size="s" locked /></span>
          <span className={s.tiny}><SplitBar burnBps={2000} holdersBps={0} creatorBps={8000} size="s" /></span>
        </div>
        <h3 className={s.sub}>HelpDot, Dialog, Disclosure</h3>
        <p>Creator fee <HelpDot label="the creator fee">pump.fun pays a coin&apos;s creator 0.30% of every trade on the bonding curve, in SOL. Here that fee goes to the coin&apos;s vault.</HelpDot> and the platform fee <HelpDot label="the platform fee">Fee to confirm.</HelpDot></p>
        <KitDialogs />
        <div className={s.stack}>
          <Disclosure name="kit-q" summary="do you hold my keys?">
            <p>A question opens in place. Disclosures that share a name close each other.</p>
          </Disclosure>
          <Disclosure name="kit-q" summary="will my coin still show on pump.fun?">
            <p>Second answer.</p>
          </Disclosure>
        </div>
        <h3 className={s.sub}>StepShell</h3>
        <KitSteps />
        <h3 className={s.sub}>Reveal manners (they play when a panel or dialog is shown; reload to replay)</h3>
        <div className={s.row}>
          {(["rise", "fade", "lay", "side", "settle", "pop"] as const).map((m, i) => <Reveal key={m} manner={m} i={i % 5}><Tile pad="s"><code>{m}</code></Tile></Reveal>)}
        </div>
        <h3 className={s.sub}>Icons</h3>
        <ul className={s.icons}>
          {Object.entries(Icons).map(([name, Icon]) => <li key={name}><Icon width={24} height={24} /><code>{name}</code></li>)}
        </ul>
        <h3 className={s.sub}>Status line and the closer&apos;s content</h3>
        <StatusLine />
        <SiteCredit />
      </section>

      <section className={s.block} aria-labelledby="k-decor">
        <h2 id="k-decor" className="title">Decoration</h2>
        <h3 className={s.sub}>ConfettiField (density none, low, mid, high; edgesOnly) and PanelEdge</h3>
        <div className={s.cards}>
          <div className={s.card} data-field="top"><ConfettiField density="high" seed={2} /><PanelEdge kind="bricks" tone="var(--mint-pale)" /><p className="title">high on top</p></div>
          <div className={s.card} data-field="launch"><ConfettiField density="low" seed={5} tones={["butter", "peach", "blush", "green"]} edgesOnly /><PanelEdge kind="scallops" tone="var(--leaf)" /><p className="title">low, edges only, on launch</p></div>
          <div className={s.card} data-field="how"><ConfettiField density="mid" seed={9} tones={["butter", "peach", "blush", "cream"]} /><PanelEdge kind="bricks" tone="var(--mint-soft)" /><p className="title">mid on how</p></div>
          <div className={s.card} data-field="questions"><ConfettiField density="mid" seed={11} tones={["butter", "peach", "blush", "cream"]} /><PanelEdge kind="scallops" tone="var(--green)" /><PanelEdge kind="bricks" side="bottom" tone="var(--cream)" /><p className="title">mid on questions</p></div>
        </div>
        <h3 className={s.sub}>Doodle and Doodled</h3>
        <div className={`${s.row} ${s.roomy}`}>
          <p className="lead">launch with <Doodled kind="underline">rules</Doodled> you <Doodled kind="circle" i={1}>lock</Doodled>, not <Doodled kind="strike" i={2}>vibes</Doodled> <Doodled kind="squiggle" i={3}>ok</Doodled></p>
          <Doodle kind="arrow" i={2} className={s.arrow} />
          <Doodle kind="arrow" i={3} flip className={s.arrow} />
          <Doodle kind="spark" i={4} className={s.spark} />
        </div>
        <h3 className={s.sub}>Sticker presets</h3>
        <div className={`${s.row} ${s.roomy}`}>
          {(Object.keys(STICKER_PRESETS) as StickerName[]).map((name) => <PresetSticker key={name} name={name} />)}
        </div>
        <h3 className={s.sub}>Scene and its props</h3>
        <div className={s.sceneCard} data-field="how">
          <Scene viewBox="0 0 1000 400" className={s.scene}>
            <Place x={500} y={372}><Ground width={960} /></Place>
            <Place x={150} y={370} scale={0.95}><LadderMoon /></Place>
            <Place x={290} y={370}><Crane /></Place>
            <Place x={420} y={368}><HalfWall cols={6} rows={4} /></Place>
            <Place x={800} y={370}><WorkLamp /></Place>
            <Place x={800} y={308} scale={0.62} rotate={-6}><ScenePoomp pose="happy" /></Place>
            <Place x={560} y={368} scale={0.8}><LonelyDoor /></Place>
            <Place x={640} y={370} scale={0.6}><BananaPeel /></Place>
            <Place x={934} y={368} scale={0.7} rotate={-10}><HardHat /></Place>
            <Place x={40} y={368} scale={0.8}><PaintBucket /></Place>
          </Scene>
        </div>
        <ul className={s.props}>
          {([["HalfWall", <HalfWall key="a" />, "0 -110 260 120"], ["WorkLamp", <WorkLamp key="b" />, "-160 -250 320 260"], ["Crane", <Crane key="c" />, "-110 -350 330 360"], ["LadderMoon", <LadderMoon key="d" />, "-60 -300 240 310"], ["LonelyDoor", <LonelyDoor key="e" />, "-70 -130 140 140"], ["PaintBucket", <PaintBucket key="f" />, "-40 -70 220 90"], ["BananaPeel", <BananaPeel key="g" />, "-80 -60 160 70"], ["HardHat", <HardHat key="h" />, "-60 -60 120 70"]] as const).map(([name, prop, box]) => (
            <li key={name}><Scene viewBox={box} className={s.prop}>{prop}</Scene><code>{name}</code></li>
          ))}
        </ul>
      </section>
    </main>
  );
}
