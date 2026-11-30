import { Panel, PanelTitle } from "@/components/shell/Panel";
import { ConfettiField } from "@/components/decor/ConfettiField";
import { PanelEdge } from "@/components/decor/PanelEdge";
import { Doodle } from "@/components/decor/Doodle";
import { reveal } from "@/components/ui/Reveal";
import { LazyStory } from "./LazyStory";
import s from "./how.module.css";

/** How it works: the page's showpiece. One picture that plays the story of a coin's creator fees, in four beats. */
export function HowPanel() {
  return (
    <Panel
      id="how"
      className={s.how}
      decor={<>
        <ConfettiField density="low" seed={7} edgesOnly tones={["butter", "peach", "blush", "cream"]} className={s.confetti} />
        <PanelEdge kind="scallops" tone="var(--mint-soft)" />
      </>}
    >
      <div className={s.intro}>
        <PanelTitle panel="how" as="h2">how it works</PanelTitle>
        <p className={s.lede} {...reveal("rise", 1)}>own the game: where a coin&rsquo;s creator fees go, in four pictures by a brick.</p>
        <p className={`hand ${s.note}`} aria-hidden="true">
          <span>u own the game now. heer is map.</span>
          <Doodle kind="arrow" i={2} className={s.noteArrow} />
        </p>
      </div>
      <LazyStory />
    </Panel>
  );
}
