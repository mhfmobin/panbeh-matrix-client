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
const store = (userId: string) => opened ??= open(userId).catch((e) => { opened = null; throw e; });

/** As the app starts. The newest first, a breath between them: the list is being drawn. */
export function loadChats(userId: string): Promise<void> {
  if (!keepChats()) return Promise.resolve();
  return loading ??= (async () => {
    const { db, key } = await store(userId);
    const all = (await req(db.transaction("chats").objectStore("chats").getAll()) as Sealed[]).sort((a, b) => b.savedAt - a.savedAt);
    for (const s of all) {
      if (chats.has(s.roomId)) continue;
      const rec = await unseal(key, userId, s);
      if (rec && !chats.has(s.roomId) && !gone.has(s.roomId)) chats.set(s.roomId, rec);
    }
  })().catch((e) => console.warn("saved chats not loaded", e));
}
const gone = new Set<string>(); // deleted while they were being read

export const savedChat = (roomId: string): ChatRecord | undefined => chats.get(roomId);
/** The same for one tapped while they're still being read. */
export async function savedChatSoon(userId: string, roomId: string): Promise<ChatRecord | undefined> {
  if (chats.has(roomId) || !keepChats()) return chats.get(roomId);
  try {
    const { db, key } = await store(userId), s = await req(db.transaction("chats").objectStore("chats").get(roomId)) as Sealed | undefined;
    const rec = s && await unseal(key, userId, s);
    if (rec && !gone.has(roomId)) chats.set(roomId, rec);
  } catch (e) { console.warn("saved chat not read", e); }
  return chats.get(roomId);
}
export const chatsLoaded = () => loading ?? Promise.resolve();

const text = (r: ChatRecord) => JSON.stringify({ ...r, savedAt: 0 });
/** memory: false in the headless page, which draws nothing. */
export async function putChat(userId: string, rec: ChatRecord, memory = true) {
  if (!keepChats()) return;
  const old = chats.get(rec.roomId);
  if (old && text(old) === text(rec)) return;
  gone.delete(rec.roomId);
  if (memory) chats.set(rec.roomId, rec);
  const { db, key } = await store(userId), s = await seal(key, userId, rec);
  if (memory && chats.get(rec.roomId) !== rec) return; // changed (a message deleted) while it was being sealed
  const t = db.transaction("chats", "readwrite");
  t.objectStore("chats").put(s);
  await done(t);
}
export async function dropChats(userId: string, ids: string[]) {
  ids.forEach((id) => { chats.delete(id); gone.add(id); });
  const t = (await store(userId)).db.transaction("chats", "readwrite");
  ids.forEach((id) => t.objectStore("chats").delete(id));
  await done(t);
}
/** A deleted message leaves its chat's record at once. */
export async function redactChat(userId: string, roomId: string, eventId: string) {
  const { db, key } = await store(userId);
  const s = chats.has(roomId) ? null : await req(db.transaction("chats").objectStore("chats").get(roomId)) as Sealed | undefined;
  const old = chats.get(roomId) ?? (s && await unseal(key, userId, s)), rec = old && redactIn(old, eventId);
  if (!rec) return;
  if (!rec.events.length) return dropChats(userId, [roomId]);
  await putChat(userId, rec, chats.has(roomId));
}
/** Records of chats no longer among the newest, left or blocked. */
export async function keepOnly(userId: string, keep: string[]) {
  const { db } = await store(userId), ids = await req(db.transaction("chats").objectStore("chats").getAllKeys()) as string[];
  const out = ids.filter((id) => !keep.slice(0, CHATS).includes(id));
  if (out.length) await dropChats(userId, out);
}

/** Every record and the key: sign-out, or the setting turned off. */
export async function dropChatCache(userId: string) {
  chats.clear();
  const was = opened;
  opened = null;
  loading = null;
  await was?.then((o) => { if (o.userId === userId) o.db.close(); }, () => {});
  indexedDB.deleteDatabase(chatCacheName(userId));
}
