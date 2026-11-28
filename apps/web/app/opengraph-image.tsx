import { ImageResponse } from "next/og";
import { OG, OgMark } from "@/components/landing/og";

export const alt = "build on poomp: pump.fun, plus one extra brain cell. A brick with googly eyes.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// The site's display face (Chillax 600, the same Fontshare file the pages load). If it cannot be fetched at build
// time the image still renders, in the renderer's default face.
const CHILLAX_600 = "https://cdn.fontshare.com/wf/2T24MWUOKZU65SZJ33GPRGNOKE4KPOBX/T6LIXZJIPB23UDPMTIKURYWSZLXZBJ3A/THF5L6EHVL4N4NNE3GYDZNZSHABL5CH5.ttf";
async function displayFont(): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(CHILLAX_600, { cache: "force-cache" });
    return res.ok ? await res.arrayBuffer() : null;
  } catch {
    return null;
  }
}

// From the hero: the headline on the ground, one giant accent brick cropped by the frame, the mark on top.
export default async function OpengraphImage() {
  const font = await displayFont();
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", background: OG.bg, color: OG.ink, fontFamily: font ? "Chillax" : undefined }}>
        <svg width="680" height="425" viewBox="0 0 160 100" style={{ position: "absolute", right: -110, bottom: -80, transform: "rotate(-6deg)" }}>
          <path d="M0 0h141l19 19v81H0z" fill={OG.accent} />
        </svg>
        <div style={{ position: "absolute", right: 130, bottom: 90, display: "flex" }}>
          <OgMark width={300} />
        </div>
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 64, width: "100%", height: "100%" }}>
          <div style={{ display: "flex", flexDirection: "column", fontSize: 84, fontWeight: 600, lineHeight: 1, letterSpacing: -3 }}>
            <span>pump.fun, plus one</span>
            <span>extra brain cell.</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", fontSize: 34, fontWeight: 600, letterSpacing: -1 }}>build on poomp</div>
            <div style={{ display: "flex", marginTop: 12, fontSize: 24, color: OG.muted }}>Devnet preview. Not affiliated with pump.fun.</div>
          </div>
        </div>
      </div>
    ),
    { ...size, fonts: font ? [{ name: "Chillax", data: font, style: "normal" as const, weight: 600 as const }] : undefined },
  );
}
