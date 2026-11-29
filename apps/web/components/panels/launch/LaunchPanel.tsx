import { Suspense } from "react";
import { connection } from "next/server";
import { ConfettiField } from "@/components/decor/ConfettiField";
import { PanelEdge } from "@/components/decor/PanelEdge";
import { PresetSticker } from "@/components/decor/stickers";
import { Panel, PanelTitle } from "@/components/shell/Panel";
import { reveal } from "@/components/ui/Reveal";
import { CONFIG } from "@/lib/config";
import { LAUNCH_ENABLED } from "@/lib/launch";
import { databaseConfigured } from "@/lib/server/db";
import { LEDE_OFF, LEDE_ON, TITLE } from "./copy";
import { FlowSkeleton, LaunchFlow } from "./LaunchFlow";
import s from "./launch.module.css";

/** Reads the clock at request time, then hands the form what it needs. The query string is read by the form itself. */
async function Loaded() {
  await connection();
  const today = new Date().toISOString();
  // A launch stores its picture and description in the platform's database first, so without one the form stays a preview.
  return <LaunchFlow today={today} enabled={LAUNCH_ENABLED && databaseConfigured()} />;
}

// The launch panel: the action tile. One question on screen at a time; the review of what gets signed is a dialog.
// Almost nothing is drawn behind the form: confetti at the edges only, poomp and the draft coin beside it.
export function LaunchPanel() {
  return (
    <Panel
      id="launch" className={s.body}
      decor={<><PanelEdge kind="bricks" tone="var(--leaf)" /><ConfettiField density="low" seed={41} edgesOnly tones={["butter", "peach", "blush", "green"]} className={s.confetti} /><PresetSticker name="devnet" className={`${s.sticker} ${s.stickerA}`} /><PresetSticker name="brick" size="s" className={`${s.sticker} ${s.stickerB}`} /></>}
    >
      <div className={s.layout}>
        <header className={s.intro}>
          <PanelTitle panel="launch" as="h2">{TITLE}</PanelTitle>
          <p className={s.lede} {...reveal("rise", 0)}>{LAUNCH_ENABLED && CONFIG.cluster ? LEDE_ON(CONFIG.cluster) : LEDE_OFF}</p>
        </header>
        <Suspense fallback={<FlowSkeleton />}>
          <Loaded />
        </Suspense>
      </div>
    </Panel>
  );
}
