// The Emojis pack (Settings → Offline packs): every emoji's 160px picture, skin tones too, in one download, so the emoji
// keyboard, emoji-only messages and skin-tone emoji are sharp at once, also later without the internet. Without it they turn sharp one by one, as
// jsx-runtime.ts fetches each from jsDelivr when it's shown. The file (tools/emoji-webp.py) is checked against its
// SHA-256, kept in cache storage apart from the media cache, and handed to jsx-runtime.ts, whose emojiUrl uses it.
import { PACK_BYTES, PACK_CACHE, PACK_KEY, PACK_SHA256, PACK_URLS } from "./emojiCore.ts";
import { setEmojiPack } from "./jsx/jsx-runtime.ts";

export type EmojiPack = { downloaded: boolean; disk: number; bytes: number };

/** Whether this browser or WebView can keep it: the Cache API and a SHA-256 check need a secure origin. */
export const emojiPackSupported = () => typeof caches === "object" && !!crypto?.subtle;

export async function emojiPackStatus(): Promise<EmojiPack> {
  const r = await (await caches.open(PACK_CACHE)).match(PACK_KEY);
  const disk = r ? +(r.headers.get("content-length") ?? 0) || (await r.blob()).size : 0;
  return { downloaded: !!r, disk, bytes: PACK_BYTES };
}

// one download, shared by whoever shows it: leaving the page doesn't stop it, and coming back shows where it is
let on: { p: Promise<void>; percent: number; abort: AbortController } | null = null;
const watchers = new Set<(percent: number | null) => void>();
const tell = (p: number | null) => { for (const w of watchers) w(p); };

/** The download under way (0..100), or null. */
export const emojiPackPercent = () => on?.percent ?? null;
/** Calls `f` with the percent on every step, and null when the download ends (done, failed or cancelled). */
export function watchEmojiPack(f: (percent: number | null) => void) {
  watchers.add(f);
  return () => { watchers.delete(f); };
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** The pack from `url`, whole and checked. A request that stops sending for 20s (a filtered host hangs rather than
 *  failing) is given up, so the next address gets its turn. */
async function fetchPack(url: string, stop: AbortSignal, step: (bytes: number) => void): Promise<Blob> {
  const ac = new AbortController(), quit = () => ac.abort();
  stop.addEventListener("abort", quit);
  let idle = setTimeout(quit, 20000);
  try {
    const res = await fetch(url, { signal: ac.signal, cache: "no-store" });
    if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
    const parts: BlobPart[] = [], reader = res.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      clearTimeout(idle);
      idle = setTimeout(quit, 20000);
      parts.push(value as Uint8Array<ArrayBuffer>);
      step(got += value.length);
    }
    const file = new Blob(parts, { type: "application/octet-stream" });
    if (hex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())) !== PACK_SHA256) throw new Error("the emoji pack is damaged");
    return file;
  } finally {
    clearTimeout(idle);
    stop.removeEventListener("abort", quit);
  }
}

/** Starts the download, or joins the one under way. Rejects with "cancelled" after cancelEmojiPack(). */
export function downloadEmojiPack(): Promise<void> {
  if (on) return on.p;
  const d = { p: Promise.resolve(), percent: 0, abort: new AbortController() };
  on = d;
  tell(0);
  d.p = (async () => {
    let last: unknown;
    for (const url of PACK_URLS) {
      if (d.abort.signal.aborted) break;
      try {
        const file = await fetchPack(url, d.abort.signal, (n) => {
          const p = Math.min(99, Math.floor((n / PACK_BYTES) * 100));
          if (p !== d.percent) tell(d.percent = p);
        });
        await (await caches.open(PACK_CACHE)).put(PACK_KEY, new Response(file, { headers: { "content-type": "application/octet-stream", "content-length": String(file.size) } }));
        await setEmojiPack(file);
        return;
      } catch (e) {
        last = e;
      }
    }
    throw d.abort.signal.aborted ? new Error("cancelled") : last;
  })().finally(() => { on = null; tell(null); });
  return d.p;
}

export function cancelEmojiPack() { on?.abort.abort(); }

/** Deletes the pack: the emoji keyboard goes back to the app's own pictures (and the ones kept one by one). */
export async function deleteEmojiPack() {
  await caches.delete(PACK_CACHE);
  await setEmojiPack(null);
}
