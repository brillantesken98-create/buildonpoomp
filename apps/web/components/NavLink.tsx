"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, type ReactNode } from "react";

type Props = { href: string; className?: string; children: ReactNode; "aria-label"?: string; "data-tone"?: string };

/** Marks the link to the page you are on (aria-current="page"), and the section you are inside (aria-current="true"). */
function Current({ href, children, ...rest }: Props) {
  const pathname = usePathname();
  const current = pathname === href ? "page" : href !== "/" && pathname.startsWith(`${href}/`) ? "true" : undefined;
  return <Link href={href} aria-current={current} {...rest}>{children}</Link>;
}

/** A navigation link that knows the current page. The plain link is the fallback while a dynamic route's path resolves. */
export function NavLink(props: Props) {
  const { children, ...rest } = props;
  return (
    <Suspense fallback={<Link {...rest}>{children}</Link>}>
      <Current {...props} />
    </Suspense>
  );
}
