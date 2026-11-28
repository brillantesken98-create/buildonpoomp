import { ViewTransition, type ReactNode } from "react";

/** One page's content. On a route change the old page fades out and the new one fades in (classes in app/globals.css). */
export function PageTransition({ children }: { children: ReactNode }) {
  return (
    <ViewTransition enter="page-in" exit="page-out" default="none">
      <div>{children}</div>
    </ViewTransition>
  );
}
