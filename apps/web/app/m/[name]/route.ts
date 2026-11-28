// GET /m/<id>.json, /m/<id>.<png|jpg|gif|webp> and /m/<id>.t.webp: the immutable public files of a coin's
// metadata. The JSON is what pump.fun reads through the coin's metadata URI; the image is the server's own
// re-encoding of the upload; the .t.webp is a 96 px still of it for lists. Nothing here reads a cookie or sets one.
import { EXT_TYPE } from "@/lib/metadata-rules";
import { databaseConfigured } from "@/lib/server/db";
import { fileHeaders, readMetadataFile, type FileKind } from "@/lib/server/metadata";

const MISSING = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Content-Type": "text/plain; charset=utf-8" };
const notFound = () => new Response("not found\n", { status: 404, headers: MISSING });

export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const match = /^([0-9a-f]{32})\.(json|png|jpg|gif|webp|t\.webp)$/.exec(name);
  if (!match || !databaseConfigured()) return notFound();
  const [, id, ext] = match;
  const kind: FileKind = ext === "json" ? "json" : ext === "t.webp" ? "thumb" : "image";
  // The id is a hash of the stored contents and a file never changes, so the name itself is a strong validator.
  const etag = `"${id}.${ext}"`;
  const asked = request.headers.get("if-none-match");
  let file;
  try {
    file = await readMetadataFile(id, kind, kind === "image" ? EXT_TYPE[ext] : undefined);
  } catch {
    return new Response("the metadata store did not answer\n", { status: 503, headers: { ...MISSING, "Retry-After": "30" } });
  }
  if (!file) return notFound();
  if (asked && asked.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) {
    return new Response(null, { status: 304, headers: fileHeaders(file.contentType, null, `${id}.${ext}`, etag) });
  }
  return new Response(new Uint8Array(file.body), { headers: fileHeaders(file.contentType, file.body.length, `${id}.${ext}`, etag) });
}
