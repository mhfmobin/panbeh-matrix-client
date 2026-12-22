// Read receipts the server hasn't confirmed, kept on the device per account and sent again until it does: one lost to a bad
// connection, or to the app closing first, left the chat unread here after a restart and on my other devices for good.
// Only SDK types here, so `node --test` can run it. Runs in Android's background page too.
import { ClientEvent, MAIN_ROOM_TIMELINE, Method, ReceiptType, SyncState, threadIdForReceipt, type MatrixClient, type MatrixEvent } from "matrix-js-sdk";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/** at: when it was read here. */
type Read = { roomId: string; threadId: string; id: string; at: number };

export const unsentKey = (userId: string) => `panbeh.unsentReads:${userId}`;
const load = (c: MatrixClient, store: Store): Record<string, Read> => { try { return JSON.parse(store.getItem(unsentKey(c.getUserId()!)) ?? "{}") ?? {}; } catch { return {}; } };
const save = (c: MatrixClient, store: Store, all: Record<string, Read>) => {
  const key = unsentKey(c.getUserId()!);
  try { if (Object.keys(all).length) store.setItem(key, JSON.stringify(all)); else store.removeItem(key); } catch { /* full or blocked: sent once, as before */ }
};
const slot = (roomId: string, threadId: string) => roomId + "|" + threadId;

/** Keeps "read up to id" until a flush or sendRead gets it to the server: the newest one per chat, and per thread. */
export function keepRead(c: MatrixClient, roomId: string, id: string, threadId = MAIN_ROOM_TIMELINE, store: Store = localStorage) {
  save(c, store, { ...load(c, store), [slot(roomId, threadId)]: { roomId, threadId, id, at: Date.now() } });
}
function forget(c: MatrixClient, store: Store, r: Pick<Read, "roomId" | "threadId" | "id">) {
  const all = load(c, store), k = slot(r.roomId, r.threadId);
  if (all[k]?.id !== r.id) return; // read further meanwhile
  delete all[k];
  save(c, store, all);
}

const sending = new Set<string>();
/** Sends one and forgets it once it's there, or refused for good (rate limits aside). */
async function send(c: MatrixClient, store: Store, r: Pick<Read, "roomId" | "threadId" | "id">, go: () => Promise<unknown>) {
  sending.add(r.id);
  try {
    await go();
    forget(c, store, r);
  } catch (e) {
    const { httpStatus: s = 0, errcode } = e as { httpStatus?: number; errcode?: string };
    // the server's own answer: a filter or a login page on the way says 403 too
    if (errcode?.startsWith("M_") && s >= 400 && s < 500 && s !== 401 && s !== 429) forget(c, store, r);
    throw e;
  } finally { sending.delete(r.id); }
}

/** A read receipt on ev, sent again later if it doesn't get through now (still rejects then). */
export function sendRead(c: MatrixClient, ev: MatrixEvent, store: Store = localStorage) {
  const r = { roomId: ev.getRoomId()!, threadId: threadIdForReceipt(ev), id: ev.getId()! };
  keepRead(c, r.roomId, r.id, r.threadId, store);
  return send(c, store, r, () => c.sendReadReceipt(ev));
}

/** Whether the server already has me as far as r, or further: from another device, or r got there though its answer didn't. */
function overtaken(c: MatrixClient, r: Read) {
  const me = c.getUserId()!, room = c.getRoom(r.roomId)!, thread = r.threadId === MAIN_ROOM_TIMELINE ? null : room.getThread(r.threadId);
  // an unthreaded one reads the whole chat, threads too
  if (r.threadId !== MAIN_ROOM_TIMELINE && (room.getLastUnthreadedReceiptFor(me)?.ts ?? 0) >= r.at) return true;
  const at = r.threadId === MAIN_ROOM_TIMELINE ? room : thread;
  return !!at && [ReceiptType.Read, ReceiptType.ReadPrivate].some((type) => {
    const had = at.getReadReceiptForUserId(me, true, type);
    // by place in the chat; by time when one of the two isn't loaded
    return !!had && (at.getUnfilteredTimelineSet().compareEventOrdering(had.eventId, r.id) ?? had.data.ts - r.at) >= 0;
  });
}

/** Sends what's kept. Only once caught up: the read points of my other devices must be in. */
export async function flushReads(c: MatrixClient, store: Store = localStorage) {
  let ok = true;
  for (const r of Object.values(load(c, store))) {
    if (sending.has(r.id)) continue;
    const room = c.getRoom(r.roomId);
    if (room?.getMyMembership() !== "join" || overtaken(c, r)) { forget(c, store, r); continue; }
    const ev = room.findEventById(r.id);
    await send(c, store, r, () => ev ? c.sendReadReceipt(ev)
      : c.http.authedRequest(Method.Post, `/rooms/${encodeURIComponent(r.roomId)}/receipt/${ReceiptType.Read}/${encodeURIComponent(r.id)}`, undefined, { thread_id: r.threadId })).catch(() => { ok = false; });
  }
  return ok;
}

/** After a failed try, the next waits this long, however often it syncs. */
const RETRY_MS = 10_000;
/** Before the client starts. */
export function startUnsentReads(c: MatrixClient) {
  let after = 0, busy = false;
  c.on(ClientEvent.Sync, async (state) => {
    if (state !== SyncState.Syncing || busy || Date.now() < after) return;
    busy = true;
    try { if (!await flushReads(c)) after = Date.now() + RETRY_MS; } finally { busy = false; }
  });
}
