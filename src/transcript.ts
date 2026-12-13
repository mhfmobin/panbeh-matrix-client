// What a voice-typing session has said so far, from tinyasr's events (android/app/src/main/cpp/tinyasr/include/tinyasr.h).
export type Word = { text: string; start: number; end: number };
export type Event =
  | { type: "commit"; words: Word[] }
  | { type: "replace"; words: Word[] }
  | { type: "partial"; open: Word[]; tail: Word[] }
  | { type: "language"; lang: string }
  | { type: "eou"; at: number; p: number };

/** Joins recognized words into text. */
const join = (ws: Word[]) => ws.map((w) => w.text).join(" ");

/** The text a dictation has produced so far: final words, then the ones still being recognized. */
export class Transcript {
  committed = "";
  partial = "";
  /** Applies tinyasr's events (a JSON array). */
  apply(json: string) {
    let evs: Event[];
    try { evs = JSON.parse(json); } catch { return; }
    for (const e of evs) {
      if (e.type === "commit" && e.words.length) this.committed = [this.committed, join(e.words)].filter(Boolean).join(" ");
      else if (e.type === "replace") this.committed = join(e.words);
      else if (e.type === "partial") this.partial = [join(e.open), join(e.tail)].filter(Boolean).join(" ");
    }
  }
  get text() { return [this.committed, this.partial].filter(Boolean).join(" "); }
}

