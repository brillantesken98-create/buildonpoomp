// What the upload route does to a picture before it is stored: the type is read from the bytes, the
// picture is decoded and written out again by sharp (which drops EXIF, colour profiles, comments and
// anything hidden after the image data), and it is scaled down to fit 1024 by 1024. The stored bytes are
// always the server's own encoding, never the client's file. A 96 px still thumbnail is made from them too.
import "server-only";
import sharp from "sharp";
import { META, sniffImageType } from "@/lib/metadata-rules";

export type CleanImage = {
  bytes: Buffer; type: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  /** A small still WebP (first frame, 96 px square) for lists, so the board never loads the full pictures. */
  thumb: Buffer;
};
export const THUMB_SIDE = 96;
const MAX_SIDE = 1024;
const MAX_PIXELS = 40_000_000; // decoded size limit, all frames together
const MAX_FRAMES = 150;

export class ImageError extends Error {}

export async function cleanImage(input: Uint8Array): Promise<CleanImage> {
  if (input.length === 0) throw new ImageError("The image is empty.");
  if (input.length > META.imageBytes) throw new ImageError("The image is over the 4.0 MB limit.");
  const type = sniffImageType(input);
  if (!type) throw new ImageError("That file is not a PNG, JPEG, GIF or WebP, whatever its name says.");
  const animated = type === "image/gif" || type === "image/webp";
  try {
    const source = sharp(input, { animated, limitInputPixels: MAX_PIXELS, failOn: "error", sequentialRead: true });
    const meta = await source.metadata();
    if (!meta.width || !meta.height) throw new ImageError("The image has no size.");
    if ((meta.pages ?? 1) > MAX_FRAMES) throw new ImageError(`The animation has more than ${MAX_FRAMES} frames.`);
    const frameHeight = meta.pageHeight ?? meta.height;
    let out = source.rotate(); // bake in the EXIF orientation, since the EXIF itself is dropped
    if (meta.width > MAX_SIDE || frameHeight > MAX_SIDE) out = out.resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true });
    const bytes = await (type === "image/png" ? out.png({ compressionLevel: 9 })
      : type === "image/jpeg" ? out.jpeg({ quality: 88, mozjpeg: true })
        : type === "image/gif" ? out.gif()
          : out.webp({ quality: 88 })).toBuffer();
    if (bytes.length > META.imageBytes) throw new ImageError("The image is still over 4.0 MB after it was re-encoded. Use a smaller one.");
    if (sniffImageType(bytes) !== type) throw new ImageError("The image could not be re-encoded.");
    const thumb = await sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: "error" }).resize({ width: THUMB_SIDE, height: THUMB_SIDE, fit: "cover" }).webp({ quality: 80 }).toBuffer();
    return { bytes, type, thumb };
  } catch (error) {
    if (error instanceof ImageError) throw error;
    throw new ImageError("The image could not be read. It may be damaged, or too large once decoded.");
  }
}
