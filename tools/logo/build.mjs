// Optimises the logo SVG and renders the icon sizes the site needs.
import { readFile, writeFile } from "node:fs/promises";
import { optimize } from "svgo";
import sharp from "sharp";
import { fileURLToPath } from "node:url";

const src = await readFile(new URL("./src/brick.svg", import.meta.url), "utf8");
const { data } = optimize(src, { multipass: true, plugins: ["preset-default"] });
await writeFile(new URL("./out/brick.svg", import.meta.url), data);
for (const size of [16, 32, 48, 180, 192, 512]) {
  await sharp(Buffer.from(data), { density: 384 }).resize(size, size).png().toFile(fileURLToPath(new URL(`./out/brick-${size}.png`, import.meta.url)));
}
console.log(`svg ${src.length} -> ${data.length} bytes`);
