import { useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { t } from "../i18n.ts";
import { pushBack } from "../back.ts";
import { Icon, type IconName } from "../icons.tsx";
import { CARD_URL, CARD_VERSION } from "../releaseCard.ts";
import { useDismiss } from "./useDismiss.ts";
import logo from "../logo.svg";

const Point = ({ icon, title, sub }: { icon: IconName; title: string; sub: string }): ReactNode => (
  <li><i><Icon name={icon} size={22} /></i><span><b>{title}</b><small>{sub}</small></span></li>
);

function Card({ done }: { done: () => void }) {
  const [closing, close] = useDismiss(done, 180);
  useEffect(() => pushBack(() => { close(); }), [close]);
  return (
    <div className={"modal-backdrop" + (closing ? " closing" : "")} onClick={close}>
      <div className="modal relcard" role="dialog" aria-modal="true" aria-labelledby="relcard-name" onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
        <div className="rc-sky">
          <img className="rc-logo" src={logo} alt="" />
          <h2 id="relcard-name">{t("app.name")}</h2>
          <div className="rc-ver" dir="ltr">v{CARD_VERSION}</div>
        </div>
        <div className="rc-body">
          <ul>
            <Point icon="bolt" title={t("card.fast")} sub={t("card.fastSub")} />
            <Point icon="brush" title={t("card.look")} sub={t("card.lookSub")} />
            <Point icon="dictate" title={t("card.voice")} sub={t("card.voiceSub")} />
            <Point icon="image" title={t("card.photo")} sub={t("card.photoSub")} />
            <Point icon="lock" title={t("card.safe")} sub={t("card.safeSub")} />
          </ul>
          <div className="rc-gowrap">
            <i className="rc-ring" aria-hidden="true" />
            <button className="rc-go" autoFocus onClick={() => { window.open(CARD_URL, "_blank", "noopener"); close(); }}>
              <span>{t("card.go")}</span><Icon name="chevron" size={20} />
            </button>
          </div>
          <button className="rc-close" onClick={close}>{t("card.close")}</button>
        </div>
      </div>
    </div>
  );
}

/** The one-time what's-new card of the 1.0.0 release. */
export function showReleaseCard() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  root.render(<Card done={() => { root.unmount(); host.remove(); }} />);
}

/** In a dev build, `panbehCard()` in the console shows it again. */
if (import.meta.env.DEV) (window as unknown as { panbehCard: () => void }).panbehCard = showReleaseCard;
