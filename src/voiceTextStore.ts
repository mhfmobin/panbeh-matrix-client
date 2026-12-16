// Voice messages' text, kept on this device so it isn't worked out again and can be searched. Like the search index
// (searchIndex.ts) it keeps the words in plain form on the device, encrypted chats' too; it's never sent anywhere.
// Kept whether or not the search index is on; it goes on sign-out (matrix.ts) and when its message is deleted. When
// each word was said is kept with it, the same way (on this device only).
// Also here: which chats turn incoming voice messages into text by themselves (each device decides for itself).
import { MatrixEventEvent, RoomEvent, type MatrixEvent } from "matrix-js-sdk";
import { client } from "./matrix.ts";
import { autoVoiceTextIn, normalize } from "./logic.ts";
import type { TimedWord } from "./followAlong.ts";

/** text: what was said ("" when no speech was heard); lang: the language it was heard in; auto: worked out by itself,
 *  not on a tap. sender and root (a thread reply's thread) let search show and open it without the message loaded.
 *  words: when each word of the text is said, for following along as it plays (followAlong.ts); src: the audio they
 *  were heard in (its mxc), as an edit could change it. Texts saved before follow-along came have neither. */
export type VoiceText = { id: string; roomId: string; ts: number; sender: string; root?: string; text: string; lang: string | null; auto?: boolean;
  words?: TimedWord[]; src?: string };

export const voiceTextName = (userId: string) => `panbeh-voicetext:${userId}`;

let db: Promise<IDBDatabase> | null = null;
function open() {
  return db ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(voiceTextName(client.getSafeUserId()), 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore("texts", { keyPath: "id" });
      s.createIndex("room_ts", ["roomId", "ts"]);
      s.createIndex("ts", "ts");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { db = null; reject(r.error); };
  });
}
const req = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const store = async (mode: IDBTransactionMode = "readonly") => (await open()).transaction("texts", mode).objectStore("texts");

/** What's been looked up: a message's text, or null when it has none. */
const cache = new Map<string, VoiceText | null>();

/** The message's saved text, if it has one; what's already been read without asking the database again. */
export const cachedVoiceText = (id: string) => cache.get(id);

export async function loadVoiceText(id: string): Promise<VoiceText | null> {
  const c = cache.get(id);
  if (c !== undefined) return c;
  const v = await store().then((s) => req(s.get(id)) as Promise<VoiceText | undefined>).catch(() => undefined) ?? null;
  if (!cache.has(id)) cache.set(id, v); // a save while it was being read wins
  return cache.get(id)!;
}

export async function saveVoiceText(v: VoiceText) {
  cache.set(v.id, v);
  await store("readwrite").then((s) => req(s.put(v))).catch((e) => console.warn("voice text save failed", e));
}

export async function forgetVoiceText(id: string) {
  cache.set(id, null);
  await store("readwrite").then((s) => req(s.delete(id))).catch(() => {});
}

/** Saved texts containing `term`, newest first: in one room, or everywhere. */
export async function searchVoiceTexts(term: string, roomId?: string, limit = 200): Promise<VoiceText[]> {
  const t = normalize(term.trim());
  if (!t) return [];
  const s = await store();
  const cursor = roomId
    ? s.index("room_ts").openCursor(IDBKeyRange.bound([roomId, -Infinity], [roomId, Infinity]), "prev")
    : s.index("ts").openCursor(null, "prev");
  const out: VoiceText[] = [];
  await new Promise<void>((resolve, reject) => {
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c || out.length >= limit) return resolve();
      const v = c.value as VoiceText;
      if (v.text && normalize(v.text).includes(t)) { out.push(v); cache.set(v.id, v); }
      c.continue();
    };
  });
  return out;
}

/** A deleted voice message's text goes too. Returns an unsubscribe. */
export function startVoiceTextCleanup() {
  const gone = (ev: MatrixEvent) => {
    if (!ev.isRedaction()) return;
    const id = ev.getAssociatedId();
    if (id) void forgetVoiceText(id);
  };
  client.on(RoomEvent.Timeline, gone);
  client.on(MatrixEventEvent.Decrypted, gone);
  return () => { client.off(RoomEvent.Timeline, gone); client.off(MatrixEventEvent.Decrypted, gone); };
}

// ---------- voice messages into text by themselves ----------

/** Settings → Chats: every chat (unless a chat says otherwise). Settings writes the pref; read here directly. */
export const autoVoiceTextAll = () => { try { return JSON.parse(localStorage.getItem("panbeh.prefs") ?? "{}").voiceTextAuto === true; } catch { return false; } };

/** A chat's own choice, over Settings': always, never, or as Settings says. On this device only. */
export type RoomAuto = "default" | "on" | "off";
export const roomAutoKey = (userId: string) => `panbeh.voiceTextRooms:${userId}`;
const roomChoices = (): Record<string, "on" | "off"> => { try { return JSON.parse(localStorage.getItem(roomAutoKey(client.getSafeUserId())) ?? "{}"); } catch { return {}; } };
export const roomAuto = (roomId: string): RoomAuto => roomChoices()[roomId] ?? "default";
export function setRoomAuto(roomId: string, v: RoomAuto) {
  const m = roomChoices();
  if (v === "default") delete m[roomId]; else m[roomId] = v;
  try { localStorage.setItem(roomAutoKey(client.getSafeUserId()), JSON.stringify(m)); } catch { /* not remembered */ }
}
/** Whether the chat's incoming voice messages are turned into text by themselves. */
export const autoVoiceText = (roomId: string) => autoVoiceTextIn(roomAuto(roomId), autoVoiceTextAll());

/** Settings → Chats' choice changed, or a chat's: VoiceText.tsx looks again at what's on screen. */
const autoWatchers = new Set<() => void>();
export const watchAutoVoiceText = (f: () => void) => (autoWatchers.add(f), () => void autoWatchers.delete(f));
export const autoVoiceTextChanged = () => autoWatchers.forEach((f) => f());
