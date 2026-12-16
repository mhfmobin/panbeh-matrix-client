import { t } from "../i18n.ts";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Room } from "matrix-js-sdk";
import { usePromise } from "../hooks.ts";
import { callState, callWhen, fmtDuration, groupCalls, num, type CallEntry, type CallRecord } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { client, isDirect } from "../matrix.ts";
import { refreshCalls, useCallLog } from "../callLog.ts";
import { ourTransport } from "../call.ts";
import { errText, RoomAvatar } from "./common.tsx";
import { alertDialog } from "./dialog.tsx";
import { start } from "./Call.tsx";
import { Bar, FramePage, FrameStack, Scroll } from "./InfoFrame.tsx";
import { useDismiss } from "./useDismiss.ts";
import { useSlider } from "./useSlider.ts";
import { loadPrefs } from "./Settings.tsx";

type Row = CallEntry & { key: string; room: Room; duration: number; text: string };

const KIND = (video: boolean) => video ? t("calls.video") : t("calls.voice");
const CALL = (video: boolean) => video ? t("call.video") : t("call.voice");

/** The call log's records as rows: the chats this device still knows, newest first; a call still ringing isn't listed yet. */
function rowsOf(log: CallRecord[], now = Date.now()): Row[] {
  return log.flatMap((r): Row[] => {
    const room = client.getRoom(r.roomId), state = callState(r, now);
    if (!room || room.isSpaceRoom() || room.getMyMembership() === "invite" || state === "ringing") return [];
    const missed = state === "missed" || state === "declined";
    const what = r.out ? (missed ? t("calls.unanswered") : t("calls.outgoing")) : (state === "declined" ? t("calls.declined") : missed ? t("calls.missed") : t("calls.incoming"));
    return [{ key: r.key, room, roomId: r.roomId, ts: r.ts, out: r.out, video: r.video, missed: missed && !r.out, duration: r.duration ?? 0, text: t("calls.row", { what, kind: KIND(r.video) }) }];
  });
}

/** The calls page, framed like Settings, listing the call log (callLog.ts). A tap on a row opens the chat, the button calls back. */
export function CallsPage({ onSelect, onClose }: { onSelect: (roomId: string) => void; onClose: () => void }) {
  const [closing, close] = useDismiss(onClose, 300);
  const [missedOnly, setMissedOnly] = useState(false);
  const tabs = useSlider<HTMLElement>();
  const sfu = usePromise(ourTransport()), dev = loadPrefs().dev; // the chat header's rule for its call button (useCalls)
  useEffect(() => { // a chat opened any way (a row, a notification, Ctrl+K) isn't left hidden behind the page
    addEventListener("hashchange", close);
    return () => removeEventListener("hashchange", close);
  }, [close]);
  useEffect(() => { void refreshCalls().catch(() => {}); }, []); // the background service may have added calls since
  const log = useCallLog();
  const rows = groupCalls(rowsOf(log ?? [])).filter((r) => !missedOnly || r.missed);
  return (
    <>
      {createPortal(<div className={"st-backdrop" + (closing ? " closing" : "")} onClick={close} />, document.body)}
      <FrameStack closing={closing} className="st">
        <FramePage top first onBack={close}>{(back) => <>
          <Bar nav={{ back }} title={t("calls.title")} centred />
          <Scroll>
            <div className="calls-body">
              <nav className="ti-tabs" role="tablist" ref={tabs} data-pill>
                <button role="tab" aria-selected={!missedOnly} className={missedOnly ? "" : "on"} onClick={() => setMissedOnly(false)}>{t("folder.all")}</button>
                <button role="tab" aria-selected={missedOnly} className={missedOnly ? "on" : ""} onClick={() => setMissedOnly(true)}>{t("calls.missedTab")}</button>
              </nav>
              {!log ? null : !rows.length ? <p className="empty-list calls-empty">{missedOnly ? t("calls.noMissed") : t("calls.none")}</p> : (
                <div className="ti-card calls-card">
                  {rows.map((r) => (
                    <div key={r.key} className="call-row">
                      <button className="room-item" onClick={() => { onSelect(r.roomId); close(); }}>
                        <RoomAvatar room={r.room} size={48} />
                        <span className="room-item-body">
                          <span className="room-item-top"><span className="room-name" dir="auto">{r.room.name}</span></span>
                          <span className="room-item-bottom"><span className="room-preview">
                            <span className={"call-dir" + (r.out ? "" : " in") + (r.missed ? " red" : "")} role="img" aria-label={r.text}><Icon name="arrow" size={15} /></span>
                            <span>{r.count > 1 && `(${num(r.count)}) `}{callWhen(r.ts)}{r.count === 1 && r.duration > 0 && ` · ${fmtDuration(r.duration)}`}</span>
                          </span></span>
                        </span>
                      </button>
                      {sfu || (dev && isDirect(r.room))
                        ? <button className="icon-btn" onClick={() => start(r.room, r.video).catch((e) => alertDialog(errText(e)))}
                          title={CALL(r.video)} aria-label={t("calls.callWith", { call: CALL(r.video), name: r.room.name })}><Icon name={r.video ? "video" : "phone"} size={22} /></button>
                        : <span className="call-kind" aria-hidden><Icon name={r.video ? "video" : "phone"} size={22} /></span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="ti-gap" />
          </Scroll>
        </>}</FramePage>
      </FrameStack>
    </>
  );
}
