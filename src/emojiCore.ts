/* Apple emoji pictures without the DOM: where each emoji's picture is, and which addresses are the app's own emoji ones.
   jsx-runtime.ts shows them; Message.tsx's last sanitizer pass keeps only these addresses on an <img>. emojiCore.test.ts
   checks them against the bundled files. */

/** Each emoji on its own (the v flag's RGI_Emoji); null in an old WebView without the v flag: the system's emoji there. */
export const EMOJI_RE: RegExp | null = (() => {
  try { return new RegExp("(\\p{RGI_Emoji})", "v"); } catch { return null; }
})();

/** The app's own pictures: the 1,908 emoji without a skin tone, made by tools/emoji-webp.py. */
export const BUNDLED_DIR = "assets/emoji-apple-16/";
const BASE: string = import.meta.env?.BASE_URL ?? "/";
export const BUNDLED = BASE + BUNDLED_DIR;
export const CDN_64 = "https://cdn.jsdelivr.net/npm/emoji-datasource-apple@16.0.0/img/apple/64/";
/** 160px, for emoji-only messages; only in iamcal's git repo, pinned to v16.0.0's commit */
export const CDN_160 = "https://cdn.jsdelivr.net/gh/iamcal/emoji-data@2771d0b1b3af25c069086e68e38f901c3dda8bdf/img-apple-160/";

/** The picture's file name (no extension): iamcal's names drop an FE0F that the emoji doesn't need (it shows as emoji anyway). */
export const fileName = (u: string) =>
  [...u.replace(/(\p{Emoji_Presentation})️/gu, "$1")].map((c) => c.codePointAt(0)!.toString(16).padStart(4, "0")).join("-");

export const bundledUrl = (u: string) => BUNDLED + fileName(u) + ".webp";
export const cdnUrl = (u: string, big = false) => (big ? CDN_160 : CDN_64) + fileName(u) + ".png";

/** The system's emoji, drawn into an SVG: for an emoji with no picture anywhere. */
export const fallbackUrl = (u: string) => "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><text x="10" y="16.5" font-size="16" text-anchor="middle">${u}</text></svg>`);

const OWN_FILE = new RegExp("^" + BUNDLED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[0-9a-f]{4,5}(?:-[0-9a-f]{4,5})*\\.webp$");

/** Whether `src` is an address emojiUrl gives (the app's own file, jsDelivr, a kept copy or the system's emoji):
 *  the only picture sources message HTML may carry. */
export const isEmojiSrc = (src: string) =>
  OWN_FILE.test(src) || src.startsWith("https://cdn.jsdelivr.net/") || src.startsWith("blob:") || src.startsWith("data:image/svg+xml,");

/* The Emojis pack (Settings → Offline packs, emojiPack.ts): every emoji's 160px picture, skin tones too (3,783), made by
   tools/emoji-webp.py into one file and downloaded from this repository at the commit that added it. Kept in the app's
   storage, apart from the media cache, so clearing that leaves it. */
export const PACK_CACHE = "panbeh-emoji-pack";
const PACK_COMMIT = "a7c9386e165b7caac965aef963cc7dab4f2b95a4";
/** Where it's downloaded from, in turn: jsDelivr's copy of GitHub, then GitHub itself. */
export const PACK_URLS = [
  `https://cdn.jsdelivr.net/gh/mhfmobin/panbeh-matrix-client@${PACK_COMMIT}/packs/emoji-apple-160.pack`,
  `https://raw.githubusercontent.com/mhfmobin/panbeh-matrix-client/${PACK_COMMIT}/packs/emoji-apple-160.pack`,
];
/** Its key in PACK_CACHE, whichever address it came from. */
export const PACK_KEY = PACK_URLS[1];
export const PACK_BYTES = 17617999;
export const PACK_SHA256 = "1b1d243e95a581305950e5955f4c7b3212944df5c72b7f564fc18d09edbc3f9f";

/** The pack's first 8 bytes: "PEJ1" and the length of the index that follows them; null when it isn't a pack. */
export function packIndexLength(head: Uint8Array): number | null {
  if (head.length < 8 || String.fromCharCode(...head.subarray(0, 4)) !== "PEJ1") return null;
  return new DataView(head.buffer, head.byteOffset, 8).getUint32(4, true);
}

/** The index (its JSON text, which follows the 8 bytes): each picture's file name and where it is in the pack, [start, end). */
export function packEntries(index: string, indexLength: number): Map<string, [number, number]> {
  const start = 8 + indexLength, at = new Map<string, [number, number]>();
  for (const [name, offset, length] of JSON.parse(index) as [string, number, number][]) at.set(name, [start + offset, start + offset + length]);
  return at;
}
