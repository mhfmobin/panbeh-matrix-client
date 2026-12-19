// The saved chats (chatCacheCore.ts) on the device: one sealed record each, and the key, wrapped, beside them. Read into
// memory as the app starts, so a tapped chat is drawn without waiting. Anything wrong with it and the chats open the way
// they did without it: it's a copy, and is made again.
import { CHATS, redactIn, seal, unseal, type ChatRecord, type Sealed } from "./chatCacheCore.ts";
import { makeKey, openKey, type KeyRow } from "./cacheKey.ts";

export const chatCacheName = (userId: string) => `panbeh-chats:${userId}`;
// Settings writes the pref; read here directly, as the search index does
export const keepChats = () => { try { return JSON.parse(localStorage.getItem("panbeh.prefs") ?? "{}").keepChats !== false; } catch { return true; } };

const req = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (t: IDBTransaction) => new Promise<void>((res, rej) => { t.oncomplete = () => res(); t.onerror = t.onabort = () => rej(t.error); });

type Open = { userId: string; db: IDBDatabase; key: CryptoKey };
let opened: Promise<Open> | null = null;
const chats = new Map<string, ChatRecord>();
let loading: Promise<void> | null = null;

async function open(userId: string): Promise<Open> {
  const r = indexedDB.open(chatCacheName(userId), 1);
  r.onupgradeneeded = () => { r.result.createObjectStore("chats", { keyPath: "roomId" }); r.result.createObjectStore("key", { keyPath: "id" }); };
  const db = await req(r);
  db.onversionchange = () => { db.close(); opened = null; }; // being deleted by the other page (a sign-out)
  const row = () => req(db.transaction("key").objectStore("key").get("key")) as Promise<KeyRow | undefined>;
  const had = await row();
  let key = had && await openKey(had);
  if (!key) {
    const made = await makeKey(), t = db.transaction(["chats", "key"], "readwrite");
    if (had) t.objectStore("chats").clear(); // nothing can read them any more
    if (had) t.objectStore("key").put(made.row);
    else t.objectStore("key").add(made.row).onerror = (e) => { e.preventDefault(); e.stopPropagation(); }; // the app's other page was first
    await done(t);
    key = had ? made.key : await openKey((await row())!);
    if (!key) throw new Error("no key for the saved chats");
  }
  return { userId, db, key };
}
let signedOut: string | null = null; // its chats are gone for good: what's still running mustn't start them over
const store = (userId: string) => userId === signedOut || !keepChats() ? Promise.reject(new Error("saved chats are off")) : opened ??= open(userId).catch((e) => { opened = null; throw e; });

/** As the app starts. The newest first, a breath between them: the list is being drawn. */
export function loadChats(userId: string): Promise<void> {
  if (!keepChats()) return Promise.resolve();
  return loading ??= (async () => {
    const { db, key } = await store(userId);
    const all = (await req(db.transaction("chats").objectStore("chats").getAll()) as Sealed[]).sort((a, b) => b.savedAt - a.savedAt);
    for (const s of all) {
      if (chats.has(s.roomId)) continue;
      const rec = await unseal(key, userId, s);
      if (rec && !chats.has(s.roomId) && !gone.has(s.roomId)) chats.set(s.roomId, scrub(rec));
    }
  })().catch((e) => console.warn("saved chats not loaded", e));
}
const gone = new Set<string>(); // deleted while they were being read
const deleted = new Map<string, Set<string>>(); // chat -> messages deleted since the start: a record made or read before that still has them
const scrub = (rec: ChatRecord) => [...deleted.get(rec.roomId) ?? []].reduce((r, id) => redactIn(r, id) ?? r, rec);
let chain: Promise<unknown> = Promise.resolve(); // one write at a time, in the order asked for
const inTurn = <T>(f: () => Promise<T>): Promise<T> => { const p = chain.then(f); chain = p.catch(() => {}); return p; };
const unwritten = new Set<string>(); // in memory, but the write failed

export const savedChat = (roomId: string): ChatRecord | undefined => chats.get(roomId);
/** The same for one tapped while they're still being read. */
export async function savedChatSoon(userId: string, roomId: string): Promise<ChatRecord | undefined> {
  if (chats.has(roomId) || !keepChats()) return chats.get(roomId);
  try {
    const { db, key } = await store(userId), s = await req(db.transaction("chats").objectStore("chats").get(roomId)) as Sealed | undefined;
    const rec = s && await unseal(key, userId, s);
    if (rec && !gone.has(roomId)) chats.set(roomId, scrub(rec));
  } catch (e) { console.warn("saved chat not read", e); }
  return chats.get(roomId);
}
export const chatsLoaded = () => loading ?? Promise.resolve();

const text = (r: ChatRecord) => JSON.stringify({ ...r, savedAt: 0 });
const write = async (userId: string, rec: ChatRecord) => {
  const { db, key } = await store(userId), s = await seal(key, userId, rec), t = db.transaction("chats", "readwrite");
  t.objectStore("chats").put(s);
  await done(t);
};
/** memory: false in the headless page, which draws nothing. */
export async function putChat(userId: string, made: ChatRecord, memory = true) {
  if (!keepChats()) return;
  const now = scrub(made), old = chats.get(now.roomId);
  if (old && text(old) === text(now) && !unwritten.has(now.roomId)) return;
  gone.delete(now.roomId);
  if (memory) chats.set(now.roomId, now);
  unwritten.add(now.roomId);
  await inTurn(async () => {
    if (gone.has(now.roomId) || (memory && chats.get(now.roomId) !== now)) return; // changed since, and written by that
    const rec = scrub(now);
    if (rec.events.length) await write(userId, rec);
    unwritten.delete(now.roomId);
  });
}
export function dropChats(userId: string, ids: string[]) {
  ids.forEach((id) => { chats.delete(id); gone.add(id); unwritten.delete(id); });
  return inTurn(async () => {
    const out = ids.filter((id) => gone.has(id)), t = (await store(userId)).db.transaction("chats", "readwrite"); // not one kept again meanwhile
    out.forEach((id) => t.objectStore("chats").delete(id));
    await done(t);
  });
}
/** A deleted message leaves its chat's record at once, loaded or not. */
export async function redactChat(userId: string, roomId: string, eventId: string) {
  deleted.set(roomId, (deleted.get(roomId) ?? new Set()).add(eventId));
  const held = chats.get(roomId);
  if (held) { const rec = redactIn(held, eventId); if (rec) chats.set(roomId, rec); }
  const empty = await inTurn(async () => {
    const { db, key } = await store(userId), s = await req(db.transaction("chats").objectStore("chats").get(roomId)) as Sealed | undefined;
    const old = s && await unseal(key, userId, s), rec = old && redactIn(old, eventId);
    if (!rec) return false;
    if (rec.events.length) await write(userId, scrub(rec));
    return !rec.events.length;
  });
  if (empty) await dropChats(userId, [roomId]);
}
/** Records of chats no longer among the newest, left or blocked. */
export async function keepOnly(userId: string, keep: string[]) {
  const { db } = await store(userId), ids = await req(db.transaction("chats").objectStore("chats").getAllKeys()) as string[];
  const out = ids.filter((id) => !keep.slice(0, CHATS).includes(id));
  if (out.length) await dropChats(userId, out);
}

/** Every record and the key: the setting turned off, or (forGood) signing out. */
export async function dropChatCache(userId: string, forGood = false) {
  if (forGood) signedOut = userId;
  chats.clear();
  const was = opened;
  opened = null;
  loading = null;
  await was?.then((o) => { if (o.userId === userId) o.db.close(); }, () => {});
  indexedDB.deleteDatabase(chatCacheName(userId));
}
