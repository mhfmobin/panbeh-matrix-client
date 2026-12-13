import { t } from "../i18n.ts";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { pushBack } from "../back.ts";
import { cancelSpeechDownload, downloadSpeech, speechDownloadPercent, watchSpeechDownload, type SpeechPack } from "../speech.ts";

/** A download's size in MB. */
export const speechMB = (bytes: number) => Math.round(bytes / 1e6);

/** The packs' download (one after the other), with its progress and a cancel button. Resolves true once the first
 *  (the speech) is on the device: a later one that fails (language detection) doesn't stop voice typing. */
export function downloadSpeechPacks(packs: SpeechPack[]): Promise<boolean> {
  return new Promise((resolve) => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const done = (ok: boolean) => { root.unmount(); host.remove(); resolve(ok); };
    root.render(<Download packs={packs} done={done} />);
  });
}

function Download({ packs, done }: { packs: SpeechPack[]; done: (ok: boolean) => void }) {
  const total = packs.reduce((n, p) => n + p.bytes, 0) || 1;
  // each pack's share of the whole, by size
  const overall = () => Math.floor(packs.reduce((n, p) => n + (speechDownloadPercent(p.id) ?? (finished.has(p.id) ? 100 : 0)) * p.bytes, 0) / total);
  const [finished] = useState(() => new Set<string>());
  const [pct, setPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const unwatch = watchSpeechDownload(() => { if (live) setPct(overall()); });
    const [first, ...rest] = packs;
    const all = [downloadSpeech(first.id).then(() => { finished.add(first.id); }),
      ...rest.map((p) => downloadSpeech(p.id).then(() => { finished.add(p.id); }, () => {}))];
    all[0].then(() => Promise.all(all)).finally(unwatch).then(() => live && done(true), (e: Error) => {
      if (!live) return;
      for (const p of rest) void cancelSpeechDownload(p.id);
      if (e?.message === "cancelled") done(false);
      else setError(e?.message || String(e));
    });
    return () => { live = false; unwatch(); };
  }, []);
  const cancel = () => { if (error) done(false); else for (const p of packs) void cancelSpeechDownload(p.id); }; // the download's rejection closes it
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
