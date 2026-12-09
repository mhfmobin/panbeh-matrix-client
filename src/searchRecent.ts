import { client } from "./matrix.ts";
import { pushRecent, topByCount } from "./logic.ts";

// Per user and device only: what search shows before typing.
const RECENT = () => `panbeh.recentChats:${client.getUserId()}`;
const OPENS = () => `panbeh.openCounts:${client.getUserId()}`;
const read = <T,>(key: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(key) ?? "") ?? fallback; } catch { return fallback; } };

/** Room ids opened from search, newest first. */
export const recentChats = (): string[] => read<string[]>(RECENT(), []);
export const addRecent = (roomId: string) => localStorage.setItem(RECENT(), JSON.stringify(pushRecent(recentChats(), roomId, 20)));
export const clearRecent = () => localStorage.removeItem(RECENT());
/** +1 on every chat open. */
export function bumpOpen(roomId: string) {
  const c = read<Record<string, number>>(OPENS(), {});
  c[roomId] = (c[roomId] ?? 0) + 1;
  localStorage.setItem(OPENS(), JSON.stringify(c));
}
export const frequentChats = (): string[] => topByCount(read<Record<string, number>>(OPENS(), {}), 8);
