import { t } from "../i18n.ts";
import { useMemo, type ReactNode } from "react";
import { renderSVG } from "uqr";
import { Icon } from "../icons.tsx";
import { Sheet } from "./common.tsx";
import { copyMessages } from "./Message.tsx";

/** A matrix.to link as a QR code (always dark on white, so it scans in the dark theme too), with copy and share. */
export function LinkSheet({ title, link, hint, onClose, frame = (title, body) => <Sheet title={title} onClose={onClose}>{body}</Sheet> }:
  { title: string; link: string; hint?: string; onClose: () => void; frame?: (title: string, body: ReactNode) => ReactNode }) {
  const svg = useMemo(() => renderSVG(link, { border: 2 }), [link]);
  return frame(title, <>
      <div className="qr" role="img" aria-label={t("link.qr")} dangerouslySetInnerHTML={{ __html: svg }} />
      <bdi dir="ltr" className="qr-link">{link}</bdi>
      {hint && <p className="muted">{hint}</p>}
      <button className="primary" onClick={() => void copyMessages(link)}><Icon name="copy" size={18} /> {t("common.copyLink")}</button>
      {"share" in navigator && (
        <button className="secondary" onClick={() => navigator.share({ url: link }).catch(() => { /* cancelled */ })}><Icon name="forward" size={18} /> {t("common.share")}</button>
      )}
  </>);
}
