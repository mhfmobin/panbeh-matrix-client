// Voice typing: on-device speech recognition in the Android app (SpeechPlugin.java, tinyasr). The model is downloaded
// on first use; recognized words arrive as tinyasr's events, which `Dictation` turns into the text to show.
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { Transcript } from "./transcript.ts";

type Status = { available: boolean; downloaded: boolean; downloading: boolean; bytes: number; listening: boolean };
interface SpeechPlugin {
  status(): Promise<Status>;
  download(): Promise<void>;
  cancelDownload(): Promise<void>;
  deleteModel(): Promise<void>;
  start(p: { langs: string; startLang: string }): Promise<void>;
  stop(): Promise<void>;
  addListener(e: "speechProgress", f: (d: { percent: number }) => void): Promise<PluginListenerHandle>;
  addListener(e: "speech", f: (d: { json: string; level: number }) => void): Promise<PluginListenerHandle>;
  addListener(e: "speechEnd", f: (d: { error?: string }) => void): Promise<PluginListenerHandle>;
}

const plugin = registerPlugin<SpeechPlugin>("PanbehSpeech");
const native = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("PanbehSpeech");

/** The app build has the engine (an older one, or a build without android/tinyasr/build.sh, doesn't). */
export async function speechStatus(): Promise<Status | null> {
  if (!native) return null;
  try {
    const s = await plugin.status();
    return s.available ? s : null;
  } catch {
    return null;
  }
}

/** Downloads the model; `onProgress` gets 0..100. Rejects with "cancelled" after cancelSpeechDownload(). */
export async function downloadSpeech(onProgress: (percent: number) => void) {
  const h = await plugin.addListener("speechProgress", (d) => onProgress(d.percent));
  try { await plugin.download(); } finally { void h.remove(); }
}
export const cancelSpeechDownload = () => plugin.cancelDownload().catch(() => {});
export const deleteSpeechModel = () => plugin.deleteModel();

export type DictationHandlers = { onText: (text: string, level: number) => void; onEnd: (error?: string) => void };

/** Listens until stop(); onText gets the whole dictated text so far on every change. Rejects if the microphone
 *  can't start (permission refused, busy). */
export async function startDictation(langs: string, h: DictationHandlers) {
  const tr = new Transcript();
  let started = false; // a start that fails ends too: that's the rejection, not onEnd
  const subs = await Promise.all([
    plugin.addListener("speech", (d) => { tr.apply(d.json); h.onText(tr.text, d.level); }),
    plugin.addListener("speechEnd", (d) => { if (!started) return; for (const s of subs) void s.remove(); h.onEnd(d.error); }),
  ]);
  try {
    await plugin.start({ langs, startLang: langs.split(",")[0] });
    started = true;
  } catch (e) {
    for (const s of subs) void s.remove();
    throw e;
  }
}
export const stopDictation = () => plugin.stop().catch(() => {});
