import { LOCALE, rtl, t } from "../i18n.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject, type ReactNode, type MouseEvent, type PointerEvent, type WheelEvent } from "react";
import { createPortal } from "react-dom";
import { EventStatus, EventTimeline, type MatrixEvent, type Room } from "matrix-js-sdk";
import { avatarUrl, client, historyPage, mediaUrl, originalUrl } from "../matrix.ts";
import { SVG_AUTO_MAX, isSvgContent } from "../svgCore.ts";
import { chainOf, eventsAround, usePromise } from "../hooks.ts";
import { albumSpan, contentLinks, fmtDuration, isGif, mediaKind, num, shouldDismiss, stamp, type MediaKind, type Msg } from "../logic.ts";
import { captionOf } from "./Composer.tsx";
import { Icon } from "../icons.tsx";
import { canRedact, ContextMenu, errText, previewText, senderName } from "./common.tsx";
import { Item } from "./InfoFrame.tsx";
import { canShareFiles, isNative, saveFile, shareFile } from "../native.ts";
import { FileRow, savedToast } from "./Message.tsx";
import { AudioPlayer, stopPlayer, trackFor } from "./Voice.tsx";
import { requestJump } from "./Search.tsx";
import { growFrom, takeOrigin, useDismiss } from "./useDismiss.ts";
import { alertDialog, confirmDialog } from "./dialog.tsx";

type Content = Record<string, any>;

/** Album grouping (see buildRows): Panbeh's tag, else uncaptioned photos/videos (not GIFs) that may group by time. */
export function albumOf(ev: MatrixEvent): string | undefined {
  const c = ev.getContent();
  if ((c.msgtype !== "m.image" && c.msgtype !== "m.video") || isGif(c) || c["app.panbeh.video_note"] || ev.status === EventStatus.NOT_SENT) return;
  const tag = c["app.panbeh.album"]?.id;
  if (typeof tag === "string") return "t:" + tag;
  return captionOf(c) || ev.replyEventId ? undefined : "h";
}

const isVisual = (e: MatrixEvent) => !e.isRedacted() && ["m.image", "m.video"].includes(e.getContent().msgtype ?? "");

/** Images/videos around `ev` in its loaded timeline (the thread's, for thread replies), oldest first. */
export function timelineMedia(room: Room, ev: MatrixEvent) {
  const list = eventsAround(room, ev).filter(isVisual);
  return list.some((e) => e.getId() === ev.getId()) ? list : [ev]; // e.g. a sticker
}

/** One page of `ev`'s history (its thread's, for a thread reply) toward older or newer, decrypted; false at that end. */
export async function pageAround(room: Room, ev: MatrixEvent, older: boolean): Promise<boolean> {
  const root = ev.threadRootId;
  const thread = root && root !== ev.getId() ? room.getThread(root) : null;
  const chain = thread ? [thread.liveTimeline] : chainOf(room.getUnfilteredTimelineSet().getTimelineForEvent(ev.getId()!) ?? room.getLiveTimeline());
  const tl = older ? chain[0] : chain.at(-1)!;
  if (!tl.getPaginationToken(older ? EventTimeline.BACKWARDS : EventTimeline.FORWARDS)) return false;
  await client.paginateEventTimeline(tl, { backwards: older, limit: 40 }); // the chat's own history: the chat behind has it too
  await Promise.all(eventsAround(room, ev).map((e) => client.decryptEventIfNeeded(e).catch(() => {}))); // encrypted photos only show their type once decrypted
  return true;
}

/** Small preview: the sender's thumbnail if any, else a server-side one (encrypted media: the file itself). An SVG small
 *  enough to show by itself is its own preview: a vector, sharp at any size, which no server can thumbnail. */
export const thumbFor = (c: Content) =>
  isSvgContent(c) && !(c.info?.size > SVG_AUTO_MAX) ? mediaUrl(c)
  : c.info?.thumbnail_file ? mediaUrl({ file: c.info.thumbnail_file })
  : c.info?.thumbnail_url ? mediaUrl({ url: c.info.thumbnail_url }, { w: 320, h: 320 })
  : c.msgtype === "m.video" ? null : mediaUrl(c, { w: 320, h: 320 });

const fileName = (c: Content) => (c.filename ?? c.body ?? "file").replace(/\.hei[cf]$/i, ".jpg"); // a HEIC photo is shown and saved as a JPEG
const caption = (c: Content) => (c.filename && c.body && c.body !== c.filename ? c.body : undefined);

const menuOpen = () => !!document.querySelector(".chat-menu-backdrop:not(.st-dev-backdrop), .modal-backdrop"); // not a bottom sheet left open under the viewer

type Zoom = { s: number; x: number; y: number };
const NO_ZOOM: Zoom = { s: 1, x: 0, y: 0 };
const clampScale = (s: number) => Math.min(6, Math.max(1, s));

/** Zoom and pan for an image stage: wheel, pinch, drag when zoomed, double-click/tap toggles.
 *  Not zoomed, a one-finger sideways drag over 60px calls `onSwipe(dx)`, a downward one (`shouldDismiss`) `onDismiss`;
 *  while it goes `drag` is its dy. Not `zoomable` (videos): only the swipes. A pinch never swipes or dismisses. */
export function useZoom(zoomable: boolean, onSwipe?: (dx: number) => void, onDismiss?: () => void) {
  const stage = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(NO_ZOOM);
  const [drag, setDrag] = useState(0);
  // zoom keeps the point under the cursor/fingers still: t' = p - c - (s'/s)(p - c - t), c = stage center
  const zoomAt = (z: Zoom, s2: number, px: number, py: number, mx = px, my = py): Zoom => {
    const r = stage.current!.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    s2 = clampScale(s2);
    if (s2 === 1) return NO_ZOOM;
    return { s: s2, x: mx - cx - (s2 / z.s) * (px - cx - z.x), y: my - cy - (s2 / z.s) * (py - cy - z.y) };
  };
  // one pointer pans (when zoomed) or swipes; two pinch. Same formula: old midpoint → new midpoint, scaled by the distance ratio.
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const down = useRef({ x: 0, y: 0, moved: false });
  const multi = useRef(false); // a second finger touched: no swipe or dismiss until all are up
  const onPointerUp = (e: PointerEvent) => {
    const wasOne = ptrs.current.size === 1 && !multi.current;
    if (!ptrs.current.delete(e.pointerId)) return;
    if (!ptrs.current.size) multi.current = false;
    const dx = e.clientX - down.current.x, dy = e.clientY - down.current.y;
    if (onDismiss && wasOne && shouldDismiss(dy, dx, zoom.s, stage.current?.clientHeight ?? 0)) return onDismiss();
    setDrag(0);
    if (onSwipe && wasOne && zoom.s === 1 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(e.clientY - down.current.y)) onSwipe(dx);
  };
  const handlers = {
    onWheel: (e: WheelEvent) => { if (zoomable) setZoom((z) => zoomAt(z, z.s * Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY)); },
    onPointerDown: (e: PointerEvent) => {
      if ((e.target as Element).closest("button, input, .vp-bar")) return; // the seek bar mustn't swipe
      ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.current.size > 1) multi.current = true;
      else down.current = { x: e.clientX, y: e.clientY, moved: false };
    },
    onPointerMove: (e: PointerEvent) => {
      const p = ptrs.current;
      if (!p.has(e.pointerId)) return;
      const before = [...p.values()];
      p.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const after = [...p.values()];
      if (Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) > 6) down.current.moved = true;
      const mid = (a: typeof after) => ({ x: (a[0].x + (a[1] ?? a[0]).x) / 2, y: (a[0].y + (a[1] ?? a[0]).y) / 2 });
      const dist = (a: typeof after) => (a[1] ? Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) : 1);
      if (onDismiss && !multi.current && zoom.s === 1 && Math.abs(e.clientY - down.current.y) > Math.abs(e.clientX - down.current.x)) setDrag(Math.max(0, e.clientY - down.current.y));
      if (!zoomable) return;
      setZoom((z) => {
        if (after.length < 2 && z.s === 1) return z; // not zoomed: a drag is a swipe, handled on release
        const m0 = mid(before), m1 = mid(after);
        return zoomAt(z, z.s * (dist(after) / (dist(before) || 1)), m0.x, m0.y, m1.x, m1.y);
      });
    },
    onPointerUp, onPointerCancel: onPointerUp, onPointerLeave: onPointerUp,
    onDoubleClick: (e: MouseEvent) => { if (zoomable) setZoom((z) => (z.s > 1 ? NO_ZOOM : zoomAt(z, 2.5, e.clientX, e.clientY))); },
  };
  return { stage, zoom, drag, reset: () => setZoom(NO_ZOOM), moved: () => down.current.moved, handlers };
}

/** The viewer's ⋮ menu: Save, `before`, Share (only where the browser can share this very file), `after`. `url` is the loaded file
 *  (for a shown SVG, the file as it was sent); `named` names it from its type. */
function MoreMenu({ at, url: shown, named, before, after, onClose }: { at: { x: number; y: number }; url: string; named: (type: string) => string; before?: ReactNode; after?: ReactNode; onClose: () => void }) {
  const url = originalUrl(shown);
  // a failed fetch leaves null: no Share, and Save says why
  const file = useMemo(() => fetch(url).then((r) => r.blob()).then((b) => new File([b], named(b.type), { type: b.type })).catch((e) => { failed.current = e; return null; }), [url]);
  const failed = useRef<unknown>(null);
  const f = usePromise(file);
  const save = async () => {
    try {
      const x = await file;
      if (!x) throw failed.current;
      savedToast(await saveFile(url, x.name));
    } catch (e) { alertDialog(errText(e)); }
  };
  return (
    <ContextMenu x={at.x} y={at.y} target=".mv-bar .mv-more" onClose={onClose}>
      <div onClick={onClose}>
        <Item icon="download" label={isNative ? t("media.save") : t("media.download")} onClick={() => void save()} />
        {before}
        {f && canShareFiles() && (isNative || navigator.canShare?.({ files: [f] })) && <Item icon="forward" label={t("common.share")} onClick={() => shareFile(url, f.name, f.type).catch((e) => alertDialog(errText(e)))} />}
        {after}
      </div>
    </ContextMenu>
  );
}

export type ViewerActions = { reply?: (ev: MatrixEvent) => void; forward?: (ev: MatrixEvent) => void; showAll?: () => void };

/** Full-screen gallery. `items` oldest first; in RTL "next" (newer) sits on the left. */
/** `items` reads the photos/videos loaded so far, oldest first; `load` pages more in (false at that end, a throw = try again later). */
export function MediaViewer({ items: source, load, start, onClose, onJump, actions = {} }: { items: () => MatrixEvent[]; load?: (older: boolean) => Promise<boolean>; start: MatrixEvent; onClose: () => void; onJump?: (ev: MatrixEvent) => void; actions?: ViewerActions }) {
  const [items, setItems] = useState(source);
  const [id, setId] = useState(start.getId());
  const idNow = useRef(id);
  idNow.current = id;
  const i = Math.max(0, items.findIndex((e) => e.getId() === id));
  const ev = items[i] ?? start;
  const c: Content = ev.getContent();
  const video = c.msgtype === "m.video";
  const full = usePromise(mediaUrl(c)); // mediaUrl hands back the same cached promise per file
  const thumb = usePromise(thumbFor(c));

  const [closing, close] = useDismiss(onClose, 200);
  const dir = useRef(0); // which way the last prev/next went: the new item slides in from there
  const goRef = useRef((_d: number) => {});
  // not zoomed, a sideways drag swipes. RTL: dragging right brings in the newer one from the left
  const [bare, setBare] = useState(false); // a tap hides the chrome
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [speed, setSpeed] = useState(1), [loop, setLoop] = useState(false), [muted, setMuted] = useState(false); // kept across videos
  useEffect(() => { const el = videoRef.current; if (el) { el.playbackRate = speed; el.loop = loop; el.muted = muted; } }, [speed, loop, muted, id, full]);
  const { stage, zoom, drag, reset, moved, handlers } = useZoom(!video, (dx) => goRef.current((dx > 0) === rtl ? 1 : -1), () => close());
  // near either end of what's loaded, page more history in. A page without photos asks for the next one, with no cap:
  // a cap would be a false end. Swiping past the end while a page loads waits on it (spinner), then moves on.
  type Side = "older" | "newer";
  const sides = useRef({ older: { end: !load, busy: false }, newer: { end: !load, busy: false }, want: 0, gone: false });
  useEffect(() => () => { sides.current.gone = true; }, []);
  const [waiting, setWaiting] = useState<Side | null>(null);
  async function fill(s: Side) {
    const st = sides.current[s];
    if (st.end || st.busy) return;
    st.busy = true;
    try {
      for (;;) {
        const n = source().length;
        if (!(await load!(s === "older"))) { st.end = true; break; }
        if (sides.current.gone || source().length > n) break;
      }
    } catch { /* offline: tried again on the next swipe */ }
    st.busy = false;
    if (sides.current.gone) return;
    const next = source(), d = sides.current.want;
    setItems(next);
    if (d !== (s === "older" ? -1 : 1)) return;
    sides.current.want = 0;
    setWaiting(null);
    const n = next[next.findIndex((e) => e.getId() === idNow.current) + d];
    if (n) { dir.current = d; setId(n.getId()); reset(); }
  }
  useEffect(() => { if (i < 3) void fill("older"); if (i >= items.length - 3) void fill("newer"); }, [i, items.length]);
  const go = (d: number) => {
    const n = items[i + d], s: Side = d < 0 ? "older" : "newer";
    if (n) { dir.current = d; setId(n.getId()); reset(); }
    else if (!sides.current[s].end) { sides.current.want = d; setWaiting(s); void fill(s); }
  };
  goRef.current = go;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (menuOpen()) return; // Esc/arrows belong to the open menu or dialog
      if (e.key === "Escape") close();
      else if (e.key === "ArrowLeft") goRef.current(rtl ? 1 : -1);
      else if (e.key === "ArrowRight") goRef.current(rtl ? -1 : 1);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation(); // Esc here mustn't also close the chat
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [close]);

  const [from] = useState(takeOrigin);
  useLayoutEffect(() => { if (from && stage.current) growFrom(stage.current, from); }, []);

  const src = full ?? thumb;
  const msgs: Msg[] = items.map((e) => ({ id: e.getId()!, sender: e.getSender()!, ts: e.getTs(), kind: "msg", album: albumOf(e) }));
  const [s0, s1] = albumSpan(msgs, i);
  const room = client.getRoom(ev.getRoomId());
  const remove = () => void confirmDialog(t("msg.deleteQ"), { danger: true }).then((y) => {
    if (!y) return;
    client.redactEvent(ev.getRoomId()!, ev.getId()!).catch((e) => alertDialog(errText(e)));
    close();
  });
  return (
    <div className={"lightbox" + (closing ? " closing" : "") + (from ? " from-thumb" : "") + (bare ? " bare" : "")} role="dialog" aria-label={t("media.viewer")}
      style={drag ? { "--fade": 1 - drag / (stage.current?.clientHeight || 1) } as CSSProperties : undefined}>
      <header className="mv-bar">
        <button className="icon-btn" onClick={close} aria-label={t("common.back")}><Icon name="back" /></button>
        <span className="mv-who">
          <b dir="auto">{senderName(ev)}</b>
          <small>{stamp(ev.getTs())}</small>
        </span>
        {actions.forward && <button className="icon-btn" onClick={() => { close(); actions.forward!(ev); }} aria-label={t("msg.forward")}><Icon name="forward" /></button>}
        <button className="icon-btn mv-more" aria-label={t("common.more")} aria-haspopup="menu" disabled={!full}
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left + r.width / 2, y: r.bottom }); }}><Icon name="more" /></button>
      </header>
      {menu && full && <MoreMenu at={menu} url={full} named={() => fileName(c)} onClose={() => setMenu(null)}
        before={<>
          {video && <>
            <div className="mv-speeds" role="group" aria-label={t("media.speed")} dir="ltr">
              {SPEEDS.map((x) => <button key={x} className={x === speed ? "on" : ""} aria-pressed={x === speed} onClick={(e) => { e.stopPropagation(); setSpeed(x); }}>{num(x)}×</button>)}
            </div>
            <Item label={t("media.loop")} check={loop} onClick={() => setLoop(!loop)} />
            <Item icon={muted ? "mute" : "speaker"} label={muted ? t("media.unmute") : t("media.mute")} onClick={() => setMuted(!muted)} />
          </>}
          {actions.showAll && <Item icon="image" label={t("media.showAll")} onClick={actions.showAll} />}
          {onJump && <Item icon="search" label={t("media.showInChat")} onClick={() => { close(); onJump(ev); }} />}
          {actions.reply && <Item icon="reply" label={t("msg.reply")} onClick={() => { close(); actions.reply!(ev); }} />}
        </>}
        after={canRedact(room, ev) && <Item icon="trash" danger label={t("common.delete")} onClick={remove} />} />}
      {/* the chat's whole history isn't loaded, so no "7 of N" for it: only an album's own count */}
      {s1 > s0 && albumOf(ev)?.startsWith("t:") && <span className="mv-count">{t("common.nOf", { n: i - s0 + 1, total: s1 - s0 + 1 })}</span>}
      {waiting && <span className={"spinner mv-wait " + (waiting === "older" ? "mv-prev" : "mv-next")} />}
      <div className="mv-stage" ref={stage} {...handlers} style={drag ? { transform: `translateY(${drag}px)` } : undefined} onClick={(e) => { if (!moved() && !(e.target as Element).closest("button, input, .vp-bar")) setBare((b) => !b); }}>
        {video ? (
          full ? <VideoPlayer key={ev.getId()} videoRef={videoRef} bare={bare} setBare={setBare} src={full} duration={(c.info?.duration ?? 0) / 1000} /> : <span className="spinner" />
        ) : src ? (
          <img key={dir.current ? ev.getId() : "first"} src={src} alt={c.body ?? ""} draggable={false} className={(zoom.s > 1 ? "zoomed" : "") + (dir.current ? " slide" : "")}
            style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})`, "--dir": dir.current } as CSSProperties} />
        ) : <span className="spinner" />}
      </div>
      {i > 0 && <button className="icon-btn mv-nav mv-prev" onClick={() => go(-1)} aria-label={t("media.prev")}><Icon name="back" size={28} /></button>}
      {i < items.length - 1 && <button className="icon-btn mv-nav mv-next" onClick={() => go(1)} aria-label={t("media.next")}><Icon name="chevron" size={28} /></button>}
      <footer className="mv-foot">
        {caption(c) && <p className="mv-caption" dir="auto">{caption(c)}</p>}
        {s1 > s0 && albumOf(ev)?.startsWith("t:") && <div className="mv-strip">{items.slice(s0, s1 + 1).map((e, k) => (
          <StripThumb key={e.getId()} c={e.getContent()} on={s0 + k === i} onClick={() => { dir.current = s0 + k - i; setId(e.getId()); reset(); }} />
        ))}</div>}
      </footer>
    </div>
  );
}

function StripThumb({ c, on, onClick }: { c: Content; on: boolean; onClick: () => void }) {
  const src = usePromise(thumbFor(c));
  return <button className={on ? "on" : ""} aria-current={on ? "true" : undefined} onClick={onClick} aria-label={c.body ?? ""} style={src ? { backgroundImage: `url("${src}")` } : undefined} />;
}

const SPEEDS = [0.5, 1, 1.5, 2];

/** Our controls over a <video>: the big centre button plays (a tap on the picture toggles the viewer chrome); a bar with play, seek, time, fullscreen. Speed, loop and mute live in the viewer's ⋮ menu.
 *  `duration` (s) from the event covers files that report none (recorder webm). */
function VideoPlayer({ src, duration, videoRef: v, bare, setBare }: { src: string; duration: number; videoRef: RefObject<HTMLVideoElement | null>; bare: boolean; setBare: (b: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState(duration);
  const [full, setFull] = useState(false);
  const [tick, setTick] = useState(0); // a mouse move restarts the idle timer
  useEffect(() => { // playing and idle: hide the viewer's chrome (the same `bare` a tap toggles)
    if (!playing || bare) return;
    const id = setTimeout(() => setBare(true), 2500);
    return () => clearTimeout(id);
  }, [playing, bare, tick]);
  const toggle = () => { const el = v.current!; if (el.paused) el.play().catch(() => {}); else el.pause(); };
  useEffect(() => {
    const onFs = () => setFull(!!document.fullscreenElement);
    const onKey = (e: KeyboardEvent) => { // space on a focused button already clicks it
      if (e.key !== " " || (e.target as HTMLElement).closest("button, input, textarea")) return;
      e.preventDefault();
      toggle();
    };
    document.addEventListener("fullscreenchange", onFs);
    addEventListener("keydown", onKey);
    return () => { document.removeEventListener("fullscreenchange", onFs); removeEventListener("keydown", onKey); };
  }, []);
  const seek = (t: number) => { v.current!.currentTime = t; setPos(t); };
  return (
    <div ref={box} className={"vp" + (playing ? " playing" : "")} onPointerMove={(e) => { if (e.pointerType === "mouse") { setBare(false); setTick((n) => n + 1); } }}>
      <video ref={v} src={src} autoPlay playsInline
        onPlay={() => { stopPlayer(); setPlaying(true); }} onPause={() => { setPlaying(false); setBare(false); }}
        onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
        onDurationChange={(e) => Number.isFinite(e.currentTarget.duration) && setDur(e.currentTarget.duration)} />
      <button className="vp-big" onClick={toggle} aria-label={playing ? t("media.pause") : t("media.play")}><Icon name={playing ? "pause" : "play"} size={34} /></button>
      <div className="vp-bar" dir="ltr">
        <input type="range" min={0} max={dur || 0} step="any" value={Math.min(pos, dur)} onChange={(e) => seek(+e.target.value)} aria-label={t("media.position")} />
        <span className="vp-time">{fmtDuration(pos * 1000)} / {fmtDuration(dur * 1000)}</span>
        {document.fullscreenEnabled && (
          <button className="icon-btn vp-full" aria-label={full ? t("media.exitFull") : t("media.full")}
            onClick={() => (full ? document.exitFullscreen() : box.current!.requestFullscreen()).catch(() => {})}>
            <Icon name={full ? "shrink" : "expand"} />
          </button>
        )}
      </div>
    </div>
  );
}

/** A room's or person's photo, full size: zoom like the gallery, and save. */
export function PhotoViewer({ mxc, name, onClose }: { mxc: string; name: string; onClose: () => void }) {
  const full = usePromise(mediaUrl({ url: mxc }));
  const thumb = usePromise(avatarUrl(mxc, 96 * 2)); // the avatar's own cached size, shown until the original loads
  const [closing, close] = useDismiss(onClose, 200);
  const [bare, setBare] = useState(false);
  const { stage, zoom, drag, moved, handlers } = useZoom(true, undefined, () => close());
  const [from] = useState(takeOrigin);
  useLayoutEffect(() => { if (from && stage.current) growFrom(stage.current, from); }, []);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // avatars carry no file name: name it after the person/chat
  const named = (type: string) => `${name.replace(/[\\/:*?"<>|]/g, "_")}.${type.split("/")[1]?.replace("jpeg", "jpg").replace(/\+.*/, "") || "jpg"}`;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || menuOpen()) return;
      e.preventDefault();
      e.stopImmediatePropagation(); // mustn't also close the sheet underneath
      close();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [close]);
  const src = full ?? thumb;
  return createPortal(
    <div className={"lightbox" + (closing ? " closing" : "") + (from ? " from-thumb" : "") + (bare ? " bare" : "")} role="dialog" aria-label={t("profile.viewPhoto")}
      style={drag ? { "--fade": 1 - drag / (stage.current?.clientHeight || 1) } as CSSProperties : undefined}>
      <header className="mv-bar">
        <button className="icon-btn" onClick={close} aria-label={t("common.back")}><Icon name="back" /></button>
        <span className="mv-who"><b dir="auto">{name}</b></span>
        <button className="icon-btn mv-more" aria-label={t("common.more")} aria-haspopup="menu" disabled={!full}
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left + r.width / 2, y: r.bottom }); }}><Icon name="more" /></button>
      </header>
      {menu && full && <MoreMenu at={menu} url={full} named={named} onClose={() => setMenu(null)} />}
      <div className="mv-stage" ref={stage} {...handlers} style={drag ? { transform: `translateY(${drag}px)` } : undefined} onClick={() => { if (!moved()) setBare((b) => !b); }}>
        {src ? <img src={src} alt={name} draggable={false} className={zoom.s > 1 ? "zoomed" : ""}
          style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})` }} /> : <span className="spinner" />}
      </div>
    </div>,
    document.body,
  );
}

// ---------- shared media ----------

const AUTO_PAGES = 10; // pages fetched on their own per tab before asking for "more"

type Item = { ev: MatrixEvent; kind: MediaKind };
type Page = { items: Item[]; end: string | null };

/** One page (newest first) of the room's media, files, links and audio. */
async function fetchPage(room: Room, from: string | null): Promise<Page> {
  const { events, end } = await historyPage(room, from);
  const items = events.filter((e) => !e.isRedacted() && !e.isRelation("m.replace"))
    .map((ev) => ({ ev, kind: mediaKind(ev.getType(), ev.getContent()) }))
    .filter((x): x is Item => !!x.kind);
  return { items, end };
}

/** Photos/videos, files, links and audio of a chat, newest first, under month headings: the chat info page's media tabs.
 *  One instance serves every tab (it keeps what it fetched); `onJump` closes whatever hosts us. */
export function MediaPanel({ room, tab, onJump, forward }: { room: Room; tab: MediaKind; onJump: () => void; forward?: (ev: MatrixEvent) => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [token, setToken] = useState<string | null | undefined>(undefined); // undefined = first page, null = start of history
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [viewing, setViewing] = useState<MatrixEvent | null>(null);
  const [autoLeft, setAutoLeft] = useState(AUTO_PAGES);
  const [seen, setSeen] = useState(true); // the bottom sentinel is on screen
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => setAutoLeft(AUTO_PAGES), [tab]);

  // refs, not state: the viewer asks for pages too, from a closure older than this render; one request at a time
  const st = useRef<{ items: Item[]; token: string | null | undefined; err: string; p: Promise<void> | null }>({ items: [], token: undefined, err: "", p: null });
  const more = () => {
    const s = st.current;
    if (s.token === null) return Promise.resolve();
    return (s.p ??= (async () => {
      setBusy(true);
      setError((s.err = ""));
      try {
        const p = await fetchPage(room, s.token ?? null);
        s.items = [...s.items, ...p.items];
        s.token = p.end;
        setItems(s.items);
        setToken(p.end);
      } catch (e) {
        setError((s.err = errText(e)));
      }
      s.p = null;
      setBusy(false);
      setAutoLeft((n) => n - 1);
    })());
  };
  const older = async () => { await more(); if (st.current.err) throw new Error(st.current.err); return st.current.token !== null; };

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setSeen(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  // keep paging while the list doesn't reach the bottom; capped so a chat without media doesn't walk its whole history
  useEffect(() => { if (seen && !busy && !error && token !== null && autoLeft > 0) more(); }, [seen, busy, token, autoLeft, error]);

  const shown = items.filter((x) => x.kind === tab).map((x) => x.ev);
  const jump = (ev: MatrixEvent) => { requestJump(room.roomId, ev.getId()!); onJump(); };
  const jumpBtn = (ev: MatrixEvent) => (
    <button className="icon-btn" onClick={() => jump(ev)} title={t("media.showInChat")} aria-label={t("media.showInChat")}><Icon name="thread" size={18} /></button>
  );
  const meta = (ev: MatrixEvent) => <small className="sm-meta" dir="auto">{senderName(ev)} · {stamp(ev.getTs())}</small>;
  const months = byMonth(shown);

  return (
    <>
      {months.map(([month, evs]) => (
        <section key={month}>
          <div className="ti-month">{month}</div>
          {tab === "media" ? (
            <div className="sm-grid">
              {evs.map((ev) => <Thumb key={ev.getId()} ev={ev} onClick={() => setViewing(ev)} />)}
            </div>
          ) : (
            <div className="sm-list">
              {evs.map((ev) => {
                const c = ev.getContent();
                return (
                  <div key={ev.getId()} className="sm-row">
                    {tab === "file" ? <FileRow c={c} />
                      : tab === "audio" ? <AudioPlayer track={trackFor(ev)} />
                      : (
                        <span className="sm-links">
                          {contentLinks(c).map((u) => <a key={u} href={u} target="_blank" rel="noreferrer noopener" dir="ltr"><Icon name="link" size={16} /> {u}</a>)}
                          <span className="muted" dir="auto">{previewText(ev)}</span>
                        </span>
                      )}
                    <span className="sm-row-foot">{meta(ev)}{jumpBtn(ev)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ))}
      <div ref={sentinel} className="sm-foot">
        {busy ? <span className="spinner inline" />
          : error ? <><p className="error">{error}</p><button onClick={() => void more()}>{t("common.retry")}</button></>
          : token === null ? (!shown.length && <p className="muted">{t("common.nothingFound")}</p>)
          : autoLeft <= 0 && <button className="ti-more" onClick={() => setAutoLeft(AUTO_PAGES)}>{t("media.searchOlder")}</button>}
      </div>
      {viewing && <MediaViewer items={() => st.current.items.filter((x) => x.kind === tab).map((x) => x.ev).reverse()}
        load={(o) => (o ? older() : Promise.resolve(false))} start={viewing} onClose={() => setViewing(null)} onJump={jump} actions={{ forward }} />}
    </>
  );
}

/** Newest first, cut where the month changes (in the app's calendar: Persian months in Farsi). */
function byMonth(evs: MatrixEvent[]) {
  const fmt = new Intl.DateTimeFormat(LOCALE, { month: "long", year: "numeric" });
  const out: [string, MatrixEvent[]][] = [];
  for (const ev of evs) {
    const m = fmt.format(ev.getTs());
    if (out.at(-1)?.[0] === m) out.at(-1)![1].push(ev); else out.push([m, [ev]]);
  }
  return out;
}

function Thumb({ ev, onClick }: { ev: MatrixEvent; onClick: () => void }) {
  const c = ev.getContent();
  const url = usePromise(thumbFor(c));
  return (
    <button className="sm-thumb" onClick={onClick} aria-label={c.body}>
      {url ? <img decoding="async" src={url} alt="" loading="lazy" /> : c.msgtype !== "m.video" && <span className="shimmer" />}
      {c.msgtype === "m.video" && <span className="sm-play"><Icon name="play" size={22} /></span>}
    </button>
  );
}
