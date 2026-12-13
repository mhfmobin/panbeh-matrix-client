// Voice typing: on-device speech recognition in the Android app (SpeechPlugin.java, tinyasr). The model is downloaded
// on first use; recognized words arrive as tinyasr's events, which `Dictation` turns into the text to show.
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { Transcript } from "./transcript.ts";

/** bytes: the download's size; disk: what the model takes on the phone once downloaded (0 before). */
export type SpeechStatus = { available: boolean; downloaded: boolean; downloading: boolean; bytes: number; disk: number; listening: boolean };
interface SpeechPlugin {
  status(): Promise<SpeechStatus>;
  download(): Promise<void>;
  cancelDownload(): Promise<void>;
  deleteModel(): Promise<void>;
  start(p: { langs: string; startLang: string; detect: boolean }): Promise<void>;
  setLanguage(p: { lang: string }): Promise<void>;
  stop(): Promise<void>;
  addListener(e: "speechProgress", f: (d: { percent: number }) => void): Promise<PluginListenerHandle>;
  addListener(e: "speech", f: (d: { json: string; level: number }) => void): Promise<PluginListenerHandle>;
  addListener(e: "speechEnd", f: (d: { error?: string }) => void): Promise<PluginListenerHandle>;
}

const plugin = registerPlugin<SpeechPlugin>("PanbehSpeech");
const native = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("PanbehSpeech");

/** The app build has the engine (an older one, or a build without android/tinyasr/build.sh, doesn't). */
export async function speechStatus(): Promise<SpeechStatus | null> {
  if (!native) return null;
  try {
    const s = await plugin.status();
    return s.available ? s : null;
  } catch {
    return null;
  }
}

// One download at a time, shared by whoever shows it (the first-use dialog, Settings → Offline packs): leaving a page
// doesn't stop it, and coming back shows where it is.
let download: Promise<void> | null = null;
let percent = 0;
const watchers = new Set<(percent: number | null) => void>();
const tell = (p: number | null) => { for (const w of watchers) w(p); };

/** The download under way (0..100), or null. */
export const speechDownloadPercent = () => (download ? percent : null);
/** Calls `f` with the percent on every step, and null when the download ends (done, failed or cancelled). */
export function watchSpeechDownload(f: (percent: number | null) => void) {
  watchers.add(f);
  return () => { watchers.delete(f); };
}

/** Starts the model download, or joins the one under way. Rejects with "cancelled" after cancelSpeechDownload(). */
export function downloadSpeech(): Promise<void> {
  if (download) return download;
  percent = 0;
  tell(0);
  download = (async () => {
    const h = await plugin.addListener("speechProgress", (d) => { percent = d.percent; tell(percent); });
    try { await plugin.download(); } finally { void h.remove(); download = null; tell(null); }
  })();
  return download;
}
export const cancelSpeechDownload = () => plugin.cancelDownload().catch(() => {});
export const deleteSpeechModel = () => plugin.deleteModel();

export type DictationHandlers = {
  onText: (text: string, level: number) => void;
  /** the language it's listening in, when detection decides it */
  onLang?: (lang: string) => void;
  onEnd: (error?: string) => void;
};

/** Listens until stop(), beginning in startLang and switching to whichever of langs ("fa,en") is spoken; onText gets
 *  the whole dictated text so far on every change. Rejects if the microphone can't start (permission refused, busy). */
export async function startDictation(langs: string, startLang: string, h: DictationHandlers) {
  const tr = new Transcript();
  let started = false; // a start that fails ends too: that's the rejection, not onEnd
  const subs = await Promise.all([
    plugin.addListener("speech", (d) => {
      const was = tr.lang;
      tr.apply(d.json);
      if (tr.lang && tr.lang !== was) h.onLang?.(tr.lang);
      h.onText(tr.text, d.level);
    }),
    plugin.addListener("speechEnd", (d) => { if (!started) return; for (const s of subs) void s.remove(); h.onEnd(d.error); }),
  ]);
  try {
    await plugin.start({ langs, startLang, detect: langs.includes(",") });
    started = true;
  } catch (e) {
    for (const s of subs) void s.remove();
    throw e;
  }
}
export const stopDictation = () => plugin.stop().catch(() => {});
/** The user's pick while listening: goes on in `lang` (no more detection), recognizing what was said so far again in it. */
export const setDictationLang = (lang: string) => plugin.setLanguage({ lang }).catch(() => {});
