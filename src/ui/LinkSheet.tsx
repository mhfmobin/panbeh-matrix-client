import { t } from "../i18n.ts";
import { useMemo } from "react";
import { renderSVG } from "uqr";
import { Icon } from "../icons.tsx";
import { Avatar } from "./common.tsx";
import { copyMessages } from "./Message.tsx";

/** Whose link it is. `id` picks the avatar's colour; `sub` is the address under the name. */
export type LinkWho = { id: string; name: string; sub?: string; mxc?: string | null };

/** The body of a matrix.to link's page: its QR code on a card (always dark on white, so it scans in the dark theme too), then copy and share. */
export function LinkSheet({ who, link, hint, onScan }: { who: LinkWho; link: string; hint?: string; onScan?: () => void }) {
  const svg = useMemo(() => renderSVG(link, { border: 0, ecc: "H" }), [link]); // H: survives the avatar over its middle
  return (
    <>
      <div className="lk-card">
        <div className="lk-code">
          <div role="img" aria-label={t("link.qr")} dangerouslySetInnerHTML={{ __html: svg }} />
          <span className="lk-mid" aria-hidden><Avatar mxc={who.mxc} name={who.name} id={who.id} size={48} /></span>
        </div>
        <b dir="auto">{who.name}</b>
        {who.sub && <small dir="ltr">{who.sub}</small>}
      </div>
      <div className="ti-card lk-link">
        <button className="ti-row" onClick={() => void copyMessages(link)}>
          <Icon name="link" size={22} /><span><b><bdi dir="ltr">{link}</bdi></b><small>{t("common.copyLink")}</small></span><Icon name="copy" size={20} />
        </button>
      </div>
      {hint && <p className="muted">{hint}</p>}
      {"share" in navigator && (
        <button className="pill-btn primary" onClick={() => navigator.share({ url: link }).catch(() => { /* cancelled */ })}><Icon name="forward" /> {t("common.share")}</button>
      )}
      {onScan && <button className="pill-btn" onClick={onScan}><Icon name="camera" /> {t("scan.title")}</button>}
    </>
  );
}
