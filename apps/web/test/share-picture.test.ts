// The share picture: a link to any page of the site unfurls (on X, Telegram, Discord, Slack) with the one 1200x630
// picture app/opengraph-image.tsx draws.
//
// Next.js merges metadata shallowly: a page or layout that names its own `openGraph` or `twitter` replaces the parent's
// object whole, and the picture the root takes from the file convention goes with it. Home did that, so links to home,
// /launch and /coins showed no picture. The first cases hold home to passing the picture on; the last ones read every
// page and layout under app/ and fail on one that names its own openGraph or twitter without naming images.
//
// Run from apps/web (as `npm test` does): paths below are relative to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import type { ResolvedMetadata } from "next";
import { alt, contentType, size } from "../app/opengraph-image";
import { generateMetadata as homeMetadata } from "../app/(site)/page";

// What the root hands down, as Next.js resolves the file convention: the address made absolute through metadataBase
// with the build's hash, then the file's own alt, type and size.
const PICTURE = [{ url: "https://buildonpoomp.fun/opengraph-image?f98d6218c5cd5ffd", alt, type: contentType, width: size.width, height: size.height }];
const parentWith = (openGraph: object | null) => Promise.resolve({ openGraph } as unknown as ResolvedMetadata);

test("the share picture is the 1200x630 PNG, with its alt", () => {
  assert.deepEqual(size, { width: 1200, height: 630 });
  assert.equal(contentType, "image/png");
  assert.ok(alt.trim().length > 0, "the picture has an alt");
});

test("home passes the root's share picture on to its own openGraph and twitter, and keeps its own words", async () => {
  const meta = await homeMetadata({}, parentWith({ images: PICTURE }));
  assert.deepEqual(meta.openGraph?.images, PICTURE, "og:image, with its size, type and alt");
  assert.deepEqual(meta.twitter?.images, PICTURE, "twitter:image, with its size, type and alt");
  // the page, openGraph and twitter still say the same title and description, and the address is still home
  const title = (meta.title as { absolute: string }).absolute;
  assert.ok(title.length > 0 && typeof meta.description === "string" && meta.description.length > 0);
  assert.deepEqual([meta.openGraph?.title, meta.twitter?.title], [title, title]);
  assert.deepEqual([meta.openGraph?.description, meta.twitter?.description], [meta.description, meta.description]);
  assert.equal((meta.openGraph as { url?: string }).url, "/");
  assert.deepEqual(meta.alternates, { canonical: "/" });
  assert.equal((meta.twitter as { card?: string }).card, "summary_large_image");
  // with no picture above it, home names none instead of failing
  const bare = await homeMetadata({}, parentWith(null));
  assert.deepEqual([bare.openGraph?.images, bare.twitter?.images], [undefined, undefined]);
});

// ---- every page and layout ------------------------------------------------------------------------------------------
/** The files Next.js reads metadata from. */
const METADATA_FILE = /^(page|layout|not-found|global-not-found|forbidden|unauthorized)\.(tsx|ts|jsx|js)$/;
/** A picture file in a folder fills in the picture after that folder's own metadata (app/layout.tsx and app/opengraph-image.tsx). */
const PICTURE_FILE = /^(opengraph|twitter)-image\.(tsx|ts|jsx|js|png|jpe?g|gif)$/;

function metadataFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) metadataFiles(path, out);
    else if (METADATA_FILE.test(entry.name)) out.push(path);
  }
  return out;
}
const holdsPicture = (dir: string) => readdirSync(dir).some((name) => PICTURE_FILE.test(name));

/** Every `openGraph` and `twitter` object a file names, and those of them with no `images` in them. */
function pictureCheck(source: string, name = "x.tsx"): { named: string[]; dropped: string[] } {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const key = (n: ts.Node) => (ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : null);
  const named: string[] = [];
  const dropped: string[] = [];
  const visit = (node: ts.Node) => {
    const k = ts.isPropertyAssignment(node) ? key(node.name) : null;
    if (ts.isPropertyAssignment(node) && (k === "openGraph" || k === "twitter")) {
      const where = `${k} (line ${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1})`;
      named.push(where);
      // Only an object written out here can be read: a value from elsewhere is not taken on trust.
      const value = node.initializer;
      const hasImages = ts.isObjectLiteralExpression(value) && value.properties.some((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && key(p.name) === "images");
      if (!hasImages) dropped.push(where);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { named, dropped };
}

test("no page or layout drops the share picture: one that names its own openGraph or twitter names images too", () => {
  const files = metadataFiles("app");
  const home = join("app", "(site)", "page.tsx");
  assert.ok(files.includes(home), "the walk reached home");
  assert.deepEqual(pictureCheck(readFileSync(home, "utf8"), home).named.map((w) => w.split(" ")[0]), ["openGraph", "twitter"], "home still names both, so the check below reads them");
  for (const path of files) {
    if (holdsPicture(dirname(path))) continue;
    assert.deepEqual(pictureCheck(readFileSync(path, "utf8"), path).dropped, [], `${path}: this replaces the root's object and drops the share picture. Name images in it (see app/(site)/page.tsx).`);
  }
});

test("seeded failures: an openGraph or twitter with no images is caught, and one that names them passes", () => {
  assert.deepEqual(pictureCheck('export const metadata = { openGraph: { title: "a" }, twitter: { card: "summary_large_image" } };').dropped, ["openGraph (line 1)", "twitter (line 1)"]);
  assert.deepEqual(pictureCheck('export const metadata = { "openGraph": { url: "/" } };').dropped, ["openGraph (line 1)"]);
  assert.deepEqual(pictureCheck("export const metadata = { openGraph: shared };").dropped, ["openGraph (line 1)"], "a value from elsewhere is not taken on trust");
  assert.deepEqual(pictureCheck("const images = [];\nexport async function generateMetadata() {\n  return { openGraph: { title, images }, twitter: { images: shared } };\n}").dropped, []);
  assert.deepEqual(pictureCheck('export const metadata = { title: "a", description: "b" };').named, [], "a page that names neither inherits the root's, picture included");
});
