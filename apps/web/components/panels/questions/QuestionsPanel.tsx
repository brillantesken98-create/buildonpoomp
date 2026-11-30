import { Panel, PanelTitle } from "@/components/shell/Panel";
import { ConfettiField } from "@/components/decor/ConfettiField";
import { PanelEdge } from "@/components/decor/PanelEdge";
import { reveal } from "@/components/ui/Reveal";
import { QuestionDeck } from "./QuestionDeck";
import s from "./questions.module.css";

/** Questions: twelve real ones, one at a time on a big friendly card. The three objections come first. */
export function QuestionsPanel() {
  return (
    <Panel
      id="questions"
      className={s.questions}
      decor={<>
        <ConfettiField density="low" seed={23} edgesOnly tones={["butter", "peach", "blush", "cream"]} className={s.confetti} />
        <PanelEdge kind="bricks" tone="var(--green)" />
      </>}
    >
      <div className={s.intro}>
        <PanelTitle panel="questions" as="h2">questions</PanelTitle>
        <p className={s.lede} {...reveal("rise", 1)}>twelve things to ask before you own the game. scary three first.</p>
      </div>
      <QuestionDeck />
    </Panel>
  );
}
