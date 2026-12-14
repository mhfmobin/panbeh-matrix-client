import { reducedMotion } from "./useDismiss.ts";

// Telegram-style tap ripple on every button (and Settings switch rows). Small round buttons ripple from their centre, everything else from the finger.
// The ink grows while the finger is down and fades once it lifts (a quick tap still finishes growing first).
// Touch waits a moment so a scroll (which cancels the pointer) doesn't flash every row it starts on.
// Skipped: message bubbles (they double-tap and long-press) and the small buttons that shrink when pressed instead.
const SKIP = ".reactions button, .emoji-grid button, .gif-grid button, .call-controls button, .pin-keys button, .mv-nav, .note-flip, .emoji-bksp, .note";
const TOUCH_DELAY = 80, GROW = 350, FADE = 250;

addEventListener("pointerdown", (e) => {
  if (e.button || !e.isPrimary || reducedMotion()) return;
  const host = (e.target as Element).closest?.<HTMLElement>("button, [role=button], label.st-switch");
  if (!host || host.matches(":disabled") || host.closest(SKIP)) return;
  const { clientX, clientY } = e;
  let grow: Animation | undefined;
  // List rows: an animated transform or opacity puts the tapped row and every row under it on a new layer, which Android
  // flashes. So there the ink grows by size and fades by colour: paint only.
  const flat = host.matches(".people-step .person-row, .member-row, .ti-card > .ti-row, .st-sheet > .ti-row");

  // a Settings picker row is one stretched <select> button: ripple the whole row, and leave the button static so its stretch still works
  const box = host.closest<HTMLElement>(".st-pick:has(> .select.plain)") ?? host;
  const show = () => {
    const r = box.getBoundingClientRect();
    const round = r.width <= 56 && r.height <= 56;
    const x = round ? r.width / 2 : clientX - r.left, y = round ? r.height / 2 : clientY - r.top;
    const d = 2 * Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y));
    const cs = getComputedStyle(box);
    if (cs.position === "static") box.style.position = "relative";
    if (cs.isolation !== "isolate" && cs.zIndex === "auto") box.style.isolation = "isolate"; // the ink sits under the content (z-index -1), above the button's own background
    // the clip keeps the ink inside the button's shape without setting overflow on the button (badges and tails stick out)
    const clip = document.createElement("span"), ink = document.createElement("i");
    clip.className = "ripple";
    ink.style.cssText = `width:${d}px;height:${d}px;left:${x - d / 2}px;top:${y - d / 2}px`;
    clip.append(ink);
    box.append(clip);
    const full = { width: `${d}px`, height: `${d}px`, left: `${x - d / 2}px`, top: `${y - d / 2}px` };
    grow = ink.animate(flat ? [{ width: "0px", height: "0px", left: `${x}px`, top: `${y}px` }, full] : [{ transform: "scale(0)" }, { transform: "none" }], { duration: GROW, easing: "cubic-bezier(.2,0,0,1)", fill: "forwards" });
    return clip;
  };

  let clip: HTMLElement | undefined;
  const timer = e.pointerType === "touch" ? setTimeout(() => { clip = show(); }, TOUCH_DELAY) : undefined;
  if (!timer) clip = show();

  const end = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    removeEventListener("pointerup", end);
    removeEventListener("pointercancel", end);
    clearTimeout(timer);
    if (!clip) { if (ev.type === "pointercancel") return; clip = show(); } // a tap quicker than the delay still ripples
    const c = clip;
    const fade = () => flat ? c.firstElementChild!.animate({ backgroundColor: "transparent" }, { duration: FADE, fill: "forwards" }) : c.animate({ opacity: 0 }, { duration: FADE, fill: "forwards" });
    grow!.finished.then(() => fade().finished).catch(() => {}).finally(() => c.remove());
  };
  addEventListener("pointerup", end);
  addEventListener("pointercancel", end);
}, { passive: true });
