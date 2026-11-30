import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import s from "./ui.module.css";

type Shared = {
  /** primary: the one action (deep fill). soft: a quiet fill one tone from the field. ghost: no fill until hovered. */
  tone?: "primary" | "soft" | "ghost";
  size?: "s" | "m" | "l";
  /** An icon before or after the label (pass one of components/ui/icons). */
  icon?: ReactNode;
  iconEnd?: ReactNode;
  /** Fill the row. */
  full?: boolean;
  className?: string;
  children: ReactNode;
};
type AsLink = Shared & {
  href: string;
  /** A site path the browser loads anew, as a plain anchor: for an address the page reads only when it loads (a launch link). */
  reloadDocument?: boolean;
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "className" | "children">;
type AsButton = Shared & { href?: undefined } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children">;
export type ButtonProps = AsLink | AsButton;

/**
 * The button: fully round, flat, squishes on press. With `href` it is a link: "#launch" style hashes switch panels
 * (a plain anchor, the shell listens for the hash), site paths go through next/link unless `reloadDocument` is set,
 * anything else is a plain anchor.
 */
export function Button(props: ButtonProps) {
  const { tone = "primary", size = "m", icon, iconEnd, full, className, children, ...rest } = props;
  const shared = {
    className: className ? `${s.button} ${className}` : s.button,
    "data-tone": tone,
    "data-size": size,
    "data-full": full ? "" : undefined,
    "data-icon": icon ? "start" : iconEnd ? "end" : undefined,
  };
  const inner = <>{icon}<span>{children}</span>{iconEnd}</>;
  if (rest.href !== undefined) {
    const { href, reloadDocument, ...anchor } = rest as Omit<AsLink, keyof Shared>;
    if (href.startsWith("/") && !href.startsWith("//") && !reloadDocument) return <Link href={href} {...anchor} {...shared}>{inner}</Link>;
    return <a href={href} {...anchor} {...shared}>{inner}</a>;
  }
  const { type = "button", ...button } = rest as Omit<AsButton, keyof Shared>;
  return <button type={type} {...button} {...shared}>{inner}</button>;
}

type IconButtonProps = {
  /** The accessible name. Required: the icon says nothing to a screen reader. */
  label: string;
  tone?: "primary" | "soft" | "ghost";
  className?: string;
  children: ReactNode;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children" | "aria-label">;

/** A round 44px control that holds one icon. */
export function IconButton({ label, tone = "soft", className, children, type = "button", ...rest }: IconButtonProps) {
  return (
    <button type={type} aria-label={label} title={label} data-tone={tone} className={className ? `${s.iconButton} ${className}` : s.iconButton} {...rest}>
      {children}
    </button>
  );
}
