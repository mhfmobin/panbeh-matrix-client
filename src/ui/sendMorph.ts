// A text message sent from the composer: its pill turns into the new bubble. The composer arms it (its rect and look)
// as it sends; the local echo's row plays it when it mounts, while the timeline follows it up as for any send.
import { reducedMotion } from "./useDismiss.ts";

const D = 380;
const EASE = "cubic-bezier(0.33, 1, 0.68, 1)"; // easeOutCubic, as `ease` below: the box and its colours move together
const ease = (k: number) => 1 - (1 - k) ** 3;

let armed: { txn: string; from: DOMRect; look: Keyframe; until: number; played: boolean } | null = null;

/** Only when the timeline is at its end: scrolled up, the new bubble is off screen and it just sends. */
export function armMorph(txn: string, pill: HTMLElement, timeline: HTMLElement | null) {
  armed = null;
  if (reducedMotion() || !timeline || timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight > 80) return;
  const s = getComputedStyle(pill);
  armed = { txn, from: pill.getBoundingClientRect(), look: { borderRadius: s.borderRadius, backgroundColor: s.backgroundColor, boxShadow: s.boxShadow },
    until: performance.now() + 2000, played: false }; // its echo never showing (an error): forgotten
}

/** This row is the armed send's: it morphs instead of playing the usual entrance. */
export const isMorph = (txn: string | undefined) => !!txn && armed?.txn === txn && performance.now() < armed.until;

export function playMorph(txn: string | undefined, bubble: HTMLElement | null | undefined) {
  if (!bubble || !isMorph(txn) || armed!.played) return;
  armed!.played = true;
  const { from, look } = armed!, s = getComputedStyle(bubble);
  const g = bubble.cloneNode(true) as HTMLElement;
  g.classList.add("morph-ghost");
  document.body.append(g);
  g.animate([look, { borderRadius: s.borderRadius, backgroundColor: s.backgroundColor, boxShadow: s.boxShadow }], { duration: D, easing: EASE, fill: "forwards" });
  bubble.animate([{ opacity: 0 }, { opacity: 0, offset: 0.75 }, { opacity: 1 }], { duration: D }); // shows under the ghost as it lands
  // the list makes room: at the end at once (Virtuoso's follow would jump a frame later), then the rows slide up into place
  const item = bubble.closest<HTMLElement>("[data-index]"), sc = item?.closest<HTMLElement>(".timeline");
  if (item && sc) {
    sc.scrollTop = sc.scrollHeight;
    item.parentElement!.animate([{ transform: `translateY(${item.offsetHeight}px)` }, { transform: "none" }], { duration: D, easing: EASE });
  }
  // followed each frame: the bubble moves with the rows
  const t0 = performance.now();
  const step = (now: number) => {
    const k = Math.min(1, (now - t0) / D), e = ease(k), to = bubble.getBoundingClientRect();
    if (k >= 1 || !bubble.isConnected) return g.remove();
    const at = (a: number, b: number) => a + (b - a) * e + "px";
    Object.assign(g.style, { left: at(from.left, to.left), top: at(from.top, to.top), width: at(from.width, to.width), height: at(from.height, to.height) });
    requestAnimationFrame(step);
  };
  step(t0);
}
