import type { Metadata } from "next";
import "./globals.css";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { RevealScript } from "@/components/RevealScript";

// Chillax 400, 500 and 600: the same files the @font-face rules in globals.css name, fetched early so text swaps once and soon.
const FONT_FILES = [
  "https://cdn.fontshare.com/wf/WSPWZKQM26GGKSLVGSP2CFUHUMS5BCYQ/UE3YJANJM3SE3IWT4TOMYQVMLCQ6GZGG/XESIRBQU62YFBC7YQZI6D2NT5CNZ4PPU.woff2",
  "https://cdn.fontshare.com/wf/XASL35KKT35X3ACCBCOQKKABSR6AT3FX/6MU5BWUUPHCFUHM2F3E3QPQGKXCVBUOO/WZY5PMNTII6NKOB2TTIAX7QVAWMSY2DQ.woff2",
  "https://cdn.fontshare.com/wf/2T24MWUOKZU65SZJ33GPRGNOKE4KPOBX/T6LIXZJIPB23UDPMTIKURYWSZLXZBJ3A/THF5L6EHVL4N4NNE3GYDZNZSHABL5CH5.woff2",
];

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://buildonpoomp.fun"),
  title: { default: "build on poomp: launch on pump.fun with rules it doesn't have", template: "%s · build on poomp" },
  description: "An independent launcher for pump.fun coins. Your coin still lives on pump.fun; its creator fees go to a vault that buys back, burns and pays holders by rules you lock at launch.",
  openGraph: { type: "website", siteName: "build on poomp" },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: "(function(d){d.classList.add('js');setTimeout(function(){if(!d.hasAttribute('data-app'))d.classList.remove('js')},5000)})(document.documentElement)" }} />
        <link rel="preconnect" href="https://cdn.fontshare.com" crossOrigin="anonymous" />
        {FONT_FILES.map((href) => <link key={href} rel="preload" as="font" type="font/woff2" crossOrigin="anonymous" href={href} />)}
      </head>
      <body>
        <a className="skip" href="#main">Skip to content</a>
        <SiteHeader />
        <main id="main">{children}</main>
        <SiteFooter />
        <RevealScript />
      </body>
    </html>
  );
}
