/* While a whole screen slides (a chat opening or closing, a settings/info page coming or going), the frosted bars are
   drawn without their blur: :root.moving in styles.css. Blurring them again on every frame of the slide was more than
   phones' GPUs could do in a frame, so the slides stuttered. The class is on from the first slide's start to the end of
   the last one still running. */

const SCREENS = ".sidebar, .main, .ti-stack, .ti-page, .thread-panel";
let watching = false;

export const sliding = () => document.getAnimations().filter((a) => a.playState === "running"
  && (a as CSSTransition).transitionProperty !== "visibility" // a chat drawn ahead and not opened being hidden: nothing moves
  && ((a.effect as KeyframeEffect | null)?.target as Element | null)?.matches(SCREENS));

// a canceled one (a screen closed mid-slide, an element removed) rejects `finished`: allSettled waits for those too
function watch() {
  const live = sliding();
  if (!live.length) { watching = false; document.documentElement.classList.remove("moving"); return; }
  void Promise.allSettled(live.map((a) => a.finished)).then(watch);
}

export function startMotionWatch() {
  const on = (e: Event) => {
    if ((e as TransitionEvent).propertyName === "visibility" || !(e.target as Element).matches?.(SCREENS)) return;
    document.documentElement.classList.add("moving");
    if (!watching) { watching = true; watch(); }
  };
  document.addEventListener("transitionrun", on, true);
  document.addEventListener("animationstart", on, true);
}

/** Resolves once no screen is sliding: work that would take a slide's frames waits for it. */
export const whenStill = (): Promise<void> => {
  const live = sliding();
  return live.length ? Promise.allSettled(live.map((a) => a.finished)).then(whenStill) : Promise.resolve();
};
