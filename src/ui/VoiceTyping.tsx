import { t } from "../i18n.ts";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { pushBack } from "../back.ts";
import { cancelSpeechDownload, downloadSpeech, speechDownloadPercent, watchSpeechDownload } from "../speech.ts";

/** The model's download size in MB. */
export const speechMB = (bytes: number) => Math.round(bytes / 1e6);

/** The model download, with its progress and a cancel button. Resolves true once it's on the phone. */
export function downloadSpeechModel(): Promise<boolean> {
  return new Promise((resolve) => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const done = (ok: boolean) => { root.unmount(); host.remove(); resolve(ok); };
    root.render(<Download done={done} />);
  });
}

function Download({ done }: { done: (ok: boolean) => void }) {
  const [pct, setPct] = useState(speechDownloadPercent() ?? 0);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const unwatch = watchSpeechDownload((p) => { if (p !== null) setPct(p); });
    downloadSpeech().finally(unwatch).then(() => live && done(true), (e: Error) => {
      if (!live) return;
      if (e?.message === "cancelled") done(false);
      else setError(e?.message || String(e));
    });
    return () => { live = false; unwatch(); };
  }, []);
  const cancel = () => { if (error) done(false); else void cancelSpeechDownload(); }; // the download's rejection closes it
  useEffect(() => pushBack(() => { cancel(); }), [error]);
  return (
    <div className="modal-backdrop">
      <div className="modal speech-download" role="dialog" aria-modal="true" aria-label={t("dictate.downloading")}>
        <p>{error ? t("dictate.downloadFailed") : t("dictate.downloading")}</p>
        {error ? <small className="muted" dir="ltr">{error}</small> : (
          <div className="speech-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <i style={{ width: pct + "%" }} />
          </div>
        )}
        {!error && <small className="muted">{t("poll.pct", { n: pct })}</small>}
        <div className="modal-actions">
          <button className={error ? "primary" : undefined} onClick={cancel}>{error ? t("common.ok") : t("common.cancel")}</button>
        </div>
      </div>
    </div>
  );
}
