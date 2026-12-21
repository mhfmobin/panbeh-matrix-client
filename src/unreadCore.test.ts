import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, MatrixEvent, NotificationCountType, Room, type IEvent } from "matrix-js-sdk";
import { isMyReceipt, loadedUnread, recountUnread } from "./unreadCore.ts";

const ME = "@me:x", ANN = "@ann:x", ID = "!r:x";
const Total = NotificationCountType.Total, Highlight = NotificationCountType.Highlight;
let ts = 1000;
const raw = (id: string, sender: string, type: string, content: object, more: object = {}) =>
  ({ event_id: id, room_id: ID, sender, type, content, origin_server_ts: ts++, unsigned: {}, ...more }) as unknown as IEvent;
const msg = (id: string, sender: string, body: string) => new MatrixEvent(raw(id, sender, "m.room.message", { msgtype: "m.text", body }));
const receipt = (id: string, user = ME, type = "m.read") => new MatrixEvent({ type: "m.receipt", room_id: ID, content: { [id]: { [type]: { [user]: { ts: ts++, thread_id: "main" } } } } });
// every message from someone else notifies; one that says "@me" is a mention too
const actions = (e: MatrixEvent) => ({ notify: true, tweaks: { highlight: String(e.getContent().body).includes("@me") } });

async function chat(encrypted: boolean, events: MatrixEvent[]) {
  const c = createClient({ baseUrl: "http://localhost", userId: ME, fetchFn: () => Promise.reject(new Error("asked the server")) });
  const room = new Room(ID, c, ME);
  room.currentState.setStateEvents([raw("$c", ANN, "m.room.create", { creator: ANN }, { state_key: "" }),
    ...(encrypted ? [raw("$enc", ANN, "m.room.encryption", { algorithm: "m.megolm.v1.aes-sha2" }, { state_key: "" })] : [])].map((e) => new MatrixEvent(e)));
  await room.addLiveEvents(events, { addToState: false });
  return room;
}
const five = () => [msg("$1", ANN, "one"), msg("$2", ANN, "two"), msg("$3", ANN, "three @me"), msg("$4", ANN, "four"), msg("$5", ANN, "five")];

test("unread: the SDK doesn't bring an encrypted chat's total down on a newer receipt of mine (the hole recountUnread fills)", async () => {
  const room = await chat(true, five());
  room.addEphemeralEvents([receipt("$1")]);
  room.setUnreadNotificationCount(Total, 4);
  room.addEphemeralEvents([receipt("$4")]);
  assert.equal(room.getRoomUnreadNotificationCount(Total), 4); // if this fails, the SDK recounts itself now: recountUnread can go
});

test("unread: an encrypted chat's counts come down to what's after my read point, and never go up", async () => {
  const room = await chat(true, five());
  room.addEphemeralEvents([receipt("$2")]); // read on another device, after the saved sync's $1 counted four
  room.setUnreadNotificationCount(Total, 4);
  room.setUnreadNotificationCount(Highlight, 1);
  recountUnread(room, ME, actions);
  assert.equal(room.getRoomUnreadNotificationCount(Total), 3);
  assert.equal(room.getRoomUnreadNotificationCount(Highlight), 1); // the mention is still after it
  room.addEphemeralEvents([receipt("$4")]);
  recountUnread(room, ME, actions);
  assert.equal(room.getRoomUnreadNotificationCount(Total), 1);
  assert.equal(room.getRoomUnreadNotificationCount(Highlight), 0);
  room.setUnreadNotificationCount(Total, 0); // fewer than the loaded messages say: it stays (one may not be loaded)
  recountUnread(room, ME, actions);
  assert.equal(room.getRoomUnreadNotificationCount(Total), 0);
});

test("unread: a message of mine is a read point; a read point that isn't loaded, or a chat that isn't encrypted, stays as it is", async () => {
  const mine = await chat(true, [...five(), msg("$6", ME, "mine"), msg("$7", ANN, "seven")]);
  mine.addEphemeralEvents([receipt("$1")]);
  mine.setUnreadNotificationCount(Total, 6);
  recountUnread(mine, ME, actions);
  assert.equal(mine.getRoomUnreadNotificationCount(Total), 1);

  const far = await chat(true, five());
  far.addEphemeralEvents([receipt("$old")]); // older than what's loaded
  far.setUnreadNotificationCount(Total, 9);
  assert.equal(loadedUnread(far, ME, () => true), null);
  recountUnread(far, ME, actions);
  assert.equal(far.getRoomUnreadNotificationCount(Total), 9);

  const plain = await chat(false, five());
  plain.addEphemeralEvents([receipt("$4")]);
  plain.setUnreadNotificationCount(Total, 4); // the server's: right there
  recountUnread(plain, ME, actions);
  assert.equal(plain.getRoomUnreadNotificationCount(Total), 4);
});

test("unread: only my own read receipts start a recount", () => {
  assert.equal(isMyReceipt(receipt("$1"), ME), true);
  assert.equal(isMyReceipt(receipt("$1", ME, "m.read.private"), ME), true);
  assert.equal(isMyReceipt(receipt("$1", ANN), ME), false);
});
