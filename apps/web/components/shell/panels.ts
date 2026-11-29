// The panels of the one page, in tab order. The id is the element id and the URL hash (home has none).
// There is no coins panel: #coins and /coins lead to home, where the coin grid lives.
export type PanelId = "top" | "launch" | "how" | "questions";

export type PanelInfo = {
  id: PanelId;
  /** The short word under the tab's icon. */
  label: string;
  /** What a screen reader hears for the tab. */
  name: string;
  /** The href that selects it. */
  href: string;
};

export const PANELS: readonly PanelInfo[] = [
  { id: "top", label: "home", name: "Home", href: "#top" },
  { id: "launch", label: "launch", name: "Launch a coin", href: "#launch" },
  { id: "how", label: "how", name: "How it works", href: "#how" },
  { id: "questions", label: "questions", name: "Questions", href: "#questions" },
];

/** Hashes that select a panel. Anything else (the skip link's #main, an id inside a panel) leaves the panel alone. */
const HASHES: Record<string, PanelId> = { "": "top", "#": "top", "#top": "top", "#coins": "top", "#launch": "launch", "#how": "how", "#questions": "questions" };

export function panelFromHash(hash: string): PanelId | null {
  return HASHES[hash] ?? null;
}

/** The id of a panel's heading: <PanelTitle> sets it, the panel is labelled by it, and focus lands on it after a switch. */
export const titleId = (id: PanelId) => `${id}-title`;

/**
 * Runs in <head> before the first paint (app/layout.tsx): marks scripts as on and names the panel the URL asks for,
 * so a reload of /#launch never flashes home. If the app has not started five seconds later, it takes the mark
 * off again and every panel shows, stacked, as it does with scripts off.
 */
export const HEAD_SCRIPT = `(function(d,h){var m={"":"top","#":"top","#top":"top","#coins":"top","#launch":"launch","#how":"how","#questions":"questions"};d.classList.add("js");d.setAttribute("data-panel",m[h]||"top");setTimeout(function(){if(!d.hasAttribute("data-app"))d.classList.remove("js")},5000)})(document.documentElement,location.hash)`;
