import type { Metadata, ResolvingMetadata } from "next";

const title = "build on poomp: launch on pump.fun, on your own terms";
const description = "Write your own fee rules on an independent launcher. Your coin lives on pump.fun; its creator fees go to a vault that buys back, burns and pays holders by rules you lock at launch. Devnet preview. Not affiliated with pump.fun.";

// Home names its own openGraph and twitter, and Next.js replaces a parent's object whole instead of merging into it,
// so the share picture the root takes from app/opengraph-image.tsx would be dropped here (it was, on every link to
// home, /launch and /coins). The picture is read from the parent and named again: the same absolute address (through
// metadataBase, with the build's hash), size, type and alt as every other page, all from the one file that draws it.
export async function generateMetadata(_props: unknown, parent: ResolvingMetadata): Promise<Metadata> {
  const images = (await parent).openGraph?.images;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: "/" },
    openGraph: { type: "website", url: "/", siteName: "build on poomp", title, description, images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

// The page itself is the layout beside this file (the panels). This route adds nothing on top of it.
export default function Home() {
  return null;
}
