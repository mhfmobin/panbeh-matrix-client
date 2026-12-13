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
