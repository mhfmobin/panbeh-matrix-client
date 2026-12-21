import { t } from "../../i18n.ts";
import { useEffect } from "react";
import { type Room } from "matrix-js-sdk";
import { answer, decline, type Incoming } from "../../call.ts";
import { pushBack } from "../../back.ts";
import { Icon } from "../../icons.tsx";
import { HeadName, RoomAvatar } from "../common.tsx";
import { run, CallBtn, CallBg } from "./parts.tsx";

/** Call waiting: someone else rings while we're in a call. */
export function Waiting({ i }: { i: Incoming }) {
  return (
    <div className="call-waiting" role="alertdialog" aria-label={t("call.incoming")}>
      <RoomAvatar room={i.room} size={40} />
      <div><b>{i.room.name}</b><span>{i.video ? t("call.incomingVideo") : t("call.incomingVoice")}</span></div>
      <button className="call-btn end" onClick={decline} title={t("invite.decline")} aria-label={t("invite.decline")}><Icon name="hangup" size={22} /></button>
      <button className="call-btn ok" onClick={() => run(answer(false))} title={t("call.endAndAnswer")} aria-label={t("call.endAndAnswer")}><Icon name="phone" size={22} /></button>
    </div>
  );
}

export function IncomingCall({ room, video }: { room: Room; video: boolean }) {
  useEffect(() => pushBack(() => { decline(); }), []);
  return (
    <div className="call-screen incoming" role="dialog" aria-label={t("call.incoming")}>
      <CallBg state="ringing" />
      <div className="call-person">
        <div className="call-rings"><RoomAvatar room={room} size={150} /></div>
        <HeadName name={room.name} as="h2" />
        <p>{video ? t("call.incomingVideo") : t("call.incomingVoice")}</p>
      </div>
      {video && <button className="call-pill" onClick={() => run(answer(false))}>{t("call.answer")}</button>}
      <div className="call-controls call-incoming-row">
        <span><CallBtn icon="hangup" label={t("invite.decline")} danger onClick={decline} /><small aria-hidden>{t("invite.decline")}</small></span>
        <span className="answer"><CallBtn icon={video ? "video" : "phone"} label={video ? t("call.answerVideo") : t("call.answer")} ok onClick={() => run(answer(video))} /><small aria-hidden>{video ? t("call.answerVideo") : t("call.answer")}</small></span>
      </div>
    </div>
  );
}
