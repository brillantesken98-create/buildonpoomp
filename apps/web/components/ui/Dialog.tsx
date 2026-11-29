"use client";
import { useCallback, useEffect, useId, useImperativeHandle, useRef, type MouseEvent, type ReactNode, type Ref } from "react";
import { Poomp } from "@/components/Logo";
import { CloseIcon } from "./icons";
import s from "./ui.module.css";

export type DialogHandle = {
  /** Open as a modal. Pass the element (or the click event) it opens from: the dialog grows out of that spot. */
  open: (from?: Element | { currentTarget: EventTarget | null } | null) => void;
  close: () => void;
};

type DialogProps = {
  /** Call ref.current.open(event) from the trigger's onClick. */
  ref?: Ref<DialogHandle>;
  title: ReactNode;
  /** Something small beside the title that is not part of the dialog's name, usually a <HelpDot>. */
  titleAside?: ReactNode;
  /** One calm sentence under the title. */
  lede?: ReactNode;
  /** s: a short explanation. m: the default. l: a working surface (a coin's details). */
  size?: "s" | "m" | "l";
  /** The colour field inside (a data-field value). Default "paper". */
  field?: string;
  /** Buttons along the bottom. */
  footer?: ReactNode;
  /** Open as soon as it mounts (a dialog that is a route). `origin` is then where it grows from, if known. */
  openOnMount?: boolean;
  origin?: { x: number; y: number } | null;
  /** Called after it has closed, however it was closed (Escape, the close button, a click on the backdrop). */
  onClose?: () => void;
  /** Adds data-ui / data-screen so the app tokens apply inside (tables, charts, figures). */
  screen?: boolean;
  className?: string;
  children: ReactNode;
};

/** The least space above a dialog (px) for poomp to peek over it without being cut by the screen's edge. */
const PEEK_ROOM = 64;

const isElement = (v: unknown): v is Element => typeof Element !== "undefined" && v instanceof Element;

/**
 * The native <dialog>, modal. The browser gives it Escape, a focus trap, an inert page behind it and focus back on
 * the trigger; this adds the close button, a click on the backdrop to close, the grow-from-the-trigger motion, and
 * poomp peeking over its top edge (decoration: only when there is room above, never on a full-height dialog).
 * Its body is the one place on the site that may scroll.
 */
export function Dialog({ ref, title, titleAside, lede, size = "m", field = "paper", footer, openOnMount, origin, onClose, screen, className, children }: DialogProps) {
  const el = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();

  const show = useCallback((at?: { x: number; y: number } | null) => {
    const dialog = el.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    // Centred by CSS, so its box is known from its size: point the transform origin at where it was opened from.
    if (at) {
      const left = (window.innerWidth - dialog.offsetWidth) / 2;
      const top = (window.innerHeight - dialog.offsetHeight) / 2;
      dialog.style.setProperty("--origin-x", `${Math.round(at.x - left)}px`);
      dialog.style.setProperty("--origin-y", `${Math.round(at.y - top)}px`);
    } else {
      dialog.style.removeProperty("--origin-x");
      dialog.style.removeProperty("--origin-y");
    }
    // Poomp hides behind the pop-up and peeks over its top edge, when there is room above it for him.
    const above = (window.innerHeight - dialog.offsetHeight) / 2;
    if (above >= PEEK_ROOM) dialog.setAttribute("data-peek", "");
    else dialog.removeAttribute("data-peek");
    heading.current?.focus({ preventScroll: true });
  }, []);

  useImperativeHandle(ref, () => ({
    open: (from) => {
      const source = isElement(from) ? from : from && isElement(from.currentTarget) ? from.currentTarget : null;
      const box = source?.getBoundingClientRect();
      show(box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : null);
    },
    close: () => el.current?.close(),
  }), [show]);

  useEffect(() => {
    if (openOnMount) show(origin ?? null);
    // Only on mount: a route dialog opens once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A click that lands on the dialog element itself is a click on the backdrop.
  const onClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  };

  return (
    <dialog ref={el} className={className ? `${s.dialog} ${className}` : s.dialog} data-size={size} data-field={field} data-ui={screen ? "" : undefined} aria-labelledby={titleId} onClick={onClick} onClose={onClose}>
      <span className={s.dialogPeek} aria-hidden="true"><Poomp pose="hiding" /></span>
      <div className={s.dialogBox} data-field={field}>
        <header className={s.dialogHead}>
          <div>
            {titleAside ? (
              <div className={s.dialogTitleRow}><h2 ref={heading} id={titleId} tabIndex={-1} className={s.dialogTitle}>{title}</h2>{titleAside}</div>
            ) : <h2 ref={heading} id={titleId} tabIndex={-1} className={s.dialogTitle}>{title}</h2>}
            {lede ? <p className={s.dialogLede}>{lede}</p> : null}
          </div>
          <button type="button" className={s.iconButton} data-tone="soft" aria-label="Close" onClick={() => el.current?.close()}><CloseIcon /></button>
        </header>
        <div className={s.dialogBody}>{children}</div>
        {footer ? <footer className={s.dialogFoot}>{footer}</footer> : null}
      </div>
    </dialog>
  );
}
