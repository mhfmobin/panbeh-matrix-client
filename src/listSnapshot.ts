// The chat list as it was last shown, kept on the device: the app draws it the moment it opens, while the client loads
// its cache (seconds on a phone), and the live list takes over once that's in. A chat whose newest message is still
// decrypting, or whose last real message isn't in the loaded events, keeps what it showed here.
// Previews are stored as plain text, as the search index stores messages (the user's choice, 2026-11-28).
import type { Folder, RoomInfo } from "./logic.ts";

export type SnapRow = RoomInfo & {
  name: string; avatar?: string; ts: number; invite: boolean; pinned: boolean; mention: boolean;
  /** The message the preview is of, its text as shown ("You: …" included), custom emoji in it, and sent/seen ticks. */
  lastId?: string; preview: string; emotes?: [string, string][]; ticks?: "sent" | "seen";
  /** The composer's unsent text, first line (drafts.ts keeps it in plain text too). */
  draft?: string;
};
export type Snapshot = { rows: SnapRow[]; folders: Folder[] };

const key = (userId: string) => `panbeh.listSnap:${userId}`;

let snap: { userId: string; s: Snapshot | null; byId: Map<string, SnapRow> } | undefined;
export function loadSnapshot(userId: string): Snapshot | null {
  if (snap?.userId !== userId) {
    let s: Snapshot | null = null;
    try { s = JSON.parse(localStorage.getItem(key(userId)) ?? "null"); } catch { /* blocked or corrupt: no snapshot */ }
    snap = { userId, s, byId: new Map(s?.rows.map((r) => [r.id, r])) };
  }
  return snap.s;
}
/** A chat's row as last saved. */
export const snapRow = (userId: string, roomId: string) => (loadSnapshot(userId), snap!.byId.get(roomId));

let timer = 0, pending: (() => void) | null = null;
/** Saved a moment after the list settles; on hide too, so a phone closed right after a change keeps it. */
export function saveSnapshot(userId: string, s: () => Snapshot) {
  clearTimeout(timer);
  pending = () => {
    pending = null;
    try { localStorage.setItem(key(userId), JSON.stringify(s())); } catch { /* full: keep the last one */ }
  };
  timer = window.setTimeout(pending, 1500);
}
addEventListener("pagehide", () => pending?.());
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") pending?.(); });

export function clearSnapshot(userId: string) {
  clearTimeout(timer);
  pending = null;
  if (snap?.userId === userId) snap = undefined;
  localStorage.removeItem(key(userId));
}
