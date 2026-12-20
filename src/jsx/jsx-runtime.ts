import { Fragment } from "react";
import * as rt from "react/jsx-runtime";
import { EMOJI_CACHE } from "../mediaCache.ts";
import { CDN_160, EMOJI_RE as RE, PACK_CACHE, PACK_KEY, bundledUrl, cdnUrl, fallbackUrl as fallback, fileName, packEntries, packIndexLength } from "../emojiCore.ts";

/* Apple's emoji wherever text is shown: this is the app's JSX runtime (vite.config's jsxImportSource), and it swaps each
   emoji in an element's text for Apple's picture. The 1,908 without a skin tone ship inside the app (public/assets/
   emoji-apple-16, 96px, made by tools/emoji-webp.py), so they show with no internet and with no wait; skin-tone ones come
   from the Emojis pack (Settings → Offline packs, emojiPack.ts) when it's on the device, else from jsDelivr. The emoji
   keyboard and emoji-only messages show the 160px ones once they're on the device: all at once from the pack, or one by
   one from jsDelivr, fetched in the background as they're shown (the keyboard's skin tones too, before they're picked). Message HTML and the
   text boxes (EmoteInput) use emojiSplit / emojiImg themselves. A picture that doesn't load (offline, or an emoji newer
   than Apple's set) becomes the system's emoji, drawn into an SVG. Plain <input>s and native text stay the system's.
   Each fetched picture is then kept in the app's own storage, as the WebView's HTTP cache is too small to hold them (Android's
   is ~20 MB): they were fetched again and again. */

// emoji with no picture (a 404 while online): drawn by the system from then on, without asking again
export const missing = new Set<string>();
// emoji not in the app's own set (skin tones, newer ones): from jsDelivr from then on
const notBundled = new Set<string>();

// CDN URL → a blob URL of the kept copy; `gone`: ones the CDN doesn't have (newer than Apple's set), kept as their 404
const ready = new Map<string, string>(), gone = new Set<string>();
const saving = new Set<string>(), queue: string[] = [];
// ones that didn't come (offline, or jsDelivr filtered): not asked for again until the device is back online
const failed = new Set<string>();
addEventListener("online", () => failed.clear());
let running = 0;
// the Emojis pack, once it's on the device: the file, and where each emoji's picture is in it (file name → [start, end))
let pack: { file: Blob; at: Map<string, [number, number]> } | null = null;
const packUrls = new Map<string, string>(); // a picture's blob URL, made the first time it's shown

/** The emoji's 160px picture from the pack, if the pack is here and has it. */
function fromPack(u: string) {
  if (!pack) return undefined;
  const n = fileName(u);
  let url = packUrls.get(n);
  if (!url) {
    const r = pack.at.get(n);
    if (!r) return undefined;
    packUrls.set(n, url = URL.createObjectURL(pack.file.slice(r[0], r[1], "image/webp")));
  }
  return url;
}

/** Uses `file` as the Emojis pack (null: none), and moves the big emoji on screen to it. A removed pack's pictures
 *  aren't revoked: a sticker the photo editor placed may still show one. */
export async function setEmojiPack(file: Blob | null) {
  let next: typeof pack = null;
  if (file) {
    const n = packIndexLength(new Uint8Array(await file.slice(0, 8).arrayBuffer()));
    if (n === null) throw new Error("not an emoji pack");
    next = { file, at: packEntries(await file.slice(8, 8 + n).text(), n) };
  }
  pack = next;
  packUrls.clear();
  refreshBig();
}

// the emoji that want the 160px picture (emojiUrl's `big`): the keyboard's grid and skin-tone bubble, emoji-only messages
const BIG = ".emoji-grid img.emoji, .tone-picker img.emoji, .jumbo img.emoji";
/** Gives the big emoji on screen their best picture now (the pack's, or a kept one), not at their next render;
    only the src changes, as in the error handler below. */
function refreshBig() {
  for (const i of document.querySelectorAll<HTMLImageElement>(BIG)) {
    const now = i.getAttribute("src") ?? "";
    if (!i.alt || now.startsWith("data:")) continue; // the system's emoji: there's no picture for it
    const best = emojiUrl(i.alt, true);
    if (best !== now) i.src = best;
  }
}

// all kept ones read at start, in one go (not in Android's background service, which shows nothing), then swapped into
// the emoji already on screen; only the src changes, as in the error handler below. The pack is opened alongside.
const headless = new URLSearchParams(location.search).has("headless");
const warm = (headless ? Promise.resolve() : Promise.all([
  caches.open(EMOJI_CACHE).then((c) => c.matchAll())
    .then((rs) => Promise.all(rs.map(async (r) => { if (r.status === 404) gone.add(r.url); else if (r.url) ready.set(r.url, URL.createObjectURL(await r.blob())); }))),
  caches.open(PACK_CACHE).then((c) => c.match(PACK_KEY)).then(async (r) => { if (r) await setEmojiPack(await r.blob()); }).catch(() => {}),
]).then(() => {
  for (const i of document.querySelectorAll<HTMLImageElement>("img.emoji")) { const b = ready.get(i.src); if (b) i.src = b; }
  refreshBig();
}))
  .catch(() => {}); // no Cache API here (insecure origin): HTTP cache only

/** Keeps the picture at `url` (a CDN one) on the device: from the next render on, the emoji comes from there. */
export function keep(url: string) {
  if (!url.startsWith("https://") || ready.has(url) || gone.has(url) || saving.has(url) || failed.has(url)) return;
  saving.add(url);
  queue.push(url);
  pump();
}

// a few at a time: the picker's ~1,900 at once froze the page
function pump() {
  while (running < 6 && queue.length) {
    const url = queue.shift()!;
    running++;
    void save(url).catch(() => {}).finally(() => { saving.delete(url); if (!ready.has(url) && !gone.has(url)) failed.add(url); running--; pump(); });
  }
  if (!running && !queue.length) refreshBig(); // a batch is kept: the keyboard's emoji turn sharp without reopening it
}

async function save(url: string) {
  await warm;
  if (ready.has(url) || gone.has(url)) return;
  if (pack && url.startsWith(CDN_160) && pack.at.has(url.slice(CDN_160.length, -4))) return; // the pack has it
  // jsDelivr allows any origin; mostly an HTTP-cache hit by now. The timeout: a filtered request hangs, holding its slot
  const res = await fetch(url, { mode: "cors", signal: AbortSignal.timeout(20000) });
  if (!res.ok && res.status !== 404) return;
  const blob = await res.clone().blob();
  await (await caches.open(EMOJI_CACHE)).put(url, res);
  if (res.ok) ready.set(url, URL.createObjectURL(blob)); else gone.add(url);
}

/** The app's own picture, unless it's known not to have one. `big` (the emoji keyboard and emoji-only messages, .jumbo):
    the 160px picture once it's on the device (the pack's, or one kept), and the app's own 96px one until then, so nothing
    waits on jsDelivr; without the pack, the 160px one is fetched and kept in the background. It's only in iamcal's git
    repo, pinned here to v16.0.0's commit. */
export const emojiUrl = (u: string, big = false): string => {
  if (missing.has(u)) return fallback(u);
  if (big) {
    const packed = fromPack(u);
    if (packed) return packed;
    const sharp = cdnUrl(u, true), kept = ready.get(sharp);
    if (kept) return kept;
    keep(sharp);
  }
  if (!notBundled.has(u)) return bundledUrl(u);
  const packed = fromPack(u); // a skin tone: the pack has those too
  if (packed) return packed;
  const cdn = cdnUrl(u, big);
  if (gone.has(cdn)) return big ? emojiUrl(u) : fallback(u);
  return ready.get(cdn) ?? cdn;
};

/** Fetches and keeps the emoji's 160px picture in the background, unless the pack has it: the keyboard's skin tones,
 *  so they're sharp, and there without the internet, before they're picked. */
export function prefetch(u: string) {
  if (!pack?.at.has(fileName(u))) keep(cdnUrl(u, true));
}

/** The 160px picture, from the pack, kept or from jsDelivr: for the photo editor's stickers, which wait up to 3s for it. */
export const bigUrl = (u: string): string => {
  const cdn = cdnUrl(u, true);
  return fromPack(u) ?? ready.get(cdn) ?? (gone.has(cdn) ? emojiUrl(u) : cdn);
};

// every element's text goes through this on every render: the same names, times and labels again and again
const splits = new Map<string, string[]>();

/** `s` cut into text and emoji: the odd parts are emoji. Don't change the array: it's shared. */
export const emojiSplit = (s: string): string[] => {
  if (s.length > 500) return RE?.test(s) ? s.split(RE) : [s]; // long ones (message HTML) rarely repeat
  let p = splits.get(s);
  if (!p) {
    p = RE?.test(s) ? s.split(RE) : [s];
    if (splits.size >= 5000) splits.clear(); // ponytail: wholesale clear, an LRU if the refill shows up in a trace
    splits.set(s, p);
  }
  return p;
};

/** An emoji's picture for DOM the app builds itself; `alt` is the emoji, so copying the text keeps it. */
export const emojiImg = (u: string, big = false) => {
  const i = Object.assign(document.createElement("img"), { className: "emoji", src: emojiUrl(u, big), alt: u, draggable: false });
  watch(i);
  return i;
};

/** A picture still loading after 3s (jsDelivr filtered: the request hangs rather than failing) shows the app's own one
    (a big one) or the system's emoji meanwhile, and becomes the fetched one if it arrives after all. */
export function watch(i: HTMLImageElement | null) {
  if (!i || i.complete || !i.src.startsWith("https://cdn.")) return;
  const url = i.src;
  setTimeout(() => {
    if (i.complete || i.src !== url || !i.isConnected) return;
    const fb = url.includes("/img-apple-160/") ? emojiUrl(i.alt) : fallback(i.alt), late = new Image();
    late.onload = () => { if (i.src === fb) i.src = url; };
    late.src = url;
    i.src = fb;
  }, 3000);
}

document.addEventListener("error", (e) => {
  const i = e.target;
  // only the src changes, never the DOM, so it's safe on the images React made too
  if (!(i instanceof HTMLImageElement && i.classList.contains("emoji") && !i.src.startsWith("data:"))) return;
  if (i.src.includes("/img-apple-160/")) i.src = emojiUrl(i.alt); // the app's 64px one next
  else if (i.src.includes("/emoji-apple-16/")) { notBundled.add(i.alt); i.src = emojiUrl(i.alt); watch(i); } // a skin tone: the pack or jsDelivr
  else { if (navigator.onLine) missing.add(i.alt); i.src = fallback(i.alt); }
}, true);

// one shown from the CDN: keep it
document.addEventListener("load", (e) => {
  const i = e.target;
  if (i instanceof HTMLImageElement && i.classList.contains("emoji")) keep(i.src);
}, true);

const SKIP = new Set(["textarea", "option", "title", "style", "script", "pre", "code", "text", "tspan"]);

function emojify(c: unknown, big: boolean, i = 0): unknown {
  if (typeof c === "string") {
    const parts = emojiSplit(c);
    if (parts.length === 1) return c;
    // keyed, in case `c` sits in a list
    return rt.jsxs(Fragment, { children: parts.map((p, j) => (j % 2 ? rt.jsx("img", { className: "emoji", src: emojiUrl(p, big), alt: p, draggable: false, ref: watch }) : p)) }, "\0e" + i);
  }
  if (!Array.isArray(c)) return c;
  const m = c.map((x, j) => emojify(x, big, j));
  return m.some((x, j) => x !== c[j]) ? m : c;
}

export function withEmoji(type: unknown, props: any) {
  if ((type === Fragment || (typeof type === "string" && !SKIP.has(type))) && props.children != null) {
    const children = emojify(props.children, / jumbo\b/.test(props.className));
    if (children !== props.children) return { ...props, children };
  }
  return props;
}

export { Fragment };
export const jsx: typeof rt.jsx = (type, props, key) => rt.jsx(type, withEmoji(type, props), key);
export const jsxs: typeof rt.jsxs = (type, props, key) => rt.jsxs(type, withEmoji(type, props), key);
