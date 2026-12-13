import { test } from "node:test";
import assert from "node:assert/strict";
import { base64ToFloat32, hasSound, mono, pcmToBase64, toInt16 } from "./pcm.ts";

test("mono averages the channels; one channel is kept as it is", () => {
  const a = new Float32Array([0.5, -0.5, 1]);
  assert.equal(mono([a]), a);
  assert.deepEqual([...mono([new Float32Array([1, 0, 0.5]), new Float32Array([0, 0, -0.5, 9])])], [0.5, 0, 0]);
});

test("toInt16 scales to 16-bit and clips", () => {
  assert.deepEqual([...toInt16(new Float32Array([0, 1, -1, 2, -2, 0.5]))], [0, 32767, -32768, 32767, -32768, 16384]);
});

test("base64 round trip, little-endian, as SpeechPlugin.java reads it", () => {
  const x = new Int16Array([0, 1, -1, 32767, -32768, 256]);
  const b64 = pcmToBase64(x);
  assert.deepEqual([...Buffer.from(b64, "base64")], [0, 0, 1, 0, 255, 255, 255, 127, 0, 128, 0, 1]);
  assert.deepEqual([...base64ToFloat32(b64)].map((v) => Math.round(v * 32768)), [...x]);
});

test("base64 of a long recording (past one String.fromCharCode batch)", () => {
  const x = new Int16Array(100_000).map((_, i) => (i * 37) % 65536 - 32768);
  assert.deepEqual([...base64ToFloat32(pcmToBase64(x))].map((v) => Math.round(v * 32768)), [...x]);
});

test("hasSound: silence and hiss are nothing, speech-level sound is something", () => {
  assert.equal(hasSound(new Int16Array(16000)), false);
  assert.equal(hasSound(new Int16Array(16000).map((_, i) => (i % 2 ? 20 : -20))), false);
  assert.equal(hasSound(new Int16Array(16000).map((_, i) => Math.round(3000 * Math.sin(i / 5)))), true);
  assert.equal(hasSound(new Int16Array(100)), false); // shorter than one 30 ms frame
});
