// Keeps the recent chats' records (chatStore.ts) as they change, so a tapped chat is drawn filled before the live one is
// loaded (ui/Saved.tsx). In the headless page too: what came while the app was closed is there when it opens.
import { ClientEvent, EventType, MatrixEventEvent, RoomEvent, type MatrixEvent, type Room } from "matrix-js-sdk";
import { client, whenSynced } from "./matrix.ts";
import { calm } from "./calm.ts";
import { whenStill } from "./motion.ts";
import { isHeadless } from "./native.ts";
import { toKeep } from "./chatCacheCore.ts";
import { chatsLoaded, dropChats, keepChats, keepOnly, putChat, redactChat } from "./chatStore.ts";
import { openingRecord } from "./ui/Timeline.tsx";
import { redShields } from "./ui/Message.tsx";

const SETTLE = 2000; // ms without a change before a chat is written again
const me = () => client.getSafeUserId();
const wanted = () => toKeep(client.getRooms().map((r) => ({ id: r.roomId, ts: r.getLastActiveTimestamp(),
  ok: r.getMyMembership() === "join" && !r.isSpaceRoom() && !(r.getJoinedMemberCount() <= 2 && r.getJoinedMembers().some((m) => client.isUserIgnored(m.userId))) })));

const due = new Set<string>();
let timer = 0, since = 0, running: Promise<void> | null = null;

async function save(room: Room) {
  const rec = await openingRecord(room);
  if (!rec) return; // not enough of it is loaded to say: the last record stands
  const live = new Set(rec.events.map((e) => e.event_id));
  rec.shields = await redShields(room.getUnfilteredTimelineSet().getTimelines().flatMap((t) => t.getEvents()).filter((e) => live.has(e.getId()!)));
  // deleted while the shields were looked up
  if (rec.events.some((e) => room.findEventById(e.event_id)?.isRedacted())) return void later(room.roomId);
  await putChat(me(), rec, !isHeadless);
}
/** hurry: the app is being left, there may be no later. */
function flush(hurry = false): Promise<void> {
  clearTimeout(timer);
  timer = 0;
  return running ??= (async () => {
    const keep = new Set(wanted());
    for (const id of [...due]) {
      if (!hurry && !document.hidden) { await whenStill(); await calm(); await new Promise((r) => setTimeout(r, 30)); }
      due.delete(id);
      const room = client.getRoom(id);
      if (room && keep.has(id) && keepChats()) await save(room).catch((e) => console.warn("chat not saved", e));
    }
  })().finally(() => { running = null; if (due.size) timer = window.setTimeout(() => void flush(), SETTLE); }); // changed meanwhile
}
function later(roomId: string | undefined, ms = SETTLE) {
  if (!roomId || !keepChats()) return;
  due.add(roomId);
  if (timer && Date.now() - since > 10_000) return; // something is always happening somewhere: not put off for ever
  if (!timer) since = Date.now();
  clearTimeout(timer);
  timer = window.setTimeout(() => void flush(), ms);
}
/** A chat was just closed: it opens here next time. */
export const chatClosed = (roomId: string) => later(roomId, 400);
/** Every chat loaded far enough (the setting was turned on). */
export const keepLoaded = () => wanted().forEach((id) => later(id));

/** After the client is made and before it starts, so deletions in its first sync are caught. */
export function startChatCache() {
  let synced = false;
  const safe = (p: Promise<unknown>) => void p.catch((e) => console.warn("saved chats", e));
  client.on(RoomEvent.Timeline, (ev, room, _start, _removed, data) => {
    if (!keepChats() || !room) return;
    // loaded or not, and before anything else: its text mustn't outlive it here
    if (ev.isRedaction()) { const id = ev.getAssociatedId(); if (id) safe(redactChat(me(), room.roomId, id)); }
    if (data.timeline) later(room.roomId);
  });
  // a gap: what was deleted inside it isn't told, so the record can't be trusted. Not the SDK's own reset as it loads its cache
  client.on(RoomEvent.TimelineReset, (room, set) => {
    if (keepChats() && room && synced && set === room.getUnfilteredTimelineSet()) safe(dropChats(me(), [room.roomId]));
  });
  client.on(MatrixEventEvent.Decrypted, (ev: MatrixEvent) => later(ev.getRoomId()));
  client.on(RoomEvent.Receipt, (_ev, room) => later(room.roomId));
  // someone blocked: what they wrote mustn't be drawn from here before the block list is known again. Their chats are kept anew
  client.on(ClientEvent.AccountData, (ev, prev) => {
    if (ev.getType() !== EventType.IgnoredUserList || (!prev && !synced) || !keepChats()) return; // not the list as it's loaded at the start
    const of = (e: MatrixEvent) => Object.keys(e.getContent().ignored_users ?? {}), was = new Set(prev ? of(prev) : []), added = of(ev).filter((u) => !was.has(u));
    const ids = added.length ? client.getRooms().filter((r) => added.some((u) => r.getMember(u))).map((r) => r.roomId) : [];
    if (ids.length) safe(dropChats(me(), ids).then(() => ids.forEach((id) => later(id))));
  });
  const away = () => { if (document.hidden) void flush(true); };
  document.addEventListener("visibilitychange", away);
  addEventListener("pagehide", () => void flush(true));
  void whenSynced().then(async () => {
    synced = true;
    await chatsLoaded();
    const tidy = () => { if (keepChats()) safe(keepOnly(me(), wanted())); };
    tidy();
    client.on(ClientEvent.DeleteRoom, (id) => safe(dropChats(me(), [id])));
    client.on(RoomEvent.MyMembership, (room, m) => { if (m !== "join") safe(dropChats(me(), [room.roomId])); });
  });
}
