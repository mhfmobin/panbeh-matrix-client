import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

const HOLD_MS = 400;   // touch: hold still this long to pick a tab up
const SLOP = 8;        // px of travel that cancels the hold (touch) or starts the drag (mouse)
const EDGE = 36;       // px from the bar's edge where it autoscrolls
const GAP = 4;

type Drag = {
  i: number; id: string; x0: number; scroll0: number; x: number; started: boolean; pointer: number;
  timer?: number; raf?: number; el: HTMLElement; tabs: HTMLElement[]; centers: number[];
};

/** Drag-to-reorder for a row of tabs (`button[data-id]` children of the ref'd element), pointer events only.
 *  Touch picks a tab up after a long press so scrolling and swiping the bar still work; the mouse drags right away.
 *  The first tab is fixed unless `fixedFirst` is false. Alt+←/→ (Alt+↑/↓ for a column, `axis: "y"`) moves the focused tab.
 *  Returns props for the bar and the id being dragged. */
export function useSortableTabs(bar: RefObject<HTMLElement | null>, ids: string[], onMove: (from: number, to: number) => void,
  { axis = "x", fixedFirst = true }: { axis?: "x" | "y"; fixedFirst?: boolean } = {}) {
  const y = axis === "y", first = fixedFirst ? 1 : 0;
  const pos = (e: { clientX: number; clientY: number }) => (y ? e.clientY : e.clientX);
  const scrollOf = (el: HTMLElement) => (y ? el.scrollTop : el.scrollLeft);
  const translate = (px: number) => (y ? `translateY(${px}px)` : `translateX(${px}px)`);
  const [dragging, setDragging] = useState<string | null>(null);
  const d = useRef<Drag | null>(null);
  const moved = useRef(false); // a drag just ended: swallow the click that follows it
  const live = useRef({ ids, onMove });
  live.current = { ids, onMove };

  const target = (s: Drag) => {
    const c = s.centers[s.i] + (s.x - s.x0) + (scrollOf(bar.current!) - s.scroll0);
    let best = s.i, dist = Infinity;
    s.centers.forEach((cx, j) => { if (j >= first && Math.abs(cx - c) < dist) { dist = Math.abs(cx - c); best = j; } });
    return best;
  };
  const layout = (s: Drag) => {
    const dx = s.x - s.x0 + (scrollOf(bar.current!) - s.scroll0), to = target(s);
    const r = s.el.getBoundingClientRect(), w = (y ? r.height : r.width) + GAP;
    s.tabs.forEach((t, j) => {
      if (j === s.i) { t.style.transform = translate(dx); return; }
      const between = s.i < to ? j > s.i && j <= to : j < s.i && j >= to;
      const dir = Math.sign(s.centers[j > s.i ? j - 1 : j + 1] - s.centers[j]); // toward the slot it moves into
      t.style.transform = between ? translate(dir * w) : "";
    });
  };
  const clear = (s: Drag) => s.tabs.forEach((t) => { t.style.transform = ""; t.style.transition = ""; });
  const stop = () => {
    const s = d.current;
    if (!s) return;
    clearTimeout(s.timer); cancelAnimationFrame(s.raf!);
    d.current = null;
    setDragging(null);
    return s;
  };
  const begin = (s: Drag) => {
    s.started = true;
    navigator.vibrate?.(15);
    s.el.setPointerCapture?.(s.pointer);
    s.tabs.forEach((t) => { t.style.transition = "transform 0.15s"; });
    s.el.style.transition = "none";
    s.el.style.zIndex = "2";
    setDragging(s.id);
    const tick = () => { // autoscroll while held near an edge
      const r = bar.current!.getBoundingClientRect(), lo = y ? r.top : r.left, hi = y ? r.bottom : r.right;
      const v = s.x < lo + EDGE ? -10 : s.x > hi - EDGE ? 10 : 0;
      if (v) { if (y) bar.current!.scrollTop += v; else bar.current!.scrollLeft += v; layout(s); }
      s.raf = requestAnimationFrame(tick);
    };
    tick();
    layout(s);
  };
  // a drop settles instead of jumping: the others are already in their new places, so once the new order is drawn they lose
  // their offsets unseen, and the dropped tab glides from under the finger into its slot (FLIP)
  const dropped = useRef<{ s: Drag; from: DOMRect; timer: number } | null>(null);
  const SETTLE = "transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1)";
  const settle = (el: HTMLElement, delta: number) => {
    el.style.transition = "none";
    el.style.transform = delta ? translate(delta) : "";
    if (!delta) { el.style.zIndex = ""; return; }
    void el.offsetWidth; // the start applies before the transition is set
    el.style.transition = SETTLE;
    el.style.transform = "";
    setTimeout(() => { el.style.transition = ""; el.style.zIndex = ""; }, 240);
  };
  const end = (commit: boolean) => {
    const s = d.current;
    if (!s) return;
    const to = s.started ? target(s) : s.i;
    stop();
    if (s.started) {
      moved.current = true;
      setTimeout(() => { moved.current = false; }, 50);
      if (commit && to !== s.i) {
        const from = s.el.getBoundingClientRect();
        // in case the order isn't redrawn (refused), put everything back after a moment
        dropped.current = { s, from, timer: window.setTimeout(() => land(), 400) };
        live.current.onMove(s.i, to);
        return;
      }
      // dropped where it was, or cancelled: everything glides back
      s.tabs.forEach((t) => { t.style.transition = SETTLE; t.style.transform = ""; });
      setTimeout(() => { s.tabs.forEach((t) => { t.style.transition = ""; }); s.el.style.zIndex = ""; }, 240);
      return;
    }
    clear(s); s.el.style.zIndex = "";
  };
  const land = () => {
    const p = dropped.current;
    if (!p) return;
    dropped.current = null;
    clearTimeout(p.timer);
    p.s.tabs.forEach((t) => { if (t !== p.s.el) { t.style.transition = "none"; t.style.transform = ""; } });
    p.s.el.style.transform = "";
    const now = p.s.el.getBoundingClientRect();
    settle(p.s.el, y ? p.from.top - now.top : p.from.left - now.left);
    requestAnimationFrame(() => p.s.tabs.forEach((t) => { if (t !== p.s.el) t.style.transition = ""; }));
  };
  useLayoutEffect(land, [ids.join("\n")]); // the new order is in the DOM

  // touchmove can only be cancelled by a non-passive native listener; once a tab is picked up, the bar must not scroll
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const block = (e: TouchEvent) => { if (d.current?.started) e.preventDefault(); };
    el.addEventListener("touchmove", block, { passive: false });
    return () => el.removeEventListener("touchmove", block);
  });
  useEffect(() => () => { const s = d.current; if (s) { stop(); clear(s); } if (dropped.current) clearTimeout(dropped.current.timer); }, []);
  useEffect(() => {
    if (!dragging) return;
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") end(false); };
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [dragging]);

  return {
    dragging,
    barProps: {
      onPointerDown: (e: PointerEvent) => {
        if (e.button > 0 || d.current) return;
        const el = (e.target as HTMLElement).closest<HTMLElement>("button[data-id]");
        const tabs = [...bar.current!.querySelectorAll<HTMLElement>("button[data-id]")];
        const i = el ? tabs.indexOf(el) : -1;
        if (!el || i < first) return; // the first tab stays put (fixedFirst)
        const s: Drag = {
          i, id: el.dataset.id!, x0: pos(e), x: pos(e), scroll0: scrollOf(bar.current!), started: false, pointer: e.pointerId, el, tabs,
          centers: tabs.map((t) => { const r = t.getBoundingClientRect(); return y ? r.top + r.height / 2 : r.left + r.width / 2; }),
        };
        d.current = s;
        if (e.pointerType === "touch") s.timer = window.setTimeout(() => begin(s), HOLD_MS);
      },
      onPointerMove: (e: PointerEvent) => {
        const s = d.current;
        if (!s) return;
        s.x = pos(e);
        if (!s.started) {
          if (Math.abs(pos(e) - s.x0) > SLOP) { if (e.pointerType === "touch") stop(); else begin(s); }
          return;
        }
        layout(s);
      },
      onPointerUp: () => end(true),
      onPointerCancel: () => end(false),
      onLostPointerCapture: () => end(true),
      onClickCapture: (e: { stopPropagation(): void; preventDefault(): void }) => { if (moved.current) { e.stopPropagation(); e.preventDefault(); } },
      onContextMenu: (e: { preventDefault(): void }) => { if (d.current?.started) e.preventDefault(); }, // long-press menu on some browsers
      onKeyDown: (e: KeyboardEvent) => {
        const keys = y ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
        if (!e.altKey || !keys.includes(e.key)) return;
        const el = (e.target as HTMLElement).closest<HTMLElement>("button[data-id]");
        const i = el ? live.current.ids.indexOf(el.dataset.id!) : -1;
        if (i < first) return;
        const rtl = getComputedStyle(bar.current!).direction === "rtl";
        const to = i + (y ? (e.key === "ArrowUp" ? -1 : 1) : (e.key === "ArrowRight") === rtl ? -1 : 1);
        e.preventDefault();
        if (to >= first && to < live.current.ids.length) { live.current.onMove(i, to); requestAnimationFrame(() => bar.current?.querySelector<HTMLElement>(`button[data-id="${CSS.escape(el!.dataset.id!)}"]`)?.focus()); }
      },
    },
  };
}
