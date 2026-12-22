// The messages already notified, kept across restarts (notify.ts). The SDK saves its place in the sync every 5 minutes at
// most, so a restart (Android's background page handing over to the app's) gets the messages since then as new again.
export const notifiedKey = (userId: string) => `panbeh.notified:${userId}`;
const KEEP = 500;

export function loadNotified(store: Pick<Storage, "getItem">, userId: string): Set<string> {
  try {
    const ids: unknown = JSON.parse(store.getItem(notifiedKey(userId)) ?? "[]");
    return new Set(Array.isArray(ids) ? ids : []);
  } catch { return new Set(); }
}

/** Adds ids to seen and keeps the newest of it. ponytail: two open tabs overwrite each other's; merge on write if that repeats alerts */
export function addNotified(store: Pick<Storage, "setItem">, userId: string, seen: Set<string>, ids: string[]) {
  ids.forEach((id) => seen.add(id));
  try { store.setItem(notifiedKey(userId), JSON.stringify([...seen].slice(-KEEP))); } catch { /* full or blocked: this page still knows */ }
}
