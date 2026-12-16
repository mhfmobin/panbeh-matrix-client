import { t } from "../i18n.ts";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { EventTimeline, type MatrixEvent, type Room } from "matrix-js-sdk";
import { isCallStart, usePromise } from "../hooks.ts";
import { callWhen, fmtDuration, groupCalls, num, type CallEntry } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { client, isDirect } from "../matrix.ts";
import { trimmedLeft } from "../trimReplay.ts";
import { ourTransport } from "../call.ts";
import { callInfo, errText, me, RoomAvatar } from "./common.tsx";
import { alertDialog } from "./dialog.tsx";
import { start } from "./Call.tsx";
import { Bar, FramePage, FrameStack, Scroll } from "./InfoFrame.tsx";
import { useDismiss } from "./useDismiss.ts";
import { useSlider } from "./useSlider.ts";
import { loadPrefs } from "./Settings.tsx";

type Row = CallEntry & { ev: MatrixEvent; room: Room; duration: number; text: string };

const KIND = (video: boolean) => video ? t("calls.video") : t("calls.voice");
const CALL = (video: boolean) => video ? t("call.video") : t("call.voice");

/** Every 1:1 call in what's loaded of each chat, newest first. */
// ponytail: only what's in memory (recent history, plus whatever was scrolled back to); keep our own log if older calls matter
function callsIn(rooms: Room[]): Row[] {
  return rooms.flatMap((room) => room.getLiveTimeline().getEvents().filter(isCallStart).flatMap((ev): Row[] => {
    const i = callInfo(ev);
    if (!i || i.outcome.state === "ringing") return [];
    const out = ev.getSender() === me(), missed = i.outcome.state === "missed" || i.outcome.state === "declined";
    const what = out ? (missed ? t("calls.unanswered") : t("calls.outgoing")) : (i.outcome.state === "declined" ? t("calls.declined") : missed ? t("calls.missed") : t("calls.incoming"));
    return [{ ev, room, roomId: room.roomId, ts: ev.getTs(), out, video: i.video, missed: missed && !out, duration: i.outcome.duration ?? 0, text: t("calls.row", { what, kind: KIND(i.video) }) }];
  })).sort((x, y) => y.ts - x.ts);
}

/** The calls page, framed like Settings. A tap on a row opens the chat, the button calls back. */
export function CallsPage({ rooms, onSelect, onClose }: { rooms: Room[]; onSelect: (roomId: string) => void; onClose: () => void }) {
  const [closing, close] = useDismiss(onClose, 300);
  const [missedOnly, setMissedOnly] = useState(false);
  const tabs = useSlider<HTMLElement>();
  const sfu = usePromise(ourTransport()), dev = loadPrefs().dev; // the chat header's rule for its call button (useCalls)
  useEffect(() => { // a chat opened any way (a row, a notification, Ctrl+K) isn't left hidden behind the page
    addEventListener("hashchange", close);
    return () => removeEventListener("hashchange", close);
  }, [close]);
  // a start loads only each chat's last message (trimReplay.ts): bring back the rest of the one-to-one chats' saved history,
  // from memory, or their older calls are missing here
  const [, setLoaded] = useState(0);
  useEffect(() => {
    let gone = false;
    void (async () => {
      for (const room of rooms.filter(isDirect)) {
        const tl = room.getLiveTimeline(), limit = trimmedLeft(room.roomId, tl.getPaginationToken(EventTimeline.BACKWARDS));
        if (!limit || gone) continue;
        await client.paginateEventTimeline(tl, { backwards: true, limit }).catch(console.warn);
        await Promise.all(tl.getEvents().map((e) => client.decryptEventIfNeeded(e).catch(() => {})));
        if (!gone) setLoaded((n) => n + 1); // history paged in redraws nothing by itself (hooks.ts listSees)
      }
    })();
    return () => { gone = true; };
  }, [rooms.length]); // rooms is a new array each draw; its length changes once the chats are in
  const rows = groupCalls(callsIn(rooms)).filter((r) => !missedOnly || r.missed);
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
              {!rows.length ? <p className="empty-list calls-empty">{missedOnly ? t("calls.noMissed") : t("calls.none")}</p> : (
                <div className="ti-card calls-card">
                  {rows.map((r) => (
                    <div key={r.ev.getId()} className="call-row">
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
                      {(sfu || (dev && isDirect(r.room))) && <button className="icon-btn" onClick={() => start(r.room, r.video).catch((e) => alertDialog(errText(e)))}
                        title={CALL(r.video)} aria-label={t("calls.callWith", { call: CALL(r.video), name: r.room.name })}><Icon name={r.video ? "video" : "phone"} size={22} /></button>}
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
