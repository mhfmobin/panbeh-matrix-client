import { test } from "node:test";
import assert from "node:assert/strict";
import { trimRoom, trimSaved, trimmedLeft, trimmedPage } from "./trimReplay.ts";

const msg = (id: string, extra = {}) => ({ event_id: id, type: "m.room.message", content: { body: id, ...extra } });
const room = (evs: object[], readId: string) => ({
  timeline: { events: evs, prev_batch: "srv-token" },
  state: { events: [{ event_id: "c", type: "m.room.create", state_key: "" }] },
  ephemeral: { events: [{ type: "m.receipt", content: { [readId]: { "m.read": { "@me:x": { ts: 1 } } } } }] },
});

test("keeps the last messages and everything after the read point; dropped state goes into the state", () => {
  const evs = [msg("1"), { event_id: "n", type: "m.room.name", state_key: "", content: { name: "N" } }, msg("2"), msg("3"),
    msg("4"), { event_id: "r", type: "m.reaction", content: { "m.relates_to": { rel_type: "m.annotation", event_id: "1" } } }, msg("5"), msg("6")];
  const r = room(evs, "6");
  const d = trimRoom(r, "@me:x", 3)!;
  assert.deepEqual(r.timeline.events.map((e: any) => e.event_id), ["4", "r", "5", "6"]); // the reaction to 1 stays in order
  assert.deepEqual(d.events.map((e: any) => e.event_id), ["1", "n", "2", "3"]);
  assert.ok(r.state.events.some((e: any) => e.event_id === "n"));
  assert.equal(r.timeline.prev_batch, "pbcache.4");
});

test("unread messages past the last few all stay; no read point keeps everything", () => {
  const evs = [1, 2, 3, 4, 5, 6].map((i) => msg(String(i)));
  const r = room(evs, "1");
  const r2 = room(evs, "2");
  trimRoom(r2, "@me:x", 3);
  assert.deepEqual(r2.timeline.events.map((e: any) => e.event_id), ["2", "3", "4", "5", "6"]); // the read event stays too
  assert.equal(trimRoom(r, "@me:x", 3), null); // read at the first: nothing before it to drop
  assert.equal(trimRoom(room(evs, "zz"), "@me:x", 3), null);
});

test("paging back serves the dropped events newest first, then the server's token", () => {
  const evs = [1, 2, 3, 4, 5, 6].map((i) => msg(String(i)));
  trimSaved({ join: { "!a:x": room(evs, "6") } }, "@me:x", 2);
  const page = async (from: string, limit: number) => (await trimmedPage(`https://s/_matrix/client/v3/rooms/!a%3Ax/messages?dir=b&from=${from}&limit=${limit}`)!.json());
  return page("pbcache.5", 3).then(async (p) => {
    assert.deepEqual(p.chunk.map((e: any) => e.event_id), ["4", "3", "2"]);
    const q = await page(p.end, 3);
    assert.deepEqual(q.chunk.map((e: any) => e.event_id), ["1"]);
    assert.equal(q.end, "srv-token");
  });
});

test("a chat with no message among its saved events keeps them all", () => {
  const evs = [{ event_id: "s", type: "m.room.member", state_key: "@b:x", content: {} },
    { event_id: "r", type: "m.reaction", content: { "m.relates_to": { rel_type: "m.annotation", event_id: "old" } } }];
  assert.equal(trimRoom(room(evs, "r"), "@me:x", 1), null);
});

test("a thread's own receipt isn't the chat's read point", () => {
  const evs = [1, 2, 3, 4, 5, 6].map((i) => msg(String(i)));
  const r = room(evs, "2");
  r.ephemeral.events.push({ type: "m.receipt", content: { "6": { "m.read": { "@me:x": { ts: 2, thread_id: "$root" } } } } } as any);
  trimRoom(r, "@me:x", 1);
  assert.deepEqual(r.timeline.events.map((e: any) => e.event_id), ["2", "3", "4", "5", "6"]);
});

test("a dropped message deleted later comes back deleted", () => {
  const evs = [msg("1"), msg("2"), msg("3"), { event_id: "x", type: "m.room.redaction", redacts: "1", content: { redacts: "1" } }, msg("4")];
  const r = room(evs, "4");
  const d = trimRoom(r, "@me:x", 1)!;
  const one: any = d.events.find((e: any) => e.event_id === "1");
  assert.deepEqual(one.content, {});
  assert.equal(one.unsigned.redacted_because.event_id, "x");
});


test("how much of a chat is still set aside, by its back token", () => {
  trimSaved({ join: { "!left:x": room([1, 2, 3, 4, 5, 6].map((i) => msg(String(i))), "6") } }, "@me:x", 2);
  assert.equal(trimmedLeft("!left:x", "pbcache.5"), 4); // as trimmed
  assert.equal(trimmedLeft("!left:x", "pbcache.3"), 2); // the chat paged part of it back already
  assert.equal(trimmedLeft("!left:x", "pbcache.1"), 0);
  assert.equal(trimmedLeft("!left:x", "srv-token"), 0);
  assert.equal(trimmedLeft("!left:x", "pbcache.other"), 0); // historyCache's own token
  assert.equal(trimmedLeft("!never:x", "pbcache.5"), 0);
  assert.equal(trimmedLeft("!left:x", null), 0);
});
