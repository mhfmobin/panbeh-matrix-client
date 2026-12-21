import { t } from "../../i18n.ts";
import { useEffect, useState } from "react";
import type { Room } from "matrix-js-sdk";
import { MatrixRTCSessionEvent } from "matrix-js-sdk/lib/matrixrtc/index.js";
import { client } from "../../matrix.ts";
import { call, closeJoin } from "../../call.ts";
import { useTick } from "../../hooks.ts";
import { num } from "../../logic.ts";
import { pushBack } from "../../back.ts";
import { Icon } from "../../icons.tsx";
import { Avatar, me } from "../common.tsx";
import { run, CallBtn } from "./parts.tsx";
import { CamPick, defaultPick, useCamPreview, type Pick } from "./CameraPreview.tsx";
import { isNative } from "../../native.ts";

const KEY = "panbe.callJoin";
const load = (): { mic: boolean; cam: boolean } => { try { return { mic: false, cam: false, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }; } catch { return { mic: false, cam: false }; } };
const FACES = 5;

/** The page before a group call you can join: who is in, your camera and microphone, one button. Nothing is opened in Matrix until it's pressed. */
export function JoinCall({ room }: { room: Room }) {
  const [sw, setSw] = useState(load);
  const [pick, setPick] = useState<Pick>(defaultPick);
  const [busy, setBusy] = useState(false);
  const session = client.matrixRTC.getRoomSession(room);
  useTick(session, [MatrixRTCSessionEvent.MembershipsChanged]);
  useEffect(() => pushBack(closeJoin), []);
  const { video, failed, cams, stop, current } = useCamPreview(pick, sw.cam);
  const set = (p: Partial<typeof sw>) => { const n = { ...sw, ...p }; setSw(n); try { localStorage.setItem(KEY, JSON.stringify(n)); } catch { /* not remembered */ } };
  const ids = [...new Set(session.memberships.map((m) => m.userId))];
  const go = async () => {
    setBusy(true);
    stop(); // Android lets one user have the camera
    try { await call(room, sw.cam, true, false, sw); } finally { setBusy(false); }
  };
  const mine = room.getMember(me());
  const live = sw.cam && !failed;
  return (
    <div className="call-screen call-join" role="dialog" aria-label={t("call.joinTitle")}>
      <header className="call-head">
        <button className="icon-btn" onClick={closeJoin} title={t("common.close")} aria-label={t("common.close")}><Icon name="close" /></button>
        <div className="call-top-mid"><b>{room.name}</b><span>{ids.length ? t("call.inCall", { count: num(ids.length) }) : t("call.joinNobody")}</span></div>
      </header>
      <div className="call-join-body">
        <div className="call-join-me">
          {live ? <video ref={video} className={!isNative || pick.facing === "user" ? "mirror" : ""} autoPlay playsInline muted />
            : <Avatar mxc={mine?.getMxcAvatarUrl()} name={mine?.name ?? me()} id={me()} size={112} />}
          {sw.cam && failed && <p className="call-preview-msg">{t("call.previewFailed")}</p>}
        </div>
        {sw.cam && <CamPick pick={pick} setPick={setPick} cams={cams} current={current} />}
        {ids.length > 0 && <div className="call-join-faces">
          {ids.slice(0, FACES).map((id) => { const m = room.getMember(id); return (
            <div key={id}><Avatar mxc={m?.getMxcAvatarUrl()} name={m?.name ?? id} id={id} size={48} /><span>{m?.name ?? id}</span></div>); })}
          {ids.length > FACES && <div><i className="call-join-more">+{num(ids.length - FACES)}</i></div>}
        </div>}
        <div className="call-join-sw">
          <span><CallBtn icon={sw.mic ? "mic" : "micOff"} label={t("call.mic")} on={!sw.mic} onClick={() => set({ mic: !sw.mic })} /><small aria-hidden>{t("call.lbl.mute")}</small></span>
          <span><CallBtn icon={sw.cam ? "video" : "videoOff"} label={t("composer.camera")} on={!sw.cam} onClick={() => set({ cam: !sw.cam })} /><small aria-hidden>{t("call.lbl.video")}</small></span>
        </div>
      </div>
      <button className="call-preview-share call-join-go" disabled={busy} onClick={() => run(go())}>
        {busy ? <span className="spinner inline" /> : t(ids.length ? "call.join" : "call.startCall")}
      </button>
    </div>
  );
}
