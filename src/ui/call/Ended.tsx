import { useEffect } from "react";
import { t } from "../../i18n.ts";
import { dismissEnded, keepEnded, type Ended } from "../../call.ts";
import { fmtDuration } from "../../logic.ts";
import { pushBack } from "../../back.ts";
import { HeadName, RoomAvatar } from "../common.tsx";
import { ENDED_MS } from "../../callView.ts";
import { CallBg, CallBtn } from "./parts.tsx";
import { start } from "./start.tsx";
import { run } from "./parts.tsx";

/** Why a one-on-one call ended, for 2 s; a touch keeps it so "call again" can be reached. */
export function EndedCall({ e }: { e: Ended }) {
  useEffect(() => pushBack(() => { dismissEnded(); }), []);
  return (
    <div className="call-screen call-ended" role="status" onPointerDown={keepEnded}>
      <CallBg state="ringing" />
      <div className="call-person">
        <div className="call-rings"><RoomAvatar room={e.room} size={150} /></div>
        <HeadName name={e.room.name} as="h2" />
        <p>{t(`call.end.${e.reason}`)}{e.reason === "ended" && e.duration ? " · " + fmtDuration(e.duration) : ""}</p>
      </div>
      <div className="call-controls call-incoming-row">
        <span><CallBtn icon="close" label={t("common.close")} onClick={dismissEnded} /><small aria-hidden>{t("common.close")}</small></span>
        <span><CallBtn icon={e.video ? "video" : "phone"} label={t("call.again")} ok onClick={() => { dismissEnded(); run(start(e.room, e.video, e.legacy)); }} /><small aria-hidden>{t("call.again")}</small></span>
      </div>
      <i className="call-ended-bar" style={{ animationDuration: ENDED_MS + "ms" }} />
    </div>
  );
}
