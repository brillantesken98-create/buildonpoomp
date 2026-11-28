// Renders the X profile picture and banner for poomp.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
await sharp(await readFile(at("./src/x-avatar.svg")), { density: 144 }).resize(800, 800).png().toFile(at("./out/x-avatar.png"));
await sharp(await readFile(at("./src/x-banner.svg")), { density: 144 }).resize(1500, 500).png().toFile(at("./out/x-banner.png"));
console.log("ok");
