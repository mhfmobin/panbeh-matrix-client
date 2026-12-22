// HEIC/HEIF photos (iPhones, recent Android cameras): no engine we run in but iOS' (Chromium, Android's WebView, Electron)
// decodes them, so libheif does, as wasm, loaded the first time one turns up.
import { svgViewable } from "./svg.ts";

/** By the file's own header (its ftyp brands), not its name or stated type: pickers and other clients often give none.
 *  AVIF shares the container and browsers decode it, so it doesn't count. */
export function isHeic(head: Uint8Array) {
  if (head.length < 16 || String.fromCharCode(...head.subarray(4, 8)) !== "ftyp") return false;
  const end = Math.min(new DataView(head.buffer, head.byteOffset).getUint32(0), head.length);
  const brands: string[] = [];
  for (let i = 8; i + 4 <= end; i += 4) if (i !== 12) brands.push(String.fromCharCode(...head.subarray(i, i + 4))); // 12: minor version
  return brands.some((b) => /^he[iv][cxms]$/.test(b)) && !brands.includes("avif");
}

export const isHeicBlob = async (b: Blob) => isHeic(new Uint8Array(await b.slice(0, 64).arrayBuffer()));

type HeifImage = { get_width(): number; get_height(): number; display(d: ImageData, cb: (d: ImageData | null) => void): void; free(): void };
type LibHeif = { HeifDecoder: new () => { decode(b: Uint8Array): HeifImage[] } };
let lib: Promise<LibHeif> | undefined;

/** The primary image, upright (libheif applies the file's rotation and mirroring). */
async function heicBitmap(b: Blob): Promise<ImageBitmap> {
  // @ts-expect-error the bundle ships no types for its .mjs (wasm inlined: one lazy chunk, no extra fetch path)
  lib ??= import("libheif-js/libheif-wasm/libheif-bundle.mjs").then((m: { default: () => LibHeif }) => m.default());
  const images = new (await lib).HeifDecoder().decode(new Uint8Array(await b.arrayBuffer()));
  try {
    const im = images[0];
    if (!im) throw new Error("not a HEIC image");
    const data = new ImageData(im.get_width(), im.get_height());
    await new Promise<void>((res, rej) => im.display(data, (d) => (d ? res() : rej(new Error("HEIC decode failed")))));
    return await createImageBitmap(data);
  } finally {
    for (const im of images) im.free();
  }
}

/** createImageBitmap that also takes HEIC. */
export const decodeImage = async (b: Blob) => (await isHeicBlob(b) ? heicBitmap(b) : createImageBitmap(b));

/** A HEIC as a JPEG anything can show; an SVG cleaned and typed (svg.ts); other images as they are. */
export async function viewable(b: Blob): Promise<Blob> {
  if (!await isHeicBlob(b)) return (await svgViewable(b)) ?? b;
  const bmp = await heicBitmap(b);
  const c = Object.assign(document.createElement("canvas"), { width: bmp.width, height: bmp.height });
  c.getContext("2d")!.drawImage(bmp, 0, 0);
  bmp.close();
  const out = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.92));
  if (!out) throw new Error("HEIC convert failed");
  return out;
}
