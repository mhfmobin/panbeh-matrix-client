import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { RoomEvent, ThreadEvent, type MatrixEvent, type Room } from "matrix-js-sdk";
import { rtl, t } from "../i18n.ts";
import { loadEvent } from "../matrix.ts";
import { usePromise, useTick } from "../hooks.ts";
import { listTime, num } from "../logic.ts";
import { listThreads, type ThreadSummary } from "../chats.ts";
import { Icon } from "../icons.tsx";
import { Avatar, bdi, ContextMenu, senderMember, senderName } from "./common.tsx";
import { PreviewText } from "./Emoji.tsx";
import { PinThumb } from "./Pinned.tsx";

/** The recent repliers' faces, overlapped (the reaction chips' markup). */
export const ThreadFaces = ({ faces }: { faces: MatrixEvent[] }) => (
  <i className="rx-faces">{faces.map((e) => <Avatar key={e.getId() ?? e.getTxnId()} mxc={senderMember(e)?.getMxcAvatarUrl()} name={senderName(e)} id={e.getSender()!} size={22} />)}</i>
);

/** The replies row under a thread's root: faces, count, last reply, unread. A pill of its own under a picture. */
export function ThreadRow({ sum: { replies, faces, last, unread }, pill, onOpen }: { sum: Pick<ThreadSummary, "replies" | "faces" | "last" | "unread">; pill?: boolean; onOpen: () => void }) {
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
          <div className="room-head-text"><b>{title}</b><span>{t("thread.in", { room: bdi(room.name) })}</span></div>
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

/** One card: the root's sender and text on top, the replies row under it. A root not loaded yet is fetched. */
function ThreadCard({ room, sum, onOpen }: { room: Room; sum: ThreadSummary; onOpen: (root: MatrixEvent) => void }) {
  const { th, replies, faces, last, unread } = sum;
  const fetched = usePromise(useMemo(() => (th.rootEvent ? null : loadEvent(room, th.id)), [room, th]));
  const root = th.rootEvent ?? fetched;
  return (
    <button className="tcard" onClick={() => root && onOpen(root)}>
      <span className="tcard-top">
        <Avatar mxc={root && senderMember(root)?.getMxcAvatarUrl()} name={root ? senderName(root) : "…"} id={root?.getSender() ?? th.id} size={34} />
        <b>{root ? senderName(root) : "…"}</b>
        {root && <time>{listTime(root.getTs())}</time>}
      </span>
      <span className="tcard-text" dir="auto">{root ? <PreviewText ev={root} /> : "…"}</span>
      <span className="tcard-foot">
        {faces.length > 0 && <ThreadFaces faces={faces} />}
        <b>{t("thread.replies", { count: replies })}</b>
        {last > 0 && <span className="when">{t("thread.lastReply", { time: listTime(last) })}</span>}
        {unread > 0 && <span className="badge">{num(unread)}</span>}
      </span>
    </button>
  );
}

/** The panel's threads list: All / Mine tabs in the frosted header, a card per thread. */
export function ThreadList({ room, onOpen, onBack, topRef, mine, setMine }: { room: Room; onOpen: (root: MatrixEvent) => void; onBack: () => void; topRef?: Ref<HTMLDivElement>; mine: boolean; setMine: (v: boolean) => void }) {
  useTick(room, [ThreadEvent.New, ThreadEvent.Update, ThreadEvent.NewReply, RoomEvent.Receipt]);
  const nav = useRef<HTMLElement>(null), ind = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => { // the chosen tab's pill; the first placement and resizes don't animate
    const bar = nav.current, el = ind.current, tab = bar?.querySelector<HTMLElement>("button.on");
    if (!bar || !el || !tab) return;
    const place = () => { el.style.opacity = "1"; el.style.width = tab.offsetWidth + "px"; el.style.transform = `translateX(${tab.offsetLeft}px)`; };
    place();
    requestAnimationFrame(() => el.classList.add("ready"));
    const ro = new ResizeObserver(() => { el.classList.remove("ready"); place(); requestAnimationFrame(() => el.classList.add("ready")); });
    ro.observe(tab); ro.observe(bar); // RTL measures from the right: the bar settling moves the tab without resizing it
    return () => ro.disconnect();
  }, [mine]);
  const list = listThreads(room, mine);
  const tab = (on: boolean, key: "thread.all" | "thread.mine") => <button role="tab" aria-selected={on} className={on ? "on" : undefined} onClick={() => setMine(key === "thread.mine")}>{t(key)}</button>;
  return (
    <>
      <ThreadHead room={room} title={t("thread.list")} onBack={onBack} topRef={topRef}>
        <nav className="folders" role="tablist" ref={nav}>
          <span className="folder-indicator" ref={ind} aria-hidden />
          {tab(!mine, "thread.all")}{tab(mine, "thread.mine")}
        </nav>
      </ThreadHead>
      <div className="thread-list">
        {list.map((sum) => <ThreadCard key={sum.th.id} room={room} sum={sum} onOpen={onOpen} />)}
        {!list.length && <p className="thread-empty">{t(mine ? "thread.emptyMine" : "thread.empty")}</p>}
      </div>
    </>
  );
}
