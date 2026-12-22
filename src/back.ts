import { App } from "@capacitor/app";
import { isNative, onBackSwipe } from "./native.ts";

// Android back button (iOS: a swipe from the edge): a LIFO of handlers for things that are open, then Esc for overlays we don't track,
// then "leave the chat" (hash), then low-priority handlers (e.g. sidebar folder/archive), else minimize.
type Handler = () => boolean | void; // false = not consumed
const normal: Handler[] = [], low: Handler[] = [];

/** Register a back handler (newest first). Returns unregister. */
export function pushBack(fn: Handler, opts?: { low?: boolean }) {
  const s = opts?.low ? low : normal;
  s.push(fn);
  return () => { const i = s.lastIndexOf(fn); if (i >= 0) s.splice(i, 1); };
}

export const OVERLAY = "[role=dialog], [role=menu], [role=listbox], .composer-mode:not(.leaving), .select-bar";
/** Whether a menu, sheet, reply bar or selection is open: back closes that first. */
const openOverlays = () => [...document.querySelectorAll(OVERLAY)].filter((el) => !el.closest("[hidden]")); // a hidden composer (search mode) has no reply bar to close
export const overlayOpen = () => openOverlays().length > 0;
const run = (s: Handler[]) => { for (let i = s.length - 1; i >= 0; i--) if (s[i]() !== false) return true; return false; };

/** true if something consumed the press. */
export function goBack(): boolean {
  if (run(normal)) return true;
  const ov = openOverlays();
  if (ov.length) {
    // Esc handlers live on the overlay or its field; with focus elsewhere (body, a button) aim at the topmost overlay
    const a = document.activeElement;
    const top = ov[ov.length - 1];
    // the composer's reply/edit bar and @ list close from its text box's keydown
    const field = top.closest(".composer")?.querySelector(".composer-text");
    const to = field ?? (a && a !== document.body && top.contains(a) ? a : top);
    to.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return true;
  }
  if (location.hash) { location.hash = ""; return true; }
  return run(low);
}

export function startBackButton() {
  if (!isNative) return () => {};
  const h = App.addListener("backButton", () => { if (!goBack()) App.minimizeApp(); });
  const off = onBackSwipe(() => void goBack()); // nothing left to close: it does nothing, as iOS apps don't minimize
  return () => { h.then((x) => x.remove()); off(); };
}

(window as unknown as { __panbehBack: unknown }).__panbehBack = goBack; // for testing
