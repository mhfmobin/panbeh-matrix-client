import { test } from "node:test";
import assert from "node:assert/strict";
import { bottomRow, canRejoin, legacyEnd, peerGone, signalLevel, talkGate, worseSignal } from "./callView.ts";

test("legacyEnd", () => {
  assert.equal(legacyEnd(undefined, true, false), "declined");
  assert.equal(legacyEnd("user_busy", false, false), "busy");
  assert.equal(legacyEnd("invite_timeout", false, false), "noAnswer");
  assert.equal(legacyEnd("ice_failed", false, true), "lost");
  assert.equal(legacyEnd("user_hangup", false, true), "ended");
});

test("canRejoin: not when someone meant it", () => {
  for (const r of ["CLIENT_INITIATED", "DUPLICATE_IDENTITY", "PARTICIPANT_REMOVED", "ROOM_DELETED", "ROOM_CLOSED"]) assert.equal(canRejoin(r), false, r);
  for (const r of [undefined, "UNKNOWN_REASON", "SERVER_SHUTDOWN", "SIGNAL_CLOSE"]) assert.equal(canRejoin(r), true, String(r));
});

test("peerGone: a hang-up ends, a drop waits", () => {
  const p = { inLivekit: false, hasMembership: true, waiting: false };
  assert.equal(peerGone({ ...p, leftReason: "CLIENT_INITIATED" }), "end");
  assert.equal(peerGone({ ...p, leftReason: "SIGNAL_CLOSE" }), "wait");
  assert.equal(peerGone(p), "wait");
  assert.equal(peerGone({ ...p, hasMembership: false, waiting: true }), "wait"); // the server removed them while they were offline
  assert.equal(peerGone({ ...p, hasMembership: false }), "end"); // gone, LiveKit never said anything
  assert.equal(peerGone({ ...p, inLivekit: true, hasMembership: false }), "stay"); // LiveKit hasn't noticed yet, it will
});

test("signal bars", () => {
  assert.deepEqual(["excellent", "good", "poor", "lost", "unknown", undefined].map(signalLevel), [4, 3, 1, 0, undefined, undefined]);
  assert.equal(worseSignal(4, 1), 1);
  assert.equal(worseSignal(undefined, 3), 3);
  assert.equal(worseSignal(0, 4), 0);
});

test("talkGate: after 1 s of talk, at most every 10 s", () => {
  const g = talkGate({ level: 0.02, holdMs: 1000, everyMs: 10_000 });
  assert.equal(g(0.1, 0), false);
  assert.equal(g(0.1, 900), false);
  assert.equal(g(0.1, 1000), true);
  assert.equal(g(0.1, 5000), false);
  assert.equal(g(0.1, 11_000), true);
  const q = talkGate({ level: 0.02, holdMs: 1000, everyMs: 10_000 });
  q(0.1, 0);
  q(0, 600);
  assert.equal(q(0.1, 1100), false); // a pause of 500 ms or more starts over
});

test("bottomRow", () => {
  assert.deepEqual(bottomRow({ native: true, group: false, legacy: false, canShare: false }), ["speaker", "video", "mute", "emoji", "end"]);
  assert.deepEqual(bottomRow({ native: true, group: true, legacy: false, canShare: false }), ["speaker", "video", "mute", "hand", "emoji", "end"]);
  assert.deepEqual(bottomRow({ native: false, group: false, legacy: true, canShare: true }), ["share", "video", "mute", "end"]);
});
