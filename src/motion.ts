/* While a whole screen slides (a chat opening or closing, a settings/info page coming or going), the frosted bars are
   drawn without their blur: :root.moving in styles.css. Blurring them again on every frame of the slide was more than
   phones' GPUs could do in a frame, so the slides stuttered. The class is on from the first slide's start to the end of
   the last one still running. */

const SCREENS = ".sidebar, .main, .ti-stack, .ti-page, .thread-panel";
const active = new Map<Element, Set<string>>();
let moving = false;

export const sliding = () => [...active.keys()];

const keyOf = (e: Event) => e.type === "transitionrun" || e.type === "transitionend" || e.type === "transitioncancel"
  ? "t:" + (e as TransitionEvent).propertyName
  : "a:" + (e as AnimationEvent).animationName;

// Counted from the events themselves: document.getAnimations() flushed styles and scanned the whole page on every
// slide start and end (twice, ~37ms on the test page), stalling the first frame of closing.
function on(e: Event) {
  const el = e.target as Element | null;
  if (!el?.matches?.(SCREENS)) return;
  let keys = active.get(el);
  if (!keys) active.set(el, keys = new Set());
  keys.add(keyOf(e));
  if (!moving) { moving = true; document.documentElement.classList.add("moving"); }
}

// A canceled transition/animation or one whose element was removed ends here too.
function off(e: Event) {
  const el = e.target instanceof Element ? e.target : null;
  if (!el) return;
  const keys = active.get(el);
  if (!keys) return;
  keys.delete(keyOf(e));
  if (!keys.size) active.delete(el);
  if (!active.size && moving) { moving = false; document.documentElement.classList.remove("moving"); }
}

export function startMotionWatch() {
  for (const ev of ["transitionrun", "transitionend", "transitioncancel"]) document.addEventListener(ev, ev === "transitionrun" ? on : off, true);
  for (const ev of ["animationstart", "animationend", "animationcancel"]) document.addEventListener(ev, ev === "animationstart" ? on : off, true);
}
