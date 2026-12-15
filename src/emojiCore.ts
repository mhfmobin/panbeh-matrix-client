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
