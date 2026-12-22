// Voice typing: on-device speech recognition (tinyasr). In the Android app it's SpeechPlugin.java; on the web, iOS and the
// desktop app the same engine as WebAssembly (speechWeb.ts). Its packs are downloaded on first use, each on its own:
// "voice" (the recognizer, needed) and "lid" (tells Persian from English; without it the switch above the button does).
// Recognized words arrive as tinyasr's events, which `Transcript` turns into the text to show. The same engine turns
// voice messages into text (transcribe()): their audio is fed to it instead of the microphone's.
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { Transcript, type Word } from "./transcript.ts";
import { RATE, pcmToBase64 } from "./pcm.ts";

export type PackId = "voice" | "lid";
/** bytes: the download's size; disk: what the pack takes once downloaded (0 before). */
export type SpeechPack = { id: PackId; bytes: number; disk: number; downloaded: boolean; downloading: boolean };
export type SpeechStatus = { available: boolean; listening: boolean; packs: SpeechPack[] };
export const packOf = (s: SpeechStatus, id: PackId) => s.packs.find((p) => p.id === id)!;

type Handle = { remove(): Promise<void> | void };
/** What both engines offer: SpeechPlugin.java's methods and events, and speechWeb.ts's. */
export interface SpeechEngine {
  status(): Promise<SpeechStatus>;
  download(p: { pack: PackId }): Promise<void>;
  cancelDownload(p: { pack: PackId }): Promise<void>;
  deleteModel(p: { pack: PackId }): Promise<void>;
  /** file: the audio comes from feed(), not the microphone; stop() then ends it once all that was fed is recognized. */
  start(p: { langs: string; startLang: string; detect: boolean; file?: boolean }): Promise<void>;
  /** A file recording's next audio: 16 kHz mono 16-bit samples, little-endian, as base64 (pcm.ts). */
  feed(p: { pcm: string }): Promise<void>;
  setLanguage(p: { lang: string }): Promise<void>;
  stop(): Promise<void>;
  /** Throws a file recording away, its queued audio too. */
  cancel(): Promise<void>;
  addListener(e: "speechProgress", f: (d: { pack: PackId; percent: number }) => void): Promise<Handle | PluginListenerHandle>;
  addListener(e: "speech", f: (d: { json: string; level: number }) => void): Promise<Handle | PluginListenerHandle>;
  addListener(e: "speechEnd", f: (d: { error?: string }) => void): Promise<Handle | PluginListenerHandle>;
}

const native = Capacitor.getPlatform() === "android";
// Always boxed: a Capacitor plugin answers every property, `then` too, so a promise must never resolve to one (nor an
// async function return one, nor `await` one). It would call the plugin's "then", which never answers, and hang.
let engine: Promise<{ e: SpeechEngine } | null> | null = null;
/** The engine of this build, or null: an Android build without it, or a browser that can't run it. The web one is
 *  loaded only when asked for (it isn't part of the app's first download). */
const getEngine = () => engine ??= native
  ? Promise.resolve(Capacitor.isPluginAvailable("PanbehSpeech") ? { e: registerPlugin<SpeechEngine>("PanbehSpeech") } : null)
  : import("./speechWeb.ts").then((m) => (m.supported() ? { e: m.webSpeech } : null), () => null);
const use = () => getEngine().then((b) => { if (!b) throw new Error("no speech engine"); return b; });

/** Whether voice typing is here, and its packs. Null when this build or browser has no engine. */
export async function speechStatus(): Promise<SpeechStatus | null> {
  try {
    const b = await getEngine();
    if (!b) return null;
    const s = await b.e.status();
    return s.available ? s : null;
  } catch {
    return null;
  }
}

// One download per pack, shared by whoever shows it (the first-use dialog, Settings → Offline packs): leaving a page
// doesn't stop it, and coming back shows where it is. The engine downloads one pack at a time; the next waits its turn.
const downloads = new Map<PackId, { p: Promise<void>; percent: number }>();
const watchers = new Set<(pack: PackId, percent: number | null) => void>();
const tell = (pack: PackId, p: number | null) => { for (const w of watchers) w(pack, p); };
let progress: Promise<unknown> | null = null;

/** The pack's download under way (0..100), or null. */
export const speechDownloadPercent = (pack: PackId) => downloads.get(pack)?.percent ?? null;
/** Calls `f` with a pack's percent on every step, and null when its download ends (done, failed or cancelled). */
export function watchSpeechDownload(f: (pack: PackId, percent: number | null) => void) {
  watchers.add(f);
  return () => { watchers.delete(f); };
}

/** Starts the pack's download, or joins the one under way. Rejects with "cancelled" after cancelSpeechDownload(). */
export function downloadSpeech(pack: PackId): Promise<void> {
  const on = downloads.get(pack);
  if (on) return on.p;
  const d = { p: Promise.resolve(), percent: 0 };
  downloads.set(pack, d);
  tell(pack, 0);
  d.p = (async () => {
    try {
      const { e } = await use();
      progress ??= e.addListener("speechProgress", (x) => {
        const dl = downloads.get(x.pack);
        if (dl) { dl.percent = x.percent; tell(x.pack, x.percent); }
      });
      await progress;
      await e.download({ pack });
    } finally { downloads.delete(pack); tell(pack, null); }
  })();
  return d.p;
}
export const cancelSpeechDownload = (pack: PackId) => use().then(({ e }) => e.cancelDownload({ pack })).catch(() => {});
export const deleteSpeechPack = (pack: PackId) => use().then(({ e }) => e.deleteModel({ pack }));

export type DictationHandlers = {
  onText: (text: string, level: number) => void;
  /** the language it's listening in, when detection decides it */
  onLang?: (lang: string) => void;
  /** language detection is still deciding (true), or has decided or stopped (false) */
  onDetecting?: (on: boolean) => void;
  onEnd: (error?: string) => void;
};

/** Listens until stop(), beginning in startLang and, with detect, switching to whichever of langs ("fa,en") is
 *  spoken; onText gets the whole dictated text so far on every change. Rejects if the microphone can't start
 *  (permission refused, busy). */
export async function startDictation(langs: string, startLang: string, detect: boolean, h: DictationHandlers) {
  const { e } = await use();
  const tr = new Transcript();
  let started = false; // a start that fails ends too: that's the rejection, not onEnd. Events before are someone
  // else's: a voice message being turned into text, when this start is refused as busy
  const subs = await Promise.all([
    e.addListener("speech", (d) => {
      if (!started) return;
      const was = tr.lang, wasDetecting = tr.detecting;
      tr.apply(d.json);
      if (tr.lang && tr.lang !== was) h.onLang?.(tr.lang);
      if (tr.detecting !== wasDetecting) h.onDetecting?.(tr.detecting);
      h.onText(tr.text, d.level);
    }),
    e.addListener("speechEnd", (d) => {
      if (!started) return;
      for (const s of subs) void s.remove();
      if (tr.detecting) h.onDetecting?.(false);
      h.onEnd(d.error);
    }),
  ]);
  try {
    await e.start({ langs, startLang, detect: detect && langs.includes(",") });
    started = true;
  } catch (err) {
    for (const s of subs) void s.remove();
    throw err;
  }
}
export const stopDictation = () => use().then(({ e }) => e.stop()).catch(() => {});
/** The user's pick while listening: goes on in `lang` (no more detection), recognizing what was said so far again in it. */
export const setDictationLang = (lang: string) => use().then(({ e }) => e.setLanguage({ lang })).catch(() => {});

/** words: the final words with when each was said (s from the recording's start), spelling `text`; null when unknown. */
export type Transcription = { text: string; lang: string | null; words: Word[] | null };
/** Audio per feed() call: 10 s, ~430 KB as base64. */
const FEED = RATE * 10;
let transcribing: Promise<unknown> = Promise.resolve();

export type TranscribeOptions = {
  /** the text so far, a few times a second: the final words, then those still being worked out. Not before the
   *  language is decided, as until then all of it can be replaced. */
  onText?: (final: string, partial: string) => void;
  signal?: AbortSignal;
};

/** Recognizes a recording (16 kHz mono, pcm.ts) as voice typing does, in startLang and, with detect, whichever of
 *  langs is spoken. One at a time: a second waits its turn. Rejects with "busy" while voice typing listens, and with
 *  "cancelled" once signal aborts. */
export function transcribe(pcm: Int16Array, langs: string, startLang: string, detect: boolean, o: TranscribeOptions = {}): Promise<Transcription> {
  const run = transcribing.then(() => transcribeNow(pcm, langs, startLang, detect, o));
  transcribing = run.catch(() => {});
  return run;
}

async function transcribeNow(pcm: Int16Array, langs: string, startLang: string, detect: boolean, { onText, signal }: TranscribeOptions): Promise<Transcription> {
  const cancelled = () => { if (signal?.aborted) throw new Error("cancelled"); };
  cancelled();
  const { e } = await use();
  const tr = new Transcript();
  let started = false; // events before are someone else's (voice typing's, when the start is refused as busy)
  let ended!: (error?: string) => void;
  const end = new Promise<string | undefined>((ok) => { ended = ok; });
  let shown = 0;
  const cancel = () => void e.cancel().catch(() => {});
  const subs = await Promise.all([
    e.addListener("speech", (d) => {
      if (!started) return;
      tr.apply(d.json);
      // the web engine sends every 100 ms of audio, many times a second of real time
      if (!onText || tr.detecting || signal?.aborted || Date.now() - shown < 300) return;
      shown = Date.now();
      onText(tr.final, tr.partial);
    }),
    e.addListener("speechEnd", (d) => { if (started) ended(d.error); }),
  ]);
  try {
    await e.start({ langs, startLang, detect: detect && langs.includes(","), file: true });
    started = true;
    signal?.addEventListener("abort", cancel);
    if (signal?.aborted) cancel(); // while the model was loading
    try {
      for (let i = 0; i < pcm.length && !signal?.aborted; i += FEED) await e.feed({ pcm: pcmToBase64(pcm.subarray(i, i + FEED)) });
    } catch (err) {
      if (!signal?.aborted) throw err; // a cancelled recording takes no more audio
    } finally {
      await e.stop(); // the last words come, then speechEnd
    }
    const error = await end;
    cancelled();
    if (error) throw new Error(error);
    return { text: tr.text.trim(), lang: tr.lang ?? startLang, words: tr.words };
  } finally {
    signal?.removeEventListener("abort", cancel);
    for (const s of subs) void s.remove();
  }
}
