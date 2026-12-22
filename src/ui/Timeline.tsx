import { usePop } from "./motionHooks.ts";
import { t } from "../i18n.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { ClientEvent, EventStatus, EventTimeline, NotificationCountType, RoomEvent, RoomStateEvent, ThreadEvent, type MatrixEvent, type Room, type Thread } from "matrix-js-sdk";
import { askedEvent, cancelUpload, client, type Upload } from "../matrix.ts";
import { chainOf, isMessage, useTick, useUploads } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { albumUploads, buildRows, dayLabel, mediaBox, num, pageUntil, type Msg, type Row } from "../logic.ts";
import { Caption, FRAMED_MIN_W, Message, albumSpan, ProgressRing, boxStyle, forgetCleanHtml, type Actions } from "./Message.tsx";
import { audioDuration, bdi, formatSize, isVoice, me, noticeText } from "./common.tsx";
import { AudioPlayer } from "./Voice.tsx";
import { albumOf } from "./Media.tsx";
import { captionOf } from "./Composer.tsx";
import { useAttentive } from "../desktop.ts";
import { clearLocalUnread, mainUnread, threadSummary, replyRead, unreadCount, unreadMentions, unreadThreads } from "../chats.ts";
import { keepRead, sendRead } from "../unsentReads.ts";
import { pendingIn } from "../sendQueue.ts";
import { pendingJump } from "./Search.tsx";
import { whenStill } from "../motion.ts";
import { isIOS } from "../native.ts";
import { gapOf, moveBy, RevList, type RevHandle } from "./RevList.tsx";
import type { ChatRecord, SavedPos } from "../chatCacheCore.ts";
import { recordOf } from "../previewRoom.ts";

// from the room itself, so other chats' traffic doesn't re-render this one
export const ROOM_EVENTS = [
  RoomEvent.Timeline, RoomEvent.TimelineReset, RoomEvent.LocalEchoUpdated, RoomEvent.Redaction, RoomEvent.RedactionCancelled, RoomEvent.Receipt,
  RoomEvent.UnreadNotifications, ThreadEvent.Update, ThreadEvent.NewReply,
  RoomStateEvent.Members, // late-loaded profiles
];
export const EVENT_EVENTS = ["Event.decrypted", "Event.replaced", "Event.status"]; // only the client re-emits these: filtered to this room
const CLIENT_EVENTS = [ClientEvent.AccountData]; // block list
const THREAD_EVENTS = [RoomEvent.Timeline, RoomEvent.TimelineReset, ThreadEvent.Update, ThreadEvent.NewReply];
const START = 1_000_000_000;

const shown = (ev: MatrixEvent) => isMessage(ev) || !!noticeText(ev);
const FULL = 20; // messages that fill a phone screen, with some above it
export const FILL_MS = 550; // the most a chat's opening waits for its first screen (main.tsx's cap is a little longer)
const rowId = (ev: MatrixEvent) => ev.getTxnId() ?? ev.getId()!; // stable across local echo → remote echo, so rows don't remount

/** The event an album row speaks for: its captioned item (caption, edits, reply target), else the last. */
export const albumMain = (evs: MatrixEvent[]) => evs.findLast((e) => captionOf(e.getContent())) ?? evs.at(-1)!;
const rowEvents = (r: Row) => (r.type === "album" ? r.ids : r.type === "msg" ? [r.id] : []);

const readPoint = (room: Room) => ({ marker: room.getAccountData("m.fully_read")?.getContent().event_id as string | undefined, receipt: room.getEventReadUpTo(me()) });
const unreadAfterRead = (events: MatrixEvent[], read: number) => events.slice(read + 1).some((e) => isMessage(e) && e.getSender() !== me());

/** Index of the last event I've read (fully-read marker, receipt or my own event, whichever is newest), -1 if not loaded.
 *  In a thread: its newest read reply, else the root on top (seen in the chat). */
function readIndex(room: Room, events: MatrixEvent[], thread?: Thread) {
  if (thread) return events.findLastIndex((e, i) => i === 0 || e.getSender() === me() || replyRead(thread, e));
  const { marker, receipt } = readPoint(room);
  let read = -1;
  events.forEach((e, i) => { if (e.getId() === marker || e.getId() === receipt || e.getSender() === me()) read = i; });
  return read;
}

/** Row id of the last visible event I've read, if messages from others follow it. */
function unreadAnchor(room: Room, events: MatrixEvent[], thread?: Thread) {
  const read = readIndex(room, events, thread);
  if (read < 0 || !unreadAfterRead(events, read)) return;
  for (let i = read; i >= 0; i--) if (shown(events[i])) return rowId(events[i]);
}

// Read up to a message: by scrolling past it, or reaching the end of a chat's saved copy (Saved.tsx), not only once the live one
// has taken over. The receipt goes on the chat's own event, once the chat is loaded and has it: never one older than its read
// point. Kept per chat (the newest) until then, for a minute; the live chat sends its own when it's there.
const seenSaved = new Map<string, { id: string; until: number }>();
let seenOn: typeof client | null = null; // the client listened to while some are waiting
function sendSeen() {
  if (seenOn && seenOn !== client) { seenOn.off(ClientEvent.Sync, sendSeen); seenOn.off(ClientEvent.Room, sendSeen); seenOn = null; seenSaved.clear(); } // another account since
  for (const [roomId, { id, until }] of seenSaved) {
    const room = client.getRoom(roomId), ev = room?.findEventById(id);
    if (!room || !ev || ev.status) { if (Date.now() > until) seenSaved.delete(roomId); continue; } // not loaded yet
    seenSaved.delete(roomId);
    if (room.getMyMembership() !== "join") continue;
    const evs = room.getLiveTimeline().getEvents(), at = evs.indexOf(ev);
    if (ev.getSender() !== me() && !room.hasUserReadEvent(me(), id)) {
      sendRead(client, ev).catch(() => {}); // its echo, at once, brings an encrypted chat's count down (startUnreadRecount)
      client.setRoomReadMarkers(roomId, id).catch(() => {});
    }
    if (at >= 0 && !unreadAfterRead(evs, at)) clearLocalUnread(room); // its newest: nothing left to count
  }
  if (seenSaved.size && !seenOn) { seenOn = client; client.on(ClientEvent.Sync, sendSeen); client.on(ClientEvent.Room, sendSeen); }
  else if (!seenSaved.size && seenOn) { seenOn.off(ClientEvent.Sync, sendSeen); seenOn.off(ClientEvent.Room, sendSeen); seenOn = null; }
}
export function readUpTo(roomId: string, id: string) {
  if (seenOn && seenOn !== client) sendSeen(); // the last account's go first
  keepRead(client, roomId, id); // the app may close before the chat is loaded
  seenSaved.set(roomId, { id, until: Date.now() + 60_000 });
  sendSeen();
}

// Where the reader left off in each chat: the topmost event on screen and how far into it, kept per account (local only —
// a scroll position isn't worth syncing like drafts) so a chat reopens there. Cleared once the newest message is on screen.
type Pos = { id: string; off: number }; // off: px of the event's row above the screen's top edge
const resumeKey = (userId: string) => `panbeh.readpos:${userId}`;
const loadResume = (userId: string): Record<string, Pos | string> => {
  try { return JSON.parse(localStorage.getItem(resumeKey(userId)) ?? "{}") ?? {}; } catch { return {}; }
};
const getResume = (userId: string, roomId: string): Pos | undefined => {
  const p = loadResume(userId)[roomId];
  return typeof p === "string" ? { id: p, off: 0 } : p; // a bare id: kept before the offset was
};
const putResume = (userId: string, roomId: string, pos: Pos | null) => {
  try {
    const all = loadResume(userId);
    if (JSON.stringify(all[roomId] ?? null) === JSON.stringify(pos)) return; // nothing changed
    if (pos) all[roomId] = pos;
    else delete all[roomId];
    localStorage.setItem(resumeKey(userId), JSON.stringify(all));
  } catch { /* full or blocked: memory only */ }
};

/** The history around an old event, a page each way (the SDK's /context asks for none), decrypted; null if not found.
 *  Shown decrypted like pages: rows turning into hidden events would shift it under the reader. */
async function openWindow(room: Room, id: string) {
  const set = room.getUnfilteredTimelineSet();
  const tl = set.getTimelineForEvent(id) ?? await client.getEventTimeline(set, id);
  if (!tl) return null;
  const page = (backwards: boolean) => tl.getPaginationToken(backwards ? EventTimeline.BACKWARDS : EventTimeline.FORWARDS)
    && client.paginateEventTimeline(tl, { backwards, limit: 20 }).catch(console.warn);
  // near either end, that side too: a read point last in its run would open with nothing unread after it
  const at = tl.getEvents().findIndex((e) => e.getId() === id);
  if (tl !== room.getLiveTimeline()) await Promise.all([at < 10 && page(true), tl.getEvents().length - at <= 10 && page(false)]);
  await Promise.all(chainOf(tl).flatMap((t) => t.getEvents()).map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
  return tl;
}

/** Loads `n` events each way around one in a window, so that the list has no page to bring in (and shift for) soon after. */
async function widen(tl: EventTimeline, id: string, n: number) {
  for (let i = 0; i < 4; i++) {
    const chain = chainOf(tl), evs = chain.flatMap((t) => t.getEvents()), at = evs.findIndex((e) => e.getId() === id);
    const page = (t: EventTimeline, backwards: boolean) => (t.getPaginationToken(backwards ? EventTimeline.BACKWARDS : EventTimeline.FORWARDS)
      ? client.paginateEventTimeline(t, { backwards, limit: n }).catch(() => false) : false);
    const older = at < n && await page(chain[0], true), newer = evs.length - at <= n && await page(chain.at(-1)!, false); // one, then the other
    if (!older && !newer) break;
  }
  await Promise.all(chainOf(tl).flatMap((t) => t.getEvents()).map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
}

/** The history around an event is already loaded, away from the live end. */
const heldAround = (room: Room, id: string) => {
  const tl = room.getUnfilteredTimelineSet().getTimelineForEvent(id);
  return !!tl && tl !== room.getLiveTimeline();
};

/** Whether a run of linked timelines has less than a screenful while there's more of it to load. */
const short = (chain: EventTimeline[], live: EventTimeline, full = OPENS_FULL) => chain.flatMap((t) => t.getEvents()).filter(shown).length < full
  && !!(chain[0].getPaginationToken(EventTimeline.BACKWARDS) || (chain.at(-1) !== live && chain.at(-1)!.getPaginationToken(EventTimeline.FORWARDS)));

export const OPENS_FULL = 25; // messages: a phone's screenful even of one-line ones; the chat pages the rest in as it always did
/** What a chat will open on that isn't loaded yet (warm.ts loads it ahead of the tap): its saved spot, its unread line with
 *  a little above it, or a screenful at the bottom. null: it can open at once. */
export function openingWork(room: Room, full: number): (() => Promise<unknown>) | null {
  const live = room.getLiveTimeline(), events = live.getEvents();
  const older = live.getPaginationToken(EventTimeline.BACKWARDS) ? async () => {
    await client.paginateEventTimeline(live, { backwards: true, limit: 20 });
    await Promise.all(live.getEvents().map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
  } : null;
  /** The history around an event further back: loaded, or not far enough (being loaded by someone else, or short pages). */
  const around = (id: string) => {
    const tl = heldAround(room, id) ? room.getUnfilteredTimelineSet().getTimelineForEvent(id)! : null;
    return !tl ? () => openWindow(room, id) : short(chainOf(tl), live, full) ? () => widen(tl, id, full) : null;
  };
  const spot = getResume(me(), room.roomId)?.id;
  if (spot) { // as reopening there needs it: 40 events above the spot, or (further back) the history around it
    const at = events.findIndex((e) => e.getId() === spot);
    return at >= 40 ? null : at >= 0 ? older : around(spot);
  }
  if (unreadAfterRead(events, -1)) {
    const read = readIndex(room, events), point = readPoint(room).receipt ?? readPoint(room).marker;
    // read further back than what's loaded: the history around it, which the chat then finds already there
    if (read < 0 && point) return around(point);
    if (read >= 0 && read < 5 && unreadAfterRead(events, read)) return older; // the line at the very top takes long to place
  }
  return events.filter(shown).length < full ? older : null;
}

/** Where a chat that can open at once does (openingWork: null): its saved spot, and the window when that or the read point is
 *  further back than the live end. null: no messages to show. */
export function opensOn(room: Room): { pos?: Pos; win: EventTimeline | null } | null {
  const live = room.getLiveTimeline(), events = live.getEvents(), pos = getResume(me(), room.roomId);
  const far = pos ? pos.id : readIndex(room, events) < 0 && unreadAfterRead(events, -1) ? readPoint(room).receipt ?? readPoint(room).marker : undefined;
  const tl = far ? room.getUnfilteredTimelineSet().getTimelineForEvent(far) : null;
  return (tl ?? live).getEvents().some(shown) ? { pos, win: tl && tl !== live ? tl : null } : null;
}

/** What the chat would open on now, to be kept (chatCache.ts); null: not enough is loaded to say. */
export async function openingRecord(room: Room): Promise<ChatRecord | null> {
  if (room.getMyMembership() !== "join" || openingWork(room, OPENS_FULL)) return null;
  const pos = getResume(me(), room.roomId) ?? null, live = room.getLiveTimeline();
  // where it opens: around the saved spot, or around a read point further back than the live end (openingWork has loaded it)
  const far = pos ? pos.id : readIndex(room, live.getEvents()) < 0 && unreadAfterRead(live.getEvents(), -1) ? readPoint(room).receipt ?? readPoint(room).marker : null;
  const around = far ? room.getUnfilteredTimelineSet().getTimelineForEvent(far) : null;
  if (far && !around) return null;
  const chain = chainOf(around ?? live), all = chain.flatMap((t) => t.getEvents());
  if (short(chain, live)) return null; // caught in the middle of being loaded: it would be kept, and drawn, near empty
  await Promise.all(all.map((e) => client.decryptEventIfNeeded(e).catch(() => {}))); // what isn't readable yet would be left out
  const read = pos ? -1 : readIndex(room, all);
  const sums = room.getThreads().filter((th) => th.length > 0).map(threadSummary);
  return recordOf(room, me(), pos, {
    shown, read: read >= 0 && unreadAfterRead(all, read) ? all[read].getId()! : null, find: askedEvent,
    threads: Object.fromEntries(sums.map((s) => [s.th.id, { replies: s.replies, faces: s.faces.map((e) => e.getId()!), last: s.last, unread: s.unread, mine: s.mine }])),
    faces: sums.flatMap((s) => s.faces),
  }, all);
}

/** Scrolls to an event, opening the history around it if it isn't loaded; false if it can't be found. */
export type Jumper = (eventId: string, maxPages?: number) => Promise<boolean>;
// peek: built off-screen before the chat is open (main.tsx), or sliding away after it closed: nobody is reading it
type Props = { room: Room; thread?: Thread; actions: Actions; jumpRef?: RefObject<Jumper | null>; peek?: boolean;
  /** What slides in: one screenful in a plain list, drawn from the chat's saved messages (previewRoom.ts) or the loaded chat
   *  itself. To look at: nothing is sent, asked or kept. savedWin: the window it opens on, if not the live end. */
  saved?: boolean; savedAt?: SavedPos; savedWin?: EventTimeline | null;
  /** The live chat taking over from the saved one: opens exactly where that one is, then says so. */
  openAt?: Place; onStill?: () => void; onLost?: (loaded: boolean) => void; handleRef?: RefObject<TimelineHandle | null>;
  /** So much came in at once that the read point is no longer in what's loaded: to be opened anew, at its unread line. */
  onCut?: () => void };
/** Where a saved chat stands: its topmost message and how far into it (more: those under it, should that one be deleted), whether that's its very end (gap: px short of it), its newest message and
 *  its unread line. */
export type Place = { pos: Pos; more: Pos[]; bottom: boolean; gap: number; last: string; divider?: string };
export type TimelineHandle = {
  place(): Place | undefined; // undefined: not placed yet
  moving(): boolean; // a finger on it, or scrolled a moment ago
  aim(p: Place): void; // the saved one was scrolled meanwhile: there instead; onStill again
  arrived(): void; // it has taken over: messages the saved one didn't have are scrolled to
};

export function Timeline({ room, thread, actions, jumpRef, peek, saved, savedAt, savedWin, openAt, onStill, onLost, handleRef, onCut }: Props) {
  useTick(room, ROOM_EVENTS);
  useTick(client, EVENT_EVENTS, (e?: MatrixEvent) => e?.getRoomId() === room.roomId);
  useTick(client, CLIENT_EVENTS);
  const rowVersion = useRowVersions(room);
  useTick(thread, THREAD_EVENTS); // thread loads its own events and resets its timeline; the client doesn't re-emit that
  // the chat whose count the ↓ button shows: a saved one's is the chat's own, once that's loaded (a saved copy has none), and
  // it goes down as the saved one is read
  const own = saved ? client.getRoom(room.roomId) ?? undefined : room;
  useTick(own !== room ? own : undefined, [RoomEvent.UnreadNotifications, RoomEvent.Receipt]);
  const live: EventTimeline = thread ? thread.liveTimeline : room.getLiveTimeline();
  // what's shown: the live timeline, or (after jumping to an old event) a window around it that grows both ways.
  // `n` remounts the list for a new window; `at` is the event it opens on.
  const [view, setView] = useState<{ win: EventTimeline | null; n: number; at?: string }>({ win: savedWin ?? null, n: 0, at: savedAt?.id });
  // A chat many messages behind is cut short to its newest ones (a new live timeline). The one sliding in keeps what it opened
  // with: those would be drawn in its place, at their end. The live one takes over there and loads what's missing below
  const opensWith = useRef(live);
  const chain = chainOf(view.win ?? (saved ? opensWith.current : live));
  const atLive = chain.at(-1) === live; // reached the newest messages: following, receipts and entrances only apply here
  const chainRef = useRef(chain);
  chainRef.current = chain;
  let events = chain.flatMap((t) => t.getEvents());
  if (thread) { // some servers return thread relations newest-first; also show the root on top
    const sending = pendingIn(room.roomId, thread.id).filter((p) => !events.some((e) => e.getId() === p.getId()));
    events = [...events, ...sending].sort((a, b) => a.getTs() - b.getTs());
    if (thread.rootEvent && !events.some((e) => e.getId() === thread.id)) events.unshift(thread.rootEvent);
  }
  // An older page shows up only once all of it is decrypted. Shown at once, its rows above the reader changed
  // under them (undecrypted rows turning into hidden reactions, edits, call signalling) and the list jolted.
  const hold = useRef<MatrixEvent | null>(null); // the oldest event shown while a page loads
  const holdEnd = useRef<MatrixEvent | null>(null); // the newest, while a newer page loads
  const heldEnd = holdEnd.current ? events.indexOf(holdEnd.current) : -1;
  if (heldEnd >= 0) events = events.slice(0, heldEnd + 1);
  const held = hold.current ? events.indexOf(hold.current) : -1;
  if (held > 0) events = events.slice(held);
  // placed once on open and left there while the chat stays open
  // ponytail: a thread still fetching its first page on open gets no divider; re-anchor on its TimelineReset if that bites
  // taking over from a saved chat: its line, or none if it had none (the reader's been reading under it)
  const [unreadAfter, setUnreadAfter] = useState(() => openAt ? openAt.divider : unreadAnchor(room, events, thread));
  // reopen where the reader left off (their last scroll-up position); threads aren't kept, and a link jump wins
  const [resumePos] = useState(() => saved ? savedAt ?? undefined : openAt ? openAt.pos : (!thread && pendingJump.current?.roomId !== room.roomId ? getResume(me(), room.roomId) : undefined));
  const resume = resumePos?.id;
  const resumeOff = resumePos?.off ?? 0;
  // read point older than what's loaded, with unread messages after it: open the history around it (skeleton meanwhile)
  const [opening] = useState(() => !thread && !saved && !unreadAfter && !resume && readIndex(room, events) < 0 && unreadAfterRead(events, -1)
    && (readPoint(room).receipt ?? readPoint(room).marker ?? null));
  const [loading, setLoading] = useState(false); // a jump, or a newer page
  const [loadingOlder, setLoadingOlder] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [atBottom, setAtBottom] = useState(!unreadAfter && !opening && !resume); // opening at the divider mustn't mark everything read
  const list = useRef<VirtuosoHandle & RevHandle>(null);
  // Pinned to the bottom until the *user* scrolls up; layout changes (thread panel, images, late
  // thread summaries) must not unpin us, which is what Virtuoso's own atBottom would do.
  const stuck = useRef(!unreadAfter && !opening && !resume);
  const jumpingUntil = useRef(0); // while a jump settles, passing the bottom mustn't re-pin us there
  const pagingUntil = useRef(0); // while older history loads/settles, height changes mustn't drag us to the bottom
  // floating date: label of the topmost visible row while scrolling, hidden 1.2s after it stops
  const [floating, setFloating] = useState<{ label: string; show: boolean }>({ label: "", show: false });
  const topLabel = useRef(""); // the topmost visible row's day; "" while a day pill itself is on top (no double pill)
  const topLabelRef = useRef((): string => ""); // same, read off the screen at each scroll event: rangeChanged's range includes the rows rendered above it
  const topKey = useRef<string | null>(null); // the topmost visible non-day row: what must stay put when rows change above it
  const bottomRef = useRef(false); // Virtuoso's at-bottom, for the scroll handler: reading scroll sizes there forced a layout per event
  const scroller = useRef<HTMLElement | null>(null);
  const savePosRef = useRef(() => {}), saveT = useRef(0);
  const readScreenRef = useRef(() => {}); // read up to what's on screen, once the scrolling stops
  const scrollerRef = useCallback((el: HTMLElement | Window | null) => {
    if (!(el instanceof HTMLElement)) return;
    scroller.current = el;
    let hideT = 0;
    const onScroll = () => {
      readScreenRef.current();
      // where the reader is, once the scrolling pauses: not on range changes, which scrolling within a tall row has none of
      clearTimeout(saveT.current);
      saveT.current = window.setTimeout(() => savePosRef.current(), 250);
      if (bottomRef.current) return; // at the very bottom (incl. new-message follow): nothing to show
      const label = topLabelRef.current();
      setFloating((f) => (f.show && f.label === label ? f : { label, show: !!label }));
      clearTimeout(hideT);
      hideT = window.setTimeout(() => setFloating((f) => ({ ...f, show: false })), 1200);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    // the list's own height changing (the keyboard, the docked emoji panel): Virtuoso keeps only part of the offset, so a
    // pinned chat slid its newest message under the composer. Before paint, so it never shows
    let h = el.clientHeight;
    new ResizeObserver(() => { if (el.clientHeight === h) return; h = el.clientHeight; if (stuck.current) el.scrollTop = el.scrollHeight; }).observe(el);
    // the newest voice message's text pushes the message up, never grows under the composer. By the row's own size, as the
    // text comes a bit at a time and totalListHeightChanged's scrollToIndex stops short
    const grow = new ResizeObserver(() => { if (stuck.current) el.scrollTop = el.scrollHeight; });
    const follow = (e: Event) => {
      const row = (e.target as Element).closest("[data-index]");
      if (!row || row.nextElementSibling) return;
      if (e.type === "click") {
        if (!(e.target as Element).closest(".voice-stt")) return;
        stuck.current = true; // asked for: also after a small drag that left the bottom in view
      }
      grow.disconnect();
      grow.observe(row);
    };
    el.addEventListener("click", follow);
    el.addEventListener("voicetext", follow); // saved text coming in, or worked out by itself (VoiceText.tsx)
    const unpin = () => { stuck.current = false; };
    el.addEventListener("wheel", (e) => { if (e.deltaY < 0) unpin(); }, { passive: true });
    // a finger dragging the list down (towards history), not any touch: a long-press to react mustn't unpin
    let touchY = 0;
    el.addEventListener("touchstart", (e) => { touchY = e.touches[0].clientY; }, { passive: true });
    el.addEventListener("touchmove", (e) => { if (e.touches[0].clientY > touchY + 10) unpin(); }, { passive: true });
    el.addEventListener("mousedown", (e) => { // scrollbar drag; the scrollbar sits on the left in RTL
      const x = e.clientX - el.getBoundingClientRect().left - el.clientLeft;
      if (x < 0 || x > el.clientWidth) unpin();
    });
    el.addEventListener("keydown", (e) => { if (["ArrowUp", "PageUp", "Home"].includes(e.key)) unpin(); });
  }, []);

  // an album still uploading is one pending bubble: the echoes of its photos already sent stay out of the list until it settles
  const pendingAlbums = new Set(useUploads(room.roomId, thread?.id ?? null).flatMap((u) => (u.album ? [u.album.id] : [])));
  const byId = new Map<string, MatrixEvent>();
  const msgs: Msg[] = [];
  for (const ev of events) {
    if (!shown(ev) || pendingAlbums.has(ev.getContent()["app.panbeh.album"]?.id)) continue;
    const id = rowId(ev);
    byId.set(id, ev);
    msgs.push({ id, sender: ev.getSender()!, ts: ev.getTs(), kind: isMessage(ev) ? "msg" : "notice", album: isMessage(ev) ? albumOf(ev) : undefined });
  }
  const rows = buildRows(msgs, undefined, unreadAfter);

  // where the reader is, kept so the chat reopens there: nothing while the newest message is on screen, else the topmost
  // event on screen and how far into it. Not while it settles: where it lands isn't the reader's choice, and Virtuoso reports
  // the bottom on mount before it has scrolled to the saved row.
  const readPos = useRef<Pos | null>(resumePos ?? null);
  const savePos = () => {
    const sc = scroller.current;
    if (thread || saved || !sc || Date.now() < jumpingUntil.current) return;
    const box = sc.getBoundingClientRect(), top = box.top + topInset(); // rows under the floating header aren't on screen
    const nodes = [...sc.querySelectorAll<HTMLElement>("[data-index]")]; // Virtuoso's rows, increaseViewportBy beyond the screen
    const last = nodes.find((n) => Number(n.dataset.index) === rows.length - 1);
    const shownTo = box.bottom - (parseFloat(getComputedStyle(sc).getPropertyValue("--composer-h")) || 0); // the composer covers the list's end
    let pos: Pos | null = null;
    if (!atLive || !last || last.getBoundingClientRect().top >= shownTo) {
      const n = nodes.find((x) => { const r = rows[Number(x.dataset.index)]; return r && r.type !== "day" && r.type !== "unread" && x.getBoundingClientRect().bottom > top; });
      const r = n && rows[Number(n.dataset.index)];
      const ids = r ? (r.type === "notice" ? [r.id] : rowEvents(r)) : [];
      const id = ids.map((x) => byId.get(x)).find((e) => e?.getId()?.startsWith("$"))?.getId(); // a local echo's isn't one yet
      if (!n || !id) return; // nothing on screen (the list closing) or only a local echo: keep the last one
      pos = { id, off: Math.round(top - n.getBoundingClientRect().top) };
    }
    readPos.current = pos;
    clearTimeout(saveT.current);
    putResume(me(), room.roomId, pos);
  };
  savePosRef.current = savePos;
  topLabelRef.current = () => {
    const sc = scroller.current;
    if (!sc) return "";
    const top = sc.getBoundingClientRect().top + topInset(thread, sc);
    const n = [...sc.querySelectorAll<HTMLElement>("[data-index]")].find((x) => x.getBoundingClientRect().bottom > top);
    const r = n && rows[Number(n.dataset.index)];
    return !r || r.type === "day" ? "" : r.type === "unread" ? topLabel.current : dayLabel(byId.get(r.id)!.getTs());
  };
  useEffect(() => {
    if (thread || saved) return; // a thread shares the room: its close mustn't clear the main timeline's pointer
    return () => { // the chat closes: keep (or clear) the pointer at once, not half a second later
      clearTimeout(saveT.current);
      putResume(me(), room.roomId, readPos.current);
    };
  }, []);

  // opening at the bottom with only the last message or two (start-up keeps just that, trimReplay.ts): a screenful is
  // loaded before the list mounts, so the chat slides in full (main.tsx waits for the list) and the list is laid out once
  const [fill] = useState(() => !thread && !saved && !opening && !resume && msgs.length < FULL && !!live.getPaginationToken(EventTimeline.BACKWARDS));
  const [opened, setOpened] = useState(saved || (!opening && !resume && !fill));
  const jumped = useRef(false); // a jump came in while the chat was still opening at its saved spot or the unread divider
  useEffect(() => {
    if (saved) return;
    if (resume) { // reopen around the saved position
      (async () => {
        // page the live timeline back to it (it lands reliably there, with the history above already in), plus a page
        // above so none arrives while the list settles; only a spot further back opens as a window
        const live = room.getLiveTimeline();
        const above = () => live.getEvents().findIndex((e) => e.getId() === resume);
        // (the history around it already loaded, warm.ts: nothing to page)
        for (let i = 0; i < 5 && !heldAround(room, resume) && above() < 40 && live.getPaginationToken(EventTimeline.BACKWARDS); i++) {
          if (!(await client.paginateEventTimeline(live, { backwards: true, limit: 100 }).catch(() => false))) break;
        }
        await Promise.all(live.getEvents().map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
        const tl = above() >= 0 ? live : await openWindow(room, resume).catch(() => null);
        if (openAt) { // the saved chat's screen must be whole here, or it stays up
          if (!tl) return onLost?.(false);
          await widen(tl, resume, 40);
          stuck.current = atEnd(openAt);
          setAtBottom(stuck.current);
        }
        if (jumped.current) return setOpened(true); // a search result or link jumped meanwhile: it wins over the old spot
        if (tl) { // set before Virtuoso mounts: its at-bottom report on mount mustn't pin a window joined to the live end
          jumpingUntil.current = resumeUntil.current = Date.now() + 1500;
          setView({ win: tl === room.getLiveTimeline() ? null : tl, n: 0, at: resume });
        } else putResume(me(), room.roomId, null); // gone (redacted or pruned): the usual view next time
        setOpened(true);
      })();
      return;
    }
    if (fill) {
      const work = (async () => {
        for (let i = 0; i < 3 && live.getEvents().filter(shown).length < FULL && live.getPaginationToken(EventTimeline.BACKWARDS); i++) {
          if (!(await client.paginateEventTimeline(live, { backwards: true, limit: 40 }).catch(() => false))) break;
          await Promise.all(live.getEvents().map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
        }
      })();
      // a slow network (a chat not kept on the device): what's there, the rest arrives as it would have
      void Promise.race([work, new Promise((r) => setTimeout(r, FILL_MS))]).then(() => setOpened(true));
      return;
    }
    if (!opening) return;
    (async () => {
      const tl = await openWindow(room, opening).catch(() => null);
      if (jumped.current) return setOpened(true);
      const anchor = tl && unreadAnchor(room, chainOf(tl).flatMap((t) => t.getEvents()));
      if (anchor) { setUnreadAfter(anchor); setView({ win: tl === room.getLiveTimeline() ? null : tl, n: 0 }); }
      setOpened(true); // not found: the live end, as before
    })();
  }, []);

  // Virtuoso keeps the view still only if the row on screen keeps its absolute index (firstItemIndex + position):
  // older pages prepend, and undecrypted rows above vanish once they turn out to be reactions or call signalling.
  // So anchor on the topmost visible row, else any row that survived (not day rows: older same-day messages move them).
  const absOf = useRef(new Map<string, number>());
  const firstItemIndex = useMemo(() => {
    const prev = absOf.current;
    let pos = topKey.current && prev.has(topKey.current) ? rows.findIndex((r) => r.key === topKey.current) : -1;
    if (pos < 0) pos = rows.findIndex((r) => r.type !== "day" && prev.has(r.key));
    const first = pos >= 0 ? prev.get(rows[pos].key)! - pos : START;
    absOf.current = new Map(rows.map((r, i) => [r.key, first + i]));
    return first;
  }, [rows.map((r) => r.key).join()]);

  const paging = useRef(false); // a ref, not `loading`: prefetch and startReached can both ask within one render
  // Virtuoso keeps re-applying initialTopMostItemIndex (a data index) for a moment after mounting: rows prepended
  // then put an older row at that index and the view lands there. Opening a window or at the divider hits this.
  const mountedAt = useRef(0);
  /** True while the list settles; `fn` runs once it has (one pending run per caller). */
  const settling = (timer: { current: number }, fn: () => void) => {
    if (Date.now() - mountedAt.current >= 600) return false; // ponytail: fixed settle time, Virtuoso exposes no "settled" event
    if (!timer.current) timer.current = window.setTimeout(() => { timer.current = 0; fn(); }, 650);
    return true;
  };
  const olderLater = useRef(0), newerLater = useRef(0);
  const nearTop = useRef(false); // the range starts near the top of what's loaded
  // Virtuoso reports the bottom once on mount, before it has scrolled to the divider or jump target: opened away from the
  // bottom, that mustn't pin us there or mark the chat read until the list has settled
  const [settled, setSettled] = useState(stuck.current);
  // the list is up; the skeleton has no Virtuoso to settle (nor ranges to page from), so paging then mustn't wait on it
  const mounted = opened && rows.length > 0;
  useEffect(() => {
    if (!mounted) return;
    mountedAt.current = Date.now();
    // opened at its end. Not one only just found to be there (the unread line and all below it fit on the screen, which RevList
    // tells as it's drawn): that never settled, and nothing in it was ever read
    if (stuck.current && settled) return;
    setSettled(false);
    jumpingUntil.current = Date.now() + 700;
    const t = setTimeout(() => setSettled(true), 700);
    return () => clearTimeout(t);
  }, [view.n, mounted]);
  const loadOlder = useCallback(async () => {
    // once settled, only if still near the top: Virtuoso's first range starts at row 0 before it scrolls to where it opens
    if (settling(olderLater, () => { if (nearTop.current) loadOlder(); })) return;
    if (paging.current || !chainOf(chainRef.current[0])[0].getPaginationToken(EventTimeline.BACKWARDS)) return;
    paging.current = true;
    await whenStill(); // never while a screen slides: decrypting a page took its frames
    setLoadingOlder(true);
    pagingUntil.current = Infinity;
    await pageUntil(async () => {
      await whenStill(); // the retries too
      const first = chainOf(chainRef.current[0])[0];
      const token = first.getPaginationToken(EventTimeline.BACKWARDS);
      if (!token) return "start";
      const oldest = first.getEvents()[0] ?? null;
      hold.current = oldest;
      const ok = await client.paginateEventTimeline(first, { backwards: true, limit: 40 }).then(() => true, (e) => { console.warn(e); return false; });
      const all = chainOf(first).flatMap((t) => t.getEvents()); // the page may have linked up with an older loaded run
      const page = oldest ? all.slice(0, Math.max(0, all.indexOf(oldest))) : all;
      await Promise.all(page.map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
      hold.current = null;
      if (page.some(shown)) return "shown";
      // nothing new and nowhere further to ask from: the same request again, but not in a tight loop
      return ok && (page.length || chainOf(first)[0] !== first || first.getPaginationToken(EventTimeline.BACKWARDS) !== token) ? "hidden" : "failed";
    }, () => alive.current && (!scroller.current?.isConnected || nearTop.current)); // no list yet (skeleton): keep going
    pagingUntil.current = Date.now() + 400; // Virtuoso re-anchors the prepended rows over the next frames
    paging.current = false;
    if (!alive.current) return;
    setLoadingOlder(false);
    setTimeout(() => {
      if (stuck.current) list.current?.scrollToIndex({ index: "LAST", align: "end" }); // opened with few messages: settle at the bottom
      // a page of only a few rows leaves the reader at the top, where neither startReached nor the range fires again
      if (alive.current && nearTop.current) loadOlder();
    }, 420);
  }, []);

  // A thread's first page is the SDK's own, asked for once: it empties the thread, asks, and keeps a failed request for
  // good. The thread then showed its root alone, with no token to page from. So: no replies once the SDK is done, ask here.
  const noReplies = !!thread && !live.getEvents().some((e) => e.isRelation("m.thread") && !e.status);
  const firstAsked = useRef<EventTimeline | null>(null); // answered for: a thread that really has none isn't asked again
  useEffect(() => {
    if (!thread || !noReplies || paging.current || firstAsked.current === thread.liveTimeline) return;
    paging.current = true;
    setLoadingOlder(true);
    const has = () => thread.liveTimeline.getEvents().some((e) => e.isRelation("m.thread") && !e.status);
    (async () => {
      // the SDK's first fetch, if under way (private, no other way to wait on it): ours beside it would double the events
      const sdk = thread as unknown as { processRootEventPromise?: Promise<unknown>; initalEventFetchProm?: Promise<unknown> };
      await sdk.processRootEventPromise?.catch(() => {});
      await sdk.initalEventFetchProm?.catch(() => {});
      if (!has()) await pageUntil(async () => {
        const tl = thread.liveTimeline;
        const ok = await client.paginateEventTimeline(tl, { backwards: true, limit: 40 }).then(() => true, (e) => { console.warn(e); return false; });
        return has() ? "shown" : !ok ? "failed" : tl.getPaginationToken(EventTimeline.BACKWARDS) ? "hidden" : "start";
      }, () => alive.current);
      firstAsked.current = thread.liveTimeline;
      paging.current = false;
      if (alive.current) setLoadingOlder(false);
    })();
  }, [thread, noReplies, live, loadingOlder]);

  // in a window: page newer history in below as the reader nears its end, until it links up with the live timeline.
  // Rows added below the screen don't move it, so no settling is needed; held until decrypted like older pages.
  const pagingNew = useRef(false);
  const loadNewer = useCallback(async () => {
    const last = chainRef.current.at(-1)!;
    if (settling(newerLater, loadNewer)) return;
    if (pagingNew.current || !last.getPaginationToken(EventTimeline.FORWARDS)) return;
    pagingNew.current = true;
    await whenStill();
    setLoading(true);
    holdEnd.current = last.getEvents().at(-1) ?? null;
    await client.paginateEventTimeline(last, { backwards: false, limit: 40 }).catch(console.warn);
    const all = chainOf(last).flatMap((t) => t.getEvents());
    await Promise.all(all.slice(all.indexOf(holdEnd.current!) + 1).map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
    holdEnd.current = null;
    pagingNew.current = false;
    setLoading(false);
  }, []);

  // fill the screen if we have only a handful of messages. Keep paging while pages bring only hidden
  // events (no overflow = startReached never fires again); one try per event count, so a failing request can't loop.
  const triedAt = useRef(-1);
  useEffect(() => {
    if (saved || !opened || loading || loadingOlder || msgs.length >= FULL || triedAt.current === events.length) return; // not while reopening pages itself
    triedAt.current = events.length;
    loadOlder();
  }, [view.n, events.length, loading, loadingOlder, opened]);

  // read receipt for the newest event while someone is looking at it (re-checked when they're back)
  const attentive = useAttentive();
  const lastEv = events.at(-1);
  const readEnd = useRef<string>(undefined); // the newest row when the end was last read here
  const stopping = useRef(false); // see stopAtUnread below: this end is about to be left, and wasn't read
  /** atBottom, but not for long: more came in below while the chat stood a little above its end, where it isn't followed. On iOS
   *  its rows may not even be drawn yet (RevList's wait); what's on screen of them is read once they are (onRange). */
  const left = () => {
    const sc = scroller.current;
    return stopping.current || (!stuck.current && !!sc && (gapOf(sc) >= 80 || (isIOS && !sc.querySelector(`[data-index="${rows.length - 1}"]`))));
  };
  useEffect(() => {
    if (peek || saved || !atBottom || !settled || !atLive || !lastEv || lastEv.status || !attentive || left()) return;
    readEnd.current = msgs.at(-1)?.id;
    clearLocalUnread(room, thread?.id); // even when no receipt follows: the server never gets to say zero
    if (lastEv.getSender() === me()) return;
    if (room.hasUserReadEvent(me(), lastEv.getId()!)) return;
    sendRead(client, lastEv).catch(() => {});
    // fully-read marker (where the divider goes next time) only; the receipt above keeps its thread semantics
    if (!thread) client.setRoomReadMarkers(room.roomId, lastEv.getId()!).catch(() => {});
  }, [atBottom, settled, atLive, lastEv, room, attentive, peek]);

  // jump to an event (pinned messages): page back until it's loaded, then scroll once its row renders
  const [target, setTarget] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  if (jumpRef) jumpRef.current = async (id, maxPages = 100) => { // maxPages: threads only (the main timeline opens a window); 100 pages = 4000 events
    jumped.current = true;
    setLoading(true);
    try {
      if (thread) { // ponytail: threads page back (maxPages cap, ~40 events each, stops at the thread's start); rarely long enough to need windows
        for (let page = 0; !live.getEvents().some((e) => e.getId() === id); page++) {
          if (page >= maxPages || !live.getPaginationToken(EventTimeline.BACKWARDS)) return false;
          await client.paginateEventTimeline(live, { backwards: true, limit: 40 });
        }
      } else { // one /context request opens the history around it, however far back
        const tl = await openWindow(room, id);
        if (!tl) return false;
        if (!chainRef.current.includes(tl)) {
          stuck.current = false;
          setView((v) => ({ win: tl === room.getLiveTimeline() ? null : tl, n: v.n + 1, at: id }));
        }
      }
    } catch {
      return false;
    } finally {
      setLoading(false);
    }
    setTarget(id);
    return true;
  };
  const latest = useRef({ rows, byId, events });
  latest.current = { rows, byId, events };
  const indexOf = (id: string) => latest.current.rows.findIndex((r) => rowEvents(r).some((x) => latest.current.byId.get(x)?.getId() === id));
  // a new text size (Settings) resizes every row and Virtuoso keeps the scroll offset, so the reader's place drifts:
  // put the row at the top back where it was once they're measured. Pinned to the bottom: totalListHeightChanged keeps it there.
  useEffect(() => {
    let hold: { index: string; at: number; until: number } | null = null; // the slider moving on keeps the first size's row
    const follow = () => {
      const sc = scroller.current, row = hold && sc?.querySelector(`[data-index="${hold.index}"]`);
      if (!hold || !sc || !row || performance.now() > hold.until) return void (hold = null);
      sc.scrollTop += row.getBoundingClientRect().top - hold.at; // Virtuoso re-measures over a few frames: follow it
      requestAnimationFrame(follow);
    };
    const keep = () => {
      const sc = scroller.current;
      if (stuck.current || !sc) return;
      if (hold) return void (hold.until = performance.now() + 500);
      const top = sc.getBoundingClientRect().top;
      const row = [...sc.querySelectorAll<HTMLElement>("[data-index]")].find((r) => r.getBoundingClientRect().bottom > top);
      if (!row) return;
      hold = { index: row.dataset.index!, at: row.getBoundingClientRect().top, until: performance.now() + 500 };
      requestAnimationFrame(follow);
    };
    addEventListener("panbeh-textsize", keep);
    return () => removeEventListener("panbeh-textsize", keep);
  }, []);
  useEffect(() => {
    if (!target || indexOf(target) < 0) return; // not rendered yet
    stuck.current = false;
    jumpingUntil.current = Date.now() + 1000;
    // no pages in or out until the last aim below: a page landing between our index lookup and Virtuoso taking in the
    // new rows makes that aim land a page off, and nothing aims again after it
    mountedAt.current = Date.now() + 300;
    const id = target;
    // looked up each time: landing near the top makes startReached prepend older rows, shifting the index
    const go = () => { const pos = indexOf(id); if (pos >= 0) list.current?.scrollToIndex({ index: pos, align: "center" }); };
    go();
    // after paging back Virtuoso re-anchors the prepended rows, and far jumps land on estimated heights of
    // rows it hasn't measured yet: aim again as it measures
    [150, 400, 800].forEach((ms) => setTimeout(go, ms));
    setFlash(target);
    setTarget(null);
  }, [target, rows.length]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [flash]);
  // reopened at the saved spot: aim again as Virtuoso measures the rows it placed on estimated heights, and as the
  // deferred first page of older history prepends (as a jump does), for the first moment after opening
  const resumeUntil = useRef(0);
  // aimed frame by frame until it holds still, before the chat slides in (main.tsx waits while data-aiming is on):
  // corrected on timers instead, the rows jumped in the middle of the slide
  const [aiming, setAiming] = useState(!!resume && !saved); // the saved one is placed as it's drawn (PlainList)
  useEffect(() => {
    if (!opened) return;
    if (openAt || saved) return; // aimed below; placed by PlainList
    if (!resume || view.at !== resume || Date.now() > resumeUntil.current) return setAiming(false);
    stuck.current = false;
    /** How far it was off (px), now put right; null while its row isn't drawn yet. */
    const go = () => {
      const pos = indexOf(resume);
      if (pos < 0) return 0;
      const sc = scroller.current, row = sc?.querySelector(`[data-index="${pos}"]`);
      // drawn: put it exactly where it was, resumeOff into it; not yet: Virtuoso scrolls to its top on estimated heights
      // (not with the offset: on a row it hasn't measured, that lands rows away)
      if (sc && row) {
        const off = row.getBoundingClientRect().top - sc.getBoundingClientRect().top - topInset() + resumeOff;
        if (Math.abs(off) >= 1) sc.scrollTop += off;
        return off;
      }
      list.current?.scrollToIndex({ index: pos, align: "start", offset: -topInset() });
      return null;
    };
    let id = 0, n = 0, held = 0, was: number | null = null;
    const step = () => {
      const off = go();
      held = off !== null && (Math.abs(off) < 1 || off === was) ? held + 1 : 0; // the same again: the list's end, no further
      was = off;
      if (held >= 2 || ++n > 40) return setAiming(false); // ponytail: 40 frames, then it slides wherever it is
      id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    // older history prepended after the slide can still nudge it: once more, never while a screen slides
    let dead = false;
    const t = setTimeout(() => void whenStill().then(() => { if (!dead) go(); }), 800);
    return () => { cancelAnimationFrame(id); clearTimeout(t); dead = true; };
  }, [opened, rows.length]);

  // ---------- a saved chat and the live one that takes over from it (Room.tsx's SavedChat) ----------
  const idsIn = (r: Row) => (r.type === "notice" ? [r.id] : rowEvents(r)).map((k) => latest.current.byId.get(k)?.getId()).filter((k) => !!k?.startsWith("$")) as string[];
  const rowOfEvent = (id: string) => latest.current.rows.findIndex((r) => idsIn(r).includes(id));
  const lastShown = () => latest.current.rows.flatMap(idsIn).at(-1);
  /** The saved chat stood at its end and nothing newer has come: the end it is. Else its topmost message stays put. */
  function atEnd(p: Place) { return p.bottom && live.getEvents().findLast(shown)?.getId() === p.last; }
  const cut = useRef<[number, number]>([0, 0]); // the rows PlainList draws
  const [more, setMore] = useState(0); // rows it draws past its first screenful, as the reader scrolls down to them
  const seenRef = useRef<(() => void) | null>(null); // looks again whether its end is on screen
  const want = useRef(openAt), movedAt = useRef(0), finger = useRef(false), aimId = useRef(0);
  const aimAt = () => {
    cancelAnimationFrame(aimId.current);
    let held = 0, n = 0, height = 0;
    const step = () => {
      const sc = scroller.current, p = want.current;
      const list_ = sc?.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]');
      let ok = false;
      if (sc && p && list_ && list_.style.visibility !== "hidden") {
        if (stuck.current) { // pinned: at the end, and the rows measured
          const off = gapOf(sc) - p.gap;
          ok = Math.abs(off) <= Math.max(0.5, 1 / devicePixelRatio);
          if (!ok) moveBy(sc, off);
          ok &&= sc.scrollHeight === height;
          height = sc.scrollHeight;
        } else {
          const pos = [p.pos, ...p.more].find((x) => rowOfEvent(x.id) >= 0); // the first of them still there
          const i = pos ? rowOfEvent(pos.id) : -1, row = sc.querySelector(`[data-index="${i}"]`);
          if (pos && row) {
            const off = row.getBoundingClientRect().top - sc.getBoundingClientRect().top - topInset(thread, sc) + pos.off;
            // under one of the screen's own pixels can't be had: scrollTop rounds to them, and asking again never ended. Nor can
            // past the list's end (a little less below than in the saved one): there for a while, that's as close as it gets.
            // Given up on instead, the chat opened anew at its unread line, away from where the reader was
            const clamped = off > 0 && gapOf(sc) <= 1;
            ok = Math.abs(off) <= Math.max(0.5, 1 / devicePixelRatio) || (n > 30 && clamped);
            if (!ok) moveBy(sc, off);
          } else if (i >= 0) list.current?.scrollToIndex({ index: i, align: "start", offset: -topInset(thread, sc) });
        }
      }
      held = ok ? held + 1 : 0;
      if (held >= 2) return onStill?.();
      if (++n > 180) return onLost?.(true); // ponytail: ~3 s of trying, then the chat opens as it would without a saved one
      aimId.current = requestAnimationFrame(step);
    };
    aimId.current = requestAnimationFrame(step);
  };
  useEffect(() => {
    if (!openAt || !opened) return;
    jumpingUntil.current = Date.now() + 60_000; // no scroll spot is kept while it stands behind the saved chat
    aimAt();
    return () => cancelAnimationFrame(aimId.current);
  }, [opened]);
  useEffect(() => { // scrolling the saved chat: the live one waits for it to stop
    const el = scroller.current;
    if (!saved || !el) return;
    // its end reached: read, and the ↓ button goes, as in the live one. Rows below drawn before the reader gets to them
    const seen = () => {
      if (stopping.current) return;
      const n = latest.current.rows.length, gap = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (cut.current[1] < n && gap < el.clientHeight) setMore((m) => m + 20);
      const end = cut.current[1] >= n && gap < 80; // Virtuoso's atBottomThreshold
      if (end && gap < 2) stuck.current = true; // follows what comes, as the live one does
      setAtBottom(end);
    };
    seenRef.current = seen;
    const f = requestAnimationFrame(seen); // where PlainList placed it
    const on = () => { movedAt.current = performance.now(); seen(); }, down = () => { finger.current = true; }, up = () => { finger.current = false; on(); };
    el.addEventListener("scroll", on, { passive: true });
    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchend", up); el.addEventListener("touchcancel", up);
    return () => { cancelAnimationFrame(f); seenRef.current = null; el.removeEventListener("scroll", on); el.removeEventListener("touchstart", down); el.removeEventListener("touchend", up); el.removeEventListener("touchcancel", up); };
  }, [mounted]);
  useEffect(() => { seenRef.current?.(); }, [rows.length, more]); // more of it drawn, or a message came (the loaded chat drawn plain)
  // read a screen at a time, as it's scrolled: the newest message wholly on screen (above the composer) once the scrolling stops,
  // when the read point is among what's shown (nothing skipped over unseen). Not while the list is still settling where it opens
  const readT = useRef(0), canRead = useRef(false);
  const readScreen = () => {
    readT.current = 0;
    const sc = scroller.current;
    if (!canRead.current || !sc || (!saved && Date.now() < jumpingUntil.current)) return;
    const bottom = sc.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(sc).getPropertyValue("--composer-h")) || 0);
    const rs = latest.current.rows;
    let best = -1, id: string | undefined;
    sc.querySelectorAll<HTMLElement>("[data-index]").forEach((n) => { const i = Number(n.dataset.index); if (i > best && rs[i] && n.getBoundingClientRect().bottom <= bottom + 1) best = i; });
    for (let i = best; i >= 0 && !id; i--) id = idsIn(rs[i]).at(-1);
    if (id && readIndex(room, latest.current.events) >= 0) readUpTo(room.roomId, id);
  };
  readScreenRef.current = () => {
    clearTimeout(readT.current);
    readT.current = window.setTimeout(() => { if (alive.current) readScreen(); }, 400);
  };
  // left (a closing chat is a peek) before that, right after a scroll: what's on screen was seen all the same. Not in a chat only
  // opened and closed again. canRead is set after the draw, so here it's still the open chat's
  const leaving = useRef(readScreen);
  leaving.current = readScreen;
  useLayoutEffect(() => {
    if (peek) return;
    const since = Date.now();
    return () => { if (readT.current && Date.now() - since > 400) leaving.current(); };
  }, [peek]);
  useLayoutEffect(() => { canRead.current = !peek && !thread && attentive && (saved || (settled && opened)); });
  useEffect(() => { readScreenRef.current(); }, [peek, attentive, settled, opened, rows.length]);
  useEffect(() => () => clearTimeout(readT.current), []);
  useEffect(() => { // read in the saved chat (its end on screen): as at the live one's end, without waiting for that one
    if (!saved || peek || !atBottom || !attentive || left()) return;
    readEnd.current = msgs.at(-1)?.id;
    const id = lastShown();
    if (id) readUpTo(room.roomId, id);
  }, [saved, peek, atBottom, attentive, rows.length]);
  if (handleRef) handleRef.current = {
    place: () => {
      const sc = scroller.current, last = lastShown();
      if (!sc || !last) return;
      const top = sc.getBoundingClientRect().top + topInset(thread, sc), gap = gapOf(sc);
      const on = [...sc.querySelectorAll<HTMLElement>("[data-index]")].flatMap((n) => {
        const x = latest.current.rows[Number(n.dataset.index)], b = n.getBoundingClientRect(), id = x && b.bottom > top ? idsIn(x)[0] : undefined;
        return id ? [{ id, off: top - b.top }] : [];
      });
      return on.length ? { pos: on[0], more: on.slice(1), bottom: gap < 2 && cut.current[1] >= latest.current.rows.length, gap, last, divider: unreadAfter ?? (saved && !view.win && !atLive && unreadAfterRead(live.getEvents(), -1) ? msgs.at(-1)?.id : undefined) } : undefined;
    },
    moving: () => finger.current || performance.now() - movedAt.current < 150,
    aim: (p) => { want.current = p; stuck.current = atEnd(p); setUnreadAfter(p.divider); aimAt(); },
    arrived: () => {
      jumpingUntil.current = Date.now() + 300;
      want.current = undefined;
      setSettled(true);
      // it was opened at the saved chat's place: where the reader is from now on is what's kept. At the end: nothing
      if (stuck.current) readPos.current = null;
      saveT.current = window.setTimeout(() => {
        if (isIOS && atLive && scroller.current && gapOf(scroller.current) < 2) stuck.current = true; // at its end after all: RevList tells only of a change
        savePosRef.current();
      }, 350);
      // that's all: it was swapped in under the reader, exactly where they are. Messages the saved chat didn't have wait below,
      // counted on the ↓ button, however far the reader had got: never scrolled to, which moved the chat under them
    },
  };

  const lastIsMine = lastEv?.getSender() === me();
  // Virtuoso asks followOutput on every count increase, prepended history included: follow only when the end changed
  const lastKey = rows.at(-1)?.key;
  const prevLast = useRef(lastKey);
  const appended = prevLast.current !== lastKey;
  // Pinned to the end, the chat follows what comes for as long as the first unread message stays on screen. More than that at
  // once (the chat opened, or the app come back to, just as messages come in) went by unseen, and being at the end marked it all
  // read: it stops at the unread line instead. A single long message is still followed.
  // ponytail: not Virtuoso's list, which measures after it has scrolled; there only the saved chat (PlainList) stops
  const [stops, setStops] = useState(0);
  const stopAtUnread = () => {
    const sc = scroller.current;
    if (thread || !appended || !atLive) return;
    const at = (id?: string) => (id ? rows.findIndex((r) => (r.type === "notice" ? r.id === id : rowEvents(r).includes(id))) : -1);
    const read = unreadAnchor(room, events), here = at(readEnd.current);
    // too many: the chat was cut short to the newest ones, which took the place of what was being read
    if (live !== opensWith.current && onCut && (!stuck.current || (here < 0 && readIndex(room, events) < 0 && unreadAfterRead(events, -1)))) {
      stopping.current = true;
      return onCut();
    }
    if (!read || !sc || !stuck.current || !(saved || isIOS)) return;
    const after = Math.max(at(read), here), next = rows.findIndex((r, i) => i > after && (r.type === "msg" || r.type === "album"));
    if (after < 0 || next < 0 || next === rows.length - 1) return;
    const row = sc.querySelector(`[data-index="${next}"]`); // not drawn: far above
    // where it'll be at the end: PlainList gets there only once its new height is measured. 80: "at the end", as everywhere
    if (row && row.getBoundingClientRect().top - gapOf(sc) >= sc.getBoundingClientRect().top + topInset(thread, sc) - 80) return;
    stopping.current = true;
    stuck.current = false;
    setAtBottom(false);
    setUnreadAfter(here > at(read) ? readEnd.current : read);
    setStops((n) => n + 1);
  };
  useLayoutEffect(stopAtUnread, [lastKey]);
  // the same where it stood at the end of a window joined to the live one: cut short, the window ends where it did, and the pages
  // missing after it would be loaded and followed to the end
  const pinned = useRef(false);
  useLayoutEffect(() => {
    if (atLive || !stuck.current) pinned.current = atLive;
    else if (pinned.current && !thread && !saved && onCut && !stopping.current && readIndex(room, live.getEvents()) < 0 && unreadAfterRead(live.getEvents(), -1)) {
      stopping.current = true;
      onCut();
    }
  });
  useLayoutEffect(() => { // its line is drawn now: to the top of the screen, before any of this is painted
    const sc = scroller.current, i = rows.findIndex((r) => r.type === "unread");
    if (!stops || !sc) return;
    stopping.current = false;
    const row = saved && sc.querySelector(`[data-index="${i}"]`);
    if (row) moveBy(sc, row.getBoundingClientRect().top - sc.getBoundingClientRect().top - topInset(thread, sc));
    else if (i >= 0) list.current?.scrollToIndex({ index: i, align: "start", offset: -topInset(thread, sc) });
  }, [stops]);
  useEffect(() => { prevLast.current = lastKey; });
  // the row appended at the end plays its entrance; history pages and the first fill don't. A local echo turning into the
  // sent event changes the key too (the row remounts), which must not play it a second time.
  const [enterKey, setEnterKey] = useState<string | null>(null);
  const shownLast = useRef(lastKey);
  useEffect(() => {
    if (shownLast.current === lastKey) return;
    const was = shownLast.current;
    shownLast.current = lastKey;
    if (!was || !lastKey || !wasLive.current || !atLive || (was.startsWith("~") && lastIsMine)) return; // not pages arriving below a window
    setEnterKey(lastKey);
    const t = setTimeout(() => setEnterKey(null), 600);
    return () => clearTimeout(t);
  }, [lastKey]);
  const wasLive = useRef(atLive);
  useEffect(() => { wasLive.current = atLive; });
  const toBottom = () => {
    stuck.current = true;
    if (saved) { setMore(Infinity); scroller.current!.scrollTop = scroller.current!.scrollHeight; } // the rest drawn, and followed down (PlainList)
    else if (atLive) list.current?.scrollToIndex({ index: "LAST", align: "end" });
    else setView((v) => ({ win: null, n: v.n + 1 })); // a window far back: open the live timeline at its end instead of scrolling through
  };
  // sending from a window: go to the message just sent
  const liveLast = live.getEvents().at(-1);
  useEffect(() => { if (!atLive && liveLast?.status && liveLast.getSender() === me()) toBottom(); }, [liveLast]);
  const unread = thread || !own ? 0 : mainUnread(own); // threads have their own button. Down as it's read, not on the server's word
  const popJump = usePop<HTMLSpanElement>(unread);
  // Virtuoso mounted with no data stays hidden waiting for its initial "LAST" scroll, so wait for rows
  if (!rows.length || !opened) return (
    <div className="timeline-wrap" aria-busy>
      <div className="skeleton-timeline" aria-hidden>{[62, 38, 74, 50, 30, 66].map((w, i) => <i key={i} className={"skeleton " + (i % 3 === 1 ? "mine" : "")} style={{ width: w + "%" }} />)}</div>
    </div>
  );
  const divider = rows.findIndex((r) => r.type === "unread"); // read only on mount: open at the divider
  const opensAt = view.at ? rows.findIndex((r) => rowEvents(r).some((x) => byId.get(x)?.getId() === view.at)) : -1;
  const drawRow = (r: Row) => <div className="row">{
        r.type === "day" ? <div className="pill day">{r.label}</div>
        : r.type === "notice" ? <div className="pill">{noticeText(byId.get(r.id)!)}</div>
        : r.type === "unread" ? <div className="unread-divider">{t("timeline.unread")}</div>
        : r.type === "album" ? (() => {
          const evs = r.ids.map((id) => byId.get(id)!);
          return <Message ev={albumMain(evs)} album={evs} v={rowVersion(evs)} room={room} first={r.first} last={r.last} actions={actions} flash={evs.some((e) => flash === e.getId())} enter={enterKey === r.key} />;
        })()
        : <Message ev={byId.get(r.id)!} v={rowVersion([byId.get(r.id)!])} room={room} first={r.first} last={r.last} actions={actions} flash={flash === byId.get(r.id)!.getId()} enter={enterKey === r.key} />}</div>;
  if (saved) { // the rows on the screen it opens on and a few around them
    const at = opensAt >= 0 ? opensAt : divider;
    const [from, to] = plainCut(rows.length, at);
    cut.current = [from, Math.min(rows.length, to + more)];
  }

  const opens = opensAt >= 0 ? { index: opensAt, align: view.at === resume ? "start" as const : "center" as const, offset: view.at === resume ? -topInset(thread) : 0 }
    : view.n === 0 && divider >= 0 ? { index: divider, align: "start" as const, offset: -topInset(thread) } : { index: "LAST" as const, align: "end" as const };
  // my message being sent (local echo) follows even when scrolled up; mine arriving otherwise (another device,
  // or a window linking up with the live end) mustn't yank the reader down
  const follow = atLive && appended && (stuck.current || (lastIsMine && !!lastEv?.status));
  const onBottom = (b: boolean) => { bottomRef.current = b; if (b && atLive && Date.now() > jumpingUntil.current && Date.now() > pagingUntil.current) stuck.current = true; setAtBottom(b); if (b) savePos(); }; // back at the newest: wiped at once
  // at the top we're reading history, not following the bottom; unless it's the bottom too (a few messages loaded)
  const onStart = () => { if (!bottomRef.current) stuck.current = false; loadOlder(); };
  const onRange = ({ startIndex, endIndex }: { startIndex: number; endIndex: number }) => {
    const r = rows[startIndex - firstItemIndex];
    topKey.current = rows.slice(startIndex - firstItemIndex).find((x) => x.type !== "day")?.key ?? null; // day rows move
    topLabel.current = !r || r.type === "day" ? "" : r.type === "unread" ? topLabel.current : dayLabel(byId.get(r.id)!.getTs());
    nearTop.current = startIndex - firstItemIndex < 15;
    if (isIOS) readScreenRef.current();
    if (nearTop.current) loadOlder(); // fetch the next page while there's still some left to read
    if (rows.length - (endIndex - firstItemIndex) < 15) loadNewer();
  };
  const context = { roomId: room.roomId, threadId: thread?.id ?? null };

  return (
    <div className="timeline-wrap" data-aiming={(aiming && !openAt) || undefined}>
    <span className={"spinner tl-loading" + (loading || loadingOlder ? "" : " gone")} role="status" aria-label={t("timeline.loading")} aria-hidden={!(loading || loadingOlder)} />
    <div className="timeline-fabs">
      {!thread && !saved && <UnreadJumps room={room} actions={actions} />}
      <button className={"tl-fab jump-bottom" + (atBottom && atLive ? " away" : "")} onClick={toBottom} title={t("timeline.latest")} aria-label={t("timeline.toLatest")} inert={atBottom && atLive}>
        <Icon name="down" />
        {unread > 0 && <span ref={popJump} className="badge">{num(unread)}</span>}
      </button>
    </div>
    {floating.label && <div className={"pill date-float" + (floating.show ? " show" : "")} aria-hidden>{floating.label}</div>}
    {saved ? <PlainList rows={rows} cut={cut.current} at={opensAt >= 0 ? opensAt : divider} off={opensAt >= 0 ? resumeOff : 0} stuck={stuck} scrollerRef={scrollerRef} context={{ roomId: room.roomId, threadId: null }} draw={drawRow} />
    : isIOS ? <RevList key={view.n} ref={list} rows={rows} first={firstItemIndex} opensAt={opens} fit={plainFit()} scrollerRef={scrollerRef} stuck={stuck} follow={follow}
      onBottom={onBottom} onRange={onRange} onStart={onStart} header={<COMPONENTS.Header />} footer={<COMPONENTS.Footer context={context} />} draw={drawRow} />
    : <Virtuoso
      key={view.n}
      className="timeline"
      data={rows}
      firstItemIndex={firstItemIndex}
      initialTopMostItemIndex={opens}
      alignToBottom
      // false, not a function returning false, in a window: given a function, Virtuoso also scrolls to the end whenever the
      // list grows while at its end (a jump landing near a window's end would then chase every page loaded below it)
      followOutput={atLive && (() => (appended && (stuck.current || (lastIsMine && !!lastEv?.status)) ? "smooth" : false))}
      ref={list}
      scrollerRef={scrollerRef}
      atBottomStateChange={onBottom}
      // panel opening / images loading change heights; stay pinned if we were at the bottom
      totalListHeightChanged={() => stuck.current && Date.now() > pagingUntil.current && list.current?.scrollToIndex({ index: "LAST", align: "end" })}
      atBottomThreshold={80}
      skipAnimationFrameInResizeObserver // measure and compensate in the same frame; otherwise rows entering above paint one frame at the wrong spot
      startReached={onStart}
      endReached={() => { loadNewer(); }}
      rangeChanged={onRange}
      increaseViewportBy={{ top: 600, bottom: 200 }}
      computeItemKey={(_, r) => r.key}
      components={COMPONENTS}
      context={context}
      itemContent={(_, r: Row) => drawRow(r)}
    />}
    </div>
  );
}

/** Each message row's version, for Message's memo: counted up for an event when it, or something on it (a reaction, an edit,
 *  its thread, the message it quotes), changes; for every row when something they all show may have (names, pins, the
 *  block list, a redaction, a reset). The SDK changes events in place, so the events themselves can't say. */
export function useRowVersions(room: Room) {
  const ref = useRef({ all: 0, by: new Map<string, number>() });
  useEffect(() => {
    const V = ref.current;
    const touch = (id?: string | null) => { if (id) V.by.set(id, (V.by.get(id) ?? 0) + 1); };
    const all = () => { V.all++; forgetCleanHtml(); };
    const onEvent = (e?: MatrixEvent) => {
      if (!e || e.getRoomId() !== room.roomId) return;
      // a redaction strips the relation it would be found by; state: pins, power levels
      if (e.isRedaction() || e.isState()) return void V.all++;
      touch(e.getId()); touch(e.getTxnId()); touch(e.getRelation()?.event_id); touch(e.threadRootId);
    };
    const onThread = (th?: Thread) => touch(th?.id);
    const roomOn: [string, (...a: never[]) => void][] = [
      [RoomEvent.Timeline, onEvent], [RoomEvent.LocalEchoUpdated, onEvent], [RoomEvent.Redaction, all], [RoomEvent.RedactionCancelled, all],
      [RoomEvent.TimelineReset, all], [RoomStateEvent.Members, all], [ThreadEvent.Update, onThread], [ThreadEvent.NewReply, onThread],
    ];
    const clientOn: [string, (...a: never[]) => void][] = [...EVENT_EVENTS.map((n) => [n, onEvent] as [string, typeof onEvent]), [ClientEvent.AccountData, all]];
    const R = room as unknown as { on(e: string, f: unknown): void; off(e: string, f: unknown): void }, C = client as unknown as typeof R;
    roomOn.forEach(([e, f]) => R.on(e, f));
    clientOn.forEach(([e, f]) => C.on(e, f));
    return () => { roomOn.forEach(([e, f]) => R.off(e, f)); clientOn.forEach(([e, f]) => C.off(e, f)); };
  }, [room]);
  const n = (id?: string | null) => (id ? ref.current.by.get(id) ?? 0 : "");
  return (evs: MatrixEvent[]) => ref.current.all + evs.map((e) => `|${e.getId()}:${e.status}:${n(e.getId())}:${n(e.getTxnId())}:${n(e.replyEventId)}`).join("");
}

/** Telegram's thread and @ buttons over the ↓: each tap takes the oldest unread one not taken yet while the chat is open. */
function UnreadJumps({ room, actions }: { room: Room; actions: Actions }) {
  const taken = useRef(new Set<string>());
  const [searching, setSearching] = useState(false);
  const [gaveUp, setGaveUp] = useState(false); // the server counts mentions we can't find (read point too far back, or stale)
  const lastThread = useRef(0); // root time of the thread jumped to last: the button cycles on from there
  const threads = unreadThreads(room);
  const popThreads = usePop<HTMLSpanElement>(threads.length);
  const found = unreadMentions(room);
  const mentions = found.filter((e) => !taken.current.has(e.getId()!));
  // the server's count also has mentions not loaded yet (before what's shown); taken ones stay unread until read
  const left = gaveUp ? mentions.length : Math.max(mentions.length, unreadCount(room, NotificationCountType.Highlight) - (found.length - mentions.length));
  const popMentions = usePop<HTMLSpanElement>(left);

  // scrolls the chat to the thread's root (its replies row shows the unread badge); opening it is up to the reader
  const nextThread = () => {
    const ts = (th: (typeof threads)[number]) => th.rootEvent?.getTs() ?? 0;
    const th = threads.find((t) => ts(t) > lastThread.current) ?? threads[0]; // past the last one: wrap round
    lastThread.current = ts(th);
    actions.jump?.(th.id);
  };
  const nextMention = async () => {
    const untaken = () => unreadMentions(room).find((e) => !taken.current.has(e.getId()!));
    let next: MatrixEvent | undefined = mentions[0];
    if (!next) { // counted but not loaded: page the live timeline back to it
      setSearching(true);
      const live = room.getLiveTimeline();
      // ponytail: page cap, 10 × 40 events; a mention further back gives up
      for (let i = 0; i < 10 && !next && live.getPaginationToken(EventTimeline.BACKWARDS); i++) {
        await client.paginateEventTimeline(live, { backwards: true, limit: 40 }).catch(console.warn);
        await Promise.all(live.getEvents().map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
        next = untaken();
      }
      setSearching(false);
      if (!next) return setGaveUp(true);
    }
    taken.current.add(next.getId()!);
    actions.jump?.(next.getId()!);
  };

  return <>
    {threads.length > 0 && (
      <button className="tl-fab" onClick={nextThread} title={t("timeline.nextThread")} aria-label={t("timeline.nextThread")}>
        <Icon name="thread" />
        <span ref={popThreads} className="badge">{num(threads.length)}</span>
      </button>
    )}
    {left > 0 && (
      <button className="tl-fab" onClick={nextMention} disabled={searching} title={t("timeline.nextMention")} aria-label={t("timeline.nextMention")}>
        <Icon name="at" />
        <span ref={popMentions} className="badge">{num(left)}</span>
      </button>
    )}
  </>;
}

/** Height of the floating header (Room's .room-top, --top-h) of the chat or of the thread panel: rows aligned to the top land below it. */
const topInset = (thread?: Thread, el?: Element | null) => (el?.closest(".room-main, .thread-panel") ?? document).querySelector<HTMLElement>(el ? ":scope > .room-top" : (thread ? ".thread-panel" : ".room-main") + " > .room-top")?.offsetHeight ?? 0;

/** Which rows the plain list draws: a screenful from where it opens, even of one-line messages (29px), and a few more above. */
const plainFit = () => Math.ceil((innerHeight - 110) / 29) + 1;
const plainCut = (n: number, at: number): [number, number] => {
  const fit = plainFit(), from = Math.max(0, at >= 0 ? Math.min(at - 6, n - fit) : n - fit);
  return [from, Math.min(n, from + fit + 8)];
};

/** The list that slides in: a screenful needs no Virtuoso, which draws its rows over several rounds of measuring and shows
 *  them only after. This one is drawn and placed in one go, in the frame it's made. */
function PlainList({ rows, cut: [from, to], at, off, stuck, scrollerRef, context, draw }: { rows: Row[]; cut: [number, number]; at: number; off: number;
  stuck: RefObject<boolean>; scrollerRef: (el: HTMLElement | null) => void; context: Ctx; draw: (r: Row) => ReactNode }) {
  const sc = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null), mine = useRef(false); // mine: the reader has scrolled it
  const goal = useRef({ at, off }); // may change while it's shown (stopAtUnread)
  goal.current = { at, off };
  useLayoutEffect(() => {
    const el = sc.current!;
    scrollerRef(el);
    const place = () => {
      if (stuck.current) { el.scrollTop = el.scrollHeight; return; }
      const { at, off } = goal.current, row = !mine.current && at >= 0 && el.querySelector(`[data-index="${at}"]`);
      if (row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - topInset(undefined, el) + off;
    };
    place();
    const ro = new ResizeObserver(place); // the header's and composer's heights coming in, pictures: before it's painted
    ro.observe(body.current!);
    const own = () => { mine.current = true; };
    el.addEventListener("touchstart", own, { passive: true });
    el.addEventListener("wheel", own, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener("touchstart", own); el.removeEventListener("wheel", own); };
  }, []);
  return (
    <div className="timeline plain" ref={sc} tabIndex={0}>
      <div className="plain-body" ref={body}>
        <COMPONENTS.Header />
        <div data-testid="virtuoso-item-list">{rows.slice(from, to).map((r, i) => <div key={r.key} data-index={from + i}>{draw(r)}</div>)}</div>
        {to === rows.length && <COMPONENTS.Footer context={context} />}
      </div>
    </div>
  );
}

type Ctx = { roomId: string; threadId: string | null };
const COMPONENTS = {
  Header: () => <div style={{ height: "calc(var(--top-h, 0px) + 12px)" }} />, // the floating header (Room) covers the top
  Footer: ({ context }: { context?: Ctx }) => <>{context && <PendingUploads {...context} />}<div className="tl-foot" style={{ height: "calc(var(--composer-h, 0px) + 8px)" }} /></>,
};

function PendingUploads({ roomId, threadId }: Ctx) {
  return albumUploads(useUploads(roomId, threadId)).map((g) => !Array.isArray(g) ? <PendingUpload key={g.id} u={g} />
    : g.length === 1 ? <PendingUpload key={g[0].id} u={g[0]} /> // a lone survivor of a cancel is an ordinary single upload
    : <PendingUpload key={"a" + g[0].id} u={g[0]} group={g} />);
}

function Ring({ u }: { u: Upload }) {
  return <ProgressRing f={u.error ? 0 : u.loaded ? Math.min(1, u.loaded / (u.total || 1)) : 0.04} label={t("upload.cancel")} onClick={() => cancelUpload(u.id)} />;
}

/** The preview of one pending photo/video with its ring (alone in a bubble, or a cell of an album's grid). */
function UpBox({ u, cell }: { u: Upload; cell?: boolean }) {
  const [size, setSize] = useState<{ w: number; h: number }>(); // the preview's, so the bubble keeps the size it'll have once sent
  const note = !!u.extra?.["app.panbeh.video_note"], b = mediaBox(size?.w, size?.h, u.framed ? FRAMED_MIN_W : undefined), fill = !cell && !note && b.fill;
  return (
    <div className={"media-box up-box" + (u.done ? " done" : "") + (note ? " note" : "") + (fill ? " fill" : "")} style={note || cell ? undefined : boxStyle(b)}>
      {u.file.type.startsWith("video/")
        ? <video src={u.previewUrl} preload="metadata" muted onLoadedMetadata={(e) => setSize({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })} />
        : <>{fill && <img decoding="async" className="media-blur" src={u.previewUrl} alt="" />}<img decoding="async" src={u.previewUrl} alt="" onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} /></>}
      {!u.error && !u.done && <Ring u={u} />}
      {u.error && <span className="up-state">{t("upload.failed")}</span>}
    </div>
  );
}

function PendingUpload({ u, group }: { u: Upload; group?: Upload[] }) {
  const queued = !u.loaded && !u.error;
  const state = u.error ? t("upload.failed") : queued ? t("upload.queued") : `${formatSize(u.loaded)} / ${formatSize(u.total)}`;
  const voice = !!u.extra && isVoice(u.extra);
  const failed = (group ?? [u]).filter((x) => x.error);
  const capped = (group ?? [u]).find((x) => x.caption), room = capped && client.getRoom(u.roomId);
  return (
    <div className="row"><div className={"msg mine first last" + (failed.length ? " failed" : "")}><div className="msg-col">
      <div className={"bubble" + (u.previewUrl && !voice ? " media" : "")} dir="auto">
        {group ? (
          <div className={"album n" + Math.min(group.length, 5)}>
            {group.map((x, i) => <div key={x.id} className="album-cell" style={group.length > 4 ? { gridColumn: `span ${albumSpan(i, group.length)}` } : undefined}><UpBox u={x} cell /></div>)}
          </div>
        ) : voice ? (
          // looks like the voice note it becomes, the ring where play will be
          <AudioPlayer track={{ id: "upload:" + u.id, load: () => Promise.resolve(u.previewUrl!), duration: audioDuration(u.extra!),
            waveform: (u.extra!["org.matrix.msc1767.audio"] as { waveform?: number[] } | undefined)?.waveform }}
            lead={u.error ? <span className="file-icon"><Icon name="mic" /></span> : <Ring u={u} />} />
        ) : u.previewUrl ? (
          <UpBox u={u} />
        ) : (
          <div className="file-row">
            {u.error ? <span className="file-icon"><Icon name="file" /></span> : <Ring u={u} />}
            <span><b>{bdi(u.file.name)}</b><small dir="auto">{state}</small></span>
          </div>
        )}
        {capped && room && !voice && <Caption c={{ ...capped.extra, body: capped.caption }} room={room} onUser={() => {}} />}
      </div>
    </div>
    {failed.map((x) => (
      <div className="msg-actions" key={x.id}>
        <button title={t("msg.resend")} aria-label={t("msg.resend")} onClick={x.retry}><Icon name="send" size={17} /></button>
        <button title={t("common.delete")} aria-label={t("common.delete")} onClick={() => cancelUpload(x.id)}><Icon name="trash" size={17} /></button>
      </div>
    ))}
    </div></div>
  );
}
