import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import type { Room } from "matrix-js-sdk";
import { isHeicBlob, viewable } from "../heic.ts";
import { fmtNum, t } from "../i18n.ts";
import { Icon } from "../icons.tsx";
import { OVERLAY, pushBack } from "../back.ts";
import { emoteMap } from "../matrix.ts";
import { clipboardImages, isNative } from "../native.ts";
import { fileOf, galleryAlbums, galleryList, galleryOpenSettings, galleryPickMore, galleryRequest, galleryStatus, hasGallery, thumbUrl, type GalleryItem, type GalleryAlbum } from "../gallery.ts";
import { fmtDuration, galleryView, sheetSize, togglePick, type GalleryState } from "../logic.ts";
import { bdi, ContextMenu, errText, formatSize } from "./common.tsx";
import { EmojiPanel } from "./Emoji.tsx";
import { caretOf, EmoteInput, placeCaret } from "./EmoteInput.tsx";
import { alertDialog, editable, editImage } from "./dialog.tsx";
import { isSendKey } from "./Settings.tsx";
import { SchedulePicker } from "./Scheduled.tsx";
import { PickView } from "./PickView.tsx";
import { useLongPress } from "./useLongPress.ts";
import { PollEditor } from "./Poll.tsx";

// Leaflet only loads when the map opens
const MapTab = lazy(() => import("./MapPicker.tsx").then((m) => ({ default: m.MapTab })));

type Files = (f: (x: File[]) => File[]) => void;
export type Pick = { kind: "gallery"; item: GalleryItem } | { kind: "file"; file: File };
const same = (a: Pick, b: Pick) => (a.kind === "gallery" ? b.kind === "gallery" && a.item.id === b.item.id : b.kind === "file" && a.file === b.file);
const PAGE = 60;
/** Thumbnail px for a tile: its real pixels (3 across, the sheet or the 420px panel) with room for the photo's short side,
 *  since Android fits the thumbnail inside the square; the native side caps it at 512. */
const THUMB = Math.min(512, Math.max(256, Math.ceil(Math.min(innerWidth, 420) / 3 * devicePixelRatio * 1.35)));

/** The gallery as the sheet last saw it (state, Recent's first page), so opening shows it at once and refreshes behind;
 *  warmed a few seconds after start (no prompt: status only reads the permission) with the first thumbnails decoded. */
const warm: { g: GalleryState | null; items: GalleryItem[]; imgs: HTMLImageElement[] } = { g: null, items: [], imgs: [] };
const keepThumbs = (items: GalleryItem[]) => { warm.imgs = items.slice(0, 18).map((it) => Object.assign(new Image(), { src: thumbUrl(it.id, THUMB) })); };
if (hasGallery) setTimeout(() => {
  void galleryStatus().then(async (g) => {
    warm.g = g;
    if (!galleryView(g).grid || warm.items.length) return;
    warm.items = await galleryList({ limit: PAGE });
    keepThumbs(warm.items);
  }).catch(() => {});
}, 3000);

/** Files pasted into a caption or composer box. On Android the WebView hands the paste event no image (it stays on the system
 *  clipboard as a content:// URI), so the native side reads it off the clipboard like a picked photo. */
export function pasteFiles(e: ClipboardEvent, setFiles: Files) {
  const f = [...e.clipboardData.files];
  if (f.length) { e.preventDefault(); setFiles((x) => [...x, ...f]); return; }
  if (isNative) clipboardImages().then((g) => g?.length && setFiles((x) => [...x, ...g]));
}

export type Tab = "gallery" | "poll" | "map";
type Props = { room: Room; open: boolean; onClose: () => void; files: File[]; setFiles: Files; canSchedule: boolean;
  onSend: (files: File[], caption: string, asFile: boolean, asGif: boolean, sendAt?: number) => void; onCamera: () => void; onPickSystem: () => void; onPickPhotos: () => void;
  /** the bottom bar: Media / Location / Poll switch the sheet's body (`go`), Camera and File are actions; `active` gets the pill */
  tabs: (active: Tab, go: (t: Tab) => void) => ReactNode;
  /** the tab it opens on */
  tab: Tab; threadId: string | null;
  /** the map tab's sends; the sheet closes first */
  map: { canLocate: boolean; onPick(lat: number, lon: number): void; onPickSelf(lat: number, lon: number, acc: number): void; onLive?: () => void };
  /** a photo just taken: the editor opens on it straight away */
  editNext?: File | null; onEditing?: () => void };

/** The attach sheet: the phone's gallery (Android) and the files dropped, pasted or picked, as tiles to tick; then a caption bar. State resets on close. */
export function MediaSheet(p: Props) {
  return p.open ? <Sheet {...p} /> : null;
}

function Sheet({ room, onClose, files, setFiles, canSchedule, onSend, tabs, tab: tab0, threadId, map, onCamera, onPickSystem, onPickPhotos, editNext, onEditing }: Props) {
  const size = sheetSize(innerWidth, matchMedia("(pointer: fine)").matches);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [caption, setCaption] = useState("");
  const [asFile, setAsFile] = useState(false);
  const [asGif, setAsGif] = useState(false);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const [albumMenu, setAlbumMenu] = useState<{ x: number; y: number } | null>(null);
  const [sendMenu, setSendMenu] = useState<{ x: number; y: number } | null>(null);
  const [picking, setPicking] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [full, setFull] = useState(false);
  const [tab, setTab] = useState(tab0);
  const [opened, setOpened] = useState({ poll: tab0 === "poll", map: tab0 === "map" }); // a tab's body mounts at its first visit, then stays (hidden) so a draft or the map's place survives switching
  const [slot, setSlot] = useState<HTMLElement | null>(null); // the header's place for the poll's «Create»
  const [closing, setClosing] = useState(false);
  const [urls, setUrls] = useState<(string | null)[]>([]);
  const press = useLongPress(canSchedule ? (x, y) => setSendMenu({ x, y }) : undefined);
  const cap = useRef<HTMLDivElement>(null);
  const [view_, setView] = useState<number | null>(null); // the pick view: the tile it opened on
  const [edited, setEdited] = useState<Record<string, { file: File; url: string }>>({}); // gallery id → its edited photo
  const editedRef = useRef(edited);
  editedRef.current = edited;
  useEffect(() => () => Object.values(editedRef.current).forEach((e) => URL.revokeObjectURL(e.url)), []);
  const seen = useRef(new Set<File>());

  // refs: the back handler registers once, so it keeps its place in the back stack under the editor, picker or map opened over the sheet
  const live = useRef({ onClose, emoji, busy });
  live.current = { onClose, emoji, busy };
  const closed = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => () => { closed.current = true; }, []);
  // closing while the files are still being read is ignored (the send goes ahead)
  // the phone's sheet slides away first
  const close = () => {
    if (live.current.busy || closed.current) return;
    closed.current = true;
    flushSync(() => setClosing(true));
    setTimeout(() => live.current.onClose(), size === "sheet" ? 280 : 150); // the sheet slides down, the desktop panel pops out
  };
  useEffect(() => {
    // a menu, dialog or editor opened after the sheet (album switcher, ⋮, schedule picker, map) is on top: back and Esc are theirs
    const covered = () => [...document.querySelectorAll(OVERLAY + ", .modal")].some((d) => d !== root.current && !root.current?.contains(d) && !!(root.current!.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING));
    const back = () => { if (covered()) return false; if (live.current.emoji) setEmoji(false); else close(); }; // one back closes, even from full (scrolling down still stops at half)
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !covered()) { e.preventDefault(); back(); } };
    document.addEventListener("keydown", esc);
    const off = pushBack(back);
    return () => { document.removeEventListener("keydown", esc); off(); };
  }, []);

  /** Switch the body; the sheet goes back to half, so the new tab starts at the top. */
  function show(t: Tab) {
    setTab(t);
    if (t !== "gallery") setOpened((o) => (o[t] ? o : { ...o, [t]: true }));
    setFull(false);
    root.current?.scrollTo({ top: 0 });
  }
  const goTab = (t: Tab) => { if (t === "gallery" && !grid && (tab === "gallery" || (!hasGallery && !files.length))) onPickPhotos(); else if (t !== tab) show(t); }; // no gallery grid (web, or access denied): Media is the photo dialog

  // a file arriving (drop, paste, share, camera, picker) is ticked at once
  useEffect(() => {
    const fresh = files.filter((f) => !seen.current.has(f));
    if (!fresh.length) return;
    fresh.forEach((f) => seen.current.add(f));
    if (tab !== "gallery") show("gallery"); // they show up picked there
    setPicks((x) => [...x, ...fresh.map((file): Pick => ({ kind: "file", file }))]);
  }, [files]);
  /** `old` became `now` (typed as HEIC, edited): the same tile, the same place in the picks */
  const swap = (old: File, now: File) => {
    seen.current.add(now);
    setFiles((x) => x.map((y) => (y === old ? now : y)));
    setPicks((x) => x.map((y) => (y.kind === "file" && y.file === old ? { kind: "file", file: now } : y)));
  };
  // pickers (desktop Chrome, some Android galleries) give a HEIC no type: it would go as a file nothing can show
  useEffect(() => {
    files.forEach(async (f) => {
      if ((!f.type || f.type === "application/octet-stream") && await isHeicBlob(f)) swap(f, new File([f], f.name, { type: "image/heic", lastModified: f.lastModified }));
    });
  }, [files]);
  useEffect(() => {
    let u: (string | null)[] = [], gone = false;
    // a HEIC previews as a JPEG copy: decoding takes a moment, the rest show at once
    void Promise.all(files.map(async (f) => (f.type.startsWith("image/") ? URL.createObjectURL(await viewable(f).catch(() => f)) : null)))
      .then((x) => { u = x; if (gone) u.forEach((y) => y && URL.revokeObjectURL(y)); else setUrls(x); });
    return () => { gone = true; u.forEach((x) => x && URL.revokeObjectURL(x)); };
  }, [files]);
  const edit = async (f: File) => {
    const e = await editImage(f, { room });
    if (e && e !== f) swap(f, e);
  };
  /** The pick view's tools: edit that tile; the edited photo takes its place, and is ticked if it wasn't (like Telegram). */
  async function editPick(pk: Pick, tool: "crop" | "draw" | "adjust") {
    if (busy) return;
    const tick = (q: Pick) => setPicks((x) => (x.some((y) => same(y, q)) ? x : [...x, q]));
    if (pk.kind === "file") {
      const e = await editImage(pk.file, { room, tool });
      if (e && e !== pk.file) { swap(pk.file, e); tick({ kind: "file", file: e }); }
      return;
    }
    setBusy(true);
    try {
      const f = edited[pk.item.id]?.file ?? await fileOf(pk.item);
      setBusy(false);
      const e = await editImage(f, { room, tool });
      if (e && e !== f) { setEdited((x) => ({ ...x, [pk.item.id]: { file: e, url: URL.createObjectURL(e) } })); tick(pk); }
    } catch (e) { alertDialog(errText(e)); setBusy(false); }
  }
  useEffect(() => {
    if (editNext && files.includes(editNext)) { onEditing?.(); void edit(editNext); }
  }, [editNext, files]);

  // ---- the phone's gallery (Android) ----
  const [gstate, setGstate] = useState<GalleryState | null>(warm.g);
  const view = gstate ? galleryView(gstate) : null;
  const [albums, setAlbums] = useState<GalleryAlbum[]>([]);
  const [album, setAlbum] = useState<GalleryAlbum | null>(null); // null = Recent
  const [items, setItems] = useState<GalleryItem[]>(() => (warm.g && galleryView(warm.g).grid ? warm.items : []));
  const more_ = useRef({ done: false, busy: false, gen: 0 });
  const [reload, setReload] = useState(0); // bumped when the allowed photos may have changed
  const gref = useRef<{ s: GalleryState | null; away: boolean }>({ s: null, away: false }); // away: we sent the user to settings
  const recheck = () => galleryStatus().then((g) => {
    const changed = gref.current.s !== null && (gref.current.s !== g || gref.current.away);
    if (document.visibilityState === "visible") gref.current.away = false;
    gref.current.s = g; warm.g = g; setGstate(g);
    if (changed && document.visibilityState === "visible") setReload((n) => n + 1);
  }, () => setGstate("denied"));
  useEffect(() => {
    if (!hasGallery) return;
    void recheck();
    document.addEventListener("visibilitychange", recheck); // back from the settings
    return () => document.removeEventListener("visibilitychange", recheck);
  }, []);
  const grid = !!view?.grid;
  useEffect(() => { if (grid) void galleryAlbums().then(setAlbums, () => {}); }, [grid, gstate]);
  async function load(reset: boolean) {
    const m = more_.current;
    if (reset) { m.gen++; m.done = false; m.busy = false; } // the old page stays up until the new one is in: no blank grid
    if (m.busy || m.done) return;
    m.busy = true;
    const gen = m.gen;
    const last = reset ? undefined : itemsRef.current.at(-1);
    try {
      const page = await galleryList({ album: album?.id, before: last?.date, beforeId: last?.id, limit: PAGE });
      if (gen !== m.gen) return;
      if (page.length < PAGE) m.done = true;
      setItems((x) => (reset ? page : [...x, ...page]));
      if (reset && !album) { warm.items = page; keepThumbs(page); }
    } catch { if (gen === m.gen) m.done = true; }
    if (gen === m.gen) m.busy = false;
  }
  const itemsRef = useRef<GalleryItem[]>([]);
  itemsRef.current = items;
  useEffect(() => { if (grid) void load(true); }, [grid, gstate, album, reload]);
  const near = (e: { currentTarget: HTMLElement }) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 600) void load(false); };

  const toggle = (pk: Pick) => setPicks((x) => togglePick(x, pk, same));
  const num = (pk: Pick) => picks.findIndex((x) => same(x, pk)) + 1;
  const picked = picks.length;
  const hasVideo = picks.some((x) => (x.kind === "gallery" ? x.item.kind === "video" : x.file.type.startsWith("video/")));
  const hasImage = picks.some((x) => (x.kind === "gallery" ? x.item.kind === "image" : x.file.type.startsWith("image/")));

  async function go(sendAt?: number) {
    if (busy || !picked) return;
    setBusy(true);
    try {
      const list = await Promise.all(picks.map((x) => (x.kind === "file" ? x.file : edited[x.item.id]?.file ?? fileOf(x.item))));
      if (!closed.current) onSend(list, caption.trim(), asFile, asGif, sendAt);
    } catch (e) { alertDialog(errText(e)); setBusy(false); }
  }

  function insertEmoji(s: string) {
    const el = cap.current, [a, b] = el ? caretOf(el) : [caption.length, caption.length];
    setCaption(caption.slice(0, a) + s + caption.slice(b));
    requestAnimationFrame(() => el && placeCaret(el, a + s.length));
  }

  // bottom sheet: the whole screen scrolls, the panel starting half way down (Telegram's): scrolling the grid lifts the panel,
  // it stops wherever the finger leaves it, and at the top it becomes the full gallery with its own bar. Native scroll: no JS per frame.
  // the map tab doesn't scroll (finger drags are the map's): the handle strip sets `full` instead
  const toHalf = () => (tab === "map" ? setFull(false) : root.current?.scrollTo({ top: 0, behavior: "smooth" }));
  const onSheetScroll = (e: React.UIEvent<HTMLElement>) => {
    if (tab === "map") return;
    const el = e.currentTarget, panel = el.firstElementChild?.nextElementSibling as HTMLElement | null;
    if (tab === "gallery") near(e);
    setFull(!!panel && el.scrollTop >= panel.offsetTop - 1);
  };
  const grab = useRef<number | null>(null);
  const handle = tab !== "map" ? {} : { // up past 80px or a tap: full; down at half: close
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => { e.currentTarget.setPointerCapture(e.pointerId); grab.current = e.clientY; },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      if (grab.current === null) return;
      const dy = e.clientY - grab.current;
      grab.current = null;
      if (dy < -80 || Math.abs(dy) < 8) setFull(!full || dy < -80);
      else if (dy > 80) close();
    },
    onPointerCancel: () => { grab.current = null; },
  };
  // pulled down at half: close
  const pullY = useRef<number | null>(null);
  const pull = {
    onTouchStart: (e: React.TouchEvent<HTMLElement>) => { pullY.current = e.currentTarget.scrollTop <= 0 && !(e.target as Element).closest(".pe-grip, .mt") ? e.touches[0].clientY : null; }, // not from the map or a poll row's grip: their drags are theirs
    onTouchMove: (e: React.TouchEvent<HTMLElement>) => { if (pullY.current !== null && e.currentTarget.scrollTop <= 0 && e.touches[0].clientY - pullY.current > 80) { pullY.current = null; close(); } },
  };
  const foot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const f = foot.current;
    if (!f || size !== "sheet") return;
    const ro = new ResizeObserver(() => root.current?.style.setProperty("--foot", f.offsetHeight + "px"));
    ro.observe(f);
    return () => ro.disconnect();
  }, []);

  const sheet = size === "sheet";
  // the phone's keyboard: the page shrinks by it. Focus can't tell (hiding the keyboard keeps it), the height can
  const [kb, setKb] = useState(false);
  const rising = useRef(false); // a tap took the form up from half: aim again once the keyboard has resized the page
  /** Poll form: a field in use takes the sheet to full (by scrolling: `full` follows the scroll), clear of the keyboard. */
  function rise() {
    const el = document.activeElement, r = root.current;
    if (!sheet || !r || !el?.matches(".pe-in")) return;
    const top = r.querySelector<HTMLElement>(".ms-panel")!.offsetTop;
    const to = Math.max(top, r.scrollTop + el.getBoundingClientRect().bottom + 16 - r.clientHeight);
    if (r.scrollTop < top) rising.current = true;
    else if (!rising.current && r.scrollTop >= to) return;
    r.scrollTo({ top: to, behavior: "smooth" });
  }
  useEffect(() => {
    if (!sheet) return;
    let tall = innerHeight, width = innerWidth;
    const fit = () => {
      if (innerWidth !== width) { width = innerWidth; tall = 0; } // rotated: a new baseline
      tall = Math.max(tall, innerHeight);
      const up = tall - innerHeight > 120;
      setKb(up);
      if (up) { rise(); rising.current = false; return; }
      // keyboard gone: half the screen is taller again, so a full form has to scroll further to stay full
      const r = root.current;
      if (r?.matches(".ms-poll.full")) r.scrollTop = Math.max(r.scrollTop, r.querySelector<HTMLElement>(".ms-panel")!.offsetTop);
    };
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, []);
  // the poll and map tabs open with no keyboard, the composer's included
  useEffect(() => { if (sheet && tab !== "gallery") (document.activeElement as HTMLElement | null)?.blur(); }, [tab]);
  // desktop: centred on the chat (or thread) pane it was opened from, the rest of the window dimmed (Telegram's)
  const anchor = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (sheet) return;
    const place = () => {
      const r = anchor.current?.closest(".drop-zone")?.getBoundingClientRect();
      if (!r || !root.current) return;
      root.current.style.setProperty("--cx", r.left + r.width / 2 + "px");
      root.current.style.setProperty("--cy", r.top + r.height / 2 + "px");
    };
    place();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, []);
  const fileTiles = hasGallery ? [...files.keys()].reverse() : [...files.keys()]; // web: in the order added; Android: newest first, like the gallery
  const tiles: Pick[] = [...fileTiles.map((i): Pick => ({ kind: "file", file: files[i] })), ...(grid ? items.map((item): Pick => ({ kind: "gallery", item })) : [])];
  // the albums count every photo, so the full view says "3 of 1,240" while the grid has loaded only a page
  const galleryTotal = !grid ? 0 : more_.current.done ? items.length : Math.max(items.length, album ? album.count : albums.reduce((n, a) => n + a.count, 0));
  const srcOf = (pk: Pick) => (pk.kind === "file" ? urls[files.indexOf(pk.file)] ?? null : pk.item.kind === "video" ? thumbUrl(pk.item.id, 512) : edited[pk.item.id]?.url ?? `/_media/file/${pk.item.id}`);
  const tile = (key: string | number, pk: Pick, body: ReactNode, label: string, extra?: ReactNode) => {
    const n = num(pk);
    return (
      <div key={key} className={"ms-cell" + (n ? " on" : "")}>
        <button className="ms-tile" aria-label={label} aria-pressed={!!n} onClick={() => setView(tiles.findIndex((x) => same(x, pk)))}>{body}</button>
        <button className={"ms-pick" + (n ? " on" : "")} aria-hidden tabIndex={-1} onClick={() => toggle(pk)}>{n ? fmtNum(n) : ""}</button>
        {extra}
      </div>
    );
  };

  // files already picked (shared, camera) keep their grid: the card shrinks to a strip above it
  const cardEl = (compact: boolean) => view && view.card !== "none" && (
    <div className={"ms-card" + (compact ? " compact" : "")}>
      <b>{t("ms.accessTitle")}</b>
      <p>{t("ms.accessBody")}</p>
      {view.card === "ask" && <button className="primary" onClick={() => galleryRequest().then(setGstate, () => {})}>{t("ms.allow")}</button>}
      {view.card === "blocked" && <button className="primary" onClick={() => { gref.current.away = true; void galleryOpenSettings(); }}>{t("ms.openSettings")}</button>}
      <button className="ms-link" onClick={onPickSystem}>{t("ms.chooseGallery")}</button>
    </div>
  );

  const albumBtn = <button className="ms-album" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAlbumMenu({ x: r.left, y: r.bottom }); }}>{album?.name ?? t("ms.recent")} <Icon name="down" size={16} /></button>;
  const out = (
    <>
      <div className={"ms-back dim" + (closing ? " closing" : "")} onClick={close} />
      <div className={"ms ms-" + size + (full ? " full" : "") + (closing ? " closing" : "") + (tab === "map" ? " ms-map" : tab === "poll" ? " ms-poll" + (kb ? " kb" : "") : "")} role="dialog" aria-label={t("ms.title")} ref={root}
        {...(sheet ? { onScroll: onSheetScroll, ...pull } : {})}>
        {/* the sheet: no bar at half (Recent, like Telegram); the full gallery's bar fades in at the top. compact: the bar is always there.
            Poll: the title and «Create»; map: the title */}
        <div className={sheet ? "ms-top" : "ms-head"} inert={sheet && !full}>
          {sheet && <button className="icon-btn" aria-label={t("common.back")} title={t("common.back")} onClick={toHalf}><Icon name="back" /></button>}
          {tab === "poll" ? <b>{t("poll.new")}</b> : tab === "map" ? <b>{t("loc.title")}</b>
            : grid && (sheet || !picked) ? albumBtn : picked ? <b>{t("ms.selected", { count: picked })}</b> : <b>{t("ms.title")}</b>}
          {tab === "poll" && <span className="ms-slot" ref={setSlot} />}
          {tab === "gallery" && picked > 0 && (hasVideo || hasImage) && (
            <button className="icon-btn ms-more" aria-label={t("common.more")} title={t("common.more")} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMore({ x: r.left, y: r.bottom }); }}><Icon name="more" /></button>
          )}
        </div>
        <div className="ms-panel">
        {sheet && <div className="ms-handle" {...handle}><i /></div>}
        {opened.poll && (
          <div className="ms-body ms-pollb" hidden={tab !== "poll"} onFocus={rise} onClick={rise}>
            <PollEditor room={room} threadId={threadId} onDone={close} autoFocus={!sheet} head={(create) => (
              <>
                {slot && createPortal(create, slot)}
                {sheet && <div className="pe-head"><b>{t("poll.new")}</b>{create}</div>}
              </>
            )} />
          </div>
        )}
        {opened.map && (
          <div className="ms-body ms-mapb" hidden={tab !== "map"}>
            <Suspense fallback={null}>
              <MapTab canLocate={map.canLocate} onPick={(a, b) => { close(); map.onPick(a, b); }} onPickSelf={(a, b, c) => { close(); map.onPickSelf(a, b, c); }}
                onLive={map.onLive && (() => { close(); map.onLive!(); })} />
            </Suspense>
          </div>
        )}
        {tab === "gallery" && files.length > 0 && cardEl(true)}
        {tab !== "gallery" ? null : files.length === 0 && cardEl(false) ? cardEl(false) : (
          <div className="ms-grid" onScroll={sheet ? undefined : near}>
            {grid ? (
              <button className="ms-cell ms-camera" onClick={onCamera}><Icon name="camera" size={30} />{t("composer.camera")}</button>
            ) : hasGallery && !gstate ? null : ( // the phone, permission not read yet: no web tile flashing first
              <button className="ms-cell ms-add" onClick={onPickSystem}><Icon name="plus" size={30} />{t("ms.add")}</button>
            )}
            {view?.manage && <button className="ms-cell ms-add" onClick={() => galleryPickMore().then((g) => { gref.current.s = g; setGstate(g); setReload((n) => n + 1); }, () => {})}><Icon name="settings" size={26} />{t("ms.manage")}</button>}
            {fileTiles.map((i) => {
              const f = files[i], pk: Pick = { kind: "file", file: f }, u = urls[i];
              return tile(`f${i}`, pk,
                u ? <img src={u} alt="" /> : <span className="ms-file"><Icon name="file" size={28} /><b>{bdi(f.name)}</b><small dir="auto">{formatSize(f.size)}</small></span>,
                f.name,
                size === "compact" && u && num(pk) > 0 && editable(f) && <button className="ms-brush" aria-label={t("edit.edit")} title={t("edit.edit")} onClick={() => void edit(f)}><Icon name="brush" size={16} /></button>);
            })}
            {grid && items.map((it) => tile(it.id, { kind: "gallery", item: it },
              <>
                <img src={edited[it.id]?.url ?? thumbUrl(it.id, THUMB)} alt="" loading="lazy" />
                {it.kind === "video" && <span className="ms-dur"><Icon name="play" size={10} />{it.duration ? fmtDuration(it.duration) : ""}</span>}
              </>, it.name))}
          </div>
        )}
        </div>
        <div className="ms-foot" ref={foot}>
        {picked > 0 ? (
          <div className="ms-compose">
            <div className="ms-cap">
              <EmoteInput className="ms-caption" inputRef={cap} autoFocus={!sheet} value={caption} emotes={emoteMap(room)} placeholder={t("composer.caption")} aria-label={t("send.caption")}
                onChange={setCaption} onPaste={(e) => pasteFiles(e, setFiles)}
                onKeyDown={(e) => { if (isSendKey(e)) { e.preventDefault(); void go(); } }} />
              <button className="icon-btn ms-emoji" aria-label={t("packs.both")} aria-expanded={emoji} onMouseDown={(e) => e.preventDefault()} onClick={() => setEmoji((x) => !x)}><Icon name="smile" /></button>
            </div>
            <button className="send-btn ready ms-send" aria-label={t("composer.send")} title={t("composer.send")} disabled={busy} aria-busy={busy} onClick={press.click(() => void go())} {...press.handlers}>
              <Icon name="send" /><span className="ms-badge">{fmtNum(picked)}</span>
            </button>
          </div>
        ) : (
          <div className="ms-tabs" role="menu">{tabs(tab, goTab)}</div>
        )}
        {emoji && <EmojiPanel room={room} onEmoji={(k, custom) => insertEmoji(custom ? k + " " : k)} onClose={() => setEmoji(false)} />}
        </div>
      </div>
      {view_ !== null && <PickView items={tiles} total={fileTiles.length + galleryTotal} onNear={() => void load(false)} start={view_} srcOf={srcOf} num={num} count={picked} busy={busy} emotes={emoteMap(room)} caption={caption} setCaption={setCaption}
        onToggle={toggle} onEdit={(pk, tool) => void editPick(pk, tool)} onSend={() => void go()} onClose={() => setView(null)} />}
      {more && (
        <ContextMenu {...more} target=".ms-more" onClose={() => setMore(null)}>
          {hasImage && <button role="menuitemcheckbox" aria-checked={asFile} onClick={() => { setMore(null); setAsFile((x) => !x); }}><Icon name={asFile ? "check" : "file"} /> {t("send.asFile")}</button>}
          {hasVideo && <button role="menuitemcheckbox" aria-checked={asGif} onClick={() => { setMore(null); setAsGif((x) => !x); }}><Icon name={asGif ? "check" : "video"} /> {t("send.asGif")}</button>}
        </ContextMenu>
      )}
      {albumMenu && (
        <ContextMenu {...albumMenu} target=".ms-album" onClose={() => setAlbumMenu(null)}>
          <button role="menuitem" onClick={() => { setAlbumMenu(null); setAlbum(null); }}>{t("ms.recent")}</button>
          {albums.map((a) => <button key={a.id} role="menuitem" onClick={() => { setAlbumMenu(null); setAlbum(a); }}>{a.name} <small>{a.count}</small></button>)}
        </ContextMenu>
      )}
      {sendMenu && (
        <ContextMenu {...sendMenu} target=".ms-send" onClose={() => setSendMenu(null)}>
          <button role="menuitem" onClick={() => { setSendMenu(null); setPicking(true); }}><Icon name="clock" /> {t("schedule.title")}</button>
        </ContextMenu>
      )}
      {picking && <SchedulePicker onPick={(ts) => { setPicking(false); void go(ts); }} onClose={() => setPicking(false)} />}
    </>
  );
  // over the chat header and the sidebar: inside the composer it would stay under them. the anchor stays behind to find the pane
  return <>{createPortal(out, document.body)}{!sheet && <i ref={anchor} hidden />}</>;
}
