import { useMemo, useState, type ReactNode, type Ref } from "react";
import type { MatrixEvent, Room } from "matrix-js-sdk";
import { rtl, t } from "../i18n.ts";
import { loadEvent } from "../matrix.ts";
import { usePromise } from "../hooks.ts";
import { listTime, num } from "../logic.ts";
import type { ThreadSummary } from "../chats.ts";
import { Icon } from "../icons.tsx";
import { Avatar, ContextMenu, senderMember, senderName } from "./common.tsx";
import { PreviewText } from "./Emoji.tsx";
import { PinThumb } from "./Pinned.tsx";

/** The recent repliers' faces, overlapped (the reaction chips' markup). */
export const ThreadFaces = ({ faces }: { faces: MatrixEvent[] }) => (
  <i className="rx-faces">{faces.map((e) => <Avatar key={e.getId() ?? e.getTxnId()} mxc={senderMember(e)?.getMxcAvatarUrl()} name={senderName(e)} id={e.getSender()!} size={22} />)}</i>
);

/** The replies row under a thread's root: faces, count, last reply, unread. A pill of its own under a picture. */
export function ThreadRow({ sum: { replies, faces, last, unread }, pill, onOpen }: { sum: ThreadSummary; pill?: boolean; onOpen: () => void }) {
  const label = t("thread.replies", { count: replies });
  return (
    <button className={"thr-row" + (pill ? " thr-pill" : "")} aria-label={label} onClick={onOpen}>
      {faces.length > 0 && <ThreadFaces faces={faces} />}
      <b>{label}</b>
      {last > 0 && <span className="when">{t("thread.lastReply", { time: listTime(last) })}</span>}
      {unread > 0 && <span className="badge">{num(unread)}</span>}
      <Icon name="chevron" size={16} />
    </button>
  );
}

/** The thread panel's frosted header (the chat's .room-top): back, a centered title pill, ⋮. Children (the quote bar) float under it. */
export function ThreadHead({ room, title, onBack, menu, topRef, children }: { room: Room; title: string; onBack: () => void; menu?: { onList: () => void; onShowInChat: () => void }; topRef?: Ref<HTMLDivElement>; children?: ReactNode }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const pick = (f: () => void) => () => { setAt(null); f(); };
  return (
    <div className="room-top" ref={topRef}>
      <header className="room-head">
        <button className="icon-btn back" onClick={onBack} aria-label={t("common.back")}><Icon name="back" /></button>
        <div className="room-head-info center">
          <div className="room-head-text"><b>{title}</b><span>{t("thread.in", { room: room.name })}</span></div>
        </div>
        {menu && <div className="room-head-end">
          <button className="icon-btn thread-more" title={t("room.more")} aria-label={t("room.more")} aria-haspopup="menu"
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ x: rtl ? r.left : r.right, y: r.bottom + 6 }); }}>
            <Icon name="more" />
          </button>
          {at && (
            <ContextMenu x={at.x} y={at.y} target=".thread-more" onClose={() => setAt(null)}>
              <button role="menuitem" onClick={pick(menu.onList)}><Icon name="thread" /> {t("thread.list")}</button>
              <button role="menuitem" onClick={pick(menu.onShowInChat)}><Icon name="arrow" /> {t("thread.showInChat")}</button>
            </ContextMenu>
          )}
        </div>}
      </header>
      {children}
    </div>
  );
}

/** The thread's root, quoted under its header (the pinned bar's markup); a tap scrolls to it. */
export function ThreadQuote({ room, rootId, onJump }: { room: Room; rootId: string; onJump: () => void }) {
  const root = usePromise(useMemo(() => loadEvent(room, rootId), [room, rootId]));
  if (!root) return null;
  return (
    <div className="pinned-bar thread-quote">
      <button className="pinned-main" onClick={onJump}>
        {/^m\.(image|video)$/.test(root.getContent().msgtype ?? "") && <PinThumb ev={root} />}
        <span className="pinned-text">
          <b>{senderName(root)}</b>
          <span dir="auto"><PreviewText ev={root} /></span>
        </span>
      </button>
    </div>
  );
}
