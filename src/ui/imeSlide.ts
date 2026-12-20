import { nativeSlideIme, onImeRise } from "../native.ts";

/** Android: the chat rides the keyboard. The page is resized once, so without this it jumps to its new height while the
 *  keyboard is still on its way. Only the messages and the composer move (transforms: no layout while it slides), and
 *  the resize takes over when they arrive: rising, the native side holds it until then; falling, it comes first and
 *  they slide down from where they were. */
export function imeSlide(composer: HTMLElement, pane: HTMLElement, emojiOpen: () => boolean) {
  const bottom = () => pane.getBoundingClientRect().bottom; // the pane is never transformed: this is layout alone
  let rest = bottom(); // with the keyboard down
  let up: number | null = null; // with it up, after a slide
  let rising: number | null = null; // the bottom a running slide started from
  let width = innerWidth, ms = 285, easing = "cubic-bezier(.2,0,0,1)", late = 0;
  let anims: Animation[] = [];
  const stop = () => { clearTimeout(late); anims.forEach((a) => a.cancel()); anims = []; rising = null; };
  const slide = (from: number, to: number) => {
    anims = [pane.querySelector<HTMLElement>(".timeline-wrap"), composer].flatMap((el) => el
      ? [el.animate([{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }], { duration: ms, easing, fill: "forwards" })] : []);
  };
  // the list keeps its top on a resize; the chat moved with its bottom (a list at its end is Timeline's to keep there)
  const scrollWith = (by: number) => {
    const s = pane.querySelector<HTMLElement>(".timeline");
    if (s && s.scrollHeight - s.scrollTop - s.clientHeight > 1) s.scrollTop += by;
  };

  const off = onImeRise((r) => {
    if (emojiOpen() || !composer.contains(document.activeElement)) return;
    stop();
    const now = bottom(), was = up ?? rest;
    ms = r.ms; easing = r.easing ?? easing;
    rising = was;
    slide(was - now, innerHeight - r.by / devicePixelRatio - now);
    anims[0]?.finished.then(() => { late = window.setTimeout(stop, 500); }, () => {}); // the resize never came
  });
  const ro = new ResizeObserver(() => {
    const now = bottom();
    if (innerWidth !== width || emojiOpen()) { width = innerWidth; stop(); up = null; if (!emojiOpen()) rest = now; return; }
    if (rising !== null) {
      // smaller changes on the way are the gesture bar's inset, not the keyboard's resize
      if (rising - now > 120) { scrollWith(rising - now); stop(); up = now; }
    } else if (up !== null && now - up > 120) {
      stop();
      slide(up - now, 0);
      scrollWith(up - now);
      anims[0]?.finished.then(stop, () => {});
      up = null; rest = now;
    } else if (up !== null) up = now;
    else rest = now;
  });
  ro.observe(pane);

  const focus = (e: FocusEvent) => {
    if (!(e.target as Element).classList.contains("composer-text")) return;
    if (up === null) rest = bottom();
    nativeSlideIme(true);
  };
  const blur = () => nativeSlideIme(false);
  composer.addEventListener("focusin", focus);
  composer.addEventListener("focusout", blur);
  return () => {
    stop(); ro.disconnect(); off(); nativeSlideIme(false);
    composer.removeEventListener("focusin", focus); composer.removeEventListener("focusout", blur);
  };
}
