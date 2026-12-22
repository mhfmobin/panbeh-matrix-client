import { t } from "../../i18n.ts";
import { useRef } from "react";
import { useExit } from "../useDismiss.ts";
import { type Room } from "matrix-js-sdk";
import { MatrixRTCSessionEvent } from "matrix-js-sdk/lib/matrixrtc/index.js";
import { client } from "../../matrix.ts";
import { hangup, minimize, myMedia, toggleMic, useCall } from "../../call.ts";
import { useTick } from "../../hooks.ts";
import { Icon } from "../../icons.tsx";
import { Avatar, bdi } from "../common.tsx";
import { tilesOf } from "./Tile.tsx";
import { run, useClock, callStatus } from "./parts.tsx";
import { start } from "./start.tsx";

/** Thin bar under the header: back to a minimized call, or join the one going on in this room. */
export function CallBar({ room }: { room?: Room }) {
  const bar = useBar(room);
  const [shown, closing] = useExit(!!bar, 220);
  const last = useRef(bar);
  if (bar) last.current = bar;
  if (!shown || !last.current) return null;
  return <div className={"call-bar-wrap" + (closing ? " closing" : "")}><div>{last.current}</div></div>;
}

function useBar(room?: Room) {
  const { active, ended } = useCall();
  const session = room ? client.matrixRTC.getRoomSession(room) : undefined;
  useTick(session, [MatrixRTCSessionEvent.MembershipsChanged]);
  const now = useClock(!!active?.since);
  if (ended?.min && !active) return <div className="call-bar" role="status"><Icon name="phone" size={18} /> <b>{ended.room.name}</b><span>{t(`call.end.${ended.reason}`)}</span></div>;
  if (active?.min) {
    const mic = myMedia(active).mic;
    return (
      <div className="call-bar">
        <button className="call-bar-main" onClick={() => minimize(false)}>
          <Icon name="phone" size={18} /> <b>{active.room.name}</b>
          <span>{callStatus(active, now, !!tilesOf(active).others)}</span>
        </button>
        <button className="call-bar-btn" onClick={() => run(toggleMic())} title={t("call.mic")} aria-label={t("call.mic")} aria-pressed={!mic}><Icon name={mic ? "mic" : "micOff"} size={18} /></button>
        <button className="call-bar-btn" onClick={() => run(hangup())} title={t("call.end")} aria-label={t("call.end")}><Icon name="hangup" size={18} /></button>
      </div>
    );
  }
  if (!room || active || !session?.memberships.length) return null;
  const ids = [...new Set(session.memberships.map((m) => m.userId))];
  const who = ids.map((id) => ({ id, name: room.getMember(id)?.name ?? id, mxc: room.getMember(id)?.getMxcAvatarUrl() }));
  const [a, b, c] = who.map((w) => bdi(w.name));
  const names = ids.length === 1 ? t("call.whoSolo", { a }) : ids.length === 2 ? t("call.whoTwo", { a, b }) : ids.length === 3 ? t("call.whoThree", { a, b, c }) : t("call.whoMore", { a, b, count: ids.length - 2 });
  return (
    <button className="call-bar" onClick={() => run(start(room, false, false))}>
      <i className="call-bar-faces">{who.slice(0, 3).map((w) => <Avatar key={w.id} mxc={w.mxc} name={w.name} id={w.id} size={26} />)}</i>
      <b>{names}</b>
      <span className="call-bar-join">{t("call.join")}</span>
    </button>
  );
}
