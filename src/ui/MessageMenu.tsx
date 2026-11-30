import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { rtl, t } from "../i18n.ts";
import { Icon, type IconName } from "../icons.tsx";
import { ReactionKey } from "./Emoji.tsx";
import { useBackdropHold } from "./useBackdropHold.ts";
import { reducedMotion, useDismiss } from "./useDismiss.ts";

const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🔥"];
const SPRING = "cubic-bezier(0.34, 1.56, 0.64, 1)", LIFT = "0 10px 30px rgba(0, 0, 0, 0.22)";

type MenuItem = { icon: IconName; label: string; run: () => unknown; danger?: boolean };
type Props = { x: number; y: number; items: (MenuItem | false | "" | undefined)[]; mine: string[];
  onReact: (k: string) => void; onMore: (at: DOMRect) => void; onClose: () => void; bubble?: HTMLElement | null };

/** Telegram's message menu: the reactions above the lifted bubble and the actions below it, the bubble sliding (and a tall
 *  one shrinking) so all three fit. Unlifted (reduced motion), both hang from the press instead. `mine`: my reactions, lit; one that isn't a quick one takes the first place.
 *  `bubble`: the pressed message's, which lifts out of the blurred chat while the menu is open. */
export function MessageMenu({ x, y, items, mine, onReact, onMore, onClose, bubble }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [closing, close] = useDismiss(onClose, 160);
  const [flip, setFlip] = useState(false);
  const [lifted] = useState(() => !!bubble && !reducedMotion());
  const lift = useRef<{ copy: HTMLElement; r: DOMRect; shadow: string } | null>(null);
  useLayoutEffect(() => { // a copy of the bubble over the blur, standing in for it; place() moves it clear of the menu
    if (!lifted) return;
    const b = bubble!, r = b.getBoundingClientRect(), msg = b.closest(".msg")!, row = document.createElement("div"), copy = b.cloneNode(true) as HTMLElement;
    row.className = "lift-row " + [...msg.classList].filter((c) => ["msg", "mine", "theirs", "first", "last"].includes(c)).join(" "); // its look comes from these
    row.setAttribute("aria-hidden", "true");
    Object.assign(row.style, { left: `${r.left}px`, top: `${r.top}px` });
    Object.assign(copy.style, { width: `${r.width}px`, boxSizing: "border-box", margin: "0", transformOrigin: `${msg.classList.contains("mine") ? "right" : "left"} top` }); // rows are physically LTR
    const vids = b.querySelectorAll("video");
    copy.querySelectorAll("video").forEach((v, i) => { v.muted = true; v.currentTime = vids[i].currentTime; }); // a clone's video autoplays from 0, with sound
    row.append(copy);
    ref.current!.before(row);
    b.style.visibility = "hidden";
    lift.current = { copy, r, shadow: getComputedStyle(copy).boxShadow };
    return () => { b.style.visibility = ""; row.remove(); lift.current = null; };
  }, []);
  useEffect(() => { // closing: it settles back where the bubble is now
    const l = lift.current;
    if (!closing || !l) return;
    const now = bubble!.getBoundingClientRect();
    l.copy.animate([{ transform: `translate(${now.left - l.r.left}px, ${now.top - l.r.top}px)`, boxShadow: l.shadow }], { duration: 160, easing: "ease-out", fill: "forwards" });
  }, [closing]);
  const extra = mine.filter((k) => !QUICK_REACTIONS.includes(k));
  const quick = QUICK_REACTIONS.filter((k, i) => mine.includes(k) || i < QUICK_REACTIONS.length - extra.length);
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current!, pad = getComputedStyle(el.parentElement!); // the backdrop's padding: the safe areas
      const [top0, right0, bottom0, left0] = ["Top", "Right", "Bottom", "Left"].map((s) => parseFloat(pad[`padding${s}` as "paddingTop"]));
      const bar = (el.firstElementChild as HTMLElement).offsetHeight + 8; // not rects: the pop-in starts scaled down
      const w = el.offsetWidth, menu = list.current!.scrollHeight, bottom = innerHeight - bottom0, l = lift.current;
      if (l) { // Telegram's stack: the reactions over the lifted bubble, the actions under it, all on screen
        const room = bottom - top0 - bar - 8 - menu; // what's left for the bubble (lifted 3%, so a 4% margin)
        const k = Math.max(0.35, Math.min(1.03, room / (l.r.height * 1.04))), h = l.r.height * k; // a tall bubble shrinks to fit
        const bTop = Math.max(top0 + bar, Math.min(l.r.top, bottom - menu - 8 - h)), top = bTop - bar;
        const mine = !!bubble!.closest(".msg.mine"), side = mine ? "right" : "left";
        setFlip(mine);
        Object.assign(el.style, {
          left: `${Math.max(left0, Math.min(mine ? l.r.right - w : l.r.left, innerWidth - right0 - w))}px`, top: `${top}px`,
          transformOrigin: `${side} ${bar + h / 2}px`, visibility: "visible",
        });
        list.current!.style.marginTop = `${h + 8}px`; // the bubble's place in the stack
        list.current!.style.maxHeight = `${bottom - bTop - h - 8}px`;
        l.copy.animate([{ boxShadow: l.shadow }, { transform: `translateY(${bTop - l.r.top}px) scale(${k})`, boxShadow: LIFT }],
          { duration: 320, easing: SPRING, fill: "forwards" });
        return;
      }
      const h = bar + menu;
      const fits = x + w <= innerWidth - right0, below = y + h - bar <= bottom; // the actions go up from the press where they don't fit under it
      const top = Math.max(top0, Math.min(below ? y - bar : y - h, bottom - h));
      setFlip(!fits);
      Object.assign(el.style, {
        left: `${fits ? x : Math.max(left0, x - w)}px`, top: `${top}px`,
        transformOrigin: `${fits ? "left" : "right"} ${y - top}px`, visibility: "visible",
      });
      list.current!.style.maxHeight = `${bottom - top - bar}px`;
    };
    place();
    ref.current!.focus({ preventScroll: true });
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [x, y]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); close(); return; }
      if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const buttons = [...ref.current!.querySelectorAll("button")];
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const back = e.key === "ArrowUp" || e.key === (rtl ? "ArrowRight" : "ArrowLeft");
      const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1
        : at < 0 ? (back ? buttons.length - 1 : 0) : (at + (back ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [close]);
  const act = (fn: () => unknown) => { close(); fn(); };
  const backdrop = useBackdropHold(onClose, ".msg", close); // right-clicking another message switches the menu to it (a finger hold just closes)
  return createPortal(
    <div className={"chat-menu-backdrop msg-menu-backdrop" + (lifted ? " lift" : "") + (closing ? " closing" : "")} {...backdrop}>
      {/* lets taps through around its two parts, to the backdrop */}
      <div className={"msg-float" + (flip ? " flip" : "")} role="menu" aria-label={t("msg.options")} tabIndex={-1} ref={ref}
        style={{ visibility: "hidden" }} onClick={(e) => e.stopPropagation()} // a hold or right-click on an item isn't one on the backdrop
        onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
        <div className="quick-react msg-menu-react" role="group" aria-label={t("msg.react")}>
          {[...extra, ...quick].map((k, i) => (
            <button key={k} role="menuitem" className={mine.includes(k) ? "on" : undefined} aria-pressed={mine.includes(k)} style={{ "--i": i } as CSSProperties}
              onClick={(e) => { if (lifted && !mine.includes(k)) fly(e.currentTarget, bubble!, k); act(() => onReact(k)); }}><ReactionKey k={k} /></button>
          ))}
          <button className="more" role="menuitem" title={t("msg.moreEmoji")} aria-label={t("msg.moreEmoji")} style={{ "--i": extra.length + quick.length } as CSSProperties}
            onClick={(e) => { const at = e.currentTarget.getBoundingClientRect(); act(() => onMore(at)); }}><Icon name="down" size={20} /></button>
        </div>
        <div className="chat-menu msg-menu-actions" ref={list}>
          {items.map((it) => it && (
            <button key={it.label} role="menuitem" className={it.danger ? "danger-item" : undefined} onClick={() => act(it.run)}><Icon name={it.icon} /> {it.label}</button>
          ))}
        </div>
      </div>
    </div>,
    document.body);
}

/** A quick reaction flies from the bar into its chip under the message, with a small burst as it lands. Till the chip
 *  shows (the send's local echo) it heads for where it will be: after the others, or under the bubble's corner. */
function fly(btn: HTMLElement, bubble: HTMLElement, k: string) {
  const from = btn.getBoundingClientRect(), f = document.createElement("span"), col = bubble.parentElement!;
  f.className = "react-fly";
  f.append(...[...btn.childNodes].map((n) => n.cloneNode(true)));
  Object.assign(f.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
  document.body.append(f);
  btn.style.visibility = "hidden";
  const chipOf = () => col.querySelector<HTMLElement>(`.reactions [data-k="${CSS.escape(k)}"]`);
  const had = !!chipOf(), x0 = from.left + from.width / 2, y0 = from.top + from.height / 2, t0 = performance.now();
  const to = (chip: HTMLElement | null) => { // the emoji's middle: it starts the chip
    const box = col.querySelector(".reactions")?.getBoundingClientRect(), b = bubble.getBoundingClientRect();
    if (chip) { const c = chip.getBoundingClientRect(); return [rtl ? c.right - 19 : c.left + 19, c.top + c.height / 2]; }
    if (box) return [rtl ? box.left - 20 : box.right + 20, box.top + box.height / 2];
    return [bubble.closest(".msg.mine") ? b.right - 19 : b.left + 19, b.bottom + 18];
  };
  const step = (now: number) => {
    const p = Math.min(1, (now - t0) / 520), e = p < 0.5 ? 2 * p * p : 1 - (2 - 2 * p) ** 2 / 2, chip = chipOf(), [x1, y1] = to(chip);
    if (chip && !had) chip.style.visibility = p < 1 ? "hidden" : ""; // a new chip waits for its emoji
    const x = x0 + (x1 - x0) * e, y = y0 + (y1 - y0) * e - Math.sin(Math.PI * e) * 50; // an arc
    f.style.transform = `translate(${x - x0}px, ${y - y0}px) scale(${1 + 0.5 * Math.sin(Math.PI * p) - 0.3 * p})`;
    if (p < 1 && bubble.isConnected) return void requestAnimationFrame(step);
    f.remove();
    if (!bubble.isConnected) return;
    chip?.animate([{ transform: "scale(1.25)" }, { transform: "none" }], { duration: 360, easing: SPRING });
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2, s = document.createElement("i");
      s.className = "react-spark";
      Object.assign(s.style, { left: `${x1 - 3}px`, top: `${y1 - 3}px`, background: ["#ff5e7a", "#ffd060", "#62d6ea", "#7fdc7a"][i % 4] });
      document.body.append(s);
      s.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${Math.cos(a) * 26}px, ${Math.sin(a) * 26}px) scale(0.2)`, opacity: 0 }],
        { duration: 480, easing: "cubic-bezier(0.1, 0.7, 0.3, 1)" }).onfinish = () => s.remove();
    }
  };
  requestAnimationFrame(step);
}
