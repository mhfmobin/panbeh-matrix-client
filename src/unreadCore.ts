// An encrypted chat's unread count, put right from what's loaded (chats.ts startUnreadRecount). Only SDK types here, so
// `node --test` can run it against real SDK rooms (sdk.test.ts).
//
// In an encrypted chat the server can't read the messages, so the SDK counts unread itself: one for each message from
// someone else it decrypts after the read point it knows at that moment. At start that's the saved sync's, which misses a
// receipt sent just before the app closed or one from another device, so messages already read are counted. When the newer
// receipt comes, the SDK recounts only mentions ("the total will come from the server"), but it ignores the server's total in
// encrypted chats unless that's zero: the chat list kept the read messages counted until the whole chat was read.
import { NotificationCountType, ReceiptType, type MatrixEvent, type Room } from "matrix-js-sdk";

/** The push rules' verdict on an event (the SDK's IActionsObject, which it doesn't export). */
export type Actions = { notify?: boolean; tweaks?: { highlight?: unknown } };
import { unreadSince } from "./logic.ts";

/** The chat's own unread count (its threads' aside) from what's loaded: messages that count after my read point (my receipt,
 *  or a message of mine). null: the read point isn't in the live timeline, so it can't be counted from here. */
export function loadedUnread(room: Room, me: string, counts: (e: MatrixEvent) => boolean): number | null {
  const at = room.getEventReadUpTo(me);
  return unreadSince(room.getLiveTimeline().getEvents(), (e) => e.getId() === at || e.getSender() === me, (e) => !e.status && counts(e), false);
}

/** A receipt event that moves one of my read points. */
export const isMyReceipt = (ev: MatrixEvent, me: string) =>
  Object.values(ev.getContent() ?? {}).some((r) => [ReceiptType.Read, ReceiptType.ReadPrivate].some((t) => (r as Record<string, Record<string, unknown> | undefined> | undefined)?.[t]?.[me]));

/** An encrypted chat's counts (total and mentions) brought down to what's left after my read point, counted from what's loaded.
 *  Never up: a count from the loaded messages can miss ones the SDK knows of. actions: the push rules' verdict on an event. */
export function recountUnread(room: Room, me: string, actions: (e: MatrixEvent) => Actions | null | undefined) {
  if (!room.hasEncryptionStateEvent()) return; // the server's count stands there, and is right
  const by = { [NotificationCountType.Total]: (e: MatrixEvent) => !!actions(e)?.notify, [NotificationCountType.Highlight]: (e: MatrixEvent) => !!actions(e)?.tweaks?.highlight };
  for (const type of [NotificationCountType.Total, NotificationCountType.Highlight]) {
    const now = room.getRoomUnreadNotificationCount(type);
    if (!now) continue;
    const left = loadedUnread(room, me, (e) => e.getSender() !== me && by[type](e));
    if (left !== null && left < now) room.setUnreadNotificationCount(type, left);
  }
}
