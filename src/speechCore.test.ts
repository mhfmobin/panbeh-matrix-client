import { test } from "node:test";
import assert from "node:assert/strict";
import { FileRecording, level, speechOnly, verdict, type Asr, type Lid } from "./speechCore.ts";

test("detection hears only the speech: silence around it is cut, with 200 ms kept on each side", () => {
  const a = new Float32Array(16000 * 3); // 1 s silence (a little noise), 1 s tone, 1 s silence
  for (let i = 0; i < a.length; i++) a[i] = i >= 16000 && i < 32000 ? 0.3 * Math.sin(i / 5) : 0.0005 * Math.sin(i * 1.7);
  const s = speechOnly(a);
  assert.ok(s.length > 16000 && s.length < 16000 + 2 * 0.25 * 16000, String(s.length));
  assert.equal(speechOnly(new Float32Array(100)).length, 0);
});

test("a verdict is the likeliest listed language and its share of theirs; noise gives none", () => {
  const v = verdict(["fa", "en"], [0.6, 0.2]);
  assert.equal(v?.lang, "fa");
  assert.ok(Math.abs(v!.p - 0.75) < 1e-9);
  assert.equal(verdict(["fa", "en"], [0.01, 0.02]), null);
  assert.equal(verdict(["fa", "en"], null), null);
});

test("loudness reaches 1 for ordinary speech and 0 for silence", () => {
  assert.equal(level(new Float32Array(1600)), 0);
  assert.equal(level(new Float32Array(1600).fill(0.2)), 1);
});

test("a file recording keeps the audio, then recognizes it in the language detection picks, a piece at a time", () => {
  const asked: [number, string][] = [];
  const asr = {
    file: (pcm: Float32Array, lang: string) => { asked.push([pcm.length, lang]); return 7; },
    fileNext: (() => { const w = ['[{"text":"hi","start":0,"end":1}]', "[]", null]; return () => w.shift()!; })(),
    fileFree: () => {},
  } as unknown as Asr;
  const lid = { probs: () => [0.1, 0.8] } as unknown as Lid;
  const r = new FileRecording(asr, lid, "fa,en", "fa", true);
  const quiet = () => new Float32Array(16000).map((_, i) => 0.0005 * Math.sin(i * 1.7));
  assert.equal(r.push(quiet()), "");
  r.push(new Float32Array(16000).map((_, i) => 0.3 * Math.sin(i / 5)));
  r.push(quiet());
  const out = [...r.events()];
  assert.deepEqual(asked, [[48000, "en"]]);
  assert.deepEqual(out, ['[{"type":"detected","lang":"en"}]', '[{"type":"commit","words":[{"text":"hi","start":0,"end":1}]}]']);
});
