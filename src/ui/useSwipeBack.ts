import { useLayoutEffect, useRef, type TouchEvent } from "react";
import { overlayOpen } from "../back.ts";
import { reducedMotion } from "./useDismiss.ts";

// Phones: drag an open chat to the right to go back. The chat follows the finger and the list underneath slides
// in from -28% while its dim fades. Right in LTR too: the chat comes in from the right either way (styles.css).
// Swipe-to-reply is to the left, so the two never meet; the composer and a thread keep their own gestures.
export function useSwipeBack(isOpen: boolean, onBack: () => void) {
  const g = useRef<{ x: number; y: number; on: boolean; lx: number; lt: number; v: number; p: number; main: HTMLElement } | null>(null);
  const panes = (main: HTMLElement) => [main, main.parentElement!.querySelector<HTMLElement>(".sidebar")!];
  const to = (main: HTMLElement, p: number) => {
    const [, side] = panes(main);
    main.style.transform = `translateX(${p * 100}%)`;
    side.style.transform = `translateX(${-28 * (1 - p)}%)`;
    side.style.setProperty("--dim", (0.28 * (1 - p)).toFixed(3));
  };
  const clear = (main: HTMLElement) => {
    const els = panes(main);
    for (const el of els) { el.style.transition = "none"; el.style.transform = ""; el.style.visibility = ""; }
    els[1].style.removeProperty("--dim");
    void main.offsetWidth;
    for (const el of els) el.style.transition = "";
    main.parentElement!.classList.remove("dragging");
  };
  // gone back: drop the drag's inline styles in the same frame the class flips, so nothing snaps
  const dragged = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { if (!isOpen && dragged.current) { clear(dragged.current); dragged.current = null; } }, [isOpen]);

  const end = () => {
    const s = g.current;
    g.current = null;
    if (!s?.on) return;
    const back = s.p > 0.35 || (s.v > 0.5 && s.p > 0.2); // a fling counts only past a fifth of the screen: a short flick was going back by accident
    if (reducedMotion()) { clear(s.main); if (back) onBack(); return; }
    const ms = back ? Math.max(160, 320 * (1 - s.p)) : 240;
    s.main.parentElement!.classList.remove("dragging");
    for (const el of panes(s.main)) el.style.transition = `transform ${ms}ms var(--ease-out)`;
    to(s.main, back ? 1 : 0);
    setTimeout(() => { if (back) { dragged.current = s.main; onBack(); } else clear(s.main); }, ms);
  };
  return {
    onTouchStart: (e: TouchEvent) => {
      const t = e.touches[0], main = e.currentTarget as HTMLElement, el = e.target as HTMLElement;
      g.current = isOpen && e.touches.length === 1 && main.contains(el) && !el.closest(".composer, .thread-panel, pre")
        && !overlayOpen() && matchMedia("(max-width: 700px)").matches
        ? { x: t.clientX, y: t.clientY, on: false, lx: t.clientX, lt: e.timeStamp, v: 0, p: 0, main } : null;
    },
    onTouchMove: (e: TouchEvent) => {
      const s = g.current, t = e.touches[0];
      if (!s) return;
      const dx = t.clientX - s.x, dy = t.clientY - s.y;
      if (!s.on) {
        if (dx > 10 && dx > Math.abs(dy) * 1.4) {
          s.on = true;
          s.main.parentElement!.classList.add("dragging");
          for (const el of panes(s.main)) { el.style.transition = "none"; el.style.visibility = "visible"; }
        } else if (Math.abs(dy) > 10 || dx < -10) g.current = null;
        return;
      }
      s.v = (t.clientX - s.lx) / Math.max(1, e.timeStamp - s.lt);
      s.lx = t.clientX; s.lt = e.timeStamp;
      s.p = Math.max(0, Math.min(1, dx / innerWidth));
      if (!reducedMotion()) to(s.main, s.p);
    },
    onTouchEnd: end,
    onTouchCancel: () => { if (g.current?.on) { g.current.p = 0; g.current.v = 0; } end(); },
  };
}
