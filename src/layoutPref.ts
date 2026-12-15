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

/** Wider than a phone: the list and the chat side by side (styles.css' 700px breakpoint), where the sidebar can show. */
const WIDE = "(min-width: 701px)";
const subscribe = (f: () => void) => { const m = matchMedia(WIDE); m.addEventListener("change", f); return () => m.removeEventListener("change", f); };
export const useWide = () => useSyncExternalStore(subscribe, () => matchMedia(WIDE).matches);

/** The spaces sidebar is showing: chosen, and the window is wide enough for it. */
export const useRailUi = () => { const layout = useSpaceLayout(), wide = useWide(); return layout === "rail" && wide; };
