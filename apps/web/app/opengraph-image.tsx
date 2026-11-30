import { ImageResponse } from "next/og";
import { OG, OgMark } from "@/components/og";

export const alt = "build on poomp: launch on pump.fun, on your own terms. Poomp, a two-tone brick with googly eyes, beside three soft bricks in green, peach and butter.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// The site's display face, League Spartan 700. The image renderer needs a TTF, which next/font does not keep, so it
// is fetched from Google Fonts at build time. If that fails the image still renders, in the renderer's default face.
async function displayFont(): Promise<ArrayBuffer | null> {
  try {
    const css = await fetch("https://fonts.googleapis.com/css2?family=League+Spartan:wght@700", { cache: "force-cache", headers: { "user-agent": "curl" } });
    if (!css.ok) return null;
    const url = (await css.text()).match(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+\.ttf)\)/)?.[1];
    if (!url) return null;
    const res = await fetch(url, { cache: "force-cache" });
    return res.ok ? await res.arrayBuffer() : null;
  } catch {
    return null;
  }
}

const brick = (background: string, width: number) => ({ display: "flex", width, height: 56, borderRadius: 28, background, border: `6px solid ${OG.outline}` }) as const;

// From the home panel: the pill green field as one big soft card on the cream ground, the headline, the three fee
// colours as round bricks, poomp on the right.
export default async function OpengraphImage() {
  const font = await displayFont();
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", padding: 28, background: OG.cream, fontFamily: font ? "League Spartan" : undefined }}>
        <div style={{ display: "flex", position: "relative", width: "100%", height: "100%", borderRadius: 64, background: OG.green, color: OG.ink, overflow: "hidden" }}>
          <div style={{ position: "absolute", right: 30, top: 96, display: "flex" }}>
            <OgMark width={420} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "56px 64px", width: "100%", height: "100%" }}>
            <div style={{ display: "flex", flexDirection: "column", fontSize: 92, fontWeight: 700, lineHeight: 0.92, letterSpacing: -4 }}>
              <span>launch on</span>
              <span>pump.fun, on</span>
              <span>your own terms.</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column" }}>
              <div style={{ display: "flex", gap: 10, marginBottom: 26 }}>
                <div style={brick(OG.cream, 250)} />
                <div style={brick(OG.peach, 120)} />
                <div style={brick(OG.butter, 80)} />
              </div>
              <div style={{ display: "flex", fontSize: 38, fontWeight: 700, letterSpacing: -1 }}>build on poomp</div>
              <div style={{ display: "flex", marginTop: 10, fontSize: 25, color: OG.muted }}>Devnet preview. Not affiliated with pump.fun.</div>
            </div>
          </div>
        </div>
      </div>
    ),
    { ...size, fonts: font ? [{ name: "League Spartan", data: font, style: "normal" as const, weight: 700 as const }] : undefined },
  );
}
