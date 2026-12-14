// A chat slides in with what's already loaded, and start-up keeps only its last message (trimReplay.ts): tapped, it
// arrived near empty and filled later. So while nothing is going on, the chats most likely to be tapped get what they'll
// open on loaded ahead. A few of them only, whatever is scrolled to: preparing the rows on screen made every scroll and
// folder swipe stutter. Memory only: nothing decrypted is written to the device.
import { ClientEvent, type EventTimeline, type Room } from "matrix-js-sdk";
import { client } from "./matrix.ts";
import { ARCHIVED, PINNED } from "./chats.ts";
import { sliding } from "./motion.ts";
import { openingWork } from "./ui/Timeline.tsx";

const RECENT = 8; // these whatever their state: the top of the list
const UNREAD_WITHIN = 20; // further down, to here, only the unread ones (the slowest to open)
const FULL = 12; // messages: a phone's screenful; the chat pages the rest in as it always did
const QUIET = 1500; // ms without a touch, scroll or key before loading

export function startWarm() {
  let last = performance.now(), dead = false, timer = 0;
  const pages = new WeakMap<EventTimeline, number>(); // a cap, for chats a page brings no messages to (call signalling)
  const touched = () => { last = performance.now(); };
  const INPUT = ["pointerdown", "pointerup", "touchmove", "touchend", "scroll", "wheel", "keydown"];
  INPUT.forEach((e) => addEventListener(e, touched, { capture: true, passive: true }));

  // nothing left to prepare: new candidates only come with a sync
  let stale = true;
  const synced = () => { stale = true; };
  client.on(ClientEvent.Sync, synced);
  const pinned = (r: Room) => Number(PINNED in r.tags);
  /** The first of those chats that would open short, if any. */
  const next = (): [EventTimeline, () => Promise<unknown>] | undefined => {
    const rooms = client.getVisibleRooms().filter((r) => r.getMyMembership() === "join" && !r.isSpaceRoom()
      && !(ARCHIVED in r.tags && !r.getUnreadNotificationCount())) // as the main list shows them
      .sort((a, b) => pinned(b) - pinned(a) || b.getLastActiveTimestamp() - a.getLastActiveTimestamp());
    for (const [i, room] of rooms.slice(0, UNREAD_WITHIN).entries()) {
      if (i >= RECENT && !room.getUnreadNotificationCount()) continue;
      const tl = room.getLiveTimeline();
      if ((pages.get(tl) ?? 0) >= 3) continue;
      const work = openingWork(room, FULL);
      if (work) return [tl, work];
    }
  };

  const tick = async () => {
    const busy = document.hidden || performance.now() - last < QUIET || sliding().length > 0
      || (location.hash.length > 1 && matchMedia("(max-width: 700px)").matches); // a phone in a chat: the list isn't seen
    const due = busy || !stale ? undefined : next();
    if (!busy && !due) stale = false;
    if (due) {
      pages.set(due[0], (pages.get(due[0]) ?? 0) + 1);
      await due[1]().catch(() => {});
    }
    if (!dead) timer = window.setTimeout(tick, due ? 200 : 500); // one chat at a time, a breath between them
  };
  timer = window.setTimeout(tick, QUIET);

  return () => {
    dead = true;
    clearTimeout(timer);
    client.off(ClientEvent.Sync, synced);
    INPUT.forEach((e) => removeEventListener(e, touched, { capture: true }));
  };
}
