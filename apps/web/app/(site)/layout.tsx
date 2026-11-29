import { ViewTransition, type ReactNode } from "react";
import { PanelSwitcher } from "@/components/shell/PanelSwitcher";
import { Rail } from "@/components/shell/Rail";
import { SiteCredit, StatusLine } from "@/components/shell/Status";
import { HomePanel } from "@/components/panels/home/HomePanel";
import { LaunchPanel } from "@/components/panels/launch/LaunchPanel";
import { HowPanel } from "@/components/panels/how/HowPanel";
import { QuestionsPanel } from "@/components/panels/questions/QuestionsPanel";
import s from "@/components/shell/shell.module.css";

// The one page. It is a layout so that it stays mounted (the open panel, a half-filled launch form) while the URL
// moves between / and /coins/[mint]: `children` is only what a route adds on top (nothing at /, the coin dialog at
// /coins/[mint]). Each panel is one file owned by one builder; this file only names them.
export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <PanelSwitcher>
      {/* Page to page (the 404 and back): the whole shell fades in or out. Inside the one page nothing is a view
          transition: panels and dialogs move by their own CSS, so an update here animates nothing. */}
      <ViewTransition enter="page-in" exit="page-out" default="none">
      <div className={s.shell}>
        <Rail foot={<SiteCredit compact />} />
        <main id="main" className={s.stage} tabIndex={-1}>
          <HomePanel />
          <LaunchPanel />
          <HowPanel />
          <QuestionsPanel />
        </main>
        <StatusLine />
      </div>
      </ViewTransition>
      {children}
    </PanelSwitcher>
  );
}
