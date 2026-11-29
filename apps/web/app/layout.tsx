import type { Metadata, Viewport } from "next";
import "./globals.css";
import { fontVariables } from "./fonts";
import { HEAD_SCRIPT } from "@/components/shell/panels";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://buildonpoomp.fun"),
  title: { default: "build on poomp: launch on pump.fun with rules it doesn't have", template: "%s · build on poomp" },
  description: "An independent launcher for pump.fun coins. Your coin still lives on pump.fun; its creator fees go to a vault that buys back, burns and pays holders by rules you lock at launch.",
  openGraph: { type: "website", siteName: "build on poomp" },
  twitter: { card: "summary_large_image" },
};

// viewport-fit=cover lets the frame pad itself around a notch; the cream ground is also the browser's own colour.
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#f1fbf2" };

// The root: fonts, the before-paint script and the skip link. The one-page shell is app/(site)/layout.tsx;
// /kit and the 404 are ordinary scrolling pages outside it.
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={fontVariables} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: HEAD_SCRIPT }} />
      </head>
      <body>
        <a className="skip" href="#main">Skip to content</a>
        {children}
      </body>
    </html>
  );
}
