import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fmtNum, rtl, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { pushBack } from "../back.ts";
import { thumbUrl } from "../gallery.ts";
import { fmtDuration } from "../logic.ts";
import { editable } from "./dialog.tsx";
import { EmoteInput } from "./EmoteInput.tsx";
import { useZoom } from "./Media.tsx";
import type { Pick } from "./MediaSheet.tsx";

type Tool = "crop" | "draw" | "adjust";
const TOOLS: [Tool, "crop" | "brush" | "adjust", "edit.crop" | "edit.draw" | "edit.adjust"][] = [["crop", "crop", "edit.crop"], ["draw", "brush", "edit.draw"], ["adjust", "adjust", "edit.adjust"]];

const mimeOf = (pk: Pick) => (pk.kind === "gallery" ? pk.item.mime : pk.file.type);

/** The full-screen look at one tile of the media sheet: swipe or arrows between the tiles, the number circle ticks it,
 *  tools open the editor on it, the caption and send circle are the sheet's own. Black in both themes (the viewer's .lightbox). */
export function PickView({ items, total, onNear, start, srcOf, num, count, busy, emotes, caption, setCaption, onToggle, onEdit, onSend, onClose }: {
  items: Pick[]; total: number; onNear: () => void; start: number; srcOf: (pk: Pick) => string | null; num: (pk: Pick) => number; count: number; busy: boolean; emotes: Parameters<typeof EmoteInput>[0]["emotes"];
  caption: string; setCaption: (s: string) => void; onToggle: (pk: Pick) => void; onEdit: (pk: Pick, tool: Tool) => void; onSend: () => void; onClose: () => void;
}) {
  const [i, setI] = useState(Math.min(start, items.length - 1));
  const pk = items[i];
  useEffect(() => { if (i >= items.length - 5) onNear(); }, [i, items.length]); // swiping toward the end of the loaded page fetches the next
  const go = (d: number) => { if (items[i + d]) { setI(i + d); reset(); } };
  const goRef = useRef(go), closeRef = useRef(onClose);
  goRef.current = go; closeRef.current = onClose;
  const { stage, zoom, drag, reset, handlers } = useZoom(true, (dx) => goRef.current((dx > 0) === rtl ? 1 : -1));
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // the editor opened over us (a later dialog) owns Esc and the arrows
    const covered = () => [...document.querySelectorAll("[role=dialog], .modal")].some((d) => d !== root.current && !!(root.current!.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING));
    const key = (e: KeyboardEvent) => {
      if (covered()) return;
      const typing = (e.target as HTMLElement).closest?.("[contenteditable], input, textarea");
      if (e.key === "Escape") closeRef.current();
      else if (typing) return;
      else if (e.key === "ArrowLeft") goRef.current(rtl ? 1 : -1);
      else if (e.key === "ArrowRight") goRef.current(rtl ? -1 : 1);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", key);
    const off = pushBack(() => closeRef.current());
    return () => { document.removeEventListener("keydown", key); off(); };
  }, []);

  // a file video plays from its own object URL; the gallery's video is a still (the Android intercept has no Range support)
  const type = pk ? mimeOf(pk) : "";
  const fileVideo = pk?.kind === "file" && type.startsWith("video/") ? pk.file : null;
  const vurl = useMemo(() => (fileVideo ? URL.createObjectURL(fileVideo) : null), [fileVideo]);
  useEffect(() => () => { if (vurl) URL.revokeObjectURL(vurl); }, [vurl]);
  if (!pk) return null;
  const n = num(pk), img = type.startsWith("image/");
  const src = srcOf(pk);
  const canEdit = pk.kind === "file" ? editable(pk.file) : /^image\/(jpeg|png|webp|bmp|avif|heic|heif)$/.test(type);

  return createPortal(
    <div ref={root} className="lightbox pv" role="dialog" aria-label={t("ms.title")}>
      <header className="mv-bar">
        <button className="icon-btn" onClick={onClose} aria-label={t("common.back")}><Icon name="back" /></button>
        {total > 1 && <span className="pv-count">{t("common.nOf", { n: i + 1, total })}</span>}
        <button className={"ms-pick pv-pick" + (n ? " on" : "")} aria-label={pk.kind === "file" ? pk.file.name : pk.item.name} aria-pressed={!!n} onClick={() => onToggle(pk)}>{n ? fmtNum(n) : ""}</button>
      </header>
      <div className="mv-stage" ref={stage} {...handlers} style={drag ? { transform: `translateY(${drag}px)` } : undefined}>
        {vurl ? <video key={vurl} src={vurl} controls playsInline />
          : src && (img || pk.kind === "gallery") ? (
            <>
              <img key={src} src={src} alt="" draggable={false} className={zoom.s > 1 ? "zoomed" : ""} style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})` }} />
              {pk.kind === "gallery" && pk.item.kind === "video" && <span className="pv-play"><Icon name="play" size={28} />{pk.item.duration ? fmtDuration(pk.item.duration) : ""}</span>}
            </>
          ) : <span className="pv-file"><Icon name="file" size={48} />{pk.kind === "file" ? pk.file.name : ""}</span>}
      </div>
      {i > 0 && <button className="icon-btn mv-nav mv-prev" onClick={() => go(-1)} aria-label={t("media.prev")}><Icon name="back" size={28} /></button>}
      {i < items.length - 1 && <button className="icon-btn mv-nav mv-next" onClick={() => go(1)} aria-label={t("media.next")}><Icon name="chevron" size={28} /></button>}
      <footer className="mv-foot pv-foot">
        {canEdit && (
          <div className="pv-tools" role="toolbar">
            {TOOLS.map(([tool, icon, key]) => <button key={tool} className="icon-btn" disabled={busy} aria-label={t(key)} title={t(key)} onClick={() => onEdit(pk, tool)}><Icon name={icon} /></button>)}
          </div>
        )}
        <div className="ms-compose">
          <div className="ms-cap">
            <EmoteInput className="ms-caption" value={caption} emotes={emotes} placeholder={t("composer.caption")} aria-label={t("send.caption")} onChange={setCaption} />
          </div>
          {count > 0 && <button className="send-btn ready ms-send" aria-label={t("composer.send")} title={t("composer.send")} disabled={busy} aria-busy={busy} onClick={onSend}>
            <Icon name="send" /><span className="ms-badge">{fmtNum(count)}</span>
          </button>}
        </div>
      </footer>
    </div>, document.body);
}
