// The saved chats' pure parts (chatCache.ts keeps them): which messages of a chat to keep so it opens filled, and
// taking a deleted message out of them.
import type { IEvent } from "matrix-js-sdk";

export const KEEP = 30; // messages: a phone's screenful and some to scroll
export const CHATS = 50;
const ABOVE_SPOT = 10, ABOVE_READ = 5;

/** The topmost message on screen and how far into it (px); null: at the bottom. */
export type SavedPos = { id: string; off: number } | null;
/** A thread's row under its root. faces: ids of events by the recent repliers, in refs. */
export type SavedThread = { replies: number; faces: string[]; last: number; unread: number; mine: boolean };
/** What a chat opens on, readable. events: the stretch, oldest first, then the edits and reactions on it. refs: events
 *  shown only inside others (quotes, thread faces). receipts and readMarker sit on events of the stretch. */
export type ChatRecord = {
  v: 1; roomId: string; savedAt: number; joined: number;
  events: IEvent[]; refs: IEvent[]; state: IEvent[]; receipts: IEvent[]; readMarker: string | null;
  pos: SavedPos; atEnd: boolean; threads: Record<string, SavedThread>;
  failed?: Record<string, string>; // messages that couldn't be decrypted, and why: drawn as such, nothing of them kept
  shields: Record<string, number | null>; // messages with a red shield (Message.tsx), and the SDK's reason
};

/** The part of a chat to keep, [from, to): around the saved spot, else from the unread line, else the newest. `keep` of them
 *  from there on, so that even one-line messages reach the screen's end. */
export function pickStretch(evs: { id: string; shown: boolean }[], at: { spot?: string; read?: string; unread: boolean }, keep = KEEP): [number, number] {
  const shown = evs.flatMap((e, i) => (e.shown ? [i] : []));
  if (!shown.length) return [0, 0];
  const last = Math.max(0, shown.length - keep);
  /** Where to start so that `id` has `above` messages over it; never so late that fewer than `keep` are left. */
  const over = (id: string | undefined, above: number) => {
    const i = id ? evs.findIndex((e) => e.id === id) : -1;
    if (i < 0) return -1;
    return Math.min(last, Math.max(0, shown.findLastIndex((x) => x <= i) - above));
  };
  let a = over(at.spot, ABOVE_SPOT), above = ABOVE_SPOT;
  if (a < 0 && at.unread) { a = over(at.read, ABOVE_READ); above = ABOVE_READ; }
  if (a < 0) { a = last; above = 0; }
  const b = a + above + keep;
  return [a === 0 ? 0 : shown[a], b >= shown.length ? evs.length : shown[b]];
}

const targetOf = (e: IEvent) => (e.content?.["m.relates_to"] as { event_id?: string } | undefined)?.event_id;

/** The record without a deleted event, its edits and its reactions; null if it holds nothing of it. */
export function redactIn(rec: ChatRecord, id: string): ChatRecord | null {
  const keep = (e: IEvent) => e.event_id !== id && !(["m.replace", "m.annotation"].includes((e.content?.["m.relates_to"] as { rel_type?: string })?.rel_type ?? "") && targetOf(e) === id);
  const events = rec.events.filter(keep), refs = rec.refs.filter(keep);
  if (events.length === rec.events.length && refs.length === rec.refs.length) return null;
  const { [id]: _gone, ...threads } = rec.threads;
  return { ...rec, events, refs, threads, pos: rec.pos?.id === id ? null : rec.pos };
}

/** A record as it's kept on the device. Which chat and how recent are readable; everything in it isn't. */
export type Sealed = { roomId: string; savedAt: number; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
const bytes = (s: string) => new TextEncoder().encode(s);
const owner = (userId: string, roomId: string) => bytes(JSON.stringify([userId, roomId])); // a record only opens as its own chat's

export async function seal(key: CryptoKey, userId: string, rec: ChatRecord): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: owner(userId, rec.roomId) }, key, bytes(JSON.stringify(rec)));
  return { roomId: rec.roomId, savedAt: rec.savedAt, iv, data };
}
/** null: not ours, changed, or from another version. */
export async function unseal(key: CryptoKey, userId: string, s: Sealed): Promise<ChatRecord | null> {
  try {
    const rec = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: s.iv, additionalData: owner(userId, s.roomId) }, key, s.data)));
    return rec.v === 1 && rec.roomId === s.roomId ? rec : null;
  } catch { return null; }
}

/** The chats worth keeping a record of, newest first. ok: joined, not a space, and not a DM with someone blocked. */
export const toKeep = (rooms: { id: string; ts: number; ok: boolean }[], max = CHATS) =>
  rooms.filter((r) => r.ok).sort((a, b) => b.ts - a.ts).slice(0, max).map((r) => r.id);
