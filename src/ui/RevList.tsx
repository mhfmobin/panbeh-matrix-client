// The chat's list on iOS, in Virtuoso's place. Virtuoso guesses the height of rows it hasn't drawn and corrects the scroll
// once it has measured them; WebKit scrolls on another thread and takes such a correction a frame late, so the chat jumped
// while it was scrolled, by a whole page as older messages came in. This one scrolls from its end (column-reverse: scrollTop is
// 0 at the newest message and negative above it), so what's added or measured above the reader moves nothing. Only what
// changes below them has to be made up for, and that waits for the list to stand still.
import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { whenStill } from "../motion.ts";

type Loc = { index: number | "LAST"; align?: "start" | "center" | "end"; offset?: number };
export type RevHandle = { scrollToIndex(l: Loc): void };

/** How far a chat's list is from its end, px: a list that scrolls from its end counts down from 0. */
export const gapOf = (sc: HTMLElement) => (sc.classList.contains("rev") ? Math.max(0, -sc.scrollTop) : sc.scrollHeight - sc.clientHeight - sc.scrollTop);

/** Scrolls it by so many px. WebKit keeps whole ones and cuts the rest off, towards 0: counted from the end, a move of less than one was lost. */
export const moveBy = (sc: HTMLElement, by: number) => { sc.scrollTop = sc.classList.contains("rev") ? Math.round(sc.scrollTop + by) : sc.scrollTop + by; };

const AHEAD = 40, STEP = 20; // rows kept drawn above the screen, and how many are drawn at a time

export function RevList<R extends { key: string }>({ rows, first, opensAt, fit, ref, scrollerRef, stuck, follow, onBottom, onRange, onStart, header, footer, draw }: {
  rows: R[];
  /** The first row's absolute index: goes down as older rows come in (Timeline's firstItemIndex). */
  first: number; opensAt: Loc; fit: number; ref?: Ref<RevHandle>; scrollerRef: (el: HTMLElement | null) => void; stuck: RefObject<boolean>;
  /** The row just added at the end is to be scrolled to, wherever the reader is. */
  follow: boolean;
  onBottom: (at: boolean) => void; onRange: (r: { startIndex: number; endIndex: number }) => void; onStart: () => void;
  header: ReactNode; footer: ReactNode; draw: (r: R) => ReactNode;
}) {
  const n = rows.length;
  const sc = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null);
  // the rows drawn, by absolute index. ponytail: rows once drawn stay (a chat read back thousands of messages keeps them all)
  const [fromAbs, setFrom] = useState(() => first + Math.max(0, opensAt.index === "LAST" ? n - fit : Math.min(opensAt.index - 12, n - fit)));
  const from = Math.min(Math.max(0, fromAbs - first), Math.max(0, n - 1));
  const finger = useRef(false), movedAt = useRef(0), endAbs = useRef(first + n), [, again] = useState(0);
  const moving = () => finger.current || performance.now() - movedAt.current < 120;
  // rows added at the end while the reader scrolls further up wait until the list stands still
  const wait = !follow && !stuck.current && endAbs.current < first + n && endAbs.current > first + from && moving();
  const to = wait ? endAbs.current - first : n;
  const target = useRef<Loc | null>(opensAt);
  const anchor = useRef<{ el: Element; top: number; y: number } | null>(null); // the row at the top of the screen, and where it stood
  const height = useRef(0), box = useRef(0), was = useRef({ bottom: null as boolean | null, range: "" }), growing = useRef(false);
  const live = useRef({ first, from, n, onBottom, onRange, onStart });
  live.current = { first, from, n, onBottom, onRange, onStart };

  const top = (el: Element) => el.getBoundingClientRect().top;
  /** The first drawn row whose end is below y. */
  const rowAt = (y: number) => {
    const c = list.current!.children;
    let a = 0, b = c.length - 1;
    while (a < b) { const m = (a + b) >> 1; if (c[m].getBoundingClientRect().bottom > y) b = m; else a = m + 1; }
    return a;
  };
  const place = (l: Loc) => {
    const el = sc.current!;
    if (l.index === "LAST") { el.scrollTop = 0; return true; }
    const row = list.current!.children[l.index - live.current.from];
    if (!row) return false;
    const r = row.getBoundingClientRect(), s = el.getBoundingClientRect();
    moveBy(el, r.top - (l.align === "center" ? s.top + (s.height - r.height) / 2 : l.align === "end" ? s.bottom - r.height : s.top - (l.offset ?? 0)));
    return true;
  };
  const grow = () => {
    if (growing.current) return;
    growing.current = true;
    void whenStill().then(() => setTimeout(() => { growing.current = false; if (sc.current) setFrom((f) => Math.max(live.current.first, f - STEP)); }));
  };
  /** Notes where things stand, and tells the chat what's on screen. */
  const note = () => {
    const el = sc.current, L = live.current, c = list.current?.children;
    if (!el || !c?.length) return;
    const s = el.getBoundingClientRect(), a = rowAt(s.top), b = rowAt(s.bottom);
    anchor.current = { el: c[a], top: top(c[a]), y: el.scrollTop };
    height.current = body.current!.offsetHeight;
    box.current = el.clientHeight;
    const bottom = gapOf(el) < 80, range = `${L.first + L.from + a} ${L.first + L.from + b}`;
    if (bottom !== was.current.bottom) { was.current.bottom = bottom; L.onBottom(bottom); }
    if (range !== was.current.range) {
      was.current.range = range;
      L.onRange({ startIndex: L.first + L.from + a, endIndex: L.first + L.from + b });
      if (L.from + a === 0) L.onStart();
    }
    if (L.from > 0 && a < AHEAD) grow();
  };
  /** After rows were drawn or changed their height: at the end it stays there, else the row at the top of the screen does. */
  const keep = () => {
    const el = sc.current!, a = anchor.current;
    if (target.current) { if (place(target.current)) target.current = null; }
    else if (stuck.current) { if (!finger.current && body.current!.offsetHeight !== height.current && el.scrollTop < 0) el.scrollTop = 0; }
    else if (a?.el.isConnected) {
      const off = top(a.el) - (a.top - (el.scrollTop - a.y));
      if (Math.abs(off) >= 1) moveBy(el, off);
    }
    note();
  };

  useImperativeHandle(ref, () => ({
    scrollToIndex: (l) => {
      if (place(l)) { target.current = null; return note(); }
      target.current = l; // further up than what's drawn
      setFrom(live.current.first + Math.max(0, (l.index as number) - 12));
    },
  }), []);
  const last = rows.at(-1)?.key;
  useLayoutEffect(() => { if (follow) { target.current = null; stuck.current = true; sc.current!.scrollTop = 0; } }, [last]);
  useLayoutEffect(() => {
    endAbs.current = first + to;
    keep();
    if (!wait) return;
    const t = setInterval(() => { if (!moving()) again((x) => x + 1); }, 60);
    return () => clearInterval(t);
  }, [first, from, to, last, wait]);
  useLayoutEffect(() => {
    const el = sc.current!;
    scrollerRef(el);
    // the list's own height (the keyboard): it keeps its end where it was by itself, as Messages does
    const ro = new ResizeObserver(() => (el.clientHeight !== box.current ? note() : keep()));
    ro.observe(body.current!);
    ro.observe(el);
    // a small drag lets go of the end while it stays in view. Back at the very end it's told again, else new messages were no
    // longer followed and piled up unread below. Only once at rest: a quick flick's touchend comes before the scroll has moved
    let restT = 0;
    const rest = () => {
      clearTimeout(restT);
      restT = window.setTimeout(() => { if (!moving() && !stuck.current && gapOf(el) < 2) live.current.onBottom(true); }, 200);
    };
    const on = () => {
      movedAt.current = performance.now();
      if (stuck.current && !target.current && gapOf(el) >= 80) stuck.current = false; // flicked away before a touchmove came
      note(); rest();
    };
    const down = () => { finger.current = true; target.current = null; }, up = () => { finger.current = false; movedAt.current = performance.now(); rest(); };
    el.addEventListener("scroll", on, { passive: true });
    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchend", up); el.addEventListener("touchcancel", up);
    return () => { clearTimeout(restT); ro.disconnect(); el.removeEventListener("scroll", on); el.removeEventListener("touchstart", down); el.removeEventListener("touchend", up); el.removeEventListener("touchcancel", up); };
  }, []);

  return (
    <div className="timeline plain rev" ref={sc} tabIndex={0}>
      <div className="plain-body" ref={body}>
        {header}
        <div ref={list} data-testid="virtuoso-item-list">{rows.slice(from, to).map((r, i) => <div key={r.key} data-index={from + i}>{draw(r)}</div>)}</div>
        {footer}
      </div>
    </div>
  );
}
