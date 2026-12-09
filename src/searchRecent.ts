import { client } from "./matrix.ts";
import { pushRecent, topByCount } from "./logic.ts";

// Per user and device only: what search shows before typing.
const RECENT = () => `panbeh.recentChats:${client.getUserId()}`;
const OPENS = () => `panbeh.openCounts:${client.getUserId()}`;
const load = (key: string): unknown => { try { return JSON.parse(localStorage.getItem(key) ?? ""); } catch { return null; } };
const save = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* quota or private mode: this is only a convenience */ } };
const strings = (key: string) => { const v = load(key); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; };
const counts = (key: string) => {
  const v = load(key), out: Record<string, number> = {};
  if (v && typeof v === "object" && !Array.isArray(v)) for (const [k, n] of Object.entries(v)) if (typeof n === "number" && Number.isFinite(n)) out[k] = n;
  return out;
};

/** Room ids opened from search, newest first. */
export const recentChats = (): string[] => strings(RECENT());
export const addRecent = (roomId: string) => save(RECENT(), pushRecent(recentChats(), roomId, 20));
export const clearRecent = () => { try { localStorage.removeItem(RECENT()); } catch { /* ignore */ } };
/** +1 on every chat open. */
export function bumpOpen(roomId: string) {
  const c = counts(OPENS());
  c[roomId] = (c[roomId] ?? 0) + 1;
  save(OPENS(), c);
}
export const frequentChats = (): string[] => topByCount(counts(OPENS()), 8);
