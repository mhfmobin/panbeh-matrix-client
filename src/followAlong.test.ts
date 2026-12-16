import { test } from "node:test";
import assert from "node:assert/strict";
import { fits, seekTime, splitPunct, termTime, timedWords, wordAt, wordOffsets, wordsIn, type TimedWord } from "./followAlong.ts";

const w = (text: string, start: number, end: number) => ({ text, start, end });

test("the engine's words are kept only when they spell the text, with times in order", () => {
  const ws = [w("سلام،", 0.52, 0.9), w("امروز", 1.1, 1.5), w("خوبی؟", 1.6, 2.0004)];
  assert.deepEqual(timedWords(ws, "سلام، امروز خوبی؟"), [["سلام،", 0.52, 0.9], ["امروز", 1.1, 1.5], ["خوبی؟", 1.6, 2]]);
  assert.equal(timedWords(ws, "سلام امروز خوبی"), null); // another text (a later edit, a forced language)
  assert.equal(timedWords([], ""), null);
  assert.equal(timedWords(null, "x"), null);
  assert.equal(timedWords([w("a", 0, 0), w("b", 0, 0)], "a b"), null); // no times at all
  assert.equal(timedWords([w("a", 2, 3), w("b", 1, 1.5)], "a b"), null); // out of order
  assert.equal(timedWords([w("a", NaN, 1)], "a"), null);
  assert.equal(timedWords([w("a", -1, 1)], "a"), null);
  // a small overlap and an end before the start are evened out, not refused
  assert.deepEqual(timedWords([w("a", 1, 1.4), w("b", 0.98, 0.9)], "a b"), [["a", 1, 1.4], ["b", 1, 1]]);
});

test("fits: saved words go with the saved text only", () => {
  const ws: TimedWord[] = [["Hi", 0, 0.3], ["there.", 0.4, 0.8]];
  assert.equal(fits(ws, "Hi there."), true);
  assert.equal(fits(ws, "Hi there"), false);
  assert.equal(fits(undefined, "Hi"), false);
  assert.equal(fits(ws, null), false);
});

const words: TimedWord[] = [["one", 0.5, 0.8], ["two", 0.9, 1.2], ["three", 3, 3.4]];

test("the lit word: the last one started, none before the first or in a long pause", () => {
  assert.equal(wordAt(words, 0), -1);
  assert.equal(wordAt(words, 0.46), 0); // a little early (LEAD)
  assert.equal(wordAt(words, 0.82), 0); // the short gap between two words keeps the earlier lit
  assert.equal(wordAt(words, 1.0), 1);
  assert.equal(wordAt(words, 1.7), 1); // just after it ends
  assert.equal(wordAt(words, 2.2), -1); // a pause: nothing lit
  assert.equal(wordAt(words, 3.1), 2);
  assert.equal(wordAt(words, 99), -1); // after the last word
  assert.equal(wordAt([], 1), -1);
  assert.equal(wordAt([["x", 0, 0.2]], 0), 0);
});

test("a tap plays from a little before the word, never before the start", () => {
  assert.equal(seekTime(["x", 1, 2]), 0.85);
  assert.equal(seekTime(["x", 0.05, 0.2]), 0);
});

test("offsets and ranges map text positions to words", () => {
  assert.deepEqual(wordOffsets(words), [0, 4, 8]);
  assert.deepEqual(wordsIn(words, 0, 3), [0]);
  assert.deepEqual(wordsIn(words, 2, 6), [0, 1]); // "e tw": spans two words
  assert.deepEqual(wordsIn(words, 3, 4), []); // the space alone
  assert.deepEqual(wordsIn(words, 9, 20), [2]);
});

test("a search term is found where it's said, across words, with search's folding", () => {
  assert.equal(termTime(words, "two thr"), 0.75);
  assert.equal(termTime(words, "THREE"), 2.85);
  assert.equal(termTime(words, "four"), null);
  assert.equal(termTime(words, "  "), null);
  const fa: TimedWord[] = [["سلام", 0.2, 0.6], ["مي‌خواهم", 1, 1.6], ["بروم", 1.7, 2]]; // Arabic ي and a ZWNJ
  assert.equal(termTime(fa, "میخواهم برو"), 0.85);
});

test("punctuation stays outside the lit word", () => {
  assert.deepEqual(splitPunct("«سلام،"), ["«", "سلام", "،"]);
  assert.deepEqual(splitPunct("Hello,"), ["", "Hello", ","]);
  assert.deepEqual(splitPunct("e-mail"), ["", "e-mail", ""]);
  assert.deepEqual(splitPunct("۲۰۲۶"), ["", "۲۰۲۶", ""]);
  assert.deepEqual(splitPunct("..."), ["", "...", ""]);
  assert.deepEqual(splitPunct("رفت..."), ["", "رفت", "..."]);
});
