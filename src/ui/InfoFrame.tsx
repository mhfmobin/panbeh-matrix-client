import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n.ts";
import { Icon, type IconName } from "../icons.tsx";
import { ContextMenu } from "./common.tsx";
import { useDismiss } from "./useDismiss.ts";

/** The page frame shared by the info screens and Settings: a portalled stack of full-screen `.ti-page`s. */
export type FrameNav = { back: () => void };

/** The stack. A tap outside the panel (`onOutside`) closes it. Esc (and Android back, which sends Esc to the topmost overlay) goes back one page. `closing` plays the slide-out. */
export function FrameStack({ children, closing, className = "", onOutside }: { children: ReactNode; closing: boolean; className?: string; onOutside?: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const open = [...document.querySelectorAll("[role=dialog], [role=menu], [role=listbox]")].filter((el) => !el.closest(".closing"));
      const top = box.current?.lastElementChild;
      if (!top || open[open.length - 1] !== top) return;
      e.preventDefault();
      (top.querySelector(".ti-bar [data-back]") as HTMLButtonElement | null)?.click();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return createPortal(
    <>
      {onOutside && <div className={"st-backdrop" + (className.split(" ").includes("st") ? "" : " clear") + (closing ? " closing" : "")} onClick={onOutside} />}
      <div ref={box} className={"ti-stack" + (closing ? " closing" : "") + (className && " " + className)}>{children}</div>
    </>,
    document.body,
  );
}

/** One page of the stack: focus when on top, inert below, slides out before `onBack` runs (the first page leaves with the whole stack, so no delay). */
export function FramePage({ top, first, still, onBack, children }: { top: boolean; first: boolean; still?: boolean; onBack: () => void; children: (back: () => void) => ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const [closing, back] = useDismiss(onBack, first ? 0 : 280);
  // a pushed page waits off-screen for two frames so its layer is painted before it slides in: sliding straight away showed
  // a half-drawn page (toggles, no text) beside the page under it on Android
  const [parked, setParked] = useState(!first && !still);
  useEffect(() => {
    if (!parked) return;
    document.documentElement.classList.add("moving"); // bars in their sliding look already, so they don't repaint as the slide starts (motion.ts clears it)
    let id = requestAnimationFrame(() => { id = requestAnimationFrame(() => setParked(false)); });
    return () => cancelAnimationFrame(id);
  }, []);
  useEffect(() => { if (top) ref.current?.focus({ preventScroll: true }); }, [top]);
  return (
    <section ref={ref} className={"ti-page" + (closing ? " closing" : "") + (still ? " still" : "") + (parked ? " parked" : "")} role="dialog" aria-modal tabIndex={-1} inert={!top}>
      {children(first ? onBack : back)}
    </section>
  );
}

/** Top bar: back, then the title that fades in as the hero scrolls away (`plain`: always shown), then the page's buttons.
 *  Not plain: Telegram's floating frosted pills (back circle, title pill, one pill for the buttons) over a shade.
 *  `centred` (Settings sub-pages): the title is plain centred text that turns into the pill as the page scrolls. */
export function Bar({ nav, title, sub, avatar, plain, centred, children }: { nav: FrameNav; title: string; sub?: string; avatar?: ReactNode; plain?: boolean; centred?: boolean; children?: ReactNode }) {
  return (
    <header className={"ti-bar" + (plain ? " plain" : "") + (centred ? " st-bar" : "")}>
      <button className="icon-btn" data-back onClick={nav.back} aria-label={t("common.back")}><Icon name="back" /></button>
      <div className="ti-title">
        {avatar}
        {plain && !sub ? <h2 dir="auto">{title}</h2> : <div><b dir="auto">{title}</b>{sub && <small>{sub}</small>}</div>}
      </div>
      {children && <div className="ti-ends">{children}</div>}
    </header>
  );
}

/** Browsers with CSS scroll timelines drive --tp in styles.css (.ti-scroll); others get it from the scroll handler. */
export const SCROLL_ANIM = CSS.supports("animation-timeline: --a");
/** Scrolls under the bar; --tp (0 → 1 over the first 150px) on the page drives the hero → bar hand-over. */
export function Scroll({ children, onScroll, sref }: { children: ReactNode; onScroll?: (top: number) => void; sref?: React.RefObject<HTMLDivElement | null> }) {
  const own = useRef<HTMLDivElement>(null), ref = sref ?? own;
  return (
    <div className="ti-scroll" ref={ref} onScroll={(e) => {
      const y = e.currentTarget.scrollTop;
      if (!SCROLL_ANIM) e.currentTarget.parentElement!.style.setProperty("--tp", Math.min(y / 150, 1).toFixed(3));
      onScroll?.(y);
    }}>{children}</div>
  );
}

export function Row({ icon, title, sub, onClick, end, className = "", disabled }: { icon?: IconName; title: ReactNode; sub?: ReactNode; onClick?: (e: React.MouseEvent) => void; end?: ReactNode; className?: string; disabled?: boolean }) {
  const inner = <>{icon && <Icon name={icon} size={22} />}<span><b>{title}</b>{sub && <small>{sub}</small>}</span>{end}</>;
  return onClick ? <button className={"ti-row " + className} onClick={onClick} disabled={disabled}>{inner}</button> : <div className={"ti-row " + className}>{inner}</div>;
}

/** A context menu for a tile or row: at the element, or at the pointer. */
export function useMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: ReactNode } | null>(null);
  const open = (e: { clientX: number; clientY: number; currentTarget: EventTarget }, items: ReactNode) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect?.();
    setMenu({ x: r ? r.left + r.width / 2 : e.clientX, y: r ? r.bottom : e.clientY, items });
  };
  const ui = menu && <ContextMenu x={menu.x} y={menu.y} target=".ti-page button" onClose={() => setMenu(null)}><div onClick={() => setMenu(null)}>{menu.items}</div></ContextMenu>;
  return [open, ui] as const;
}
export const Item = ({ icon, label, danger, check, onClick }: { icon?: IconName; label: string; danger?: boolean; check?: boolean; onClick: () => void }) => (
  <button role={check === undefined ? "menuitem" : "menuitemradio"} aria-checked={check} className={danger ? "danger-item" : undefined} onClick={onClick}>
    {check === undefined ? <Icon name={icon ?? "info"} /> : <span className="menu-check">{check && <Icon name="check" />}</span>} {label}
  </button>
);


/** The sheet follows a finger dragging it down, unless what's under the finger can still scroll up; let go far or fast and it closes. */
function swipeDownClose(sheet: HTMLElement, close: () => boolean) {
  let from: { x: number; y: number; at: number } | null = null, dy = 0;
  const start = (e: TouchEvent) => {
    let el = e.target as HTMLElement;
    while (el !== sheet && el.scrollTop <= 0) el = el.parentElement!;
    const atBottom = sheet.getBoundingClientRect().bottom >= innerHeight - 1; // not the centred card of a wide screen
    from = e.touches.length === 1 && el === sheet && !(e.target as Element).closest(".pe-grip") && // a poll row's grip: its drag is its own
       sheet.scrollTop <= 0 && atBottom ? { x: e.touches[0].clientX, y: e.touches[0].clientY, at: e.timeStamp } : null;
    dy = 0;
  };
  const move = (e: TouchEvent) => {
    if (!from) return;
    const x = e.touches[0].clientX - from.x, y = e.touches[0].clientY - from.y;
    if (!dy && (y <= 0 || Math.abs(x) > y)) { if (x || y) from = null; return; } // up or sideways: a scroll, not this
    e.preventDefault();
    dy = Math.max(y, 0.1);
    sheet.style.transition = "none";
    sheet.style.transform = `translateY(${dy}px)`;
  };
  const end = (e: TouchEvent) => {
    if (!from || !dy) return;
    const shut = e.type === "touchend" && (dy > sheet.offsetHeight / 4 || (dy > 30 && dy / (e.timeStamp - from.at) > 0.4));
    from = null;
    if (shut && close()) return; // the closing animation starts where the finger left it
    sheet.style.transition = "transform 0.2s var(--ease-out)";
    sheet.style.transform = "";
  };
  sheet.addEventListener("touchstart", start, { passive: true });
  sheet.addEventListener("touchmove", move, { passive: false });
  sheet.addEventListener("touchend", end);
  sheet.addEventListener("touchcancel", end);
  return () => {
    sheet.removeEventListener("touchstart", start);
    sheet.removeEventListener("touchmove", move);
    sheet.removeEventListener("touchend", end);
    sheet.removeEventListener("touchcancel", end);
  };
}

/** A bottom sheet with a grab bar and an optional title, portalled to body (the 420px side panel doesn't clip it). Esc, the backdrop
 *  and a swipe down close it. */
/** `guard`: asked before a swipe, Esc or outside tap closes the sheet; null = nothing to lose, close at once. */
export function BottomSheet({ label, title, className = "", onClose, guard, children }: { label: string; title?: ReactNode; className?: string; onClose: () => void; guard?: () => Promise<boolean> | null; children: ReactNode }) {
  const [closing, dismiss] = useDismiss(onClose, 180);
  const guardRef = useRef(guard);
  guardRef.current = guard;
  /** false: the sheet stays for now (it is asking first) */
  const close = useCallback(() => {
    const ask = guardRef.current?.();
    if (!ask) { dismiss(); return true; }
    void ask.then((ok) => { if (ok) dismiss(); });
    return false;
  }, [dismiss]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // a menu or dialog opened over the sheet (role menu, confirm) takes this Esc / Android back
      const open = [...document.querySelectorAll("[role=dialog], [role=menu], [role=listbox]")].filter((el) => !el.closest(".closing"));
      if (open[open.length - 1] !== ref.current) return;
      e.preventDefault(); e.stopPropagation(); close();
    };
    addEventListener("keydown", onKey, true); // before the page stack's own Esc handler
    return () => removeEventListener("keydown", onKey, true);
  }, [close]);
  useEffect(() => swipeDownClose(ref.current!, close), [close]);
  return createPortal(
    <div className={"chat-menu-backdrop st-dev-backdrop" + (closing ? " closing" : "")} onClick={close}>
      <div className={"st-sheet " + className} role="dialog" aria-label={label} tabIndex={-1} ref={ref} onClick={(e) => e.stopPropagation()}>
        <div className="grab" />
        {title && <div className="st-dh"><span><b>{title}</b></span></div>}
        {children}
      </div>
    </div>,
    document.body);
}
