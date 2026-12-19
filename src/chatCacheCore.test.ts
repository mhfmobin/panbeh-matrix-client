import { test } from "node:test";
import assert from "node:assert/strict";
import type { IEvent } from "matrix-js-sdk";
import { pickStretch, redactIn, type ChatRecord } from "./chatCacheCore.ts";

const list = (n: number, hidden: (i: number) => boolean = () => false) => Array.from({ length: n }, (_, i) => ({ id: "$" + i, shown: !hidden(i) }));
const shownIn = (l: { shown: boolean }[], [a, b]: [number, number]) => l.slice(a, b).filter((x) => x.shown).length;

test("pickStretch: the newest 30 when nothing says otherwise", () => {
  assert.deepEqual(pickStretch(list(100), { unread: false }), [70, 100]);
  assert.deepEqual(pickStretch(list(12), { unread: false }), [0, 12]);
  assert.deepEqual(pickStretch([], { unread: false }), [0, 0]);
});
test("pickStretch: hidden events don't count", () => {
  const l = list(100, (i) => i % 2 === 1);
  const r = pickStretch(l, { unread: false });
  assert.equal(shownIn(l, r), 30);
  assert.equal(r[1], 100);
});
test("pickStretch: around a saved spot, 10 above it and a screenful below", () => {
  assert.deepEqual(pickStretch(list(100), { spot: "$40", unread: false }), [30, 70]);
  assert.deepEqual(pickStretch(list(100), { spot: "$95", unread: false }), [70, 100]); // near the end: still 30
  assert.deepEqual(pickStretch(list(100), { spot: "$gone", unread: false }), [70, 100]);
});
test("pickStretch: from a little above the read point when there's unread; a saved spot wins", () => {
  assert.deepEqual(pickStretch(list(100), { read: "$60", unread: true }), [55, 90]);
  assert.deepEqual(pickStretch(list(100), { read: "$60", unread: false }), [70, 100]);
  assert.deepEqual(pickStretch(list(100), { spot: "$40", read: "$60", unread: true }), [30, 70]);
});

const ev = (id: string, content: object, type = "m.room.message") => ({ event_id: id, room_id: "!r", sender: "@a:x", origin_server_ts: 1, type, content, unsigned: {} }) as unknown as IEvent;
const rec = (): ChatRecord => ({ v: 1, roomId: "!r", savedAt: 1, joined: 2, state: [], receipts: [], readMarker: null, pos: null, atEnd: true, threads: {},
  events: [ev("$1", { body: "secret" }), ev("$2", { body: "other" }), ev("$3", { body: "* edited secret", "m.relates_to": { rel_type: "m.replace", event_id: "$1" } })],
  refs: [ev("$q", { body: "quoted" })] });

test("redactIn: a deleted message's text and its edits are gone", () => {
  const r = redactIn(rec(), "$1")!;
  assert.deepEqual(r.events.map((e) => e.event_id), ["$2"]);
  assert.ok(!JSON.stringify(r).includes("secret"));
});
test("redactIn: in the quoted ones too; null when it isn't there", () => {
  assert.ok(!JSON.stringify(redactIn(rec(), "$q")).includes("quoted"));
  assert.equal(redactIn(rec(), "$nope"), null);
});
