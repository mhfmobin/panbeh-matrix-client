import { t } from "../i18n.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useCall } from "../call.ts";
import { Icon } from "../icons.tsx";
import { useLocked } from "../lock.ts";
import { repeatGate } from "../scan.ts";
import { FramePage, FrameStack } from "./InfoFrame.tsx";
import { useDismiss } from "./useDismiss.ts";

/** The camera over the whole window, reading QR codes. Each code goes to `onCode` once while it's in view; what it means is the
 *  caller's. `paused` keeps the picture but reads nothing (a sheet is open over it: `children`). `fallback`: what to offer when
 *  there's no camera. `handoff`: it's leaving for a chat that slides in over it. jsQR is loaded on open. */
export function QrScan({ hint, noCamera, fallback, paused, handoff, closing: leaving, onCode, onClose, children }: {
  hint: string; noCamera: string; fallback?: ReactNode; paused?: boolean; handoff?: boolean; closing?: boolean;
  onCode: (bytes: Uint8ClampedArray, text: string) => void; onClose: () => void; children?: ReactNode;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(!document.hidden);
  const locked = useLocked(), { active, incoming } = useCall();
  // nobody is looking at it: in the background, under the app lock, or under a ringing or open call (which may want the camera)
  const on = visible && !locked && !(active ? !active.min : incoming);
  const [torch, setTorch] = useState<{ track: MediaStreamTrack; on: boolean } | null>(null); // null = this camera has none
  const [dismissed, close] = useDismiss(onClose, 300);
  const closing = dismissed || !!leaving;
  const latest = useRef({ onCode, paused });
  latest.current = { onCode, paused: paused || closing };
  const gate = useRef(repeatGate());

  useEffect(() => {
    const f = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, []);
  useEffect(() => {
    if (!on) return;
    let live = true, timer = 0, stream: MediaStream | undefined;
    const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const stop = () => stream?.getTracks().forEach((t) => t.stop());
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      } catch {
        if (live) setFailed(true);
        return;
      }
      if (!live) return stop();
      setFailed(false);
      const track = stream.getVideoTracks()[0], v = video.current!;
      if ((track.getCapabilities?.() as { torch?: boolean } | undefined)?.torch) setTorch({ track, on: false });
      v.srcObject = stream;
      await v.play().catch(() => {});
      const jsQR = (await import("jsqr").catch(() => null))?.default;
      if (!live) return;
      if (!jsQR) { stop(); setTorch(null); return setFailed(true); } // offline or just updated: a picture that never reads is worse
      // a timer, not requestAnimationFrame: a few frames a second is plenty, and it keeps the CPU calm
      const scan = () => {
        if (!live) return;
        if (latest.current.paused) gate.current.hold(Date.now());
        else if (v.videoWidth) {
          const k = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
          canvas.width = Math.round(v.videoWidth * k);
          canvas.height = Math.round(v.videoHeight * k);
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const hit = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: "dontInvert" });
          if (hit) {
            const bytes = new Uint8ClampedArray(hit.binaryData);
            if (gate.current.fresh(String.fromCharCode(...bytes), Date.now())) latest.current.onCode(bytes, hit.data);
          }
        }
        timer = window.setTimeout(scan, 150);
      };
      scan();
    })();
    return () => { live = false; clearTimeout(timer); stop(); setTorch(null); };
  }, [on]);

  const flash = () => torch && torch.track.applyConstraints({ advanced: [{ torch: !torch.on } as MediaTrackConstraintSet] })
    .then(() => setTorch({ ...torch, on: !torch.on }), () => setTorch(null));

  return (
    <FrameStack closing={closing} className={handoff ? "scan handoff" : "scan"}>
      <FramePage top={!paused} first onBack={close}>
        {(back) => (
          <>
            <video ref={video} muted playsInline hidden={failed} />{/* always there: the camera may be allowed later */}
            {failed ? (
              <div className="scan-none">
                <span><Icon name="cameraOff" size={36} /></span>
                <p>{noCamera}</p>
                {fallback}
              </div>
            ) : (
              <>
                <div className="scan-aim"><span aria-hidden><i /><i /><i /><i /></span><p>{hint}</p></div>
                {torch && <button className={"scan-flash" + (torch.on ? " on" : "")} aria-pressed={torch.on} onClick={flash} title={t("scan.flash")} aria-label={t("scan.flash")}><Icon name="bolt" size={26} /></button>}
              </>
            )}
            <header className="ti-bar"><button className="icon-btn" data-back onClick={back} aria-label={t("common.back")}><Icon name="back" /></button></header>
          </>
        )}
      </FramePage>
      {children}
    </FrameStack>
  );
}
