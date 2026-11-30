"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Dialog } from "./Dialog";
import { readOrigin } from "./dialog-origin";
import { cssMs } from "@/components/ui/css-time";
import { usePanel } from "@/components/shell/PanelSwitcher";

type RouteDialogProps = Omit<ComponentProps<typeof Dialog>, "openOnMount" | "origin" | "onClose" | "ref"> & {
  /** Where closing leads when the visitor arrived by a direct link, or picked a panel while it faded out. Default "/". */
  closeHref?: string;
};

/**
 * A dialog that is a route: it is open for as long as its URL is (/coins/[mint]). Closing it goes back to where the
 * visitor came from, or to `closeHref` on a direct visit. It grows from the card that linked to it when that card
 * called rememberOrigin(). A panel link pressed while it fades out wins: the close then ends on that panel.
 */
export function RouteDialog({ closeHref = "/", ...rest }: RouteDialogProps) {
  const router = useRouter();
  const { current, go } = usePanel();
  const [from] = useState(readOrigin);
  const closing = useRef(false);
  // Next keeps a route alive, hidden, after the visitor leaves it, and shows the same instance again later.
  // Effects run again on each showing, so a dialog that was closed once can be closed again.
  useEffect(() => {
    closing.current = false;
  }, []);
  // A close can end on closeHref (a direct visit, or a panel link pressed during the fade). With it fetched ahead,
  // the address and the tab title change as the fade ends instead of when the server answers.
  useEffect(() => {
    router.prefetch(closeHref);
  }, [router, closeHref]);
  const onClose = () => {
    if (closing.current) return;
    closing.current = true;
    // Where the visitor is as the close starts. After the fade this tells whether they went somewhere meanwhile: the
    // address changed, or the history changed length (two panel links, there and back, leave the address as it was).
    const start = { href: window.location.href, path: window.location.pathname, length: window.history.length };
    // Let it fade out (the dialog's own close transition) before the route, and with it the element, goes.
    const ms = cssMs("--t-dialog-out", 180);
    window.setTimeout(() => {
      const here = window.location;
      if (here.href !== start.href || window.history.length !== start.length) {
        // What the visitor did during the fade wins; going back now would undo it. A panel link changes only the hash
        // of this address (it pushed <this path>#how): the close ends on that panel instead, in place of the entry the
        // link made, so the address and the tab title follow the panel and this route goes. Anything else (back,
        // another coin) has left this route already: nothing to do.
        if (here.pathname === start.path) router.replace(`${closeHref.split("#")[0]}${here.hash}`, { scroll: false });
        return;
      }
      if (from.internal && window.history.length > 1) router.back();
      else {
        router.push(closeHref, { scroll: false });
        // Closing gives focus back to what had it before the dialog opened, which on a direct visit is nothing: the
        // title of the panel on screen takes it, as after a panel switch.
        if (document.activeElement === document.body) go(current);
      }
    }, ms);
  };
  return <Dialog {...rest} openOnMount origin={from.origin} onClose={onClose} />;
}
