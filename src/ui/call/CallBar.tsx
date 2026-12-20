import { t } from "../../i18n.ts";
import { type Room } from "matrix-js-sdk";
import { MatrixRTCSessionEvent } from "matrix-js-sdk/lib/matrixrtc/index.js";
import { client } from "../../matrix.ts";
import { call, minimize, useCall } from "../../call.ts";
import { useTick } from "../../hooks.ts";
import { fmtDuration } from "../../logic.ts";
import { Icon } from "../../icons.tsx";
import { run, useClock } from "./parts.tsx";
import { start } from "./start.tsx";

/** Thin bar under the header: back to a minimized call, or join the one going on in this room. */
export function CallBar({ room }: { room?: Room }) {
  const { active } = useCall();
  const session = room ? client.matrixRTC.getRoomSession(room) : undefined;
  useTick(session, [MatrixRTCSessionEvent.MembershipsChanged]);
  const now = useClock(!!active?.since);
  if (active?.min) return (
    <button className="call-bar" onClick={() => minimize(false)}>
      <Icon name="phone" size={18} /> <b>{active.room.name}</b>
      <span>{active.since ? fmtDuration(now - active.since) : t("boot.connecting")}</span>
    </button>
  );
  if (!room || active || !session?.memberships.length) return null;
  return (
    <button className="call-bar" onClick={() => run(start(room, false, false))}>
      <Icon name="phone" size={18} /> <b>{t("call.ongoing")}</b>
      <span>{t("call.peopleJoin", { count: new Set(session.memberships.map((m) => m.userId)).size })}</span>
    </button>
  );
}
