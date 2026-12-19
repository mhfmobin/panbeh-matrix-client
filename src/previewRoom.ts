// A chat's record (chatCacheCore.ts) made from the live chat, and a chat drawn from its record before the live one is
// there: an SDK Room of its own, never in the client's store, so the timeline's components draw it like any other.
import { MatrixEvent, RelationType, Room, type IEvent, type MatrixClient } from "matrix-js-sdk";
import { DecryptionError } from "matrix-js-sdk/lib/common-crypto/CryptoBackend.js";
import type { DecryptionFailureCode } from "matrix-js-sdk/lib/crypto-api/index.js";
import { pickStretch, type ChatRecord, type SavedPos, type SavedThread } from "./chatCacheCore.ts";

/** The event as readable JSON. Without the server's summaries (its copy of an edit is ciphertext, and a thread's would
 *  make the SDK open that thread and ask the server for it) and without what only meant something as it arrived. */
function clear(ev: MatrixEvent, content = ev.getEffectiveEvent().content): IEvent {
  const { event_id, room_id, sender, type, state_key, origin_server_ts, unsigned } = ev.getEffectiveEvent();
  const { "m.relations": _summaries, age: _age, redacted_because: _r, ...rest } = (unsigned ?? {}) as Record<string, unknown>;
  return JSON.parse(JSON.stringify({ event_id, room_id, sender, type, state_key, origin_server_ts, content, unsigned: rest }));
}
const there = (e: MatrixEvent) => !e.status && !!e.getId()?.startsWith("$") && !e.isRedacted() && e.getType() !== "m.room.encrypted"; // sent, not deleted, tried
/** And readable: not one that couldn't be decrypted, or was refused for its sender's device. */
const usable = (e: MatrixEvent) => there(e) && !e.isDecryptionFailure();
/** One that couldn't: the live chat shows a row for it, so the saved one does. Not its ciphertext nor the failure's text. */
const sealed = (e: MatrixEvent): IEvent => ({ ...clear(e, {}), type: "m.room.encrypted" });

export type RecordHow = {
  shown: (e: MatrixEvent) => boolean;
  /** The last event read, when messages from others follow it: the chat opens on its unread line. */
  read: string | null;
  threads: Record<string, SavedThread>;
  faces?: MatrixEvent[];
  /** An event by id from outside the timeline, if it's loaded (a quoted one the app fetched). */
  find?: (id: string) => MatrixEvent | undefined;
};

/** What the chat would open on now, from what's loaded; null if there's nothing to show. */
export function recordOf(room: Room, myId: string, pos: SavedPos, how: RecordHow, all = room.getLiveTimeline().getEvents()): ChatRecord | null {
  const [from, to] = pickStretch(all.map((e) => ({ id: e.getId() ?? "", shown: there(e) && how.shown(e) })), { spot: pos?.id, read: how.read ?? undefined, unread: !!how.read });
  const stretch = all.slice(from, to).filter((e) => there(e) && how.shown(e));
  if (!stretch.length) return null;
  const kept = new Set(stretch.map((e) => e.getId()!));

  const extra = new Map<string, MatrixEvent>(), refs = new Map<string, IEvent>();
  const ref = (e: MatrixEvent | undefined) => { if (e && usable(e) && !kept.has(e.getId()!)) refs.set(e.getId()!, clear(e, e.getContent())); }; // as edited
  for (const e of stretch) {
    if (!usable(e)) continue;
    const edit = e.replacingEvent();
    if (edit && usable(edit)) extra.set(edit.getId()!, edit);
    for (const r of room.relations.getChildEventsForEvent(e.getId()!, RelationType.Annotation, "m.reaction")?.getRelations() ?? []) if (usable(r)) extra.set(r.getId()!, r);
    const quoted = e.getRelation()?.is_falling_back ? undefined : e.replyEventId;
    if (quoted) ref(room.findEventById(quoted) ?? how.find?.(quoted));
  }
  const pin = (room.currentState.getStateEvents("m.room.pinned_events", "")?.getContent().pinned as string[] | undefined)?.at(-1); // the bar under the header
  if (pin) ref(room.findEventById(pin) ?? how.find?.(pin));
  const threads = Object.fromEntries(Object.entries(how.threads).filter(([id]) => kept.has(id)));
  const faces = new Set(Object.values(threads).flatMap((x) => x.faces));
  how.faces?.forEach((e) => { if (faces.has(e.getId()!)) ref(e); });

  // receipts sit on any event, hidden ones too: each goes to the last kept one it covers. Before the stretch: not seen
  const order = new Map(all.map((e, i) => [e.getId()!, i]));
  const onto = (id: string | null | undefined) => {
    const i = id ? order.get(id) ?? -1 : -1;
    return i < 0 ? undefined : stretch.findLast((e) => order.get(e.getId()!)! <= i)?.getId();
  };
  const readers = new Map<string, string>();
  for (const u of [...room.getJoinedMembers().map((m) => m.userId), myId]) { const at = onto(room.getEventReadUpTo(u)); if (at) readers.set(u, at); }
  const content: Record<string, { "m.read": Record<string, { ts: number }> }> = {};
  readers.forEach((at, u) => { (content[at] ??= { "m.read": {} })["m.read"][u] = { ts: room.getReadReceiptForUserId(u)?.data.ts ?? 0 }; });

  const people = new Set([myId, ...readers.keys(), ...[...stretch, ...extra.values()].flatMap((e) => [e.getSender()!, ...((e.getContent()["m.mentions"] as { user_ids?: string[] } | undefined)?.user_ids ?? [])]),
    ...[...refs.values()].map((e) => e.sender)]);
  const st = room.currentState, state = [...["m.room.create", "m.room.encryption", "m.room.name", "m.room.power_levels", "m.room.pinned_events"].map((x) => st.getStateEvents(x, "")),
    ...[...people].map((u) => st.getStateEvents("m.room.member", u))].flatMap((e) => (e ? [clear(e)] : []));

  return {
    v: 1, roomId: room.roomId, savedAt: Date.now(), joined: room.getJoinedMemberCount(),
    events: [...stretch, ...[...extra.values()].sort((a, b) => a.getTs() - b.getTs())].map((e) => (usable(e) ? clear(e) : sealed(e))),
    failed: Object.fromEntries(stretch.flatMap((e) => (usable(e) ? [] : [[e.getId()!, String(e.decryptionFailureReason)]]))),
    refs: [...refs.values()], state, receipts: [{ type: "m.receipt", room_id: room.roomId, content } as unknown as IEvent],
    readMarker: onto(room.getAccountData("m.fully_read")?.getContent().event_id) ?? null,
    pos: pos && kept.has(pos.id) ? pos : null, atEnd: !all.slice(to).some((e) => there(e) && how.shown(e)), threads, shields: {},
  };
}

const saved = new WeakMap<Room, ChatRecord>(), refsOf = new WeakMap<Room, Map<string, MatrixEvent>>();
export const isPreview = (room: Room) => saved.has(room);
export const savedThread = (room: Room, id: string): SavedThread | undefined => saved.get(room)?.threads[id];
/** The reason for a saved message's red shield; undefined: it has none. */
export const savedShield = (room: Room, id: string): number | null | undefined => saved.get(room)?.shields[id];
/** A quoted message, or a thread's recent replier's: in the record but not in the chat's timeline. */
export const savedRef = (room: Room, id: string) => { const r = refsOf.get(room); return r && (r.get(id) ?? room.findEventById(id)); };

export async function buildPreviewRoom(client: MatrixClient, rec: ChatRecord, myId: string): Promise<Room> {
  const room = new Room(rec.roomId, client, myId);
  const evs = (l: IEvent[]) => l.map((e) => new MatrixEvent(structuredClone(e))); // the SDK changes events in place; the record stays
  room.currentState.setStateEvents(evs(rec.state));
  room.setSummary({ "m.joined_member_count": rec.joined, "m.invited_member_count": 0, "m.heroes": [] });
  room.updateMyMembership("join");
  const events = evs(rec.events);
  await Promise.all(events.filter((e) => e.getType() === "m.room.encrypted").map((e) => e.attemptDecryption({ // fails again, the same way
    decryptEvent: () => Promise.reject(new DecryptionError(rec.failed?.[e.getId()!] as DecryptionFailureCode, "saved as unreadable")),
  } as unknown as Parameters<MatrixEvent["attemptDecryption"]>[0], { emit: false } as never)));
  await room.addLiveEvents(events, { addToState: false, fromCache: true });
  room.addEphemeralEvents(evs(rec.receipts));
  if (rec.readMarker) room.addAccountData([new MatrixEvent({ type: "m.fully_read", content: { event_id: rec.readMarker } })]);
  room.recalculate();
  const refs = evs(rec.refs);
  refs.forEach((e) => { e.sender = room.getMember(e.getSender()!); });
  saved.set(room, rec);
  refsOf.set(room, new Map(refs.map((e) => [e.getId()!, e])));
  return room;
}
