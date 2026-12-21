import { test } from "node:test";
import assert from "node:assert/strict";
import { batchNotes, bottomRow, canRejoin, handOrder, legacyEnd, offPageSpeaker, peerGone, peopleOrder, pages, signalLevel, spotlight, stripOf, talkGate, tileOrder, videoLayout, voiceCols, worseSignal } from "./callView.ts";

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

test("tileOrder: you first, then by join time", () => {
  assert.deepEqual(tileOrder([{ key: "c", joined: 3, local: false }, { key: "me", joined: 9, local: true }, { key: "b", joined: 1, local: false }, { key: "a", joined: 1, local: false }]), ["me", "a", "b", "c"]);
});

test("pages: a join never moves earlier tiles", () => {
  const before = pages(["me", "a", "b", "c", "d", "e", "f"], 6), after = pages(["me", "a", "b", "c", "d", "e", "f", "g"], 6);
  assert.deepEqual(after[0], before[0]);
  assert.deepEqual(after[1], ["f", "g"]);
  assert.deepEqual(pages([], 6), []);
});

test("videoLayout", () => {
  assert.deepEqual([1, 2, 3].map((n) => videoLayout(n, true)), ["one", "stack", "grid"]);
  assert.deepEqual([1, 2].map((n) => videoLayout(n, false)), ["one", "grid"]);
});

test("voiceCols", () => {
  assert.deepEqual([1, 4, 5, 12].map(voiceCols), [2, 2, 3, 3]);
});

test("spotlight: pin wins, newest share, never your own, gone = none", () => {
  const sh = [{ key: "a:s", since: 1, local: false }, { key: "b:s", since: 2, local: false }, { key: "me:s", since: 3, local: true }];
  assert.equal(spotlight({ shares: sh, present: ["a:s", "b:s", "me:s"] }), "b:s");
  assert.equal(spotlight({ pin: "c", shares: sh, present: ["a:s", "b:s", "c"] }), "c");
  assert.equal(spotlight({ pin: "gone", shares: [], present: ["a"] }), undefined);
  assert.equal(spotlight({ shares: [sh[2]], present: ["me:s"] }), undefined);
});

test("stripOf: the speaker is always shown", () => {
  assert.deepEqual(stripOf(["me", "a", "b", "c", "d"], "a", "d", 3), ["me", "b", "d"]);
  assert.deepEqual(stripOf(["me", "a", "b", "c"], "a", "b", 3), ["me", "b", "c"]);
});

test("offPageSpeaker", () => {
  assert.deepEqual(offPageSpeaker([["me", "a"], ["b"]], 0, ["b"]), { key: "b", page: 1 });
  assert.equal(offPageSpeaker([["me", "a"], ["b"]], 0, ["a"]), undefined);
});

test("handOrder: by when the hand went up", () => {
  assert.deepEqual(handOrder([{ key: "b", ts: 5 }, { key: "a", ts: 2 }]), ["a", "b"]);
});

test("peopleOrder", () => {
  assert.deepEqual(peopleOrder([{ key: "z", name: "Zed", speaking: false }, { key: "y", name: "Yas", speaking: true }, { key: "h", name: "Ali", hand: 7, speaking: false }, { key: "g", name: "Bob", hand: 3, speaking: true }]), ["g", "h", "y", "z"]);
});

test("batchNotes: two names, more becomes a count", () => {
  assert.deepEqual(batchNotes([{ kind: "join", name: "A" }, { kind: "join", name: "B" }]), [{ kind: "join", name: "A" }, { kind: "join", name: "B" }]);
  assert.deepEqual(batchNotes(["A", "B", "C", "D", "E"].map((name) => ({ kind: "join" as const, name }))), [{ kind: "join", count: 5 }]);
  assert.deepEqual(batchNotes([{ kind: "join", name: "A" }, { kind: "leave", name: "B" }, { kind: "leave", name: "C" }, { kind: "leave", name: "D" }]), [{ kind: "join", name: "A" }, { kind: "leave", count: 3 }]);
});

test("spotlight: a pin that left falls back to the newest share", () => {
  assert.equal(spotlight({ pin: "gone", shares: [{ key: "c:s", since: 1, local: false }], present: ["c:s"] }), "c:s");
});
