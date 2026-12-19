import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, MatrixEvent, Room, type IEvent } from "matrix-js-sdk";
import { buildPreviewRoom, isPreview, recordOf, savedRef, savedShield, savedThread } from "./previewRoom.ts";
import type { ChatRecord } from "./chatCacheCore.ts";

const ME = "@me:x", ANN = "@ann:x", BOB = "@bob:x", CY = "@cy:x", ID = "!r:x";
let asked = 0;
const mk = () => createClient({ baseUrl: "http://localhost", userId: ME, fetchFn: () => { asked++; return Promise.reject(new Error("asked the server")); } });
let ts = 1000;
const raw = (id: string, sender: string, type: string, content: object, more: object = {}) =>
  ({ event_id: id, room_id: ID, sender, type, content, origin_server_ts: ts++, unsigned: {}, ...more }) as unknown as IEvent;
const msg = (id: string, sender: string, body: string, more: object = {}) => raw(id, sender, "m.room.message", { msgtype: "m.text", body, ...more });
const member = (u: string, name: string) => raw("$m" + name, u, "m.room.member", { membership: "join", displayname: name }, { state_key: u });
const how = (over = {}) => ({ shown: (e: MatrixEvent) => e.getType() === "m.room.message" && !e.isRelation("m.replace") && !e.isDecryptionFailure(), read: null, threads: {}, ...over });

async function live(events: MatrixEvent[]) {
  const c = mk(), room = new Room(ID, c, ME);
  room.currentState.setStateEvents([raw("$c", ANN, "m.room.create", { creator: ANN }, { state_key: "" }), member(ME, "Me"), member(ANN, "Ann"), member(BOB, "Bob"), member(CY, "Cy"),
    raw("$pw", ANN, "m.room.power_levels", { users: { [ANN]: 100 } }, { state_key: "" })].map((e) => new MatrixEvent(e)));
  room.setSummary({ "m.joined_member_count": 3, "m.invited_member_count": 0, "m.heroes": [] });
  await room.addLiveEvents(events, { addToState: false });
  return room;
}
const again = async (rec: ChatRecord | null) => { const c = mk(); return { c, room: await buildPreviewRoom(c, JSON.parse(JSON.stringify(rec)), ME) }; };
const ids = (r: Room) => r.getLiveTimeline().getEvents().filter((e) => how().shown(e)).map((e) => e.getId());

test("a chat drawn from its record: order, edits, reactions, names, receipts, threads; the server is never asked", async () => {
  const evs = [msg("$1", ANN, "one"), msg("$2", BOB, "two"), msg("$3", ME, "three"),
    raw("$e", BOB, "m.room.message", { msgtype: "m.text", body: "* TWO", "m.new_content": { msgtype: "m.text", body: "TWO" }, "m.relates_to": { rel_type: "m.replace", event_id: "$2" } }),
    raw("$r1", ANN, "m.reaction", { "m.relates_to": { rel_type: "m.annotation", event_id: "$3", key: "👍" } }),
    raw("$r2", BOB, "m.reaction", { "m.relates_to": { rel_type: "m.annotation", event_id: "$3", key: "👍" } })].map((e) => new MatrixEvent(e));
  const room = await live(evs);
  room.addReceipt(new MatrixEvent({ type: "m.receipt", room_id: ID, content: { $r2: { "m.read": { [ANN]: { ts: 5 } } } } }));
  asked = 0;
  const rec = recordOf(room, ME, null, how({ threads: { $1: { replies: 4, faces: [], last: 9, unread: 1, mine: false } } }))!;
  const { c, room: p } = await again(rec);
  assert.deepEqual(ids(p), ["$1", "$2", "$3"]);
  assert.equal(p.findEventById("$2")!.getContent().body, "TWO");
  const likes = p.relations.getChildEventsForEvent("$3", "m.annotation", "m.reaction")!.getSortedAnnotationsByKey()!;
  assert.equal(likes[0][1].size, 2);
  assert.equal(p.findEventById("$1")!.sender!.name, "Ann");
  assert.equal(p.getJoinedMemberCount(), 3);
  assert.equal(p.hasUserReadEvent(ANN, "$3"), true); // her receipt sat on an event that isn't drawn
  assert.equal(p.hasUserReadEvent(CY, "$3"), false);
  assert.equal(savedThread(p, "$1")!.replies, 4);
  assert.equal(isPreview(p), true);
  assert.equal(isPreview(room), false);
  assert.equal(c.getRoom(ID), null);
  assert.equal(asked, 0);
});

test("encrypted messages are kept readable; ones that couldn't be read stay unreadable, ones not sent aren't kept", async () => {
  const enc = (id: string) => new MatrixEvent(raw(id, ANN, "m.room.encrypted", { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "CIPHER", session_id: "s" }));
  const good = enc("$g"), bad = enc("$b"), own = new MatrixEvent(msg("$own", ME, "sending"));
  const crypto = { decryptEvent: async (e: MatrixEvent) => { if (e === bad) throw new Error("no key"); return { clearEvent: { type: "m.room.message", content: { msgtype: "m.text", body: "hello" } } }; } };
  for (const e of [good, bad]) await e.attemptDecryption(crypto as never);
  assert.ok(bad.isDecryptionFailure());
  const room = await live([good, bad, own]);
  own.setStatus("sending" as never);
  const rec = recordOf(room, ME, null, { ...how(), shown: (e) => e.getType() === "m.room.message" })!;
  assert.deepEqual(rec.events.map((e) => [e.event_id, e.type]), [["$g", "m.room.message"], ["$b", "m.room.encrypted"]]);
  assert.ok(!JSON.stringify(rec).includes("CIPHER"));
  const { room: p } = await again(rec); // drawn as the live chat draws it: a message that can't be read
  assert.deepEqual(p.getLiveTimeline().getEvents().map((e) => e.isDecryptionFailure()), [false, true]);
  assert.equal(p.findEventById("$b")!.decryptionFailureReason, bad.decryptionFailureReason);
});

test("a quoted message from before the stretch comes along, without being drawn", async () => {
  const many = [msg("$old", ANN, "the old one"), ...Array.from({ length: 40 }, (_, i) => msg("$n" + i, BOB, "n" + i)),
    msg("$re", ME, "reply", { "m.relates_to": { "m.in_reply_to": { event_id: "$old" } } })].map((e) => new MatrixEvent(e));
  const rec = recordOf(await live(many), ME, null, how())!;
  assert.equal(rec.events.length, 30);
  assert.deepEqual(rec.refs.map((e) => e.event_id), ["$old"]);
  asked = 0;
  const { room } = await again(rec);
  assert.ok(!ids(room).includes("$old"));
  assert.equal(asked, 0);
});

test("the server's summaries on an event aren't kept: a thread's would make the SDK ask for it", async () => {
  const root = msg("$root", ANN, "root");
  (root as { unsigned: object }).unsigned = { "m.relations": { "m.thread": { count: 2, latest_event: msg("$t", BOB, "x"), current_user_participated: false } } };
  const rec = recordOf(await live([new MatrixEvent(root)]), ME, null, how())!;
  assert.ok(!JSON.stringify(rec).includes("m.relations"));
});

test("nothing readable: no record", async () => {
  assert.equal(recordOf(await live([]), ME, null, how()), null);
});

test("the newest pinned message comes along for the bar under the header", async () => {
  const room = await live([msg("$pin", ANN, "pinned"), ...Array.from({ length: 35 }, (_, i) => msg("$n" + i, BOB, "n" + i))].map((e) => new MatrixEvent(e)));
  room.currentState.setStateEvents([new MatrixEvent(raw("$p", ANN, "m.room.pinned_events", { pinned: ["$gone", "$pin"] }, { state_key: "" }))]);
  const { room: p } = await again(recordOf(room, ME, null, how()));
  assert.equal(savedRef(p, "$pin")!.getContent().body, "pinned");
});

test("a warning shield is shown on the saved message too", async () => {
  const room = await live([new MatrixEvent(msg("$1", ANN, "one")), new MatrixEvent(msg("$2", ANN, "two"))]);
  const { room: p } = await again({ ...recordOf(room, ME, null, how())!, shields: { $1: 3 } });
  assert.equal(savedShield(p, "$1"), 3);
  assert.equal(savedShield(p, "$2"), undefined);
});
