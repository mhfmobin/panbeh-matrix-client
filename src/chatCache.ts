// What recent chats open on, kept so a tapped chat is drawn filled before the live one is loaded (ui/Saved.tsx).
import { client } from "./matrix.ts";
import type { ChatRecord } from "./chatCacheCore.ts";
import { OPENS_FULL, openingRecord, openingWork } from "./ui/Timeline.tsx";

const chats = new Map<string, ChatRecord>();
export const savedChat = (roomId: string): ChatRecord | undefined => chats.get(roomId);

// TEMP until the encrypted store (plan, task 4)
const TMP = "panbeh.tmpChats";
try { for (const r of JSON.parse(localStorage.getItem(TMP) ?? "[]") as ChatRecord[]) chats.set(r.roomId, r); } catch { /* none */ }
export function noteChat(roomId: string) {
  const room = client.getRoom(roomId), rec = room && openingRecord(room);
  if (rec) chats.set(roomId, rec);
}
(window as unknown as { __saveChats: () => Promise<number> }).__saveChats = async () => {
  for (const r of client.getVisibleRooms().sort((a, b) => b.getLastActiveTimestamp() - a.getLastActiveTimestamp()).slice(0, 12)) if (r.getMyMembership() === "join" && !r.isSpaceRoom()) { for (let i = 0, w; i < 3 && (w = openingWork(r, OPENS_FULL)); i++) await w().catch(() => {}); noteChat(r.roomId); }
  localStorage.setItem(TMP, JSON.stringify([...chats.values()]));
  return chats.size;
};
