// Renders poomp's memes: every src/meme-*.svg becomes a 1200px png in out/, ready to post.
// Name one or more to render only those: node meme.mjs meme-drake
// The text is set in system fonts, so a render on another machine can differ. Check the png before posting.
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const only = process.argv.slice(2).map((n) => n.replace(/\.svg$/, "") + ".svg");
const all = (await readdir(at("./src"))).filter((n) => n.startsWith("meme-") && n.endsWith(".svg"));
for (const name of only.length ? only : all) {
  const out = name.replace(/\.svg$/, ".png");
  await sharp(await readFile(at(`./src/${name}`)), { density: 288 }).resize({ width: 1200 }).png().toFile(at(`./out/${out}`));
  console.log(out);
}
