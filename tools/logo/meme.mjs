// Renders poomp's memes: every src/meme-*.svg becomes a 1200px png in out/, ready to post.
// The text is set in system fonts, so a render on another machine can differ. Check the png before posting.
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const names = (await readdir(at("./src"))).filter((n) => n.startsWith("meme-") && n.endsWith(".svg"));
for (const name of names) {
  const out = name.replace(/\.svg$/, ".png");
  await sharp(await readFile(at(`./src/${name}`)), { density: 288 }).resize({ width: 1200 }).png().toFile(at(`./out/${out}`));
  console.log(out);
}
