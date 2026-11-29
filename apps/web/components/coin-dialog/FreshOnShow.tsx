"use client";
import { Fragment, useEffect, useState, type ReactNode } from "react";

/**
 * Gives its children a new life each time the route they belong to is shown again.
 * Next.js keeps a route's components alive, hidden, after the visitor leaves it, and shows the same ones when they
 * come back. A dialog that is a route must start over then (open again, forget that it was closed, show its first
 * tab), so this changes the children's key whenever the route is hidden: the next showing mounts them fresh.
 */
export function FreshOnShow({ children }: { children: ReactNode }) {
  const [life, setLife] = useState(0);
  // Effects are torn down when the route is hidden and run again when it is shown.
  useEffect(() => () => setLife((n) => n + 1), []);
  return <Fragment key={life}>{children}</Fragment>;
}
