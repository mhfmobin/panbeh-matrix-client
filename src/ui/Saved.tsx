// A chat drawn from its saved messages (chatCache.ts) until the live one can stand exactly where it does. Its timeline
// lives in an element of its own that the chat's first screen (RoomOpening) and then the real one (Room) each put in
// their message area, so it goes from one to the other without being drawn again.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Room as SdkRoom } from "matrix-js-sdk";
import { client } from "../matrix.ts";
import { savedChat, savedChatSoon } from "../chatStore.ts";
import type { ChatRecord } from "../chatCacheCore.ts";
import { buildPreviewRoom } from "../previewRoom.ts";
import { OPENS_FULL, openingWork, Timeline, type TimelineHandle } from "./Timeline.tsx";
import type { Actions } from "./Message.tsx";
import { pendingJump } from "./Search.tsx";
import { me } from "./common.tsx";

export type Saved = { id: string; rec?: ChatRecord; room: SdkRoom | null; host: HTMLDivElement; handle: RefObject<TimelineHandle | null>; y: number };

/** The saved chat to show for `id`, decided once as it's opened: none if there's no saved copy and the live one can open
 *  full, or a link or a search result is about to jump elsewhere in it. */
export function useSaved(id: string | undefined, live: SdkRoom | null): [Saved | null, (s: Saved | null) => void] {
  const cur = useRef<{ id?: string; saved: Saved | null }>({ saved: null });
  const [, draw] = useState(0);
  if (cur.current.id !== id) {
    cur.current = { id, saved: null };
    const known = id ? savedChat(id) : undefined;
    if (id && client && pendingJump.current?.roomId !== id && (known || !(live && !openingWork(live, OPENS_FULL)))) {
      const host = document.createElement("div");
      host.className = "saved-tl";
      const saved: Saved = { id, room: null, host, handle: { current: null }, y: 0 };
      cur.current.saved = saved;
      void (async () => {
        const rec = known ?? await Promise.race([savedChatSoon(me(), id), new Promise<undefined>((r) => setTimeout(r, 500))]); // still being read, right after the start
        if (rec) { saved.rec = rec; saved.room = await buildPreviewRoom(client, rec, me()); }
      })().catch((e) => console.warn("saved chat not drawn", e)).then(() => {
        if (!saved.room && cur.current.saved === saved) cur.current.saved = null; // none: it opens as it would without
        draw((n) => n + 1);
      });
    }
  }
  return [cur.current.saved, (s) => { if (s && cur.current.saved === s) { cur.current.saved = null; draw((n) => n + 1); } }]; // only its own: another may be open by now
}

const nothing = () => {};
const IDLE: Actions = { idle: true, reply: nothing, edit: nothing, thread: nothing, view: nothing, info: nothing, reactions: nothing, profile: nothing, forward: nothing, jump: nothing };

export const SavedTimeline = ({ saved }: { saved: Saved }) => saved.room
  && createPortal(<Timeline room={saved.room} saved savedAt={saved.rec?.pos} actions={IDLE} handleRef={saved.handle} />, saved.host);

/** Where the saved chat's timeline goes. Moving an element loses its scroll: put back before anything is painted. */
export function SavedHost({ saved }: { saved: Saved }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const sc = () => saved.host.querySelector<HTMLElement>(".timeline");
    box.current!.append(saved.host);
    const el = sc();
    if (el && saved.y) el.scrollTop = saved.y;
    return () => { saved.y = sc()?.scrollTop ?? 0; };
  }, [saved]);
  return <div className="saved-box" ref={box} />;
}
