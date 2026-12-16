// What a voice-typing session has said so far, from tinyasr's events (android/app/src/main/cpp/tinyasr/include/tinyasr.h).
export type Word = { text: string; start: number; end: number };
export type Event =
  | { type: "commit"; words: Word[] }
  | { type: "replace"; words: Word[] }
  | { type: "partial"; open: Word[]; tail: Word[] }
  | { type: "language"; lang: string }
  /** Panbeh's own (Speech.java): recognizing starts over in `lang`; the text so far goes (keep: false: the recording is
   *  recognized again in `lang` right after) or stays as it is (keep: true: the new language goes on from here) */
  | { type: "restart"; lang: string; keep: boolean }
  /** Panbeh's own: language detection agrees with the language it's listening in */
  | { type: "detected"; lang: string }
  /** Panbeh's own: language detection starts listening for the language, or gives up (a "detected" or "restart" ends it too) */
  | { type: "detecting"; on: boolean }
  | { type: "eou"; at: number; p: number };

/** Joins recognized words into text. */
const join = (ws: Word[]) => ws.map((w) => w.text).join(" ");

/** The text a dictation has produced so far: final words, then the ones still being recognized. */
export class Transcript {
  /** text from before a restart that kept it */
  kept = "";
  committed = "";
  partial = "";
  /** the language it's listening in, once a restart or detection has said */
  lang: string | null = null;
  /** language detection hasn't decided yet */
  detecting = false;
  /** the final words with their times (seconds into the recording): those of `kept`, then of `committed` */
  private keptWords: Word[] = [];
  private committedWords: Word[] = [];
  /** a restart kept the text: the new session counts its times from where it began, which isn't known here */
  private untimed = false;
  /** Applies tinyasr's events (a JSON array). */
  apply(json: string) {
    let evs: Event[];
    try { evs = JSON.parse(json); } catch { return; }
    for (const e of evs) {
      if (e.type === "commit" && e.words.length) {
        this.committed = [this.committed, join(e.words)].filter(Boolean).join(" ");
        this.committedWords.push(...e.words);
      } else if (e.type === "replace") { this.committed = join(e.words); this.committedWords = [...e.words]; }
      else if (e.type === "partial") this.partial = [join(e.open), join(e.tail)].filter(Boolean).join(" ");
      else if (e.type === "restart") {
        this.kept = e.keep ? [this.kept, this.committed].filter(Boolean).join(" ") : ""; // the session finished first: all its words are committed
        this.keptWords = e.keep ? [...this.keptWords, ...this.committedWords] : [];
        this.untimed = e.keep; // keep: false recognizes the recording again from its start, so times count from 0 again
        this.committed = this.partial = "";
        this.committedWords = [];
        this.lang = e.lang;
        this.detecting = false;
      } else if (e.type === "detected") { this.lang = e.lang; this.detecting = false; }
      else if (e.type === "detecting") this.detecting = e.on;
    }
  }
  /** the words that won't change any more (short of a language switch) */
  get final() { return [this.kept, this.committed].filter(Boolean).join(" "); }
  get text() { return [this.final, this.partial].filter(Boolean).join(" "); }
  /** The final words with when each was said (seconds from the start of the recording), or null when that isn't known
   *  (after a restart that kept the text). They spell `final`, joined with spaces. */
  get words(): Word[] | null { return this.untimed ? null : [...this.keptWords, ...this.committedWords]; }
}

