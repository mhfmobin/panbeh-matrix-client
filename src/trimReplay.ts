// SPIKE: the SDK replays the whole saved sync on every start: up to 50 events per chat, all decrypted again, before
// any chat is ready. Here each chat keeps only what the start needs: its last few messages and everything after the
// read point (the SDK counts unread itself in encrypted chats). The rest stays in memory and answers the chat's
// first page back (a "pbcache." token, as historyCache's), then hands over to the server's own token.
type Ev = { event_id?: string; type?: string; state_key?: string; content?: Record<string, unknown> };
type Timeline = { events?: Ev[]; prev_batch?: string | null; limited?: boolean };
type JoinedRoom = { timeline?: Timeline; state?: { events?: Ev[] }; ephemeral?: { events?: Ev[] } };

export const TRIM_PREFIX = "pbcache.";
const MSG = new Set(["m.room.message", "m.room.encrypted", "m.sticker", "m.poll.start", "org.matrix.msc3381.poll.start", "m.call.invite"]);
const relOf = (e: Ev) => (e.content?.["m.relates_to"] as { rel_type?: string; event_id?: string } | undefined);
// what a chat shows as a message (and as the list's preview): not a reaction, an edit or a thread reply. An encrypted
// one may turn out to be call signalling: then the list keeps its saved preview until the real one is found
const isMsg = (e: Ev) => !e.state_key && MSG.has(e.type ?? "") && !["m.annotation", "m.replace", "m.thread", "m.reference"].includes(relOf(e)?.rel_type ?? "");

/** The events my main-timeline read receipt is on (a thread's own receipt says nothing about the chat's read point). */
function readAt(room: JoinedRoom, userId: string): Set<string> {
  const at = new Set<string>();
  for (const e of room.ephemeral?.events ?? []) {
    if (e.type !== "m.receipt") continue;
    for (const [id, kinds] of Object.entries(e.content ?? {})) {
      for (const k of ["m.read", "m.read.private"]) {
        const r = (kinds as Record<string, Record<string, { thread_id?: string }>>)[k]?.[userId];
        if (r && (!r.thread_id || r.thread_id === "main")) at.add(id);
      }
    }
  }
  return at;
}

export type Dropped = { events: Ev[]; prev: string | null | undefined };

/** Trims one chat in place; the dropped events (oldest first), or null if it kept everything. */
export function trimRoom(room: JoinedRoom, userId: string, keepMsgs = 3): Dropped | null {
  const tl = room.timeline, evs = tl?.events;
  if (!tl || !evs?.length) return null;
  // the read point: everything after it stays. Not in these events: all of them may be unread, keep them
  const read = readAt(room, userId);
  let iRead = -1;
  for (let i = evs.length - 1; i >= 0; i--) if (read.has(evs[i].event_id!)) { iRead = i; break; }
  if (iRead < 0) return null;
  // the read event itself stays: the chat finds its read point (and the unread line) among its own events
  let cut = iRead, n = 0;
  for (let i = evs.length - 1; i >= 0 && n < keepMsgs; i--) if (isMsg(evs[i])) { n++; cut = Math.min(cut, i); }
  if (!n || cut <= 0) return null; // no message among them: the list would fetch one at start, keep all
  // reactions, edits, thread replies and deletions stay where they are, in order, even for a dropped message: moved
  // into its pages they came back out of order (and the history cache kept them so). The SDK looks their targets up,
  // all at once from the device (askTargets, historyCache)
  const dropped = evs.slice(0, cut), kept = evs.slice(cut);
  if (!kept.length) return null;
  // saved events are as they arrived: a deletion that came later was applied live, which a page back doesn't do
  const byId = new Map(dropped.map((e) => [e.event_id, e]));
  for (const r of evs) {
    if (r.type !== "m.room.redaction") continue;
    const target = byId.get(((r.content?.redacts as string | undefined) ?? (r as { redacts?: string }).redacts)!);
    if (target && !target.state_key) { target.content = {}; (target as { unsigned?: object }).unsigned = { ...(target as { unsigned?: object }).unsigned, redacted_because: r }; }
  }
  // the saved state is the state at the timeline's start: the dropped state events move into it
  const state = new Map<string, Ev>();
  for (const e of [...(room.state?.events ?? []), ...dropped]) if (e.state_key !== undefined) state.set(e.type + "\0" + e.state_key, e);
  room.state = { events: [...state.values()] };
  const prev = tl.prev_batch;
  room.timeline = { events: kept, prev_batch: TRIM_PREFIX + kept[0].event_id, limited: true };
  return { events: dropped, prev };
}

const trimmed = new Map<string, Dropped>();
const firstKept = new Map<string, string>();

/** Trims every joined chat of a saved sync; counts for the measurement. */
export function trimSaved(rooms: { join?: Record<string, JoinedRoom> }, userId: string, keepMsgs = 3) {
  let before = 0, after = 0;
  for (const [id, room] of Object.entries(rooms.join ?? {})) {
    before += room.timeline?.events?.length ?? 0;
    const d = trimRoom(room, userId, keepMsgs);
    after += room.timeline?.events?.length ?? 0;
    if (d) { trimmed.set(id, d); firstKept.set(id, room.timeline!.events![0].event_id!); }
  }
  return { before, after, rooms: trimmed.size };
}

/** Where a back token points in a chat's trimmed events: how many are still older than it; 0 if it isn't ours. */
export function trimmedLeft(roomId: string, token: string | null) {
  const d = trimmed.get(roomId);
  if (!d || !token?.startsWith(TRIM_PREFIX)) return 0;
  const at = token.slice(TRIM_PREFIX.length);
  return at === firstKept.get(roomId) ? d.events.length : Math.max(d.events.findIndex((e) => e.event_id === at), 0);
}

/** A chat's first pages back, from what was trimmed; null: not ours. */
export function trimmedPage(url: string): Response | null {
  const u = new URL(url), m = u.pathname.match(/\/rooms\/([^/]+)\/messages$/), from = u.searchParams.get("from");
  if (!m || !from?.startsWith(TRIM_PREFIX) || u.searchParams.get("dir") !== "b") return null;
  const roomId = decodeURIComponent(m[1]), d = trimmed.get(roomId), at = from.slice(TRIM_PREFIX.length);
  if (!d) return null;
  const idx = at === firstKept.get(roomId) ? d.events.length : d.events.findIndex((e) => e.event_id === at);
  if (idx < 0) return null;
  const n = Number(u.searchParams.get("limit") ?? 30), start = Math.max(0, idx - n);
  const chunk = d.events.slice(start, idx).reverse();
  const end = start > 0 ? TRIM_PREFIX + d.events[start].event_id : d.prev ?? undefined;
  return new Response(JSON.stringify({ chunk, start: from, ...(end && { end }) }), { headers: { "Content-Type": "application/json" } });
}
