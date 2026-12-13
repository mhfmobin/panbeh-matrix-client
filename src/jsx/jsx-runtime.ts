import { Fragment } from "react";
import * as rt from "react/jsx-runtime";
import { EMOJI_CACHE } from "../mediaCache.ts";

/* Apple's emoji wherever text is shown: this is the app's JSX runtime (vite.config's jsxImportSource), and it swaps each
   emoji in an element's text for Apple's picture. The 1,908 without a skin tone ship inside the app (public/assets/
   emoji-apple-16, made by tools/emoji-webp.py), so they show with no internet; skin-tone ones and the big ones for
   emoji-only messages are fetched from jsDelivr the first time they're shown. Message HTML and the
   text boxes (EmoteInput) use emojiSplit / emojiImg themselves. A picture that doesn't load (offline, or an emoji newer
   than Apple's set) becomes the system's emoji, drawn into an SVG. Plain <input>s and native text stay the system's.
   Each fetched picture is then kept in the app's own storage, as the WebView's HTTP cache is too small to hold them (Android's
   is ~20 MB): they were fetched again and again. */

let RE: RegExp | null = null;
try { RE = new RegExp("(\\p{RGI_Emoji})", "v"); } catch { /* an old WebView without the v flag: system emoji */ }

// emoji with no picture (a 404 while online): drawn by the system from then on, without asking again
export const missing = new Set<string>();
// emoji not in the app's own set (skin tones, newer ones): from jsDelivr from then on
const notBundled = new Set<string>();
const BUNDLED = (import.meta.env?.BASE_URL ?? "/") + "assets/emoji-apple-16/";

const fallback = (u: string) => "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><text x="10" y="16.5" font-size="16" text-anchor="middle">${u}</text></svg>`);

// CDN URL → a blob URL of the kept copy; `gone`: ones the CDN doesn't have (newer than Apple's set), kept as their 404
const ready = new Map<string, string>(), gone = new Set<string>();
const saving = new Set<string>(), queue: string[] = [];
let running = 0;
// all kept ones read at start, in one go (not in Android's background service, which shows nothing), then swapped into
// the emoji already on screen; only the src changes, as in the error handler below
const warm = (new URLSearchParams(location.search).has("headless") ? Promise.resolve() : caches.open(EMOJI_CACHE).then((c) => c.matchAll())
  .then((rs) => Promise.all(rs.map(async (r) => { if (r.status === 404) gone.add(r.url); else if (r.url) ready.set(r.url, URL.createObjectURL(await r.blob())); })))
  .then(() => { for (const i of document.querySelectorAll<HTMLImageElement>("img.emoji")) { const b = ready.get(i.src); if (b) i.src = b; } }))
  .catch(() => {}); // no Cache API here (insecure origin): HTTP cache only

/** Keeps the picture at `url` (a CDN one) on the device: from the next render on, the emoji comes from there. */
export function keep(url: string) {
  if (!url.startsWith("https://") || ready.has(url) || gone.has(url) || saving.has(url)) return;
  saving.add(url);
  queue.push(url);
  pump();
}

// a few at a time: the picker's ~1,900 at once froze the page
function pump() {
  while (running < 6 && queue.length) {
    const url = queue.shift()!;
    running++;
    void save(url).catch(() => {}).finally(() => { saving.delete(url); running--; pump(); });
  }
}

async function save(url: string) {
  await warm;
  if (ready.has(url) || gone.has(url)) return;
  // jsDelivr allows any origin; mostly an HTTP-cache hit by now. The timeout: a filtered request hangs, holding its slot
  const res = await fetch(url, { mode: "cors", signal: AbortSignal.timeout(20000) });
  if (!res.ok && res.status !== 404) return;
  const blob = await res.clone().blob();
  await (await caches.open(EMOJI_CACHE)).put(url, res);
  if (res.ok) ready.set(url, URL.createObjectURL(blob)); else gone.add(url);
}

// iamcal's file names drop an FE0F that the emoji doesn't need (it shows as emoji anyway)
const fileName = (u: string) =>
  [...u.replace(/(\p{Emoji_Presentation})\uFE0F/gu, "$1")].map((c) => c.codePointAt(0)!.toString(16).padStart(4, "0")).join("-");

/** The app's own picture, unless it's known not to have one. `big`: the 160px picture, for emoji-only messages (.jumbo),
    which 64px leaves blurry; it's only in iamcal's git repo, pinned here to v16.0.0's commit, and falls back to the 64px. */
export const emojiUrl = (u: string, big = false): string => {
  if (missing.has(u)) return fallback(u);
  if (!big && !notBundled.has(u)) return BUNDLED + fileName(u) + ".webp";
  const cdn = (big
    ? "https://cdn.jsdelivr.net/gh/iamcal/emoji-data@2771d0b1b3af25c069086e68e38f901c3dda8bdf/img-apple-160/"
    : "https://cdn.jsdelivr.net/npm/emoji-datasource-apple@16.0.0/img/apple/64/") + fileName(u) + ".png";
  if (gone.has(cdn)) return big ? emojiUrl(u) : fallback(u);
  return ready.get(cdn) ?? cdn;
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
  else if (i.src.includes("/emoji-apple-16/")) { notBundled.add(i.alt); i.src = emojiUrl(i.alt); watch(i); } // a skin tone: jsDelivr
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
