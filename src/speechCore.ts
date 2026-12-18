// Voice typing's engine as WebAssembly, for the web and desktop apps (run in speechWorker.ts): tinyasr recognizes,
// tinylid tells which language is spoken. The same as the Android app's Speech.java (keep the two alike): the recording
// is kept so that, when detection hears the other language, it's recognized again in it.
// The .wasm files are tinyasr's own browser builds (github.com/dkaraush/tinyasr, web/; GPL-3.0-or-later), downloaded
// with the packs (speechWeb.ts), never part of the app.

export const RATE = 16000;
const enc = new TextEncoder(), dec = new TextDecoder();

/** A wasm module's exports, as tinyasr's and tinylid's C APIs give them (pointers are numbers). */
type Exports = Record<string, (...a: number[]) => number> & { memory: WebAssembly.Memory };

class Wasm {
  x: Exports;
  constructor(x: Exports) { this.x = x; }
  get mem() { return new Uint8Array(this.x.memory.buffer); }
  /** Copies bytes in; the pointer and length, to free(). */
  put(b: Uint8Array, alloc: string): [number, number] {
    const p = this.x[alloc](b.length);
    this.mem.set(b, p);
    return [p, b.length];
  }
  str(p: number) {
    if (!p) return "";
    const m = this.mem;
    let e = p;
    while (m[e]) e++;
    return dec.decode(m.subarray(p, e));
  }
}

/** tinyasr: the models, and recognizing sessions on them. */
export class Asr extends Wasm {
  models = 0;
  static async load(wasm: BufferSource, asr: Uint8Array, vad: Uint8Array) {
    const now = () => performance.now() / 1000;
    const { instance } = await WebAssembly.instantiate(wasm, { env: { now } });
    const a = new Asr(instance.exports as Exports);
    const x = a.x, m = a.put(asr, "tinyasr_alloc"), v = a.put(vad, "tinyasr_alloc"), err = x.tinyasr_alloc(256);
    a.models = x.tinyasr_load(m[0], m[1], v[0], v[1], err, 256); // copies what it keeps
    x.tinyasr_dealloc(...m);
    x.tinyasr_dealloc(...v);
    const e = a.str(err);
    x.tinyasr_dealloc(err, 256);
    if (!a.models) throw new Error(e || "can't load the speech model");
    return a;
  }
  private cstr(s: string) { return this.put(enc.encode(s + "\0"), "tinyasr_alloc"); }
  /** beam 1: greedy, as tinyasr's own web page does it (its default, 4, is ~20% slower in WebAssembly, on one thread) */
  session(langs: string, startLang: string) {
    const l = this.cstr(langs), s = this.cstr(startLang);
    const ses = this.x.tinyasr_session_new(this.models, l[0], s[0], this.x.tinyasr_clock(), 1, 0);
    this.x.tinyasr_dealloc(...l);
    this.x.tinyasr_dealloc(...s);
    if (!ses) throw new Error("can't start recognizing");
    return ses;
  }
  /** tinyasr's events (a JSON array) for 16 kHz audio */
  push(ses: number, pcm: Float32Array) {
    const p = this.x.tinyasr_alloc(pcm.length * 4);
    new Float32Array(this.x.memory.buffer, p, pcm.length).set(pcm);
    try { return this.str(this.x.tinyasr_session_push(ses, p, pcm.length)) || "[]"; } finally { this.x.tinyasr_dealloc(p, pcm.length * 4); }
  }
  finish(ses: number) { return this.str(this.x.tinyasr_session_finish(ses)) || "[]"; }
  free(ses: number) { this.x.tinyasr_session_free(ses); }
  /** A whole recording in one language (tinyasr_file: only the full-context pass, no streaming); beam 1 as above. */
  file(pcm: Float32Array, lang: string) {
    const l = this.cstr(lang), p = this.x.tinyasr_alloc(pcm.length * 4);
    new Float32Array(this.x.memory.buffer, p, pcm.length).set(pcm);
    const f = this.x.tinyasr_file_new(this.models, p, pcm.length, l[0], 1); // copies the audio
    this.x.tinyasr_dealloc(p, pcm.length * 4);
    this.x.tinyasr_dealloc(...l);
    if (!f) throw new Error("can't start recognizing");
    return f;
  }
  /** The next piece's final words (a JSON array of {text, start, end}), or null at the end. */
  fileNext(f: number) { const p = this.x.tinyasr_file_next(f); return p ? this.str(p) : null; }
  fileFree(f: number) { this.x.tinyasr_file_free(f); }
}

/** tinylid: the spoken language's probabilities. */
export class Lid extends Wasm {
  h = 0;
  langs: string[] = [];
  static async load(wasm: BufferSource, model: Uint8Array) {
    const { instance } = await WebAssembly.instantiate(wasm, {});
    const l = new Lid(instance.exports as Exports);
    const b = l.put(model, "tinylid_alloc");
    l.h = l.x.tinylid_load(b[0], b[1]); // copies what it keeps
    l.x.tinylid_dealloc(...b);
    if (!l.h) throw new Error("can't load the language model");
    for (let i = 0, n = l.x.tinylid_num_languages(l.h); i < n; i++) l.langs.push(l.str(l.x.tinylid_language(l.h, i)));
    return l;
  }
  /** The probability of each of langs ("fa,en") for 16 kHz audio, the others' handed to the listed language closest
   *  to them, or to "other" (so they can sum to less than 1); null on failure. */
  probs(pcm: Float32Array, langs: string) {
    const x = this.x, n = this.langs.length;
    const a = x.tinylid_alloc(pcm.length * 4), o = x.tinylid_alloc(n * 4), l = this.put(enc.encode(langs + "\0"), "tinylid_alloc");
    try {
      new Float32Array(x.memory.buffer, a, pcm.length).set(pcm);
      if (x.tinylid_predict(this.h, a, pcm.length, RATE, 0, o) !== 0 || x.tinylid_restrict(this.h, o, l[0], o) !== 0) return null;
      const all = new Float32Array(x.memory.buffer, o, n);
      return langs.split(",").map((c) => { const i = this.langs.indexOf(c); return i < 0 ? 0 : all[i]; });
    } finally {
      x.tinylid_dealloc(a, pcm.length * 4);
      x.tinylid_dealloc(o, n * 4);
      x.tinylid_dealloc(...l);
    }
  }
}

// Language detection, as tinyasr's web demo does it: tinylid hears only the speech (pauses don't count), once there's
// this much of it (s), and its answer counts when this sure. Later checks hear more and can still correct an earlier
// one. Persian vs English only: the two languages' share of the probability is what's compared.
const LID_AT = [[1, 0.85], [2, 0.75], [5, 0.6], [10, 0.6]];
/** A language already confirmed only moves on an answer at least this sure (no flip-flopping). */
const LID_MOVE = 0.8;
/** The recording kept for a switch (recognizing it again in the other language): 2 minutes. */
const KEEP = RATE * 120;
const CHUNK = RATE / 10; // 100 ms, how a switch feeds the recording again
const DETECTING_ON = { type: "detecting", on: true }, DETECTING_OFF = { type: "detecting", on: false };

/** Only the speech, as tinyasr's demo gives tinylid: 30 ms frames louder than the microphone's own noise floor
 *  (+12 dB, at least -55 dBFS), with 200 ms around them. */
export function speechOnly(a: Float32Array) {
  const hop = 480, nf = Math.floor(a.length / hop);
  if (!nf) return new Float32Array(0);
  const db = new Float64Array(nf);
  for (let f = 0; f < nf; f++) {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) e += a[i] * a[i];
    db[f] = 10 * Math.log10(e / hop + 1e-12);
  }
  const thr = Math.max(Float64Array.from(db).sort()[Math.floor(nf * 0.1)] + 12, -55), pad = Math.round(0.2 / 0.03);
  const keep = new Uint8Array(nf);
  for (let f = 0; f < nf; f++) if (db[f] > thr) keep.fill(1, Math.max(0, f - pad), Math.min(nf, f + pad + 1));
  const out = new Float32Array(keep.reduce((s, k) => s + k, 0) * hop);
  for (let f = 0, o = 0; f < nf; f++) if (keep[f]) { out.set(a.subarray(f * hop, (f + 1) * hop), o); o += hop; }
  return out;
}

/** Which of langs the probabilities say, and its share of theirs; null when tinylid hears hardly any of them (noise). */
export function verdict(langs: string[], probs: number[] | null) {
  if (!probs?.length) return null;
  let sum = 0, best = 0;
  probs.forEach((p, i) => { sum += p; if (p > probs[best]) best = i; });
  if (sum < 0.05 || best >= langs.length) return null;
  return { lang: langs[best], p: probs[best] / sum };
}

/** Loudness for the button's pulse: RMS, scaled so ordinary speech reaches ~1 (as Speech.java's, on 16-bit samples). */
export function level(pcm: Float32Array) {
  let s = 0;
  for (const x of pcm) s += x * x;
  return Math.min(1, Math.sqrt(s / Math.max(1, pcm.length)) * 32768 / 3000);
}

/** One recording: push() its 16 kHz audio as it comes, finish() at the end; each gives tinyasr's events (a JSON
 *  array, plus Panbeh's own: "detecting", "detected", "restart", as transcript.ts reads them). */
export class Recording {
  private asr: Asr;
  private lid: Lid | null;
  private langs: string;
  private session = 0;
  lang: string;
  private detect: boolean;
  private confirmed = false;
  private step = 0; // the next LID_AT check
  private lookAt = 0; // the recording's length (samples) at which to look for speech again: every half second
  private pcm: Float32Array | null = new Float32Array(RATE * 10);
  private n = 0;
  private forced: string | null = null;

  /** detect: tell which of langs ("fa,en") is spoken (needs lid) and switch to it; without, it stays in startLang. */
  constructor(asr: Asr, lid: Lid | null, langs: string, startLang: string, detect: boolean) {
    this.asr = asr;
    this.lid = lid;
    this.langs = langs;
    this.lang = startLang;
    this.detect = detect && !!lid && langs.includes(",");
    this.session = asr.session(startLang, startLang);
  }
  /** The first events: whether detection is listening. */
  begin() { return JSON.stringify(this.detect ? [DETECTING_ON] : []); }

  /** Goes on in this language (the user's pick: detection stops), from the next push(). */
  setLanguage(lang: string) { this.forced = lang; }

  push(x: Float32Array) {
    const out: unknown[] = [];
    this.keep(x);
    if (this.detect && !this.confirmed && !this.pcm) { this.detect = false; out.push(DETECTING_OFF); } // 2 minutes and still unsure: it stays
    add(out, this.asr.push(this.session, x));
    const f = this.forced;
    if (f !== null) {
      this.forced = null;
      if (this.detect && !this.confirmed) out.push(DETECTING_OFF);
      this.detect = false; // the user's pick stands
      this.confirmed = true;
      if (f !== this.lang) this.switchTo(f, out);
    } else if (this.detect) this.detectStep(out);
    return JSON.stringify(out);
  }

  finish() {
    const out: unknown[] = [];
    if (this.detect && !this.confirmed) this.finalCheck(out);
    add(out, this.asr.finish(this.session));
    return JSON.stringify(out);
  }

  free() {
    if (this.session) this.asr.free(this.session);
    this.session = 0;
  }

  /** The recording so far (up to KEEP), for detection and for recognizing it again after a switch. */
  private keep(x: Float32Array) {
    if (!this.pcm) return;
    if (this.n + x.length > KEEP) { this.pcm = null; return; }
    if (this.n + x.length > this.pcm.length) {
      const b = new Float32Array(Math.min(KEEP, Math.max(this.pcm.length * 2, this.n + x.length)));
      b.set(this.pcm.subarray(0, this.n));
      this.pcm = b;
    }
    this.pcm.set(x, this.n);
    this.n += x.length;
  }

  private judge(sp: Float32Array) {
    const ls = this.langs.split(",");
    return verdict(ls, this.lid!.probs(sp, this.langs));
  }

  /** The next LID_AT check, once there's that much speech. */
  private detectStep(out: unknown[]) {
    if (this.step >= LID_AT.length || !this.pcm) return;
    const [sec, sure] = LID_AT[this.step];
    if (this.n < sec * RATE || this.n < this.lookAt) return;
    this.lookAt = this.n + RATE / 2;
    const sp = speechOnly(this.pcm.subarray(0, this.n)), need = sec * RATE;
    if (sp.length < need) return; // not that much speech yet
    this.step++;
    const v = this.judge(sp.subarray(0, need));
    if (!v || v.p < sure) return; // not sure: keep listening
    if (v.lang === this.lang) {
      if (!this.confirmed) out.push({ type: "detected", lang: v.lang });
      this.confirmed = true;
      return;
    }
    if (this.confirmed && v.p < LID_MOVE) return;
    this.confirmed = true;
    this.switchTo(v.lang, out);
  }

  /** At the end, when no check was sure: tinylid on all the speech (0.5 to 30 s), at the last check's bar. */
  private finalCheck(out: unknown[]) {
    if (!this.pcm || !this.n) return;
    const sp = speechOnly(this.pcm.subarray(0, this.n));
    if (sp.length < RATE / 2 || sp.length > RATE * 30) return;
    const v = this.judge(sp);
    if (!v || v.p < 0.6) return;
    if (v.lang !== this.lang) this.switchTo(v.lang, out);
    else out.push({ type: "detected", lang: v.lang });
  }

  /** Recognizes the recording so far again in lang, in a new session: the text so far is replaced by what that gives.
   *  With the recording no longer kept (over 2 minutes), the text so far stays and the new language goes on from here. */
  private switchTo(lang: string, out: unknown[]) {
    const next = this.asr.session(lang, lang);
    if (!this.pcm) add(out, this.asr.finish(this.session)); // the old session's last words stay
    out.push({ type: "restart", lang, keep: !this.pcm });
    this.asr.free(this.session);
    this.session = next;
    this.lang = lang;
    if (this.pcm) for (let i = 0; i < this.n; i += CHUNK) add(out, this.asr.push(next, this.pcm.subarray(i, Math.min(this.n, i + CHUNK))));
  }
}

function add(out: unknown[], json: string) {
  try { out.push(...JSON.parse(json)); } catch { /* not JSON: nothing */ }
}

/** A voice message's audio, recognized as one file (much faster than streaming it through a session): push() its 16 kHz
 *  audio, then events() once it's all there. Language detection hears the first 10 s of speech once, before recognizing
 *  (at the last check's bar, 0.6; else it stays in startLang), so nothing is recognized twice. */
export class FileRecording {
  private parts: Float32Array[] = [];
  private detect: boolean;
  private asr: Asr;
  private lid: Lid | null;
  private langs: string;
  private startLang: string;
  constructor(asr: Asr, lid: Lid | null, langs: string, startLang: string, detect: boolean) {
    this.asr = asr;
    this.lid = lid;
    this.langs = langs;
    this.startLang = startLang;
    this.detect = detect && !!lid && langs.includes(",");
  }
  /** The first events: whether detection is listening. */
  begin() { return JSON.stringify(this.detect ? [DETECTING_ON] : []); }
  setLanguage() {}
  /** Keeps the audio; no events yet (""). */
  push(x: Float32Array) { this.parts.push(x); return ""; }
  /** The events, a JSON array each: "detected", then "commit"s, a piece of the file at a time. */
  *events(): Generator<string> {
    let n = 0;
    for (const p of this.parts) n += p.length;
    const pcm = new Float32Array(n);
    for (let i = 0, o = 0; i < this.parts.length; o += this.parts[i++].length) pcm.set(this.parts[i], o);
    this.parts = [];
    let lang = this.startLang;
    if (this.detect) {
      const sp = speechOnly(pcm), len = Math.min(sp.length, RATE * 10);
      const v = len >= RATE / 2 ? verdict(this.langs.split(","), this.lid!.probs(sp.subarray(0, len), this.langs)) : null;
      if (v && v.p >= 0.6) lang = v.lang;
      yield JSON.stringify([{ type: "detected", lang }]); // also ends "detecting"
    }
    if (!n) return;
    const f = this.asr.file(pcm, lang);
    try {
      for (let w; (w = this.asr.fileNext(f)) !== null;) if (w.length > 2) yield `[{"type":"commit","words":${w}}]`;
    } finally { this.asr.fileFree(f); }
  }
  free() {}
}
