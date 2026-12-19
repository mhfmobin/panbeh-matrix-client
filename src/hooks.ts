import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ClientEvent, EventTimeline, EventType, M_POLL_START, RoomEvent, RoomMemberEvent, RoomStateEvent, UserEvent, type Room, type RoomMember, MatrixEvent } from "matrix-js-sdk";
import { client, dmPeer, getFolderOrder, historyPage, onSyncStatus, pastFirstSync, whenSynced, spaceChildren, getUploads, setFolderOrder, subscribeUploads, syncStatus, syncStatusSince } from "./matrix.ts";
import { applyFolderOrder, BASE_FOLDERS, byListOrder, dmSpaces, type Folder, keepSaved, lastSeen, spaceRooms, type RoomInfo } from "./logic.ts";
import { snapRow, type SnapRow } from "./listSnapshot.ts";
import { ARCHIVED, hasTag, isMarkedUnread, PINNED, unreadCount } from "./chats.ts";
import { isMuted } from "./notify.ts";
import { draftPreview, draftTs, useDrafts, type Draft } from "./drafts.ts";

/** The run of linked timelines `tl` belongs to, oldest first. A window opened around an old event (a pin, a reply)
 *  is its own timeline until paging forwards reaches the live one; the SDK links them then. */
export function chainOf(tl: EventTimeline) {
  let first = tl;
  for (let p; (p = first.getNeighbouringTimeline(EventTimeline.BACKWARDS)); ) first = p;
  const out = [first];
  for (let n; (n = out.at(-1)!.getNeighbouringTimeline(EventTimeline.FORWARDS)); ) out.push(n);
  return out;
}

/** Loaded events around `ev`: its thread's, or the main-timeline run holding it. */
export function eventsAround(room: Room, ev: MatrixEvent) {
  const root = ev.threadRootId;
  if (root && root !== ev.getId()) return room.getThread(root)?.liveTimeline.getEvents() ?? [];
  return chainOf(room.getUnfilteredTimelineSet().getTimelineForEvent(ev.getId()!) ?? room.getLiveTimeline()).flatMap((t) => t.getEvents());
}

/** The connection line (sidebar and chat headers), held back half a second so a quick catch-up doesn't flash. */
export function useSyncStatus() {
  const s = useSyncExternalStore(onSyncStatus, syncStatus);
  const [, bump] = useState(0);
  const wait = s ? syncStatusSince() + 500 - Date.now() : 0;
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => bump((n) => n + 1), wait);
    return () => clearTimeout(t);
  }, [s, wait > 0]);
  return wait > 0 ? null : s;
}

type Emitter = { on(e: string, f: () => void): unknown; off(e: string, f: () => void): unknown };

/** Re-render when any of `events` fire, at most once a frame. The SDK is the store.
 *  React only batches within one task; a page of history decrypts event by event across many, re-rendering each time.
 *  `only`: skip the ones it returns false for (given the event's arguments), e.g. another room's. */
// While the cache loads, nothing redraws: every decrypted event would redraw the list, and that took a third of the
// start's time. What fired meanwhile redraws once, after it.
const held = new Set<() => void>();
const hold = (run: () => void) => {
  if (!held.size) void whenSynced().then(() => { const all = [...held]; held.clear(); all.forEach((f) => f()); });
  held.add(run);
};
export function useTick(emitter: Emitter | undefined, events: string[], only?: (...args: any[]) => boolean): number {
  const [n, set] = useState(0);
  const key = events.join();
  const onlyRef = useRef(only);
  onlyRef.current = only;
  useEffect(() => {
    if (!emitter) return;
    let cancel: (() => void) | null = null;
    const redraw = () => set((n) => n + 1); // one per hook: held once however often it fires
    const bump = (...args: any[]) => {
      if (cancel || (onlyRef.current && !onlyRef.current(...args))) return;
      const run = () => { cancel = null; if (pastFirstSync()) redraw(); else hold(redraw); };
      if (document.hidden) { const t = setTimeout(run, 50); cancel = () => clearTimeout(t); } // no frames while hidden
      else { const f = requestAnimationFrame(run); cancel = () => cancelAnimationFrame(f); }
    };
    events.forEach((e) => emitter.on(e, bump));
    set((n) => n + 1); // catch anything that fired between render and subscribe
    return () => { events.forEach((e) => emitter.off(e, bump)); cancel?.(); };
  }, [emitter, key]);
  return n; // a memo's dep: changes with each redraw
}

type Seen = { online: boolean; ts: number; at: number };
const seenCache = new Map<string, Seen>();
const SEEN_TTL = 60_000;

/** Last-seen text for a user (null = unknown) and whether they're online.
 *  /sync's last_active_ago is unreliable (Synapse reported ~30s for people idle for hours), so ask /presence,
 *  cached for a minute. Sync only supplies the live online flag. */
export function usePresence(userId: string | undefined) {
  useTick(client, [UserEvent.Presence, UserEvent.CurrentlyActive], (_e: unknown, u?: { userId: string }) => u?.userId === userId); // not everyone's
  const [, bump] = useState(0);
  useEffect(() => {
    const c = userId ? seenCache.get(userId) : undefined;
    if (!userId || (c && Date.now() - c.at < SEEN_TTL)) return;
    let live = true;
    client.getPresence(userId).then((r) => {
      seenCache.set(userId, { online: r.presence === "online" || !!r.currently_active, ts: Date.now() - (r.last_active_ago ?? Infinity), at: Date.now() });
      if (live) bump((n) => n + 1);
    }, () => {}); // not every server has presence on
    return () => { live = false; };
  }, [userId]);
  const c = userId ? seenCache.get(userId) : undefined;
  const online = (userId ? client.getUser(userId)?.presence === "online" : false) || !!c?.online;
  return { text: lastSeen(online, c?.ts), online };
}

/** Uploads still in flight for this room/thread. */
export function useUploads(roomId: string, threadId: string | null) {
  const all = useSyncExternalStore(subscribeUploads, getUploads);
  return useMemo(() => all.filter((u) => u.roomId === roomId && u.threadId === threadId), [all, roomId, threadId]);
}

// what each promise came to: a promise that has settled before shows its value on the first render, with no blank frame
const settled = new WeakMap<Promise<unknown>, unknown>();

export function usePromise<T>(p: Promise<T> | null | undefined): T | undefined {
  const [v, setV] = useState<{ p: unknown; v: T }>();
  useEffect(() => {
    if (!p || settled.has(p)) return;
    let live = true;
    p.then((v) => { settled.set(p, v); if (live) setV({ p, v }); }, () => {});
    return () => { live = false; };
  }, [p]);
  return p && settled.has(p) ? settled.get(p) as T : v && v.p === p ? v.v : undefined;
}

/** Who else is typing in `room`; re-renders only for typing in this room, not the client's every typing event. */
export function useTyping(room?: Room) {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!room) return;
    const on = (_e: MatrixEvent, m: RoomMember) => { if (m.roomId === room.roomId) bump((n) => n + 1); };
    client.on(RoomMemberEvent.Typing, on);
    return () => { client.off(RoomMemberEvent.Typing, on); };
  }, [room]);
  return !room ? [] : room.getMembers().filter((m) => m.typing && m.userId !== client.getUserId());
}

// ---------- rooms ----------

const ROOM_LIST_EVENTS = [
  ClientEvent.Room, ClientEvent.DeleteRoom, ClientEvent.AccountData,
  RoomEvent.Timeline, RoomEvent.Name, RoomEvent.MyMembership, RoomEvent.UnreadNotifications,
  RoomEvent.Receipt, RoomEvent.LocalEchoUpdated, RoomStateEvent.Events, "Event.decrypted", // typing: useTyping, per row
  RoomEvent.Tags, RoomEvent.AccountData, // pin/archive, marked unread
];

/** History paged in above a chat's last message changes nothing in the list, and it arrives event by event, each one
 *  redrawing the whole list: stutter while chats load ahead (warm.ts) or page back. Timeline passes (event, room,
 *  toStartOfTimeline), a decryption only the event. */
function listSees(e?: unknown, _room?: unknown, toStart?: unknown) {
  if (toStart === true) return false;
  if (!(e instanceof MatrixEvent) || !e.isEncrypted()) return true; // receipts and state carry no comparable time
  const room = client.getRoom(e.getRoomId()), last = room && lastMessage(room);
  return !last || e.getTs() >= last.getTs();
}

/** kept: the row as last saved (listSnapshot.ts), standing in for a last message that's decrypting again or not found yet. */
export type RoomRow = RoomInfo & { room: Room; last?: MatrixEvent; ts: number; invite: boolean; pinned: boolean; draft?: Draft; kept?: SnapRow };

/** top-level = not a child of another joined space */
const topSpaces = (joined: Room[]) => {
  const nested = new Set(joined.flatMap((s) => spaceChildren(s.roomId)));
  return joined.filter((s) => !nested.has(s.roomId));
};

/** The folder tabs, in the saved order: the built-in ones, then each joined top-level space. */
export function useFolders(): Folder[] {
  useTick(client, ROOM_LIST_EVENTS, listSees); // not useRooms: that builds every row, and the list already does
  const spaces = topSpaces(client.getVisibleRooms().filter((r) => r.isSpaceRoom() && r.getMyMembership() === "join"));
  const [order] = useFolderOrder();
  return applyFolderOrder([...BASE_FOLDERS, ...spaces.map((s) => ({ id: s.roomId, label: s.name }))], order);
}

export function useRooms() {
  useTick(client, ROOM_LIST_EVENTS, listSees);
  useSyncExternalStore(onFound, foundVersion);
  useDrafts();
  const all = client.getVisibleRooms().filter((r) => ["join", "invite"].includes(r.getMyMembership())); // visible = minus rooms replaced by a joined upgrade
  const direct = client.getAccountData(EventType.Direct)?.getContent<Record<string, string[]>>() ?? {};
  const dmIds = new Set(Object.values(direct).flat());

  const topLevel = topSpaces(all.filter((r) => r.isSpaceRoom() && r.getMyMembership() === "join"));
  const membership = new Map<string, string[]>();
  for (const s of topLevel) for (const id of spaceRooms(s.roomId, spaceChildren)) membership.set(id, [...(membership.get(id) ?? []), s.roomId]);
  // DMs are rarely added to a space: one with someone from the space counts as the space's too (Element does the same)
  const people = topLevel.map((s) => ({
    id: s.roomId,
    people: new Set([s, ...[...spaceRooms(s.roomId, spaceChildren)].map((id) => client.getRoom(id)).filter((r) => r?.isSpaceRoom())]
      .flatMap((r) => r!.getJoinedMembers().map((m) => m.userId))),
  }));
  useEffect(() => { for (const s of topLevel) s.loadMembersIfNeeded().catch(() => {}); }, [topLevel.map((s) => s.roomId).join()]);

  const me = client.getUserId()!;
  // space invites are listed like any invite; joined spaces become folders instead
  const rows: RoomRow[] = all.filter((r) => !r.isSpaceRoom() || r.getMyMembership() === "invite").map((room) => {
    const invite = room.getMyMembership() === "invite";
    const live = invite ? undefined : lastMessage(room) ?? found.get(room.roomId);
    // the sync cache holds ciphertext: on every open the newest message decrypts again (and may turn out a reaction).
    // Until then, or until a chat's last message is found, what the list showed last time stands
    const pending = live?.getType() === EventType.RoomMessageEncrypted && !live.isDecryptionFailure();
    const saved = invite ? undefined : snapRow(me, room.roomId);
    const kept = keepSaved(saved?.lastId, live && { id: live.getId()!, pending }) ? saved : undefined;
    const draft = invite ? undefined : draftPreview(room.roomId);
    const isDM = dmIds.has(room.roomId) || !!room.getDMInviter();
    return {
      id: room.roomId,
      room,
      last: kept ? undefined : live,
      kept,
      // a draft newer than the last message brings the chat up, like Telegram
      ts: Math.max(kept?.ts ?? live?.getTs() ?? room.getLastActiveTimestamp(), invite ? 0 : draftTs(room.roomId)),
      invite,
      draft,
      isDM,
      unread: unreadCount(room),
      spaces: isDM ? dmSpaces(dmPeer(room), people, membership.get(room.roomId) ?? []) : membership.get(room.roomId) ?? [],
      pinned: hasTag(room, PINNED),
      archived: hasTag(room, ARCHIVED),
      marked: !invite && isMarkedUnread(room),
      muted: !invite && isMuted(room),
    };
  });
  rows.sort(byListOrder);
  return { rows, spaces: topLevel };
}

// ---------- a chat's last message when its loaded events hold none ----------
// The sync brings each chat's last 30 events, and a busy group's can all be reactions, edits, joins: it then showed
// no message and sorted by those, until opening it loaded more and it jumped into place. Its newest message is asked
// for instead (one small filtered page, three chats at a time); a chat back from a gap in the sync asks again.

const found = new Map<string, MatrixEvent>();
const asked = new Set<string>();
let version = 0;
const listeners = new Set<() => void>();
const onFound = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const foundVersion = () => version;

const isListed = (e: MatrixEvent) => (isMessage(e) || isCallStart(e)) && !e.isRelation("m.thread"); // as the live timeline: no thread replies

async function findLast(room: Room) {
  let from: string | null = null;
  // ponytail: 3 pages of 20; a chat with more than that since its last message keeps the loaded events' time
  for (let i = 0; i < 3; i++) {
    const page: { events: MatrixEvent[]; end: string | null } = await historyPage(room, from, 20);
    const e = page.events.find(isListed);
    if (e) return e;
    if (!(from = page.end)) return;
  }
}

/** Runs from the first sync on: each joined chat with no message loaded and history before it. Returns a stop. */
export function startLastMessages() {
  let running = 0, stopped = false;
  const queue: Room[] = [];
  const next = () => {
    while (!stopped && running < 3 && queue.length) {
      const room = queue.shift()!;
      running++;
      void findLast(room).then((e) => {
        if (e && !lastMessage(room)) { found.set(room.roomId, e); version++; listeners.forEach((f) => f()); }
      }, () => asked.delete(room.roomId)) // offline: again on a later sync
        .finally(() => { running--; next(); });
    }
  };
  const scan = () => {
    if (!pastFirstSync()) return;
    for (const room of client.getRooms()) {
      if (asked.has(room.roomId) || room.getMyMembership() !== "join" || room.isSpaceRoom() || lastMessage(room)) continue;
      if (!room.getLiveTimeline().getPaginationToken(EventTimeline.BACKWARDS)) continue; // the chat's whole history is loaded
      asked.add(room.roomId);
      queue.push(room);
    }
    next();
  };
  // a gap in the sync starts the timeline over: what was found may be older than what the gap held
  const reset = (room: Room | undefined) => { if (!room) return; asked.delete(room.roomId); if (found.delete(room.roomId)) { version++; listeners.forEach((f) => f()); } };
  client.on(ClientEvent.Sync, scan);
  client.on(RoomEvent.TimelineReset, reset);
  scan();
  return () => { stopped = true; client.off(ClientEvent.Sync, scan); client.off(RoomEvent.TimelineReset, reset); };
}

// getType() is the decrypted type once decrypted; m.room.encrypted = still pending or failed
const MESSAGE_TYPES: string[] = [EventType.RoomMessage, EventType.Sticker, EventType.RoomMessageEncrypted, M_POLL_START.name, M_POLL_START.altName];
// blocked senders are hidden here too: some servers (Conduit) ignore m.ignored_user_list and keep sending their events
export const isMessage = (e: MatrixEvent) =>
  MESSAGE_TYPES.includes(e.getType()) && !e.isRedacted() && !e.isRelation("m.replace") && !e.isRelation("m.annotation") // relations stay readable while encrypted
  && !client.isUserIgnored(e.getSender()!)
  && e.getContent().msgtype !== "m.key.verification.request"; // shown as a notice

/** Calls count too: calling someone brings the chat to the top, like a message. */
export const isCallStart = (e: MatrixEvent) => [EventType.RTCNotification, EventType.CallInvite].includes(e.getType() as EventType);

function lastMessage(room: Room) {
  const evs = room.getLiveTimeline().getEvents();
  for (let i = evs.length - 1; i >= 0; i--) if (isMessage(evs[i]) || isCallStart(evs[i])) return evs[i];
}

const orderKey = () => `panbeh.folderOrder:${client.getUserId()}`;
const cachedOrder = (): string[] => { try { return JSON.parse(localStorage.getItem(orderKey()) ?? "[]"); } catch { return []; } };

/** The saved folder order: synced through account data, cached locally for the first paint, and updated at once on a change. */
export function useFolderOrder(): [string[], (order: string[]) => void] {
  useTick(client, [ClientEvent.AccountData]);
  const remote = getFolderOrder();
  const key = JSON.stringify(remote);
  const [mine, setMine] = useState<string[] | null>(null);
  useEffect(() => {
    setMine(null); // the server's copy caught up (or another device changed it)
    if (remote) localStorage.setItem(orderKey(), key);
  }, [key]);
  const set = (order: string[]) => {
    setMine(order);
    localStorage.setItem(orderKey(), JSON.stringify(order));
    setFolderOrder(order).catch(() => setMine(null));
  };
  return [mine ?? remote ?? cachedOrder(), set];
}
