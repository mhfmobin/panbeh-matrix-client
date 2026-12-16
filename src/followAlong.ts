// Follow-along voice messages: the word being said lights up in the message's text while it plays, and a tap on a word
// plays from there. The engine that turns a voice message into text (speech.ts) says when each word was said; these
// are the parts that don't need the page (VoiceText.tsx draws them).
import { matchRanges } from "./logic.ts";

/** A word of a voice message's text and when it's said: [text, start, end], seconds from the start of its audio. */
export type TimedWord = [string, number, number];

/** The word lights up a little before the engine says it starts: the screen draws a frame late, and a word that lights
 *  up after it's heard feels behind. */
export const LEAD = 0.05;
/** In a pause longer than this after a word, nothing is lit (the speaker isn't saying anything). */
export const PAUSE = 0.6;
/** A tap on a word plays from a little before it: the engine's start can fall just inside the word's first sound. */
export const BEFORE = 0.15;

const round = (x: number) => Math.round(x * 1000) / 1000;

/** The engine's words, fit to keep for `text`, or null when they can't be trusted: they must spell the text (joined
 *  with spaces, as speech.ts joins them), with times that are numbers, not negative, and in order. */
export function timedWords(words: readonly { text: string; start: number; end: number }[] | null | undefined, text: string): TimedWord[] | null {
  if (!words?.length || words.map((w) => w.text).join(" ") !== text) return null;
  const out: TimedWord[] = [];
  let last = 0;
  for (const w of words) {
    if (!w.text || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.start < 0) return null;
    if (w.start < last - 0.05) return null; // out of order: not times of this text
    const start = Math.max(w.start, last), end = Math.max(w.end, start);
    out.push([w.text, round(start), round(end)]);
    last = start;
  }
  return out[out.length - 1][2] > 0 ? out : null; // all at 0: no times at all
}

/** Saved words still fit the saved text (a later version could save either alone). */
export const fits = (words: readonly TimedWord[] | null | undefined, text: string | null | undefined): words is TimedWord[] =>
  !!words?.length && !!text && words.map((w) => w[0]).join(" ") === text;

/** The word being said at `t` (the audio's time, s), or -1: before the first, or in a pause after one. */
export function wordAt(words: readonly TimedWord[], t: number): number {
  const at = t + LEAD;
  let lo = 0, hi = words.length - 1, i = -1;
  while (lo <= hi) { // the last word that has started
    const m = (lo + hi) >> 1;
    if (words[m][1] <= at) { i = m; lo = m + 1; } else hi = m - 1;
  }
  return i >= 0 && t <= words[i][2] + PAUSE ? i : -1;
}

/** Where a tap on the word plays from. */
export const seekTime = (w: TimedWord) => Math.max(0, w[1] - BEFORE);

/** Each word's first character in the text (the words joined with spaces). */
export function wordOffsets(words: readonly TimedWord[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (const w of words) { out.push(at); at += w[0].length + 1; }
  return out;
}

/** The words that [a, b) of the text touches. */
export function wordsIn(words: readonly TimedWord[], a: number, b: number): number[] {
  const offs = wordOffsets(words), out: number[] = [];
  words.forEach((w, i) => { if (offs[i] < b && offs[i] + w[0].length > a) out.push(i); });
  return out;
}

/** Where to play from for the first place `term` is said (search's own matching: ی/ك and ZWNJ folded), or null. */
export function termTime(words: readonly TimedWord[], term: string): number | null {
  const r = matchRanges(words.map((w) => w[0]).join(" "), term.trim(), 1)[0];
  const i = r ? wordsIn(words, r[0], r[1])[0] : undefined;
  return i === undefined ? null : seekTime(words[i]);
}

/** A word's punctuation before and after it, apart from the word itself, so the light sits on the word alone:
 *  "«سلام،" → ["«", "سلام", "،"]. A word that is only punctuation stays whole. */
export function splitPunct(s: string): [string, string, string] {
  const m = /^(\p{P}*)(.*?)(\p{P}*)$/su.exec(s);
  return m && m[2] ? [m[1], m[2], m[3]] : ["", s, ""];
}
