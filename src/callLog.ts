// The calls page's list, kept on the device. The page used to read the calls out of what each chat had loaded, and a start
// now loads only each chat's last message (trimReplay.ts), so most calls weren't there. Here every call is written down
// as it's seen: rung live, synced in the background, scrolled back to, or found once in the history already on the device
// (historyCache.ts). One record per call (its first invite, or its ring), updated as its answer and hang-up show up; a
// deletion removes it. Per account, gone at sign-out. Calls older than anything this device has loaded aren't known.
import { MatrixEvent, MatrixEventEvent, RoomEvent, type IEvent, type Room } from "matrix-js-sdk";
import { getCallNotificationExpiry, type IRTCNotificationContent } from "matrix-js-sdk/lib/matrixrtc/index.js";
import { useSyncExternalStore } from "react";
import { client } from "./matrix.ts";
import { keptEvents } from "./historyCache.ts";
import { callRecords, isCallSignal, mergeCall, type CallEv, type CallRecord } from "./logic.ts";

export const callsName = (userId: string) => `panbeh-calls:${userId}`;
const seededKey = (userId: string) => `panbeh.callsSeeded:${userId}`;
const SEED_VERSION = "1"; // bump to fill again from the device's history

let db: Promise<IDBDatabase> | null = null;
function open() {
  return db ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(callsName(client.getSafeUserId()), 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("calls", { keyPath: "key" }); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { db = null; reject(r.error); };
  });
}
const done = (t: IDBTransaction) => new Promise<void>((res, rej) => { t.oncomplete = () => res(); t.onerror = t.onabort = () => rej(t.error); });

// ---------- what the page reads ----------

let calls: CallRecord[] = [];
let loaded = false;
const subs = new Set<() => void>();
const changed = () => subs.forEach((f) => f());
const snapshot = () => (loaded ? calls : null);

/** Reads the log again (the background service may have added to it). */
export async function refreshCalls() {
  const t = (await open()).transaction("calls");
  const all = await new Promise<CallRecord[]>((res, rej) => { const r = t.objectStore("calls").getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  calls = all.sort((a, b) => b.ts - a.ts);
  loaded = true;
  changed();
}

/** Every call known, newest first; null until the log has been read once. */
export function useCallLog(): CallRecord[] | null {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, snapshot);
}

// ---------- writing ----------

const puts = new Map<string, CallRecord>(), dels = new Set<string>(); // dels: start event ids
let timer = 0;
let chain: Promise<unknown> = Promise.resolve();

function schedule() {
  if (timer) return;
  timer = window.setTimeout(() => { timer = 0; chain = chain.then(flush).catch((e) => console.warn("call log write failed", e)); }, 300);
}

/** Merged with what's kept inside one transaction: the background service writes here too. */
async function flush() {
  if (!puts.size && !dels.size) return;
  const p = [...puts.values()], d = new Set(dels);
  puts.clear(); dels.clear();
  const t = (await open()).transaction("calls", "readwrite"), s = t.objectStore("calls");
  let any = false;
  for (const next of p) {
    s.get(next.key).onsuccess = (e) => {
      const old = (e.target as IDBRequest<CallRecord | undefined>).result, merged = mergeCall(old, next);
      if (JSON.stringify(merged) !== JSON.stringify(old)) { s.put(merged); any = true; }
    };
  }
  if (d.size) {
    s.openCursor().onsuccess = (e) => {
      const c = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (!c) return;
      if (d.has((c.value as CallRecord).id)) { c.delete(); any = true; }
      c.continue();
    };
  }
  await done(t);
  if (any && (loaded || subs.size)) await refreshCalls();
}

const ringUntil = (ev: CallEv) => getCallNotificationExpiry(ev.content as IRTCNotificationContent, ev.ts);
const asCallEv = (e: MatrixEvent): CallEv => ({ id: e.getId(), type: e.getType(), sender: e.getSender()!, ts: e.getTs(), content: e.getContent() });

/** One stretch of a chat's history, oldest first: its calls into the log, its deleted calls out of it. */
function note(roomId: string, evs: MatrixEvent[]) {
  const signals: CallEv[] = [];
  for (const e of evs) {
    if (!isCallSignal(e.getType())) continue;
    if (e.isRedacted()) { if (e.getId()) dels.add(e.getId()!); continue; }
    signals.push(asCallEv(e));
  }
  for (const r of callRecords(roomId, signals, client.getSafeUserId(), ringUntil)) puts.set(r.key, mergeCall(puts.get(r.key), r));
  if (signals.length || dels.size) schedule();
}

/** A chat's calls as loaded now, each of its timelines on its own (a jump into the past is a stretch of its own). */
function noteRoom(room: Room) {
  for (const tl of room.getUnfilteredTimelineSet().getTimelines()) note(room.roomId, tl.getEvents());
}

const dueRooms = new Map<string, Room>();
let roomTimer = 0;
/** Batched: paging back brings a whole page of events, one Timeline event each. */
function look(room: Room | undefined | null) {
  if (!room) return;
  dueRooms.set(room.roomId, room);
  if (roomTimer) return;
  roomTimer = window.setTimeout(() => { roomTimer = 0; const list = [...dueRooms.values()]; dueRooms.clear(); list.forEach(noteRoom); }, 200);
}

// ---------- the first fill, from the history already on the device ----------

async function seed(stopped: () => boolean) {
  const userId = client.getSafeUserId();
  if (localStorage.getItem(seededKey(userId)) === SEED_VERSION) return;
  let run = "", roomId = "", stretch: MatrixEvent[] = [];
  const end = () => { if (stretch.length) note(roomId, stretch); stretch = []; };
  for await (const page of keptEvents(200)) {
    for (const row of page) {
      if (row.run !== run) { end(); run = row.run; roomId = row.roomId; }
      if (!row.raw.event_id || row.raw.type !== "m.room.encrypted" && !isCallSignal(row.raw.type ?? "")) continue; // a plain message: nothing to decrypt or keep
      const ev = new MatrixEvent(row.raw as IEvent); // not mapped: decrypting it here feeds nothing else (the search index)
      if (ev.isEncrypted()) await client.decryptEventIfNeeded(ev).catch(() => {});
      if (isCallSignal(ev.getType())) stretch.push(ev);
    }
    // a breath between pages; nothing while the app is in the background
    await new Promise((r) => setTimeout(r, 50));
    while (document.hidden && !stopped()) await new Promise((r) => setTimeout(r, 2000));
    if (stopped()) return;
  }
  end();
  localStorage.setItem(seededKey(userId), SEED_VERSION);
}

// ---------- listening ----------

/** From the start (the background service too, which doesn't keep history: no fill there). Returns a stop. */
export function startCallLog({ fill = true } = {}) {
  let stopped = false;
  const onTimeline = (ev: MatrixEvent, room: Room | undefined) => {
    if (ev.isRedaction()) { const id = ev.getAssociatedId(); if (id) { dels.add(id); schedule(); } return; }
    if (isCallSignal(ev.getType())) look(room);
  };
  const onDecrypted = (ev: MatrixEvent) => { if (isCallSignal(ev.getType())) look(client.getRoom(ev.getRoomId())); };
  client.on(RoomEvent.Timeline, onTimeline);
  client.on(MatrixEventEvent.Decrypted, onDecrypted);
  void refreshCalls().catch(() => {});
  // what's already loaded (and decrypted: that won't fire again), then the device's history, once
  const first = window.setTimeout(() => {
    client.getRooms().forEach(noteRoom);
    if (fill) void seed(() => stopped).catch((e) => console.warn("call log fill failed", e));
  }, 3000);
  return () => {
    stopped = true;
    clearTimeout(first);
    client.off(RoomEvent.Timeline, onTimeline);
    client.off(MatrixEventEvent.Decrypted, onDecrypted);
  };
}

/** Signing out: the log goes with the account. */
export function forgetCalls(userId: string) {
  localStorage.removeItem(seededKey(userId));
  indexedDB.deleteDatabase(callsName(userId));
}
