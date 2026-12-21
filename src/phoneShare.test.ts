import test from "node:test";
import assert from "node:assert/strict";
import { codecOf, parseChunk } from "./phoneShare.ts";

test("codecOf: profile, constraints and level from the SPS", () => {
  assert.equal(codecOf(new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x28, 0xaa])), "avc1.42e028");
  assert.equal(codecOf(new Uint8Array([0, 0, 1, 0x67, 0x64, 0x00, 0x1f])), "avc1.64001f"); // 3-byte start code, High profile
});

test("parseChunk", () => {
  const b = new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0x03, 0xe8, 9, 9]).buffer;
  assert.deepEqual(parseChunk(b), { key: true, ts: 1000, data: new Uint8Array([9, 9]) });
});
