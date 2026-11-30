import type { Metadata } from "next";

const title = "build on poomp: launch on pump.fun, on your own terms";
const description = "Write your own fee rules on an independent launcher. Your coin lives on pump.fun; its creator fees go to a vault that buys back, burns and pays holders by rules you lock at launch. Devnet preview. Not affiliated with pump.fun.";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: "/" },
  openGraph: { type: "website", url: "/", siteName: "build on poomp", title, description },
  twitter: { card: "summary_large_image", title, description },
};

// The page itself is the layout beside this file (the panels). This route adds nothing on top of it.
export default function Home() {
  return null;
}
