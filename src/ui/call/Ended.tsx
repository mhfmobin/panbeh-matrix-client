import { t } from "../../i18n.ts";
import { call, dismissEnded, type Ended } from "../../call.ts";
import { fmtDuration } from "../../logic.ts";
import { RoomAvatar } from "../common.tsx";

// plain for now: the Telegram layout with "call again" comes with the incoming screen
export function EndedCall({ e }: { e: Ended }) {
  return (
    <div className="call-screen incoming call-ended" role="status" onClick={dismissEnded}>
      <div className="call-who">
        <RoomAvatar room={e.room} size={112} />
        <h2>{e.room.name}</h2>
        <span>{t(`call.end.${e.reason}`)}{e.reason === "ended" && e.duration ? " · " + fmtDuration(e.duration) : ""}</span>
      </div>
    </div>
  );
}
