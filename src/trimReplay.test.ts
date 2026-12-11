import { test } from "node:test";
import assert from "node:assert/strict";
import { trimRoom, trimSaved, trimmedPage } from "./trimReplay.ts";

const msg = (id: string, extra = {}) => ({ event_id: id, type: "m.room.encrypted", content: { ...extra } });
const room = (evs: object[], readId: string) => ({
  timeline: { events: evs, prev_batch: "srv-token" },
  state: { events: [{ event_id: "c", type: "m.room.create", state_key: "" }] },
  ephemeral: { events: [{ type: "m.receipt", content: { [readId]: { "m.read": { "@me:x": { ts: 1 } } } } }] },
});

test("keeps the last messages and everything after the read point; state and relations follow", () => {
  const evs = [msg("1"), { event_id: "n", type: "m.room.name", state_key: "", content: { name: "N" } }, msg("2"), msg("3"),
    msg("4"), { event_id: "r", type: "m.reaction", content: { "m.relates_to": { rel_type: "m.annotation", event_id: "1" } } }, msg("5"), msg("6")];
  const r = room(evs, "6");
  const d = trimRoom(r, "@me:x", 3)!;
  assert.deepEqual(r.timeline.events.map((e: any) => e.event_id), ["4", "5", "6"]); // the reaction to 1 went with 1
  assert.deepEqual(d.events.map((e: any) => e.event_id), ["1", "n", "2", "3", "r"]);
  assert.ok(r.state.events.some((e: any) => e.event_id === "n"));
  assert.equal(r.timeline.prev_batch, "pbcache.4");
});

test("unread messages past the last few all stay; no read point keeps everything", () => {
  const evs = [1, 2, 3, 4, 5, 6].map((i) => msg(String(i)));
  const r = room(evs, "1");
  trimRoom(r, "@me:x", 3);
  assert.deepEqual(r.timeline.events.map((e: any) => e.event_id), ["2", "3", "4", "5", "6"]);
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
