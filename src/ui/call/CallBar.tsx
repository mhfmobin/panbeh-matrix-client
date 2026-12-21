import { t } from "../../i18n.ts";
import { type Room } from "matrix-js-sdk";
import { MatrixRTCSessionEvent } from "matrix-js-sdk/lib/matrixrtc/index.js";
import { client } from "../../matrix.ts";
import { hangup, minimize, myMedia, toggleMic, useCall } from "../../call.ts";
import { useTick } from "../../hooks.ts";
import { fmtDuration } from "../../logic.ts";
import { Icon } from "../../icons.tsx";
import { run, useClock } from "./parts.tsx";
import { start } from "./start.tsx";

/** Thin bar under the header: back to a minimized call, or join the one going on in this room. */
export function CallBar({ room }: { room?: Room }) {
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
          <span>{active.since ? fmtDuration(now - active.since) : t("boot.connecting")}</span>
        </button>
        <button className="call-bar-btn" onClick={() => run(toggleMic())} title={t("call.mic")} aria-label={t("call.mic")} aria-pressed={!mic}><Icon name={mic ? "mic" : "micOff"} size={18} /></button>
        <button className="call-bar-btn" onClick={() => run(hangup())} title={t("call.end")} aria-label={t("call.end")}><Icon name="hangup" size={18} /></button>
      </div>
    );
  }
  if (!room || active || !session?.memberships.length) return null;
  return (
    <button className="call-bar" onClick={() => run(start(room, false, false))}>
      <Icon name="phone" size={18} /> <b>{t("call.ongoing")}</b>
      <span>{t("call.peopleJoin", { count: new Set(session.memberships.map((m) => m.userId)).size })}</span>
    </button>
  );
}
