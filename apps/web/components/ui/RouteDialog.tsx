"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Dialog } from "./Dialog";
import { readOrigin } from "./dialog-origin";
import { cssMs } from "@/components/ui/css-time";
import { usePanel } from "@/components/shell/PanelSwitcher";

type RouteDialogProps = Omit<ComponentProps<typeof Dialog>, "openOnMount" | "origin" | "onClose" | "ref"> & {
  /** Where closing leads when the visitor arrived by a direct link. Default "/". */
  closeHref?: string;
};

/**
 * A dialog that is a route: it is open for as long as its URL is (/coins/[mint]). Closing it goes back to where the
 * visitor came from, or to `closeHref` on a direct visit. It grows from the card that linked to it when that card
 * called rememberOrigin().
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
  const onClose = () => {
    if (closing.current) return;
    closing.current = true;
    // Let it fade out (the dialog's own close transition) before the route, and with it the element, goes.
    const ms = cssMs("--t-dialog-out", 180);
    window.setTimeout(() => {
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
