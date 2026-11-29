// Writes app/icon.svg and app/favicon.ico from poomp's small-size drawing (the same paths as components/brick-art.tsx,
// MarkArt simple). Run after changing the mark:  node scripts/make-icons.mjs [preview-dir]
// With a preview dir it also writes PNGs at 16, 32, 48 and 180px there, to look at.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = path.dirname(fileURLToPath(import.meta.url));
const BODY = "M-142-44C-142-70-128-84-104-84L80-86C92-86 100-80 100-68 100-56 106-48 118-48L124-48C134-48 142-40 142-30L140 50C140 72 126 84 104 84L-106 86C-128 86-142 74-142 52Z";
const LEFT = "M-142-44C-142-70-128-84-104-84L-8-85-2 85-106 86C-128 86-142 74-142 52Z";
const C = { white: "#fcfcfc", green: "#4ed290", outline: "#0c3630" };
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320">
  <g transform="translate(160 160) rotate(-32) scale(1.02)" stroke-linejoin="round" stroke-linecap="round">
    <path d="${BODY}" fill="${C.white}" stroke="${C.outline}" stroke-width="22"/>
    <path d="${LEFT}" fill="${C.green}"/>
    <path d="M-9-88-1 88" fill="none" stroke="${C.outline}" stroke-width="16"/>
    <path d="${BODY}" fill="none" stroke="${C.outline}" stroke-width="22"/>
    <circle cx="-68" cy="0" r="40" fill="${C.white}"/>
    <circle cx="-76" cy="8" r="24" fill="${C.outline}"/>
    <circle cx="62" cy="-2" r="34" fill="${C.outline}"/>
    <circle cx="70" cy="-10" r="14" fill="${C.white}"/>
  </g>
</svg>
`;
fs.writeFileSync(path.join(here, "../app/icon.svg"), svg);

const sizes = [16, 32, 48];
const pngs = await Promise.all(sizes.map((n) => sharp(Buffer.from(svg), { density: 384 }).resize(n, n).png().toBuffer()));
// An .ico is a small directory followed by the images; PNG entries are allowed.
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((n, i) => {
  const at = 6 + 16 * i;
  head.writeUInt8(n, at); head.writeUInt8(n, at + 1); head.writeUInt8(0, at + 2); head.writeUInt8(0, at + 3);
  head.writeUInt16LE(1, at + 4); head.writeUInt16LE(32, at + 6);
  head.writeUInt32LE(pngs[i].length, at + 8); head.writeUInt32LE(offset, at + 12);
  offset += pngs[i].length;
});
fs.writeFileSync(path.join(here, "../app/favicon.ico"), Buffer.concat([head, ...pngs]));

const out = process.argv[2];
if (out) {
  fs.mkdirSync(out, { recursive: true });
  for (const n of [16, 32, 48, 180]) await sharp(Buffer.from(svg), { density: 384 }).resize(n, n).png().toFile(path.join(out, `icon-${n}.png`));
  // The 16px one again, enlarged 12 times without smoothing, so each pixel can be seen.
  await sharp(pngs[0]).resize(192, 192, { kernel: "nearest" }).flatten({ background: "#ffffff" }).png().toFile(path.join(out, "icon-16-x12.png"));
  await sharp(pngs[0]).resize(192, 192, { kernel: "nearest" }).flatten({ background: "#202124" }).png().toFile(path.join(out, "icon-16-x12-dark.png"));
}
console.log("wrote app/icon.svg and app/favicon.ico");
