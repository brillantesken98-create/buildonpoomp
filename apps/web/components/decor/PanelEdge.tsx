import { useId } from "react";
import s from "./decor.module.css";

type PanelEdgeProps = {
  /** bricks: a running row of soft bricks. scallops: a row of half rounds. */
  kind?: "bricks" | "scallops";
  /** Any colour token, as CSS: "var(--cream)". Use the colour of the panel that comes next in the rail. */
  tone?: string;
  side?: "top" | "bottom";
  className?: string;
};

/** A trim along the top (or bottom) edge of a panel card. Put it in the panel's `decor`; the card's round corners clip it. */
export function PanelEdge({ kind = "bricks", tone = "var(--cream)", side = "top", className }: PanelEdgeProps) {
  const id = useId();
  return (
    <svg className={className ? `${s.edge} ${className}` : s.edge} data-side={side} aria-hidden="true" focusable="false">
      <defs>
        {kind === "bricks" ? (
          <pattern id={id} width="54" height="14" patternUnits="userSpaceOnUse">
            <rect x="3" y="-7" width="48" height="16" rx="7" fill={tone} />
          </pattern>
        ) : (
          <pattern id={id} width="30" height="14" patternUnits="userSpaceOnUse">
            <circle cx="15" cy="-2" r="13" fill={tone} />
          </pattern>
        )}
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}
