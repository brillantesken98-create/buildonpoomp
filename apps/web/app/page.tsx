import type { Metadata } from "next";
import { Ticker } from "@/components/landing/Ticker";
import { Hero } from "@/components/landing/Hero";
import { Pump } from "@/components/landing/Pump";
import { How } from "@/components/landing/How";
import { Features } from "@/components/landing/Features";
import { Splitter } from "@/components/landing/Splitter";
import { CoinPage } from "@/components/landing/CoinPage";
import { Cost } from "@/components/landing/Cost";
import { Faq } from "@/components/landing/Faq";
import { PageTransition } from "@/components/PageTransition";
import { Cta } from "@/components/landing/Cta";

const title = "build on poomp: pump.fun, plus one extra brain cell";
const description = "An independent launcher for pump.fun coins. Your coin still lives on pump.fun; its creator fees go to a vault that buys back, burns and pays holders by rules you lock at launch. Devnet preview. Not affiliated with pump.fun.";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: "/" },
  openGraph: { type: "website", url: "/", siteName: "build on poomp", title, description },
  twitter: { card: "summary_large_image", title, description },
};

export default function Home() {
  return (
    <PageTransition>
      <Ticker />
      <Hero />
      <Pump />
      <How />
      <Features />
      <Splitter />
      <CoinPage />
      <Cost />
      <Faq />
      <Cta />
    </PageTransition>
  );
}
