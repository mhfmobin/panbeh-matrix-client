import { t } from "../../i18n.ts";
import { useRef, useState } from "react";
import { EventType, type Room } from "matrix-js-sdk";
import { allowCalls, client, isDirect } from "../../matrix.ts";
import { call, getCall, openJoin, ourTransport } from "../../call.ts";
import { usePromise } from "../../hooks.ts";
import { useExit } from "../useDismiss.ts";
import { Icon } from "../../icons.tsx";
import { me } from "../common.tsx";
import { loadPrefs } from "../Settings.tsx";
import { alertDialog, confirmDialog } from "../dialog.tsx";
import { run } from "./parts.tsx";

/**
 * Starts a call after ending another one. legacy: a peer-to-peer m.call.* call (DMs only); unset = MatrixRTC, or legacy in a DM
 * when our server has no SFU and developer options are on. MatrixRTC needs power to send m.call.member, which an admin can grant.
 */
export async function start(room: Room, video: boolean, legacy?: boolean) {
  const { active } = getCall();
  if (active && active.room !== room && !(await confirmDialog(t("call.endCurrentQ"), { ok: t("call.endAndCall"), danger: true }))) return;
  legacy ??= loadPrefs().dev && isDirect(room) && !(await ourTransport());
  if (!legacy && !room.currentState.maySendStateEvent(EventType.GroupCallMemberPrefix, me())) {
    if (!room.currentState.maySendStateEvent(EventType.RoomPowerLevels, me())) return alertDialog(t("call.notEnabled"));
    if (!(await confirmDialog(t("call.enableQ")))) return;
    await allowCalls(room.roomId);
  }
  // a group with people in it: the join page first; nothing is opened until Join
  if (!legacy && !isDirect(room) && !(active?.room === room) && client.matrixRTC.getRoomSession(room).memberships.length) return openJoin(room);
  await call(room, video, true, legacy);
}

/** Calls from the chat header: with an SFU, or in a DM with developer options on (legacy calls need none).
 *  legacy: developer options in a DM with an SFU, where an old-style call is picked by hand. */
export function useCalls(room: Room) {
  const sfu = usePromise(ourTransport());
  const dm = isDirect(room), dev = loadPrefs().dev;
  return { ok: !!sfu || (dm && dev), legacy: dm && !!sfu && dev, start: (video: boolean, legacy?: boolean) => run(start(room, video, legacy)) };
}

/** The 📞 in a DM's header; developer options: right-click / long-press picks a legacy call. Video is in the ⋮ menu. */
export function CallButton({ room }: { room: Room }) {
  const calls = useCalls(room);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [menuShown, menuClosing] = useExit(!!menu);
  const lastMenu = useRef(menu);
  if (menu) lastMenu.current = menu;
  const m = menu ?? lastMenu.current;
  if (!calls.ok) return null;
  const pick = calls.legacy ? (e: React.MouseEvent) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); } : undefined;
  return (
    <>
      <button className="icon-btn" onClick={() => calls.start(false)} onContextMenu={pick} title={t("call.voice")} aria-label={t("call.voice")}><Icon name="phone" /></button>
      {menuShown && m && (
        <div className={"chat-menu-backdrop msg-menu-backdrop" + (menuClosing ? " closing" : "")} onClick={() => setMenu(null)}>
          <div className="chat-menu msg-menu" role="menu" style={{ left: Math.max(8, Math.min(m.x - 260, innerWidth - 268)), top: m.y }}>
            <button role="menuitem" onClick={() => { setMenu(null); calls.start(false, false); }}><Icon name="phone" /> {t("call.call")}</button>
            <button role="menuitem" onClick={() => { setMenu(null); calls.start(false, true); }}><Icon name="phone" /> {t("call.legacy")}</button>
          </div>
        </div>
      )}
    </>
  );
}
