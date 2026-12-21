import { useEffect, useLayoutEffect, useRef } from "react";

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The element's ref: when `v` changes after the first render (a count appearing or going up), it pops in. Mount alone doesn't:
 *  rows scrolling into a list would all pop. */
export function usePop<T extends HTMLElement>(v: unknown) {
  const ref = useRef<T>(null), was = useRef(v);
  useEffect(() => {
    if (was.current !== v && ref.current && !still()) ref.current.animate({ scale: [0.3, 1], opacity: [0, 1] }, { duration: 320, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)" });
    was.current = v;
  }, [v]);
  return ref;
}

/** A chat list whose order changed (a message moved a chat up): the rows that moved slide to their new place.
 *  `listKey` is which list it is: switching folders swaps every row, and that must not slide. */
export function useFlipList(box: () => HTMLElement | null | undefined, order: string, listKey: string) {
  const seen = useRef<{ key: string; order: string; y: Map<string, number> }>({ key: "", order: "", y: new Map() });
  useLayoutEffect(() => {
    const root = box(), sc = root?.querySelector<HTMLElement>(".page.cur :is([data-virtuoso-scroller], .room-list.scroll)");
    if (!root || !sc) return;
    const base = sc.getBoundingClientRect().top - sc.scrollTop, s = seen.current, y = new Map<string, number>();
    const rows = [...sc.querySelectorAll<HTMLElement>(".room-item[data-room]")];
    for (const el of rows) y.set(el.dataset.room!, el.getBoundingClientRect().top - base);
    if (s.key === listKey && s.order !== order && !still()) {
      for (const el of rows) {
        const before = s.y.get(el.dataset.room!), dy = before === undefined ? 0 : before - y.get(el.dataset.room!)!;
        if (Math.abs(dy) > 8 && Math.abs(dy) < 3000) el.animate({ translate: [`0 ${dy}px`, "0 0"] }, { duration: 280, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      }
    }
    seen.current = { key: listKey, order, y };
  }, [order, listKey]); // eslint-disable-line react-hooks/exhaustive-deps -- box is read, not watched
}

/** The element `get` finds slides and fades in when `mode` changes (the chat's header becoming the selection bar and back). */
export function useSwap(get: () => Element | null | undefined, mode: string) {
  const was = useRef(mode);
  useLayoutEffect(() => {
    if (was.current !== mode && !still()) get()?.animate({ opacity: [0, 1], translate: ["0 -8px", "0 0"] }, { duration: 200, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    was.current = mode;
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps -- get is read, not watched
}

/** A chip added to something already on screen pops in; when `fresh` is false (it was there from the start) it doesn't. */
export function useEntrance<T extends HTMLElement>(fresh: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (fresh && !still()) ref.current?.animate({ scale: [0.5, 1], opacity: [0, 1] }, { duration: 260, easing: "cubic-bezier(0.34, 1.56, 0.64, 1)" });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, as it mounts
  return ref;
}
