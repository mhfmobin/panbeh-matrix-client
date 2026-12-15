import { useEffect, useState, useSyncExternalStore } from "react";

/** How the chat list shows spaces on a wide screen: a sidebar of space avatars ("rail", the default) or one tab per
 *  space beside the built-in folders ("tabs", as on phones). Kept per device in prefs (Settings.tsx), not synced: a laptop
 *  can have the sidebar while the phone keeps tabs. */
export type SpaceLayout = "rail" | "tabs";
const PREFS = "panbeh.prefs", EVENT = "panbeh-prefs";

export const spaceLayout = (): SpaceLayout => {
  try { return JSON.parse(localStorage.getItem(PREFS) ?? "{}").spaceLayout === "tabs" ? "tabs" : "rail"; } catch { return "rail"; }
};

export function setSpaceLayout(v: SpaceLayout) {
  try { localStorage.setItem(PREFS, JSON.stringify({ ...JSON.parse(localStorage.getItem(PREFS) ?? "{}"), spaceLayout: v })); } catch { /* no storage: this session only */ }
  prefsChanged();
}

/** Tell what reads prefs while it is on screen (the chat list) that they changed. */
export const prefsChanged = () => dispatchEvent(new Event(EVENT));

export function useSpaceLayout(): SpaceLayout {
  const [v, setV] = useState(spaceLayout);
  useEffect(() => {
    const on = () => setV(spaceLayout());
    addEventListener(EVENT, on);
    addEventListener("storage", on); // another window of the web app
    return () => { removeEventListener(EVENT, on); removeEventListener("storage", on); };
  }, []);
  return v;
}

/** Wider than a phone: the list and the chat side by side (styles.css' 700px breakpoint). */
const query = (q: string) => {
  const subscribe = (f: () => void) => { const m = matchMedia(q); m.addEventListener("change", f); return () => m.removeEventListener("change", f); };
  return () => useSyncExternalStore(subscribe, () => matchMedia(q).matches);
};
export const useWide = query("(min-width: 701px)");

/** Room for the spaces sidebar: its column (80px) and the chat list's widest (380px) still leave the chat 440px. Narrower,
 *  the sidebar folds away and spaces are tabs, so the chat never gets cramped; keep in step with styles.css' rail width. */
export const RAIL_MIN = 80 + 380 + 440;
export const useRailRoom = query(`(min-width: ${RAIL_MIN}px)`);

/** Whether the account has any spaces, remembered between visits so the column doesn't pop in after the start (the chat list
 *  reports it once synced). With none, the sidebar would hold only Home: it stays folded and the tabs are all there is. */
const HAS = "panbeh.hasSpaces", hasListeners = new Set<() => void>();
let hasSpaces = (() => { try { return localStorage.getItem(HAS) !== "0"; } catch { return true; } })();
export function setHasSpaces(v: boolean) {
  if (v === hasSpaces) return;
  hasSpaces = v;
  try { localStorage.setItem(HAS, v ? "1" : "0"); } catch { /* this session only */ }
  hasListeners.forEach((f) => f());
}
const useHasSpaces = () => useSyncExternalStore((f) => { hasListeners.add(f); return () => { hasListeners.delete(f); }; }, () => hasSpaces);

/** The spaces sidebar is showing: chosen, the window has room for it, and there are spaces to show. */
export const useRailUi = () => { const layout = useSpaceLayout(), room = useRailRoom(), has = useHasSpaces(); return layout === "rail" && room && has; };
