// A chat slides in with what's already loaded, and start-up keeps only its last message (trimReplay.ts): tapped, it
// arrived near empty and filled later. So while nothing is going on, the chats on screen in the list get their last
// screenful loaded ahead of the tap. The top of each list only: done once, it's done, where preparing whatever was
// scrolled to made the scrolling stutter. Memory only: nothing decrypted is written to the device.
import type { EventTimeline } from "matrix-js-sdk";
import { client } from "./matrix.ts";
import { sliding } from "./motion.ts";
import { openingWork } from "./ui/Timeline.tsx";

const FULL = 12; // messages: a phone's screenful. Fewer to decrypt ahead; the chat pages the rest in as it always did
const QUIET = 1500; // ms without a touch, scroll or key before loading

export function startWarm() {
  let last = performance.now(), dead = false, timer = 0;
  const pages = new WeakMap<EventTimeline, number>(); // a cap, for chats a page brings no messages to (call signalling)
  const touched = () => { last = performance.now(); };
  const INPUT = ["pointerdown", "pointerup", "touchmove", "touchend", "scroll", "wheel", "keydown"];
  INPUT.forEach((e) => addEventListener(e, touched, { capture: true, passive: true }));

  /** The first few chats on screen that would open short. */
  const next = () => {
    const short: [EventTimeline, () => Promise<unknown>][] = [];
    for (const el of document.querySelectorAll<HTMLElement>(".sidebar .room-item[data-room]")) {
      const b = el.getBoundingClientRect();
      if (b.bottom < 0 || b.top > innerHeight || b.right <= 0 || b.left >= innerWidth) continue; // off screen, other folders included
      if ((el.closest(".room-list")?.scrollTop ?? 0) > 100) continue; // scrolled down: not the top any more
      const room = client.getRoom(el.dataset.room!);
      if (room?.getMyMembership() !== "join") continue;
      const tl = room.getLiveTimeline();
      if ((pages.get(tl) ?? 0) >= 3) continue;
      const work = openingWork(room, FULL);
      // a few at once: most of the time goes waiting on the server
      if (work && short.push([tl, work]) === 2) break;
    }
    return short;
  };

  const tick = async () => {
    const busy = document.hidden || performance.now() - last < QUIET || sliding().length > 0
      || (location.hash.length > 1 && matchMedia("(max-width: 700px)").matches); // a phone in a chat: the list isn't seen
    const due = busy ? [] : next();
    await Promise.all(due.map(async ([tl, work]) => {
      pages.set(tl, (pages.get(tl) ?? 0) + 1);
      await work().catch(() => {});
    }));
    if (!dead) timer = window.setTimeout(tick, due.length ? 30 : 500); // a breath between rounds
  };
  timer = window.setTimeout(tick, QUIET);

  return () => {
    dead = true;
    clearTimeout(timer);
    INPUT.forEach((e) => removeEventListener(e, touched, { capture: true }));
  };
}
