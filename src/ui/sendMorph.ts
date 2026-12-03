// A text message sent from the composer: its pill turns into the new bubble. The composer arms it (its rect and look)
// as it sends; the local echo's row plays it when it mounts, while the timeline follows it up as for any send.
// Transforms only, so it runs on the compositor: the ghost is laid out once at the bubble's final place and size; its
// background scales from the pill to the bubble (its corners counter-scaled), its text only moves (resizing the box
// re-wrapped the text and re-laid out the page every frame).
import { rtl } from "../i18n.ts";
import { reducedMotion } from "./useDismiss.ts";

const D = 380;
const EASE = "cubic-bezier(0.33, 1, 0.68, 1)"; // easeOutCubic, the same for everything so the parts move together

let armed: { txn: string; from: DOMRect; look: Keyframe; radius: number; until: number; played: boolean } | null = null;

/** Only when the timeline is at its end: scrolled up, the new bubble is off screen and it just sends. */
export function armMorph(txn: string, pill: HTMLElement, timeline: HTMLElement | null) {
  armed = null;
  if (reducedMotion() || !timeline || timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight > 80) return;
  const s = getComputedStyle(pill), from = pill.getBoundingClientRect();
  armed = { txn, from, look: { backgroundColor: s.backgroundColor, boxShadow: s.boxShadow },
    radius: Math.min(parseFloat(s.borderTopLeftRadius) || 0, from.width / 2, from.height / 2),
    until: performance.now() + 2000, played: false }; // its echo never showing (an error): forgotten
}

/** This row is the armed send's: it morphs instead of playing the usual entrance. */
export const isMorph = (txn: string | undefined) => !!txn && armed?.txn === txn && performance.now() < armed.until;

export function playMorph(txn: string | undefined, bubble: HTMLElement | null | undefined) {
  if (!bubble || !isMorph(txn) || armed!.played) return;
  armed!.played = true;
  const { from, look, radius } = armed!, s = getComputedStyle(bubble);
  // the list makes room: at the end at once (Virtuoso's follow would jump a frame later), then the rows slide up into place
  const item = bubble.closest<HTMLElement>("[data-index]"), sc = item?.closest<HTMLElement>(".timeline");
  if (item && sc) sc.scrollTop = sc.scrollHeight;
  const to = bubble.getBoundingClientRect(); // where it lands, before the rows are pushed back down to slide
  if (item && sc) item.parentElement!.animate([{ transform: `translateY(${item.offsetHeight}px)` }, { transform: "none" }], { duration: D, easing: EASE });
  bubble.animate([{ opacity: 0 }, { opacity: 0, offset: 0.75 }, { opacity: 1 }], { duration: D }); // shows under the ghost as it lands

  const g = document.createElement("div"), bg = document.createElement("div"), text = bubble.cloneNode(true) as HTMLElement;
  g.className = "morph-ghost";
  bg.className = "morph-bg";
  text.classList.add("morph-text");
  Object.assign(g.style, { left: to.left + "px", top: to.top + "px", width: to.width + "px", height: to.height + "px" });
  g.append(bg, text);
  document.body.append(g);
  const sx = from.width / to.width, sy = from.height / to.height, o = { duration: D, easing: EASE, fill: "forwards" as const };
  bg.animate([
    { ...look, borderRadius: `${radius / sx}px / ${radius / sy}px`, transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${sx}, ${sy})` },
    { backgroundColor: s.backgroundColor, boxShadow: s.boxShadow, borderRadius: s.borderRadius, transform: "none" },
  ], o);
  // the text keeps its line start (the right in RTL) and its middle height
  const dx = rtl ? from.right - to.right : from.left - to.left, dy = from.top + from.height / 2 - (to.top + to.height / 2);
  text.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], o).finished.then(() => g.remove(), () => g.remove());
}
