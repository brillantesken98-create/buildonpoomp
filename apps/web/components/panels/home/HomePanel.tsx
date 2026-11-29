import { Suspense } from "react";
import { CoinShowcase } from "@/components/coin-showcase/CoinShowcase";
import { Panel, PanelTitle } from "@/components/shell/Panel";
import { SiteCredit } from "@/components/shell/Status";
import { ConfettiField } from "@/components/decor/ConfettiField";
import { PanelEdge } from "@/components/decor/PanelEdge";
import { CoinShowcaseSlot } from "./CoinShowcaseSlot";
import { HomeViews } from "./HomeViews";
import { Pitch } from "./Pitch";
import { TITLE } from "./copy";
import s from "./home.module.css";

const TONES = ["butter", "peach", "blush", "cream"] as const;

/**
 * Home (#top): poomp's handmade pitch beside the coin grid. See HomeViews for the layout at each width.
 * The coin grid is another builder's <CoinShowcase />; while it reads the board, <CoinShowcaseSlot /> holds its place.
 */
export function HomePanel() {
  return (
    <Panel
      id="top"
      className={s.body}
      decor={
        <>
          {/* Confetti only in the card's own margins (top, right, bottom), never behind the words. Not on phones,
              where the margins are too thin to hold it. */}
          <ConfettiField density={7} seed={5} tones={TONES} className={s.confettiTop} />
          <ConfettiField density={4} seed={11} tones={TONES} className={s.confettiSide} />
          <ConfettiField density={7} seed={23} tones={TONES} className={s.confettiFoot} />
          <PanelEdge kind="bricks" tone="var(--mint-pale)" />
        </>
      }
    >
      <HomeViews
        head={<PanelTitle panel="top" as="h1" className={s.title}>{TITLE}</PanelTitle>}
        pitch={<Pitch />}
        coins={<Suspense fallback={<CoinShowcaseSlot />}><CoinShowcase /></Suspense>}
        foot={<SiteCredit className={s.credit} />}
      />
    </Panel>
  );
}
