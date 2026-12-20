import { t } from "../i18n.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ClientEvent, Direction, EventType, RelationType, RoomStateEvent, type MatrixEvent, type Room } from "matrix-js-sdk";
import { client, loadEvent, pinnedIds, togglePin } from "../matrix.ts";
import { usePromise, useTick } from "../hooks.ts";
import { buildRows, latestEdit, num } from "../logic.ts";
import { isPreview, savedRef } from "../previewRoom.ts";
import { Icon } from "../icons.tsx";
import { errText, me } from "./common.tsx";
import { PreviewText } from "./Emoji.tsx";
import { MediaViewer, thumbFor } from "./Media.tsx";
import { fetchReactions, Message, type Actions } from "./Message.tsx";
import { EVENT_EVENTS, ROOM_EVENTS, useRowVersions } from "./Timeline.tsx";
import { alertDialog, confirmDialog } from "./dialog.tsx";

/** Bar under the header: shows one pin; a click jumps to it and moves on to the next older one. */
export function PinnedBar({ room, onJump, onList }: { room: Room; onJump: (id: string) => Promise<boolean>; onList: () => void }) {
  useTick(room, [RoomStateEvent.Events]);
  const ids = pinnedIds(room);
  const [idx, setIdx] = useState<number | null>(null); // null = the newest
  const i = idx == null || idx >= ids.length ? ids.length - 1 : idx;
  const ev = usePromise(useMemo(() => (ids[i] && !isPreview(room) ? loadEvent(room, ids[i]) : null), [room, ids[i]])) ?? savedRef(room, ids[i]);
  if (!ids.length) return null;

  const jump = async (id: string) => { if (!(await onJump(id))) onList(); };
  return (
    <div className="pinned-bar">
        <button className="pinned-main" onClick={() => { jump(ids[i]); setIdx((i - 1 + ids.length) % ids.length); }}>
          <span className="pinned-ticks">{ids.length > 1 && ids.slice(-4).map((id) => <i key={id} className={id === ids[i] ? "on" : ""} />)}</span>
          {ev && /^m\.(image|video)$/.test(ev.getContent().msgtype ?? "") && <PinThumb key={ids[i]} ev={ev} />}
          <span className="pinned-text" key={ids[i]}>
            <b>{ids.length > 1 ? t("pinned.nOf", { n: i + 1, total: ids.length }) : t("pinned.single")}</b>
            <span dir="auto">{ev ? <PreviewText ev={ev} /> : "…"}</span>
          </span>
        </button>
        <button className="icon-btn" onClick={onList} title={t("pinned.all")} aria-label={t("pinned.all")}><Icon name="list" /></button>
    </div>
  );
}

/** A picture or video pin's thumbnail, at the pill's end (Telegram's). */
export function PinThumb({ ev }: { ev: MatrixEvent }) {
  const url = usePromise(useMemo(() => thumbFor(ev.getContent()), [ev]));
  return url ? <img decoding="async" className="pinned-thumb" src={url} alt="" /> : null;
}

const canPinIn = (room: Room) => room.currentState.maySendStateEvent(EventType.RoomPinnedEvents, me());
const unpin = (room: Room, id: string) => togglePin(room, id).catch((e) => alertDialog(errText(e)));

export function PinsHead({ room, onBack }: { room: Room; onBack: () => void }) {
  useTick(room, [RoomStateEvent.Events]);
  return (
    <header className="room-head">
      <button className="icon-btn back search-back" onClick={onBack} aria-label={t("common.back")}><Icon name="back" /></button>
      <div className="room-head-info pins-title"><b>{t("pinned.title", { count: pinnedIds(room).length })}</b></div>
    </header>
  );
}

/** A pinned event as the chat would show it. One outside the loaded history comes bare: its edit, reactions and poll are asked for. */
async function pinnedEvent(room: Room, id: string) {
  const ev = await loadEvent(room, id);
  if (room.findEventById(id)) return ev;
  await Promise.allSettled([
    client.fetchRelations(room.roomId, id, RelationType.Replace, null, { dir: Direction.Backward, limit: 50 }).then(async ({ chunk }) => {
      const edits = chunk.map(client.getEventMapper());
      await Promise.all(edits.map((e) => client.decryptEventIfNeeded(e)));
      const edit = latestEdit(ev.getSender()!, edits.filter((e) => !e.isRedacted() && e.getContent()["m.new_content"]) // one we can't decrypt would blank the bubble
        .map((e) => ({ sender: e.getSender()!, ts: e.getTs(), e })));
      if (edit) ev.makeReplaced(edit.e);
    }),
    fetchReactions(room, ev, true),
    room.processPollEvents([ev]),
  ]);
  return ev;
}

/** The room's pinned messages as a chat of their own: real bubbles by date, opening at the newest (Telegram's). */
export function PinnedView({ room, actions, onClose }: { room: Room; actions: Actions; onClose: () => void }) {
  useTick(room, ROOM_EVENTS);
  useTick(room, [RoomStateEvent.Events]);
  useTick(client, EVENT_EVENTS, (e?: MatrixEvent) => e?.getRoomId() === room.roomId);
  const version = useRowVersions(room);
  useTick(client, [ClientEvent.Event], (e?: MatrixEvent) => e?.getRoomId() === room.roomId && e.isRedaction());
  const ids = pinnedIds(room);
  const key = ids.join();
  // date order needs all of them, so the first show waits; later pins join without blanking the page
  const [loaded, setLoaded] = useState<Map<string, MatrixEvent | null> | null>(null);
  useEffect(() => {
    let on = true;
    void Promise.all(ids.map((id) => pinnedEvent(room, id).catch(() => null).then((ev) => [id, ev] as const)))
      .then((all) => { if (on) setLoaded(new Map(all)); });
    return () => { on = false; };
  }, [room, key]);
  useEffect(() => { if (!ids.length) onClose(); }, [ids.length]);

  const evs: MatrixEvent[] = [], failed: string[] = [];
  for (const id of ids) {
    if (!loaded?.has(id)) continue;
    const ev = room.findEventById(id) ?? loaded.get(id);
    if (ev && !ev.isRedacted() && !ev.isState()) evs.push(ev);
    else failed.push(id);
  }
  evs.sort((a, b) => a.getTs() - b.getTs());
  const byId = new Map(evs.map((e) => [e.getId()!, e]));
  const rows = buildRows(evs.map((e) => ({ id: e.getId()!, sender: e.getSender()!, ts: e.getTs(), kind: "msg" as const })));

  const [viewing, setViewing] = useState<MatrixEvent | null>(null);
  const own: Actions = useMemo(() => ({ ...actions, view: setViewing }), [actions]);

  const scroller = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { // opens at the newest and stays there while pictures and quotes settle, until scrolled up
    const el = scroller.current;
    if (!el || !loaded) return;
    let stuck = true;
    const down = () => { if (stuck) el.scrollTop = el.scrollHeight; };
    const scrolled = () => { stuck = el.scrollHeight - el.scrollTop - el.clientHeight < 40; };
    down();
    const ro = new ResizeObserver(down);
    ro.observe(body.current!);
    el.addEventListener("scroll", scrolled, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener("scroll", scrolled); };
  }, [!!loaded]);

  const canPin = canPinIn(room);
  const unpinAll = async () => {
    if (!(await confirmDialog(t("pinned.unpinAllQ"), { danger: true }))) return;
    client.sendStateEvent(room.roomId, EventType.RoomPinnedEvents, { pinned: [] }, "").catch((e) => alertDialog(errText(e)));
  };

  return (
    <div className="pins-view">
      <div className="pins-scroll" ref={scroller}>
        {!loaded ? <span className="spinner" role="status" aria-label={t("common.loading")} /> : (
          <div ref={body}>
            {failed.map((id) => (
              <div key={id} className="row">
                <div className="pill pins-lost">
                  {t("pinned.lost")}
                  {canPin && <button onClick={() => unpin(room, id)}>{t("msg.unpin")}</button>}
                </div>
              </div>
            ))}
            {rows.map((r) => {
              if (r.type === "day") return <div key={r.key} className="row"><div className="pill day">{r.label}</div></div>;
              if (r.type !== "msg") return null;
              const ev = byId.get(r.id)!;
              return <div key={r.key} className="row"><Message ev={ev} v={version([ev])} room={room} first={r.first} last={r.last} actions={own} /></div>;
            })}
          </div>
        )}
      </div>
      {canPin && <button className="pill pins-unpin-all" onClick={unpinAll}>{t("pinned.unpinAll")}</button>}
      {viewing && <MediaViewer
        items={() => evs.filter((e) => e.getId() === viewing.getId() || ["m.image", "m.video"].includes(e.getContent().msgtype ?? ""))}
        load={async () => false} start={viewing} onClose={() => setViewing(null)} onJump={(e) => actions.pinned!.goTo(e)} actions={{ forward: actions.forward }} />}
    </div>
  );
}
