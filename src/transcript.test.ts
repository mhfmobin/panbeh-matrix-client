import { test } from "node:test";
import assert from "node:assert/strict";
import { Transcript } from "./transcript.ts";

const w = (text: string) => ({ text, start: 0, end: 0 });

test("partial words show after the committed ones and are replaced, not added", () => {
  const t = new Transcript();
  t.apply(JSON.stringify([{ type: "partial", open: [w("سلام")], tail: [] }]));
  assert.equal(t.text, "سلام");
  t.apply(JSON.stringify([{ type: "partial", open: [w("سلام،"), w("امروز")], tail: [w("هوا")] }]));
  assert.equal(t.text, "سلام، امروز هوا");
  t.apply(JSON.stringify([{ type: "commit", words: [w("سلام،"), w("امروز"), w("هوا")] }, { type: "partial", open: [], tail: [] }]));
  assert.equal(t.text, "سلام، امروز هوا");
  t.apply(JSON.stringify([{ type: "eou", at: 1, p: 0.9 }, { type: "partial", open: [w("خوب")], tail: [] }]));
  assert.equal(t.text, "سلام، امروز هوا خوب");
  assert.equal(t.final, "سلام، امروز هوا");
  assert.equal(t.partial, "خوب");
  t.apply(JSON.stringify([{ type: "commit", words: [w("خوب"), w("است.")] }]));
  assert.equal(t.committed, "سلام، امروز هوا خوب است.");
});

test("replace swaps all committed words; bad JSON is ignored", () => {
  const t = new Transcript();
  t.apply(JSON.stringify([{ type: "commit", words: [w("a")] }, { type: "replace", words: [w("A."), w("B")] }]));
  assert.equal(t.text, "A. B");
  t.apply("not json");
  assert.equal(t.text, "A. B");
});

test("a language switch starts the text over, or keeps it when the recording is too long to recognize again", () => {
  const t = new Transcript();
  t.apply(JSON.stringify([{ type: "commit", words: [w("هلو")] }, { type: "partial", open: [w("ورلد")], tail: [] }]));
  t.apply(JSON.stringify([{ type: "restart", lang: "en", keep: false }, { type: "commit", words: [w("Hello")] }, { type: "partial", open: [w("world")], tail: [] }]));
  assert.equal(t.text, "Hello world");
  assert.equal(t.lang, "en");
  t.apply(JSON.stringify([{ type: "commit", words: [w("world.")] }, { type: "restart", lang: "fa", keep: true }, { type: "partial", open: [w("سلام")], tail: [] }]));
  assert.equal(t.text, "Hello world. سلام");
  t.apply(JSON.stringify([{ type: "replace", words: [w("سلام!")] }, { type: "partial", open: [], tail: [] }]));
  assert.equal(t.text, "Hello world. سلام!");
  t.apply(JSON.stringify([{ type: "detected", lang: "fa" }]));
  assert.equal(t.lang, "fa");
});

test("detecting lasts from its start until detection decides, switches or gives up", () => {
  const t = new Transcript();
  assert.equal(t.detecting, false);
  t.apply(JSON.stringify([{ type: "detecting", on: true }]));
  assert.equal(t.detecting, true);
  t.apply(JSON.stringify([{ type: "commit", words: [w("سلام")] }]));
  assert.equal(t.detecting, true);
  t.apply(JSON.stringify([{ type: "detected", lang: "fa" }]));
  assert.equal(t.detecting, false);
  t.apply(JSON.stringify([{ type: "detecting", on: true }, { type: "restart", lang: "en", keep: false }]));
  assert.equal(t.detecting, false);
  t.apply(JSON.stringify([{ type: "detecting", on: true }, { type: "detecting", on: false }]));
  assert.equal(t.detecting, false);
});
