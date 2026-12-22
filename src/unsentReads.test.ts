import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, MatrixEvent, Room } from "matrix-js-sdk";
import { flushReads, keepRead, sendRead, unsentKey } from "./unsentReads.ts";

const ME = "@me:x", ANN = "@ann:x", ID = "!r:x";
const fakeStore = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
type Store = ReturnType<typeof fakeStore>;
const kept = (s: Store) => Object.values(JSON.parse(s.getItem(unsentKey(ME)) ?? "{}") as Record<string, { id: string }>).map((r) => r.id);

/** A joined chat with messages $1..$4 from Ann; answers: what the server says to each receipt sent (default: fine). */
async function chat(...answers: (Error | undefined)[]) {
  const client = createClient({ baseUrl: "https://x", userId: ME, deviceId: "D", accessToken: "t" });
  const room = new Room(ID, client, ME);
  room.updateMyMembership("join");
  client.store.storeRoom(room);
  await room.addLiveEvents([1, 2, 3, 4].map((n) => new MatrixEvent({ event_id: "$" + n, room_id: ID, sender: ANN, type: "m.room.message", origin_server_ts: n * 1000, content: { msgtype: "m.text", body: "" + n } })), { addToState: false });
  const sent: string[] = [];
  client.http.authedRequest = (async (_m: string, path: string) => {
    sent.push(decodeURIComponent(path.split("/").at(-1)!));
    const e = answers.shift();
    if (e) throw e;
    return {};
  }) as never;
  /** My receipt as the server has it, from another device. */
  const elsewhere = (id: string, ts = 9000) => room.addReceipt(new MatrixEvent({ type: "m.receipt", room_id: ID, content: { [id]: { "m.read": { [ME]: { ts, thread_id: "main" } } } } }));
  return { client, room, sent, elsewhere, ev: (id: string) => room.findEventById(id)! };
}
const offline = () => new Error("offline"), status = (httpStatus: number, errcode?: string) => Object.assign(new Error("" + httpStatus), { httpStatus, errcode });

test("a receipt that arrives isn't kept", async () => {
  const c = await chat(), s = fakeStore();
  await sendRead(c.client, c.ev("$2"), s);
  assert.deepEqual([c.sent, kept(s)], [["$2"], []]);
});

test("one that fails goes out later, after a restart too", async () => {
  const c = await chat(offline()), s = fakeStore();
  await assert.rejects(sendRead(c.client, c.ev("$2"), s));
  assert.deepEqual(kept(s), ["$2"]);
  const again = await chat(status(500)); // the next page: the server fails once more, then answers
  await flushReads(again.client, s);
  assert.deepEqual([again.sent, kept(s)], [["$2"], ["$2"]]);
  const third = await chat();
  await flushReads(third.client, s);
  assert.deepEqual([third.sent, kept(s)], [["$2"], []]);
});

test("only the newest is kept, and an answer to an older one doesn't drop it", async () => {
  const c = await chat(), s = fakeStore();
  let answer!: () => void;
  c.client.http.authedRequest = (() => new Promise<object>((r) => { answer = () => r({}); })) as never;
  const first = sendRead(c.client, c.ev("$1"), s);
  keepRead(c.client, ID, "$3", undefined, s);
  answer(); await first;
  assert.deepEqual(kept(s), ["$3"]);
});

test("read further on another device since: dropped, never moved back", async () => {
  const c = await chat(), s = fakeStore();
  keepRead(c.client, ID, "$2", undefined, s);
  c.elsewhere("$4");
  await flushReads(c.client, s);
  assert.deepEqual([c.sent, kept(s)], [[], []]);
});

test("read less far on another device: still sent", async () => {
  const c = await chat(), s = fakeStore();
  keepRead(c.client, ID, "$3", undefined, s);
  c.elsewhere("$1", Date.now() + 1e6);
  await flushReads(c.client, s);
  assert.deepEqual([c.sent, kept(s)], [["$3"], []]);
});

test("a message that isn't loaded goes by its id, unless a later receipt came", async () => {
  const c = await chat(), s = fakeStore();
  keepRead(c.client, ID, "$old", undefined, s);
  await flushReads(c.client, s);
  assert.deepEqual([c.sent, kept(s)], [["$old"], []]);
  keepRead(c.client, ID, "$old", undefined, s);
  c.elsewhere("$4", Date.now() + 1e6);
  await flushReads(c.client, s);
  assert.deepEqual([c.sent, kept(s)], [["$old"], []]);
});

test("refused for good, or a chat I left: dropped", async () => {
  const c = await chat(status(403), status(403, "M_FORBIDDEN")), s = fakeStore();
  keepRead(c.client, ID, "$2", undefined, s);
  await flushReads(c.client, s);
  assert.deepEqual(kept(s), ["$2"]); // not Matrix's: a filter or a login page in between
  await flushReads(c.client, s);
  assert.deepEqual(kept(s), []);
  keepRead(c.client, ID, "$2", undefined, s);
  c.room.updateMyMembership("leave");
  await flushReads(c.client, s);
  assert.deepEqual([c.sent, kept(s)], [["$2", "$2"], []]);
});

test("blocked or broken storage: receipts still go", async () => {
  const c = await chat(), no = () => { throw new Error("blocked"); };
  await sendRead(c.client, c.ev("$2"), { getItem: no, setItem: no, removeItem: no });
  assert.deepEqual(c.sent, ["$2"]);
  const s = fakeStore();
  s.setItem(unsentKey(ME), "null");
  await flushReads(c.client, s);
});
