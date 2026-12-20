import { t } from "../../i18n.ts";
import { useEffect } from "react";
import { type Room } from "matrix-js-sdk";
import { answer, call, decline, type Incoming } from "../../call.ts";
import { pushBack } from "../../back.ts";
import { Icon } from "../../icons.tsx";
import { RoomAvatar } from "../common.tsx";
import { run, CallBtn } from "./parts.tsx";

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
      <div className="call-who">
        <RoomAvatar room={room} size={112} />
        <h2>{room.name}</h2>
        <span>{video ? t("call.incomingVideo") : t("call.incomingVoice")}</span>
      </div>
      <div className="call-controls">
        <CallBtn icon="hangup" label={t("invite.decline")} danger onClick={decline} />
        <CallBtn icon="phone" label={t("call.answer")} ok onClick={() => run(answer(false))} />
        {video && <CallBtn icon="video" label={t("call.answerVideo")} ok onClick={() => run(answer(true))} />}
      </div>
    </div>
  );
}
