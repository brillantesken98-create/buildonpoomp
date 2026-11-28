import type { CSSProperties } from "react";
import Link from "next/link";
import { BrickMark } from "./Logo";
import { NavLink } from "./NavLink";
import { BrickCourse } from "./landing/BrickCourse";
import s from "./SiteFooter.module.css";

// "build on poomp" built from bricks: each letter knocked out of its own block, heights in percent of the band.
const LINES: { word: string; heights: number[] }[][] = [
  [
    { word: "build", heights: [100, 72, 86, 94, 78] },
    { word: "on", heights: [60, 82] },
  ],
  [{ word: "poomp", heights: [90, 68, 82, 100, 76] }],
];
const PD = "https://creativecommons.org/publicdomain/mark/1.0/";
const CREDITS = [
  { title: "Jesse Reed's Patent Drawing for a Pump (1831)", by: "Department of State, Patent Office", licence: "public domain", licenceHref: PD, via: "Wikimedia Commons", href: "https://commons.wikimedia.org/wiki/File:Jesse_Reed%27s_Patent_Drawing_for_a_Pump_-_DPLA_-_71e944a4fa25e7e7aa007b614d6f46d2.jpg" },
  { title: "John G. White's Patent Drawing for a Pump (1836)", by: "Department of State, Patent Office", licence: "public domain", licenceHref: PD, via: "Wikimedia Commons", href: "https://commons.wikimedia.org/wiki/File:John_G._White%27s_Patent_Drawing_for_a_Pump_-_DPLA_-_02d6e5c91ce81de04114d4c13a9b0aef.jpg" },
  { title: "Pliny Upham's Patent Drawing for a Pneumatic Forcing Pump (1809)", by: "Department of State, Patent Office", licence: "public domain", licenceHref: PD, via: "Wikimedia Commons", href: "https://commons.wikimedia.org/wiki/File:Pliny_Upham%27s_Patent_Drawing_for_a_Pneumatic_Forcing_Pump_-_DPLA_-_5f65e0dae1f58f0b14ceaa30d2aa5fdf.jpg" },
  { title: "Bricklayer (1929)", by: "Edvard Munch", licence: "public domain", licenceHref: PD, via: "Wikimedia Commons", href: "https://commons.wikimedia.org/wiki/File:Munch_-_Bricklayer,_1929,_MM.M.00967.jpg" },
  { title: "Bricks Wall", by: "Jonas Nilsson Lee", licence: "CC0", licenceHref: "https://creativecommons.org/publicdomain/zero/1.0/", via: "StockSnap", href: "https://stocksnap.io/photo/bricks-wall-4YCB0VAY1L" },
];
const RIDER = "o"; // the mark sits on this block

const LINKS = [
  { href: "/", label: "home" },
  { href: "/coins", label: "coins" },
  { href: "/launch", label: "launch a coin" },
  { href: "/#how", label: "how it works" },
  { href: "/#faq", label: "questions" },
];

export function SiteFooter() {
  return (
    <footer className={`on-paper ${s.footer}`}>
      <BrickCourse rows={1} count={96} size="small" className={s.course} />
      <div className={`wrap ${s.inner}`}>
        <div className={s.mark} role="img" aria-label="build on poomp">
          {LINES.map((line, l) => (
            <span key={l} className={s.line} aria-hidden="true" style={{ flexGrow: line.reduce((a, w) => a + w.word.length, 0) }}>
              {line.map((w) => (
                <span key={w.word} className={s.word} style={{ flexGrow: w.word.length }}>
                  {w.word.split("").map((letter, k) => (
                    <span key={k} className={s.block} style={{ "--h": w.heights[k] } as CSSProperties}>
                      {letter === RIDER ? <span className={s.rider}><BrickMark size={96} /></span> : null}
                      {letter}
                    </span>
                  ))}
                </span>
              ))}
            </span>
          ))}
        </div>

        <nav aria-label="Footer">
          <ul className={s.links}>
            {LINKS.map((link) => <li key={link.href}>{link.href.includes("#") ? <Link className="link" href={link.href}>{link.label}</Link> : <NavLink className="link" href={link.href}>{link.label}</NavLink>}</li>)}
          </ul>
        </nav>

        <div className={s.last}>
          <div className={s.notes}>
            <p>independent project. not affiliated with pump.fun.</p>
            <p className="muted">devnet preview. nothing here is live on mainnet. the brick is doing its best.</p>
          </div>
          <Link className="button" data-tone="ink" href="/launch">launch a coin</Link>
        </div>

        {/* Credits for the found pictures on the home page (public/pictures/credits.json). */}
        <p className={`small ${s.credits}`}>
          pictures on the home page, shown in greyscale with our eyes on top:{" "}
          {CREDITS.map((c, n) => (
            <span key={c.href}>
              <a className="link-plain" href={c.href}>{c.title}</a>, {c.by}, <a className="link-plain" href={c.licenceHref}>{c.licence}</a>, via {c.via}{n < CREDITS.length - 1 ? "; " : "."}
            </span>
          ))}
        </p>
      </div>
    </footer>
  );
}
