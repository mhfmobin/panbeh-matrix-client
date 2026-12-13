import { useRef, type MouseEvent, type TouchEvent } from "react";

const LONG_PRESS = 500;

/** Once our hold has fired, the system's own long-press (Android's Paste/selection on whatever is now under the finger,
 *  e.g. the search field the hold just opened) is swallowed until the finger lifts. */
function swallowNativeHold() {
  const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); }; // nothing our hold opened hears it (the tone picker's backdrop closes on it)
  const done = () => setTimeout(() => { removeEventListener("contextmenu", stop, true); removeEventListener("touchend", done, true); removeEventListener("touchcancel", done, true); });
  addEventListener("contextmenu", stop, true);
  addEventListener("touchend", done, true);
  addEventListener("touchcancel", done, true);
}

/** Right-click or a held finger calls `onMenu` (none = no menu). Wrap the row's onClick in `click` so the tap that ends a
 *  long-press doesn't also open the row. iOS Safari fires no contextmenu on long-press, hence the touch timer. */
export function useLongPress(onMenu?: (x: number, y: number) => void) {
  const press = useRef<{ timer: number; fired: boolean } | null>(null);
  const cancel = () => { if (press.current) clearTimeout(press.current.timer); };
  return {
    click: (fn: () => void) => () => { if (press.current?.fired) press.current = null; else fn(); },
    handlers: onMenu ? {
      onContextMenu: (e: MouseEvent) => { e.preventDefault(); cancel(); onMenu(e.clientX, e.clientY); },
      onTouchStart: (e: TouchEvent) => {
        const { clientX: x, clientY: y } = e.touches[0];
        cancel();
        press.current = { fired: false, timer: window.setTimeout(() => { press.current!.fired = true; swallowNativeHold(); onMenu(x, y); }, LONG_PRESS) };
      },
      onTouchMove: cancel,
      onTouchEnd: cancel,
    } : {},
  };
}
