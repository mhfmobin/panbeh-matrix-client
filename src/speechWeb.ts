// Voice typing on the web and in the desktop app: the engine speech.ts uses there, like SpeechPlugin.java on Android.
// The packs are downloaded from tinyasr's repository at the commit the Android app's are (res/values/speech.xml),
// each file checked against its SHA-256, and kept in this browser's cache storage ("panbeh-speech"). The .wasm files
// come with them: tinyasr's own browser builds, one thread (threads would need the page cross-origin isolated, which
// would stop images and media from other servers that don't allow it). Recognizing runs in speechWorker.ts.
import type { PackId, SpeechEngine, SpeechPack, SpeechStatus } from "./speech.ts";
import type { FromWorker, ToWorker } from "./speechWorker.ts";
import { base64ToFloat32 } from "./pcm.ts";

const REPO = "https://raw.githubusercontent.com/dkaraush/tinyasr/70ba462fabf7683f1da0252f8223a94396aca4f6/";
type File = { name: string; url: string; sha256: string; bytes: number; gz?: boolean };
const model = (name: string, sha256: string, bytes: number): File => ({ name, url: REPO + "models/" + name + ".gz", sha256, bytes, gz: true });
const wasm = (name: string, sha256: string, bytes: number): File => ({ name, url: REPO + "web/" + name, sha256, bytes });

// tinyasr in relaxed SIMD where the browser has it (the same results, faster), else plain SIMD
const RELAXED = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11]);
const SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
const valid = (b: Uint8Array<ArrayBuffer>) => { try { return WebAssembly.validate(b); } catch { return false; } };

const ASR = model("en-fa.tzf", "026ec5da9f9eede7619f2c18e1fe2766a389dd6368f998572d2edc7cb9e36411", 30111631);
const VAD = model("silero_vad.onnx", "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13", 1936861);
const LID = model("tinylid.bin", "bdbe2aa4284e50a3e925e9d691288dfc1a5e30ae17a4239683029a191ba773c5", 3873157);
const ASR_WASM = [
  wasm("tinyasr-relaxed.wasm", "1ba95803c4a957b3af683220f527506dcb4eb73cc696824ec12f636d325a68c7", 752804),
  wasm("tinyasr.wasm", "ef3850040ecbe7a8bddca33b6329f5614d516246224b0dbefcd0df827918c3cf", 753167),
];
const LID_WASM = wasm("tinylid.wasm", "84564da948277b663bacb118e96849f2eef4dbc1c35567324d31abde783550d1", 94406);
/** The packs' files; the first tinyasr build this browser can run. */
const files = (pack: PackId): File[] => pack === "lid" ? [LID, LID_WASM] : [ASR, VAD, valid(RELAXED) ? ASR_WASM[0] : ASR_WASM[1]];

export const supported = () =>
  typeof WebAssembly === "object" && valid(SIMD) && !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode === "function"
  && typeof caches === "object" && typeof DecompressionStream === "function" && !!crypto?.subtle;

// ---------- the packs ----------

const CACHE = "panbeh-speech";
const key = (f: File) => f.url;
/** A downloaded file's bytes (unpacked), or null. */
async function stored(f: File) {
  const r = await (await caches.open(CACHE)).match(key(f));
  return r ? r.arrayBuffer() : null;
}
async function storedSize(f: File) {
  const r = await (await caches.open(CACHE)).match(key(f));
  return r ? +(r.headers.get("content-length") ?? 0) || (await r.blob()).size : null;
}

const downloading = new Set<PackId>(), cancelled = new Set<PackId>();
const aborts = new Map<PackId, AbortController>();
let queue: Promise<unknown> = Promise.resolve(); // one pack at a time, like Speech.java

async function packStatus(id: PackId): Promise<SpeechPack> {
  const fs = files(id), sizes = await Promise.all(fs.map(storedSize));
  return {
    id,
    bytes: fs.reduce((n, f) => n + f.bytes, 0),
    disk: sizes.reduce<number>((n, s) => n + (s ?? 0), 0),
    downloaded: sizes.every((s) => s !== null),
    downloading: downloading.has(id),
  };
}

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
const gunzip = (b: ArrayBuffer) => new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();

/** Fetches the pack's missing files, each checked against its SHA-256 before it's kept. */
async function download(pack: PackId, progress: (p: number) => void) {
  const fs = files(pack), total = fs.reduce((n, f) => n + f.bytes, 0), cache = await caches.open(CACHE);
  const ab = new AbortController();
  aborts.set(pack, ab);
  let done = 0, last = -1;
  try {
    for (const f of fs) {
      if (cancelled.has(pack)) throw new Error("cancelled");
      if (await cache.match(key(f))) { done += f.bytes; continue; }
      // the file as it is: a .gz unpacked by the browser on the way would change what we check
      const r = await fetch(f.url, { signal: ab.signal, cache: "no-store" });
      if (!r.ok || !r.body) throw new Error("HTTP " + r.status);
      const parts: Uint8Array[] = [], rd = r.body.getReader();
      let got = 0;
      for (;;) {
        const { done: end, value } = await rd.read();
        if (end) break;
        parts.push(value);
        got += value.length;
        const pc = Math.min(99, Math.floor((done + Math.min(got, f.bytes)) * 100 / total));
        if (pc !== last) progress(last = pc);
      }
      const raw = await new Blob(parts as BlobPart[]).arrayBuffer();
      if (hex(await crypto.subtle.digest("SHA-256", raw)) !== f.sha256) throw new Error("the downloaded model is damaged (" + f.name + ")");
      const body = f.gz ? await gunzip(raw) : raw;
      await cache.put(key(f), new Response(body, { headers: { "content-length": String(body.byteLength), "content-type": "application/octet-stream" } }));
      done += f.bytes;
    }
    void navigator.storage?.persist?.().catch(() => {}); // ask the browser to keep them when space runs low
    progress(100);
  } catch (e) {
    throw ab.signal.aborted || cancelled.has(pack) ? new Error("cancelled") : e;
  } finally {
    aborts.delete(pack);
  }
}

// ---------- events ----------

type Listener = (d: never) => void;
const listeners = new Map<string, Set<Listener>>();
function emit(e: string, d: unknown) { for (const f of listeners.get(e) ?? []) (f as (d: unknown) => void)(d); }

// ---------- recognizing ----------

let worker: Worker | null = null;
let loaded: Promise<void> | null = null; // the packs in the worker
let withLid = false; // ...language detection among them
let idle: ReturnType<typeof setTimeout> | undefined;
/** Unloads the model (~100 MB of memory) after this long without voice typing. */
const IDLE_MS = 2 * 60_000;
const CHUNK = 1600; // 100 ms at 16 kHz
let mic: { stream: MediaStream; ctx: AudioContext } | null = null;
let listening = false;
let opening = false; // a start() under way, until it's listening or has failed
let fromFile = false; // the recording is fed (a voice message's audio), not heard
let stopping: (() => void)[] = [];
let starting: { ok: () => void; fail: (e: Error) => void } | null = null;

const send = (m: ToWorker, t?: Transferable[]) => worker!.postMessage(m, t ?? []);

function unload() {
  worker?.terminate();
  worker = null;
  loaded = null;
}

function onWorker(m: FromWorker) {
  if (m.type === "listening") { starting?.ok(); starting = null; }
  else if (m.type === "events") emit("speech", { json: m.json, level: m.level });
  else if (m.type === "end") {
    const s = starting;
    starting = null;
    closeMic();
    const was = listening;
    listening = false;
    if (s) s.fail(new Error(m.error ?? "stopped"));
    if (was) emit("speechEnd", m.error ? { error: m.error } : {});
    for (const f of stopping) f();
    stopping = [];
    clearTimeout(idle);
    idle = setTimeout(unload, IDLE_MS);
  }
}

/** A worker with the downloaded packs loaded (detection's only when it's downloaded). */
async function load(lid: boolean) {
  if (loaded && withLid === lid) return loaded;
  unload();
  withLid = lid;
  const w = worker = new Worker(new URL("./speechWorker.ts", import.meta.url), { type: "module" });
  return loaded = (async () => {
    const [asr, vad, asrWasm] = await Promise.all(files("voice").map(stored));
    if (!asr || !vad || !asrWasm) throw new Error("no model");
    const l = lid ? await Promise.all(files("lid").map(stored)) : null;
    const lidFiles = l && l[0] && l[1] ? { model: l[0], wasm: l[1] } : null;
    await new Promise<void>((ok, fail) => {
      w.onmessage = (ev: MessageEvent<FromWorker>) => {
        const m = ev.data;
        if (m.type === "loaded") { w.onmessage = (e: MessageEvent<FromWorker>) => onWorker(e.data); ok(); }
        else if (m.type === "end") fail(new Error(m.error ?? "can't load the speech model"));
      };
      w.onerror = (e) => fail(new Error(e.message || "can't load the speech model"));
      const t: Transferable[] = [asr, vad, asrWasm, ...(lidFiles ? [lidFiles.model, lidFiles.wasm] : [])];
      w.postMessage({ type: "load", voice: { wasm: asrWasm, asr, vad }, lid: lidFiles } satisfies ToWorker, t);
    });
  })().catch((e) => { if (worker === w) unload(); throw e; });
}

async function openMic() {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    throw new Error((e as DOMException)?.name === "NotAllowedError" ? "no microphone" : "the microphone is busy");
  }
  const ctx = new AudioContext();
  try {
    await ctx.audioWorklet.addModule(new URL("./speechMic.worklet.js", import.meta.url));
    const node = new AudioWorkletNode(ctx, "speech-mic");
    node.port.onmessage = (ev: MessageEvent<Float32Array>) => { if (listening && worker) send({ type: "audio", x: ev.data }, [ev.data.buffer]); };
    ctx.createMediaStreamSource(stream).connect(node);
    if (ctx.state === "suspended") await ctx.resume();
  } catch (e) {
    for (const t of stream.getTracks()) t.stop();
    void ctx.close();
    throw e;
  }
  return { stream, ctx };
}
function closeMic() {
  if (!mic) return;
  for (const t of mic.stream.getTracks()) t.stop();
  void mic.ctx.close();
  mic = null;
}

export const webSpeech: SpeechEngine = {
  async status(): Promise<SpeechStatus> {
    return { available: supported(), listening, packs: await Promise.all((["voice", "lid"] as PackId[]).map(packStatus)) };
  },
  async download({ pack }) {
    if (downloading.has(pack)) throw new Error("busy");
    downloading.add(pack);
    cancelled.delete(pack);
    const run = queue.then(() => download(pack, (percent) => emit("speechProgress", { pack, percent })));
    queue = run.catch(() => {});
    try { await run; } finally { downloading.delete(pack); cancelled.delete(pack); }
  },
  async cancelDownload({ pack }) {
    if (!downloading.has(pack)) return;
    cancelled.add(pack);
    aborts.get(pack)?.abort();
  },
  async deleteModel({ pack }) {
    if (listening || downloading.has(pack)) throw new Error("busy");
    unload();
    const cache = await caches.open(CACHE);
    await Promise.all([...files(pack), ...(pack === "voice" ? ASR_WASM : [])].map((f) => cache.delete(key(f))));
  },
  async start({ langs, startLang, detect, file }) {
    // voice typing and a voice message's text share the engine: one at a time, from the first await on
    if (listening || starting || opening) throw new Error("busy");
    opening = true;
    try {
      clearTimeout(idle);
      const lid = detect && (await packStatus("lid")).downloaded;
      await load(lid);
      fromFile = !!file;
      if (!file) mic = await openMic();
      listening = true;
      try {
        await new Promise<void>((ok, fail) => {
          starting = { ok, fail };
          send({ type: "start", langs, startLang, detect: lid });
        });
      } catch (e) {
        listening = false;
        closeMic();
        throw e;
      }
    } finally {
      opening = false;
    }
  },
  async feed({ pcm }) {
    if (!listening || !fromFile || starting) throw new Error("not recording");
    const x = base64ToFloat32(pcm);
    // in the microphone's 100 ms steps: language detection looks again after each one
    for (let i = 0; i < x.length; i += CHUNK) {
      const part = x.slice(i, i + CHUNK);
      send({ type: "audio", x: part }, [part.buffer]);
    }
  },
  async setLanguage({ lang }) { if (listening) send({ type: "lang", lang }); },
  async stop() {
    if (!listening) return;
    closeMic(); // no more audio; the last words come, then "end"
    await new Promise<void>((ok) => { stopping.push(ok); send({ type: "stop" }); });
  },
  // the audio is already queued in the worker, ahead of any message: ending the worker is what drops it
  async cancel() {
    if (!listening || !fromFile) return;
    unload();
    listening = false;
    emit("speechEnd", {});
    for (const f of stopping) f();
    stopping = [];
  },
  async addListener(e: string, f: Listener) {
    let set = listeners.get(e);
    if (!set) listeners.set(e, set = new Set());
    set.add(f);
    return { remove: () => { set.delete(f); } };
  },
} as SpeechEngine;

// leaving the page mid-recording: the browser cuts the microphone anyway
addEventListener("pagehide", () => { if (listening && !fromFile) void webSpeech.stop(); });
