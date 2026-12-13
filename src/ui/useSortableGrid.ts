import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { nearestSlot } from "../logic";

const HOLD_MS = 400;   // hold still this long to pick an item up (touch and mouse)
const SLOP = 8;        // px of travel before the hold lands: it was a scroll, not a hold
const EDGE = 36;       // px from the scroller's top/bottom where it autoscrolls

type Drag = {
  i: number; id: string; x0: number; y0: number; x: number; y: number; scroll0: number; started: boolean; pointer: number;
  timer?: number; raf?: number; el: HTMLElement; items: HTMLElement[]; centers: { x: number; y: number }[]; sc: HTMLElement | null;
};

const scroller = (el: HTMLElement | null) => {
  for (; el; el = el.parentElement) { const o = getComputedStyle(el).overflowY; if ((o === "auto" || o === "scroll") && el.scrollHeight > el.clientHeight) return el; }
  return null;
};

/** Hold to select, hold-drag to reorder, for a grid or list (`opts.item` children of the ref'd element), pointer events only.
 *  A finger or mouse that moves >8 px before 400 ms is a scroll/click and nothing happens. `lifted` is the id being dragged. */
export function useSortableGrid(box: RefObject<HTMLElement | null>, ids: string[], opts: {
  item: string; handle?: string; onHold?: (id: string) => void; onMove: (from: number, to: number) => void; enabled: boolean;
}) {
  const [lifted, setLifted] = useState<string | null>(null);
  const d = useRef<Drag | null>(null);
  const moved = useRef(false); // a hold just ended: swallow the click that follows it
  const live = useRef({ ids, opts });
  live.current = { ids, opts };

  const dy = (s: Drag) => s.y - s.y0 + ((s.sc?.scrollTop ?? 0) - s.scroll0);
  const target = (s: Drag) => nearestSlot(s.centers, { x: s.centers[s.i].x + s.x - s.x0, y: s.centers[s.i].y + dy(s) });
  const layout = (s: Drag) => {
    const to = target(s);
    s.items.forEach((t, j) => {
      if (j === s.i) { t.style.transform = `translate(${s.x - s.x0}px, ${dy(s)}px) scale(1.08)`; return; }
      const slot = s.i < to && j > s.i && j <= to ? j - 1 : to < s.i && j >= to && j < s.i ? j + 1 : j; // the slot it moves into
      t.style.transform = slot === j ? "" : `translate(${s.centers[slot].x - s.centers[j].x}px, ${s.centers[slot].y - s.centers[j].y}px)`;
    });
  };
  const stop = () => {
    const s = d.current;
    if (!s) return;
    clearTimeout(s.timer); cancelAnimationFrame(s.raf!);
    d.current = null;
    setLifted(null);
    return s;
  };
  const begin = (s: Drag) => {
    s.started = true;
    live.current.opts.onHold?.(s.id);
    navigator.vibrate?.(10);
    s.el.setPointerCapture?.(s.pointer);
    s.items.forEach((t) => { t.style.transition = "transform 0.15s"; });
    s.el.style.transition = "none";
    s.el.style.zIndex = "2";
    setLifted(s.id);
    const tick = () => { // autoscroll while held near the top/bottom edge
      if (s.sc) {
        const r = s.sc.getBoundingClientRect();
        const v = s.y < r.top + EDGE ? -10 : s.y > r.bottom - EDGE ? 10 : 0;
        if (v) { s.sc.scrollTop += v; layout(s); }
      }
      s.raf = requestAnimationFrame(tick);
    };
    layout(s);
    s.raf = requestAnimationFrame(() => { // onHold may have changed the layout (select bar, ticks): measure again
      s.items.forEach((t) => { t.style.transform = ""; });
      s.centers = s.items.map((t) => { const r = t.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      s.scroll0 = s.sc?.scrollTop ?? 0;
      layout(s);
      tick();
    });
  };
  const end = (commit: boolean) => {
    const s = d.current;
    if (!s) return;
    const to = s.started ? target(s) : s.i;
    stop();
    if (s.started) {
      s.el.releasePointerCapture?.(s.pointer);
      s.items.forEach((t) => { t.style.transform = ""; t.style.transition = ""; t.style.zIndex = ""; });
      moved.current = true;
      setTimeout(() => { moved.current = false; }, 50);
      if (commit && to !== s.i) live.current.opts.onMove(s.i, to);
    }
  };

  // once an item is lifted the page must not scroll: touchmove needs a non-passive native listener to be cancelled
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const block = (e: TouchEvent) => { if (d.current?.started) e.preventDefault(); };
    el.addEventListener("touchmove", block, { passive: false });
    return () => el.removeEventListener("touchmove", block);
  });
  useEffect(() => () => { const s = d.current; if (s) { stop(); s.items.forEach((t) => { t.style.transform = ""; t.style.transition = ""; t.style.zIndex = ""; }); } }, []);
  useEffect(() => {
    if (!lifted) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") end(false); };
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [lifted]);

  return {
    lifted,
    props: {
      onPointerDown: (e: PointerEvent) => {
        const { opts: o, ids: list } = live.current;
        if (!o.enabled || e.button > 0 || d.current || !box.current) return;
        const tgt = e.target as HTMLElement;
        const el = tgt.closest<HTMLElement>(o.item);
        if (!el || !box.current.contains(el) || (o.handle && !tgt.closest(o.handle))) return;
        const items = [...box.current.querySelectorAll<HTMLElement>(o.item)], sc = scroller(box.current);
        const i = items.indexOf(el);
        if (i < 0 || list.indexOf(el.dataset.id!) !== i) return; // DOM and ids disagree (mid-render): don't guess
        const s: Drag = {
          i, id: el.dataset.id!, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, scroll0: sc?.scrollTop ?? 0, started: false, pointer: e.pointerId, el, items, sc,
          centers: items.map((t) => { const r = t.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }),
        };
        d.current = s;
        s.timer = window.setTimeout(() => begin(s), HOLD_MS);
      },
      onPointerMove: (e: PointerEvent) => {
        const s = d.current;
        if (!s || e.pointerId !== s.pointer) return;
        s.x = e.clientX; s.y = e.clientY;
        if (!s.started) { if (Math.hypot(s.x - s.x0, s.y - s.y0) > SLOP) stop(); return; }
        layout(s);
      },
      onPointerUp: (e: PointerEvent) => { if (e.pointerId === d.current?.pointer) end(true); },
      onPointerCancel: (e: PointerEvent) => { if (e.pointerId === d.current?.pointer) end(false); },
      // the tile itself lost the pointer (it left the DOM mid-hold). Not its image: a finger's wobble hands the touch to the <img>
      // (implicit capture), and our capture on the tile then takes it from the image, which was cancelling every real drag
      onLostPointerCapture: (e: PointerEvent) => { if (e.pointerId === d.current?.pointer && e.target === d.current.el) end(false); },
      onContextMenu: (e: { preventDefault(): void }) => { if (d.current) e.preventDefault(); }, // Android long-press menu
      onClickCapture: (e: { stopPropagation(): void; preventDefault(): void }) => { if (moved.current) { e.stopPropagation(); e.preventDefault(); } },
    },
  };
}
