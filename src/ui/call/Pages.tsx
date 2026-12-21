import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../../i18n.ts";
import { Icon } from "../../icons.tsx";

/** Pages side by side, snapping; the row follows the app's direction, so Farsi runs right to left. onPage: the page now in view.
 *  speaker: a talker on another page, a chip above the dots that jumps there. */
export function Pages({ list, render, onPage, speaker, attrs }: { list: string[][]; render: (key: string) => ReactNode; onPage: (i: number) => void; speaker?: { name: string; page: number }; attrs?: (keys: string[]) => object }) {
  const row = useRef<HTMLDivElement>(null);
  const [cur, setCur] = useState(0);
  const onPageRef = useRef(onPage);
  onPageRef.current = onPage;
  const read = () => {
    const el = row.current;
    if (!el?.clientWidth) return;
    const i = Math.min(Math.round(Math.abs(el.scrollLeft) / el.clientWidth), list.length - 1);
    setCur(i);
    onPageRef.current(i);
  };
  const readRef = useRef(read);
  readRef.current = read;
  const go = (i: number) => {
    const el = row.current;
    if (el) el.scrollTo({ left: (getComputedStyle(el).direction === "rtl" ? -1 : 1) * i * el.clientWidth, behavior: "smooth" });
  };
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout>;
    const ev = "onscrollend" in window ? "scrollend" : "scroll"; // fallback: 120 ms after the last scroll
    const on = () => { clearTimeout(timer); if (ev === "scroll") timer = setTimeout(() => readRef.current(), 120); else readRef.current(); };
    el.addEventListener(ev, on);
    return () => { el.removeEventListener(ev, on); clearTimeout(timer); };
  }, []);
  useEffect(() => { // a page that vanished (people left) moves the row; a page that came leaves it
    const id = requestAnimationFrame(() => readRef.current());
    return () => cancelAnimationFrame(id);
  }, [list.length]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.ctrlKey || e.metaKey || e.altKey || list.length < 2) return;
      if ((e.target as Element).closest?.("input, textarea, [contenteditable]") || document.querySelector(".call-panel-backdrop, .react-picker")) return;
      const rtl = getComputedStyle(row.current!).direction === "rtl";
      const next = (e.key === "ArrowRight") !== rtl; // → is "next" in English, ← in Farsi
      go(Math.min(Math.max(cur + (next ? 1 : -1), 0), list.length - 1));
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const rtl = document.documentElement.dir === "rtl";
  return (
    <div className="call-pages">
      <div className="call-pages-row" ref={row}>
        {list.map((keys, i) => <div className="call-page" key={i} data-page={i} {...attrs?.(keys)}>{keys.map((k) => render(k))}</div>)}
      </div>
      {list.length > 1 && <>
        {cur > 0 && <button className="call-pgnav prev" onClick={() => go(cur - 1)} title={t("call.prevPage")} aria-label={t("call.prevPage")}><Icon name={rtl ? "chevron" : "back"} size={22} /></button>}
        {cur < list.length - 1 && <button className="call-pgnav next" onClick={() => go(cur + 1)} title={t("call.nextPage")} aria-label={t("call.nextPage")}><Icon name={rtl ? "back" : "chevron"} size={22} /></button>}
        {speaker && <button className="call-speaker-chip" onClick={() => go(speaker.page)}><bdi>{speaker.name}</bdi></button>}
        <div className="call-dots">
          {list.map((_, i) => <button key={i} className={i === cur ? "on" : ""} onClick={() => go(i)} aria-label={t("call.page", { n: i + 1, total: list.length })} aria-current={i === cur} />)}
        </div>
      </>}
    </div>
  );
}
