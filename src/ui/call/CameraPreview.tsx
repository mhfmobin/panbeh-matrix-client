import { t } from "../../i18n.ts";
import { useEffect, useRef, useState } from "react";
import { loadDevices } from "../../call.ts";
import { pushBack } from "../../back.ts";
import { isNative } from "../../native.ts";
import { Icon } from "../../icons.tsx";

export type Pick = { deviceId?: string; facing?: "user" | "environment" };
export const defaultPick = (): Pick => isNative ? { facing: "user" } : { deviceId: loadDevices().videoinput };

/** Its own camera stream into `video` while `on`; stop() frees the camera (Android lets one user have it). */
export function useCamPreview(pick: Pick, on: boolean) {
  const video = useRef<HTMLVideoElement>(null);
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [failed, setFailed] = useState(false);
  const stream = useRef<MediaStream | undefined>(undefined);
  const stop = () => { stream.current?.getTracks().forEach((x) => x.stop()); stream.current = undefined; };
  useEffect(() => {
    let dead = false;
    stop();
    setFailed(false);
    if (!on) return;
    navigator.mediaDevices.getUserMedia({ video: pick.deviceId ? { deviceId: pick.deviceId } : { facingMode: pick.facing ?? "user" } }).then(async (s) => {
      if (dead) return s.getTracks().forEach((x) => x.stop());
      stream.current = s;
      if (video.current) video.current.srcObject = s;
      setCams((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && d.deviceId));
    }, () => !dead && setFailed(true));
    return () => { dead = true; };
  }, [pick.deviceId, pick.facing, on]);
  useEffect(() => stop, []);
  return { video, failed, cams, stop, current: () => stream.current?.getVideoTracks()[0]?.getSettings().deviceId };
}

/** What the camera sees, before it is shared. Phones choose front or back, computers a camera from a list. Its own stream, stopped before sharing starts. */
export function CameraPreview({ onShare, onClose, onPhone, sharing }: { onShare: (pick: Pick) => Promise<void>; onClose: () => void; onPhone?: () => Promise<void>; sharing?: boolean }) {
  const [phone, setPhone] = useState(!!sharing); // the third choice: the phone's screen (onPhone given = offered)
  const [pick, setPick] = useState<Pick>(defaultPick);
  const [busy, setBusy] = useState(false);
  const { video, failed, cams, stop, current } = useCamPreview(pick, !phone);
  useEffect(() => pushBack(onClose), []);
  const share = async () => {
    setBusy(true);
    stop(); // Android lets one user have the camera
    try { await (phone ? onPhone!() : onShare(pick)); } finally { setBusy(false); }
  };
  const label = phone ? t(sharing ? "call.stopShare" : "call.shareScreen") : t("call.shareVideo");
  const mirror = isNative ? pick.facing === "user" : true;
  return (
    <div className="call-preview" role="dialog" aria-label={t("call.previewTitle")}>
      <header className="call-head">
        <button className="icon-btn" onClick={onClose} title={t("common.close")} aria-label={t("common.close")}><Icon name="close" /></button>
        <b>{t("call.previewTitle")}</b>
      </header>
      {phone ? <p className="call-preview-msg">{t("call.phoneNote")}</p>
        : failed ? <p className="call-preview-msg">{t("call.previewFailed")}</p>
        : <video ref={video} className={mirror ? "mirror" : ""} autoPlay playsInline muted />}
      <CamPick pick={phone ? {} : pick} setPick={(p) => { setPhone(false); setPick(p); }} cams={cams} current={current} />
      {onPhone && <div className="call-preview-pick"><button className={phone ? "on" : ""} onClick={() => setPhone(true)}>{t("call.phoneScreen")}</button></div>}
      <button className="call-preview-share" aria-label={label} disabled={(failed && !phone) || busy} onClick={share}>{busy ? <span className="spinner inline" /> : label}</button>
    </div>
  );
}

/** Front / back on phones, a list on computers. */
export function CamPick({ pick, setPick, cams, current }: { pick: Pick; setPick: (p: Pick) => void; cams: MediaDeviceInfo[]; current: () => string | undefined }) {
  return isNative
    ? <div className="call-preview-pick">
        <button className={pick.facing === "user" ? "on" : ""} onClick={() => setPick({ facing: "user" })}>{t("call.camFront")}</button>
        <button className={pick.facing === "environment" ? "on" : ""} onClick={() => setPick({ facing: "environment" })}>{t("call.camBack")}</button>
      </div>
    : cams.length > 1 ? <select value={pick.deviceId ?? current() ?? ""} onChange={(e) => setPick({ deviceId: e.target.value })} aria-label={t("call.previewTitle")}>
        {cams.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || String(i + 1)}</option>)}
      </select> : null;
}
