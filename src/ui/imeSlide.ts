import { isIOS, nativeSlideIme, onImeRise, type ImeRise } from "../native.ts";

/** iOS: the composer's own padding over the home indicator, which the resize for the keyboard takes away. */
const homeBar = () => {
  if (!isIOS) return 0;
  const d = document.createElement("div");
  d.style.cssText = "position:fixed;visibility:hidden;height:env(safe-area-inset-bottom)";
  document.body.append(d);
  const h = d.offsetHeight;
  d.remove();
  return h;
};

/** Android: the chat rides the keyboard, as in Telegram. The page is resized once per keyboard move, so on its own it
 *  would jump to its new height while the keyboard is still on its way. Here only the messages and the composer move
 *  (transforms: no layout while it slides), on the keyboard's own duration and curve, timed from the moment the
 *  keyboard started (the event comes over the bridge a little after). The resize then takes over where they arrived:
 *  rising, the native side holds it until the keyboard is up (MainActivity.holdPageForKeyboard); falling, it comes
 *  first and they slide down from where they were. */
export function imeSlide(composer: HTMLElement, pane: HTMLElement, emojiOpen: () => boolean) {
  const bottom = () => pane.getBoundingClientRect().bottom; // the pane is never transformed: this is layout alone
  const wrap = () => pane.querySelector<HTMLElement>(".timeline-wrap");
  let rest = bottom(); // with the keyboard down
  let up: number | null = null; // with it up, after a slide
  let rising: number | null = null; // the bottom a running rise started from
  let width = innerWidth, late = 0, unsay = 0;
  let fall: ImeRise = { by: 0, ms: 285, at: 0 }; // the newest fall's timing
  let anims: Animation[] = [];
  const stop = () => { clearTimeout(late); anims.forEach((a) => a.cancel()); anims = []; rising = null; };
  // where the chat is drawn now, mid-slide or not
  const shift = () => { const el = wrap(); return el ? new DOMMatrixReadOnly(getComputedStyle(el).transform).m42 : 0; };
  const curve = (e?: string) => (e && CSS.supports("transition-timing-function", e) ? e : "cubic-bezier(.2,0,0,1)");
  const slide = (from: number, to: number, m: ImeRise) => {
    const ms = Math.max(0, m.ms), done = Math.min(ms, Math.max(0, m.at ? Date.now() - m.at : 0)); // the part already played
    anims = [wrap(), composer].flatMap((el) => el
      ? [el.animate([{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }], { duration: ms, delay: -done, easing: curve(m.easing), fill: "forwards" })] : []);
  };
  // the list keeps its top on a resize; the chat moved with its bottom (a list at its end is Timeline's to keep there)
  const scrollWith = (by: number) => {
    const s = pane.querySelector<HTMLElement>(".timeline");
    if (s?.classList.contains("rev")) return; // it scrolls from its end (RevList.tsx): it has moved with it
    if (s && s.scrollHeight - s.scrollTop - s.clientHeight > 1) s.scrollTop += by;
  };

  const off = onImeRise((r) => {
    if (r.by <= 0) { // falling
      fall = r;
      if (rising === null) return; // up and resized: the page grows now, and the resize below slides it down
      const from = shift(); // turned back before it arrived: no resize comes, it slides back from where it is
      stop(); up = null;
      slide(from, 0, r);
      anims[0]?.finished.then(stop, () => {});
      return;
    }
    if (emojiOpen() || !composer.contains(document.activeElement)) return;
    const now = bottom(), from = shift();
    stop();
    rising = up ?? rest;
    // to where the page's bottom will be once resized: the keyboard's top
    slide(from, innerHeight - r.by / devicePixelRatio - now + homeBar(), r);
    anims[0]?.finished.then(() => { late = window.setTimeout(() => { stop(); up = null; }, 500); }, () => {}); // the resize never came
  });
  const ro = new ResizeObserver(() => {
    const now = bottom();
    if (innerWidth !== width || emojiOpen()) { width = innerWidth; stop(); up = null; if (!emojiOpen()) rest = now; return; }
    if (rising !== null) {
      // smaller changes on the way are the gesture bar's inset, not the keyboard's resize
      if (rising - now > 120) { scrollWith(rising - now); stop(); up = now; }
    } else if (up !== null && now - up > 120) {
      const from = shift() + up - now; // a fall still running (down and straight up again): from where it's drawn
      stop();
      // the fall's event comes before this resize, unless the bridge was slow: then the last fall's curve, from now
      slide(from, 0, fall.at && Date.now() - fall.at < 1000 ? fall : { ...fall, at: 0 });
      scrollWith(up - now);
      anims[0]?.finished.then(stop, () => {});
      up = null; rest = now;
    } else if (up !== null) up = now;
    else rest = now;
  });
  ro.observe(pane);

  // said on the touch, before the tap focuses the box: the keyboard starts up right after, and the native side decides
  // then whether to hold the resize. A touch that doesn't end in the box focused takes it back
  const typing = () => !!document.activeElement?.classList.contains("composer-text") && composer.contains(document.activeElement);
  const touch = (e: Event) => {
    if (!(e.target as Element).closest(".composer-text")) return;
    nativeSlideIme(true);
    clearTimeout(unsay);
    unsay = window.setTimeout(() => { if (!typing()) nativeSlideIme(false); }, 1000);
  };
  const focus = (e: FocusEvent) => {
    if (!(e.target as Element).classList.contains("composer-text")) return;
    if (up === null && rising === null) rest = bottom();
    nativeSlideIme(true);
  };
  const blur = () => { clearTimeout(unsay); nativeSlideIme(false); };
  composer.addEventListener("touchstart", touch, { passive: true });
  composer.addEventListener("focusin", focus);
  composer.addEventListener("focusout", blur);
  return () => {
    stop(); clearTimeout(unsay); ro.disconnect(); off(); nativeSlideIme(false);
    composer.removeEventListener("touchstart", touch);
    composer.removeEventListener("focusin", focus); composer.removeEventListener("focusout", blur);
  };
}
