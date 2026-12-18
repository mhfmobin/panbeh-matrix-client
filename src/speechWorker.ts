// The web and desktop apps' voice typing engine (speechCore.ts) off the page's thread. speechWeb.ts sends it the packs'
// files once ("load"), then each recording: "start", its audio, "lang" (the user's pick), "stop".
import { Asr, FileRecording, Lid, Recording, level } from "./speechCore.ts";

export type ToWorker =
  | { type: "load"; voice: { wasm: ArrayBuffer; asr: ArrayBuffer; vad: ArrayBuffer }; lid: { wasm: ArrayBuffer; model: ArrayBuffer } | null }
  | { type: "start"; langs: string; startLang: string; detect: boolean; file: boolean }
  | { type: "audio"; x: Float32Array }
  | { type: "lang"; lang: string }
  | { type: "stop" };
export type FromWorker =
  | { type: "loaded" }
  | { type: "listening" }
  | { type: "events"; json: string; level: number }
  | { type: "end"; error?: string };

let asr: Asr | null = null, lid: Lid | null = null, rec: Recording | FileRecording | null = null;
const post = (m: FromWorker) => postMessage(m);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function end(error?: string) {
  rec?.free();
  rec = null;
  post(error ? { type: "end", error } : { type: "end" });
}

onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  try {
    if (m.type === "load") {
      asr = await Asr.load(m.voice.wasm, new Uint8Array(m.voice.asr), new Uint8Array(m.voice.vad));
      // recognizing still works without it
      lid = m.lid ? await Lid.load(m.lid.wasm, new Uint8Array(m.lid.model)).catch(() => null) : null;
      post({ type: "loaded" });
    } else if (m.type === "start") {
      if (!asr) throw new Error("no model");
      rec?.free();
      rec = new (m.file ? FileRecording : Recording)(asr, lid, m.langs, m.startLang, m.detect);
      post({ type: "listening" });
      post({ type: "events", json: rec.begin(), level: 0 });
    } else if (m.type === "audio") {
      const json = rec?.push(m.x);
      if (json) post({ type: "events", json, level: level(m.x) });
    } else if (m.type === "lang") {
      rec?.setLanguage(m.lang);
    } else if (m.type === "stop") {
      if (rec instanceof FileRecording) for (const json of rec.events()) post({ type: "events", json, level: 0 });
      else if (rec) post({ type: "events", json: rec.finish(), level: 0 });
      end();
    }
  } catch (e) {
    if (m.type === "load") post({ type: "end", error: msg(e) });
    else end(msg(e));
  }
};
