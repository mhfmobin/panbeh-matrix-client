import { rtl, t } from "../i18n.ts";
import { useLongPress } from "./useLongPress.ts";
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type KeyboardEvent as ReactKey, type RefObject } from "react";
import { Virtuoso } from "react-virtuoso";
import { EventType, NotificationCountType, UserEvent, type Room } from "matrix-js-sdk";
import { client, dmPeer, emoteMap, seenBy, whenSynced } from "../matrix.ts";
import { setMuted } from "../notify.ts";
import { isCallStart, useFolderOrder, useRooms, useSyncStatus, useTick, useTyping, type RoomRow } from "../hooks.ts";
import { ARCHIVED, leaveAndForget, markRead, PINNED, setMarkedUnread, setTag, unreadCount } from "../chats.ts";
import { applyFolderOrder, BASE_FOLDERS, inFolder, isUnread, listTime, moveFolder, normalize, num, type Folder } from "../logic.ts";
import { loadSnapshot, saveSnapshot, snapRow, type SnapRow } from "../listSnapshot.ts";
import { useSortableTabs } from "./useSortableTabs.ts";
import { overlayOpen, pushBack } from "../back.ts";
import { setBadge } from "../desktop.ts";
import logo from "../logo.svg";
import { Icon } from "../icons.tsx";
import { Avatar, bdi, ContextMenu, Dots, errText, formattedPlain, useChange, me, noticeText, previewText, RoomAvatar, roomAvatarMxc, senderName, SyncLabel } from "./common.tsx";
import { EmoteText } from "./Emoji.tsx";
import { Ticks } from "./Message.tsx";
import { NewChat } from "./NewChat.tsx";
import { RoomInfo } from "./ChatInfo.tsx";
import { MessageResults, requestJump } from "./Search.tsx";
import { addRecent, clearRecent, frequentChats, recentChats } from "../searchRecent.ts";
import { QuickSwitch } from "./QuickSwitch.tsx";
import { CallsList } from "./Calls.tsx";
import { alertDialog, confirmDialog } from "./dialog.tsx";
import { SCROLL_ANIM } from "./InfoFrame.tsx";
import { reducedMotion } from "./useDismiss.ts";

type Props = { loading?: boolean; selected?: string; onSelect: (id: string) => void; onSettings: () => void; banner?: ReactNode };
const FOLDER_KEY = (userId = client.getUserId()) => `panbeh.folder:${userId}`;
type Menu = { row: RoomRow | SnapRow; x: number; y: number };

export function Sidebar({ loading, selected, onSelect, onSettings, banner }: Props) {
  const { rows, spaces } = useRooms();
  const [folder, setFolder] = useState(() => localStorage.getItem(FOLDER_KEY()) ?? "all");
  const [query, setQuery] = useState("");
  const [spaceInfo, setSpaceInfo] = useState(false);
  const [archive, setArchive] = useState(false);
  const [calls, setCalls] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [quick, setQuick] = useState(false);
  const status = useSyncStatus();
  const [searching, setSearching] = useState(false);
  const [atTop, setAtTop] = useState(true);
  const typing = searching || !!query;
  const folded = FOLDS && !atTop && !typing; // Telegram: scrolled down, the search folds into an icon in the bar
  const scroll = useScrollbar();
  const searchInput = useRef<HTMLInputElement>(null);
  // Touch-and-hold on the pill: focus slides the pill up from under the finger, which cancels the hold (no paste menu). So while
  // a finger is down the slide waits for it to lift; if Android takes the hold for its paste menu (pointercancel) it waits for typing/paste.
  const touching = useRef(false), pending = useRef(false);
  const commitSearching = () => { if (pending.current) { pending.current = false; if (document.activeElement === searchInput.current) setSearching(true); } };
  const top = useTopHeight();

  const [order, setOrder] = useFolderOrder();
  // until the client has loaded its cache: the list as it was last shown (listSnapshot.ts), then the live one
  const snap = loading ? loadSnapshot(client.getUserId()!) : null;
  const folders = snap ? snapFolders(snap.folders) : applyFolderOrder([...BASE_FOLDERS, ...spaces.map((s) => ({ id: s.roomId, label: s.name }))], order);
  const listed: (RoomRow | SnapRow)[] = snap?.rows ?? rows;
  const active = folders.some((f) => f.id === folder) ? folder : "all";
  const q = normalize(query.trim());
  const archived = listed.filter((r) => inFolder(r, "archive"));
  const inArchiveView = archive && !q && archived.length > 0;
  const inCalls = calls && !q;
  useEffect(() => { if (!archived.length) setArchive(false); }, [archived.length]); // last one unarchived
  // Telegram: the search moves up with the list and fades, the tabs following it; --fold (0..FOLD_AT px, unitless) is how
  // far it has gone, set straight from the scroll position (state per frame would lag the finger)
  // The search's state (folded or not) belongs to the bar, not to a folder: it stays as it is when the folder changes, and
  // the new list is put where it fits (a folded bar needs the list scrolled past the search, an open one needs it at the top).
  // Each list still remembers how far it was scrolled; foldRef is the bar's state.
  const listKey = inArchiveView ? "archive" : active;
  const pos = useRef(new Map<string, number>());
  const foldRef = useRef(0);
  const searchList = q.length >= 2 || inCalls; // search results and calls are nobody's folder: they leave the bar's state alone
  const startTop = (key: string) => {
    const saved = pos.current.get(key) ?? 0;
    return !FOLDS ? saved : foldRef.current >= FOLD_AT ? Math.max(saved, FOLD_AT) : foldRef.current;
  };
  const setFold = (st: number) => {
    const f = Math.min(Math.max(st, 0), FOLD_AT);
    if (!searchList) foldRef.current = f;
    if (!SCROLL_ANIM) top.current?.parentElement?.style.setProperty("--fold", String(FOLDS && !typing ? f : 0));
    setAtTop(st < FOLD_AT);
  };
  const onList = (e: React.UIEvent<HTMLElement>) => {
    const st = e.currentTarget.scrollTop;
    if (!searchList) pos.current.set(listKey, st);
    setFold(st);
  };
  // Telegram: let go half-way and the search finishes the move, closed if more than half gone, open otherwise
  const onEnd = (e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget, st = el.scrollTop;
    if (FOLDS && !typing && !searchList && st > 0 && st < FOLD_AT) el.scrollTo({ top: st < FOLD_AT / 2 ? 0 : FOLD_AT, behavior: "smooth" });
  };
  useLayoutEffect(() => {
    const target = searchList ? 0 : startTop(listKey);
    setFold(target);
    // a short list has not grown its spare scroll yet when the list mounts, so the position can be clamped away: put it
    // back once laid out, and let the fold follow where the list really is
    const raf = requestAnimationFrame(() => {
      const side = top.current?.parentElement;
      const sc = side?.querySelector<HTMLElement>(".page.cur :is([data-virtuoso-scroller], .room-list.scroll)") ?? side?.querySelector<HTMLElement>("[data-virtuoso-scroller], .room-list.scroll");
      if (!sc) return;
      if (target && sc.scrollTop !== target) sc.scrollTop = target;
      setFold(sc.scrollTop);
    });
    return () => cancelAnimationFrame(raf);
  }, [listKey, inCalls, typing, searchList]);
  const shown = listed.filter((r) => (q ? normalize(nameOf(r)).includes(q) : inFolder(r, inArchiveView ? "archive" : active)));
  const unreadIn = (id: string) => listed.filter((r) => isUnread(r) && inFolder(r, id)).length;
  const unreadChats = listed.filter((r) => isUnread(r) && !r.muted).length;
  useEffect(() => { // saved as it's shown, for the next open
    if (loading) return;
    const userId = client.getUserId()!;
    saveSnapshot(userId, () => ({ rows: rows.map((r) => snapOf(r, userId)), folders }));
  });
  useEffect(() => { document.title = unreadChats ? t("app.titleUnread", { count: unreadChats }) : t("app.name"); setBadge(unreadChats); }, [unreadChats]);
  useEffect(() => () => setBadge(0), []); // signed out or switching accounts

  const nav = useRef<HTMLElement>(null);
  const indicator = useRef<HTMLSpanElement>(null);
  const { dragging, barProps } = useSortableTabs(nav, folders.map((f) => f.id), (from, to) => setOrder(moveFolder(folders.map((f) => f.id), from, to)));
  // keep the active tab visible (e.g. a remembered space folder past the edge)
  useEffect(() => { nav.current?.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [active, q]);

  // keyboard shortcuts; capture phase so we see the page before handlers that close things on the same key
  const keys = useRef({ shown, selected, onSelect });
  keys.current = { shown, selected, onSelect };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { shown, selected, onSelect } = keys.current;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && e.code === "KeyK") { e.preventDefault(); setQuick((x) => !x); return; }
      if (mod && !e.altKey && e.code === "KeyF" && selected) { e.preventDefault(); dispatchEvent(new Event("panbeh-search")); return; }
      if (e.altKey && !mod && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        const i = shown.findIndex((r) => r.id === selected);
        const next = shown[i < 0 ? 0 : i + (e.key === "ArrowDown" ? 1 : -1)];
        if (next) onSelect(next.id);
        return;
      }
      if (e.key === "Escape" && selected && !e.defaultPrevented && !busyEsc(e)) location.hash = "";
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, []);

  const activeSpace = spaces.find((s) => s.roomId === active);
  // Folders are pages of one sideways scroller (.pager): the browser moves them with the finger and snaps them, off the
  // main thread. Telegram: everything else follows the pages' position. The pill's place and width and the tabs' colors
  // come from it on every scroll (syncTabs), and a tapped tab glides the pages there (glideTo): a far one one page only,
  // the folder left moved beside it for the glide (Telegram's: nothing in between shows).
  const pager = useRef<HTMLDivElement>(null);
  const paging = useRef(false); // a scroll of the pages is under way: don't steer it
  const glide = useRef(0); // the running glide's frame request, 0 when none
  const jump = useRef<{ src: number; dst: number } | null>(null); // a far glide: the page left (src) sits beside dst
  const [kept, setKept] = useState(""); // the folder left stays drawn while the next glides in
  const pick = (id: string) => { setKept(active); setFolder(id); localStorage.setItem(FOLDER_KEY(), id); setArchive(false); };
  const at = (el: HTMLElement, slot: number) => (rtl ? -1 : 1) * slot * el.clientWidth;
  /** Ends a glide where it is going: cut short (a touch, another tap), it lands at once. */
  const stopGlide = () => {
    if (!glide.current) return;
    cancelAnimationFrame(glide.current);
    glide.current = 0;
    const el = pager.current;
    if (!el) return;
    if (jump.current) { // the pages back in order: dst keeps its place
      el.scrollLeft = at(el, jump.current.dst);
      jump.current = null;
      for (const p of el.children) (p as HTMLElement).style.removeProperty("order");
    }
    el.style.removeProperty("scroll-snap-type");
  };
  // a tap overrides a scroll of the pages still under way (a swipe's glide, the last tap's glide)
  const tapTab = (id: string) => {
    clearTimeout(settleTimer.current);
    paging.current = false;
    pick(id);
  };
  const tabOf = (id: string) => nav.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) ?? null;
  const pillAt = (a: HTMLElement, b: HTMLElement, k: number) => {
    const ind = indicator.current;
    if (!ind) return;
    ind.style.width = a.offsetWidth + (b.offsetWidth - a.offsetWidth) * k + "px"; // its own width, not scaled: the round ends stay round
    ind.style.transform = `translateX(${a.offsetLeft + (b.offsetLeft - a.offsetLeft) * k}px)`;
  };
  const syncTabs = () => {
    const el = pager.current;
    if (!el || !folders.length) return;
    if (jump.current) { // a far glide: the pill goes straight from the tab left to the one tapped
      const { src, dst } = jump.current, k = Math.max(0, Math.min(1, 1 - Math.abs(Math.abs(el.scrollLeft) / (el.clientWidth || 1) - dst)));
      const a = tabOf(folders[src].id), b = tabOf(folders[dst].id);
      if (a && b) pillAt(a, b, k);
      folders.forEach((f, j) => tabOf(f.id)?.style.setProperty("--on", String(j === dst ? k : j === src ? 1 - k : 0)));
      return;
    }
    const p = Math.min(Math.abs(el.scrollLeft) / (el.clientWidth || 1), folders.length - 1), i = Math.floor(p);
    const a = tabOf(folders[i].id), b = folders[i + 1] ? tabOf(folders[i + 1].id) : a;
    if (a && b) pillAt(a, b, p - i);
    folders.forEach((f, j) => tabOf(f.id)?.style.setProperty("--on", String(Math.max(0, 1 - Math.abs(p - j))))); // the label's color crosses over with the pill
  };
  const glideTo = (i: number) => {
    const el = pager.current;
    if (!el) return;
    stopGlide();
    const to = at(el, i);
    if (reducedMotion() || Math.abs(to - el.scrollLeft) < 1) { el.scrollLeft = to; return; }
    el.style.scrollSnapType = "none"; // snapping would pull each step back to a page
    // a far tab: the page left moves beside the tapped one (flex order; dst keeps its slot), the view with it, in one frame
    const p = Math.abs(el.scrollLeft) / (el.clientWidth || 1), src = Math.round(p);
    if (Math.abs(i - src) > 1 && src < folders.length) {
      const dir = i > src ? 1 : -1, pages = el.children as HTMLCollectionOf<HTMLElement>;
      for (let j = 0; j < pages.length; j++) pages[j].style.order = String(j * 2);
      pages[src].style.order = String(i * 2 - dir);
      jump.current = { src, dst: i };
      el.scrollLeft = at(el, i - dir + (p - src));
      syncTabs();
    }
    const from = el.scrollLeft;
    let t0 = 0;
    const step = (now: number) => {
      t0 ||= now;
      const k = Math.min((now - t0) / GLIDE_MS, 1);
      el.scrollLeft = from + (to - from) * (1 - (1 - k) ** 4);
      if (k < 1) glide.current = requestAnimationFrame(step);
      else { stopGlide(); settle(); }
    };
    glide.current = requestAnimationFrame(step);
  };
  useEffect(() => stopGlide, []);
  const pageAt = (el: HTMLElement) => folders[Math.round(Math.abs(el.scrollLeft) / (el.clientWidth || 1))];
  const settle = () => {
    if (glide.current || !paging.current) return; // a glide settles itself at its end
    paging.current = false;
    const el = pager.current;
    if (!el) return; // gone meanwhile (a search started)
    syncTabs();
    const f = pageAt(el);
    if (f && f.id !== active) pick(f.id);
  };
  const settleTimer = useRef(0);
  const onPager = () => {
    const el = pager.current;
    if (!el) return;
    if (!paging.current) {
      paging.current = true;
      // the bar's fold belongs to the bar: the pages beside line up with it before they come into view
      for (const p of el.querySelectorAll<HTMLElement>(".page:not(.cur)")) {
        const sc = p.querySelector<HTMLElement>("[data-virtuoso-scroller], .room-list.scroll"), want = startTop(p.dataset.id!);
        if (sc && Math.abs(sc.scrollTop - want) > 1) sc.scrollTop = want;
      }
    }
    syncTabs();
    clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(settle, 200); // no scrollend (older engines), or a scroll that never ends one
  };
  useEffect(() => {
    const el = pager.current;
    if (!el) return;
    el.addEventListener("scrollend", settle);
    return () => el.removeEventListener("scrollend", settle);
  });
  // the chosen folder's page in view: glided there, or put there at once the first time
  const pagerShown = !inArchiveView && !(loading && !snap) && !q && !typing;
  const placed = useRef(-1);
  useLayoutEffect(() => {
    const el = pager.current, i = folders.findIndex((f) => f.id === active);
    if (!el || i < 0 || paging.current) { if (!el) placed.current = -1; return; }
    if (Math.abs(Math.abs(el.scrollLeft) / (el.clientWidth || 1) - i) > 0.01) {
      if (placed.current >= 0) glideTo(i);
      else el.scrollLeft = (rtl ? -1 : 1) * i * el.clientWidth;
    }
    placed.current = i;
  }, [active, folders.map((f) => f.id).join("\n"), pagerShown]);
  useTabLine(nav, indicator, [active, folders.map((f) => f.id).join("\n"), !q && !inArchiveView && !inCalls, pagerShown], pagerShown ? syncTabs : null);
  // the folders beyond the neighbors are drawn once the phone is idle: none of them costs the start anything
  const [allPages, setAllPages] = useState(false);
  useEffect(() => {
    if (allPages || loading) return;
    const ric = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 1500));
    const id = ric(() => setAllPages(true), { timeout: 3000 });
    return () => (window.cancelIdleCallback ?? clearTimeout)(id);
  }, [allPages, loading]);
  // Android back, last resort (an open chat closes first): leave the search, the archive, then return to the first folder
  const backState = useRef({ query, typing, archive, calls, active, pick });
  backState.current = { query, typing, archive, calls, active, pick };
  useEffect(() => pushBack(() => {
    const b = backState.current;
    if (b.typing) { setQuery(""); (document.activeElement as HTMLElement | null)?.blur(); return true; }
    if (b.calls) { setCalls(false); return true; }
    if (b.archive) { setArchive(false); return true; }
    if (b.active !== BASE_FOLDERS[0].id) { b.pick(BASE_FOLDERS[0].id); return true; }
    return false;
  }, { low: true }), []);
  const item = (r: RoomRow | SnapRow, fromSearch = false) => (
    <RoomItem row={r} active={r.id === selected} sig={"room" in r ? rowSig(r) : r} onClick={() => { if (fromSearch) addRecent(r.id); onSelect(r.id); }} onMenu={(x, y) => setMenu({ row: r, x, y })} />
  );

  /** A folder's list. The shown one scrolls the bar's fold and keeps its place; the others wait beside it. */
  const listOf = (id: string) => {
    const main = id === listKey, list = main ? shown : listed.filter((r) => inFolder(r, id));
    const head = id === "all" ? archiveRow : spaceRow(id);
    return list.length === 0 ? <EmptyList onScroll={main ? onList : undefined} head={head} />
      : <Virtuoso className={"room-list" + (main ? scroll.cls : "")} isScrolling={main ? scroll.on : undefined} initialScrollTop={startTop(id)} data={list} onScroll={main ? onList : undefined} onScrollEnd={main ? onEnd : undefined}
        components={TOP_SPACE} context={head} initialItemCount={firstRows(list)} computeItemKey={(_, r) => r.id} itemContent={(_, r) => item(r)} />;
  };
  // Telegram: the archive is the list's first row (it scrolls away with the chats), not part of the bar
  const archiveRow = !q && !inArchiveView && archived.length > 0 && (
    <button className="space-row archive-row" onClick={() => setArchive(true)}>
      <Icon name="archive" size={18} /> {t("archive")} <small>{num(archived.length)}</small>
      {unreadIn("archive") > 0 && <span className="badge muted">{num(unreadIn("archive"))}</span>}
    </button>
  );

  // a space's settings row heads its own page, so it swipes with it and the bar's height never changes
  const spaceRow = (id: string) => !q && !inArchiveView && spaces.some((s) => s.roomId === id) && (
    <button className="space-row" onClick={() => setSpaceInfo(true)}><Icon name="space" size={18} /> {t("sidebar.manageSpace")}</button>
  );

  return (
    <aside className={"sidebar" + (folded ? " folded" : "") + (typing ? " typing" : "")}>
      <div className="sidebar-top" ref={top}>
        <header className="sidebar-head">
          {inArchiveView || inCalls
            ? <button className="icon-btn" onClick={() => inCalls ? setCalls(false) : setArchive(false)} title={t("common.back")} aria-label={t("common.back")}><Icon name="back" /></button>
            : <img className="logo" src={logo} alt="" />}
          {status ? <SyncLabel status={status} /> : <h1 className="sidebar-title">{t("app.name")}</h1>}
          <button className="icon-btn search-icon" tabIndex={folded ? 0 : -1} aria-hidden={!folded} onClick={() => searchInput.current?.focus()} title={t("common.search")} aria-label={t("sidebar.searchChats")}><Icon name="search" /></button>
          {!inCalls && !inArchiveView && <button className="icon-btn" onClick={() => setCalls(true)} title={t("calls.title")} aria-label={t("calls.title")}><Icon name="phone" /></button>}
          <button className="icon-btn" onClick={onSettings} title={t("settings.title")} aria-label={t("settings.title")}><Icon name="gear" /></button>
        </header>
        <label className="search">
          <Icon name="search" size={16} />
          <input ref={searchInput} value={query} onChange={(e) => setQuery(e.target.value)} onPointerDown={(e) => { if (e.pointerType === "touch") { touching.current = true; const up = (ev: PointerEvent) => { touching.current = false; if (ev.type === "pointerup") commitSearching(); }; addEventListener("pointerup", up, { once: true }); addEventListener("pointercancel", up, { once: true }); } }}
            onFocus={() => { if (touching.current) pending.current = true; else setSearching(true); }} onBlur={() => { pending.current = false; setSearching(false); }} placeholder={inArchiveView ? t("sidebar.searchAll") : t("common.search")} aria-label={t("sidebar.searchChats")}
            onKeyDown={(e) => { if (e.key === "Enter" && shown[0]) { if (q.length >= 2) addRecent(shown[0].id); onSelect(shown[0].id); setQuery(""); } if (e.key === "Escape") setQuery(""); }} />
          {typing && <button className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => { setQuery(""); searchInput.current?.blur(); }} title={t("sidebar.closeSearch")} aria-label={t("sidebar.closeSearch")}><Icon name="close" size={16} /></button>}
        </label>
        {banner}
        {inArchiveView && <h2 className="archive-title">{t("archive")}</h2>}
        {inCalls && <h2 className="archive-title">{t("calls.title")}</h2>}
        {!inCalls && <>
          {!q && !inArchiveView && (
            <nav className={"folders" + (dragging ? " sorting" : "")} role="tablist" ref={nav} {...barProps}
              // mouse wheel scrolls the tabs sideways: "down" moves toward the end (the left in RTL)
              onWheel={(e) => { if (!e.deltaX) e.currentTarget.scrollBy({ left: rtl ? -e.deltaY : e.deltaY }); }}>
              {folders.map((f) => {
                const n = unreadIn(f.id);
                return (
                  <button key={f.id} data-id={f.id} role="tab" aria-selected={f.id === active} className={(f.id === active ? "on" : "") + (f.id === dragging ? " dragging" : "")} onClick={() => tapTab(f.id)}>
                    {f.label}{n > 0 && <span className="folder-badge">{num(n)}</span>}
                  </button>
                );
              })}
              <span className="folder-indicator" ref={indicator} aria-hidden />
            </nav>
          )}
        </>}
      </div>
      {inCalls ? <div className="calls-pane"><CallsList rooms={rows.filter((r) => !r.invite).map((r) => r.room)} onSelect={onSelect} /></div> : <>
      {q.length >= 2 ? (
        <div className="room-list scroll" onScroll={onList}>
          {shown.length === 0 ? null : <><h3 className="band">{t("search.chats")}</h3>{shown.map((r) => <div key={r.id}>{item(r, true)}</div>)}</>}
          <MessageResults term={query} onPick={(roomId, eventId) => { requestJump(roomId, eventId); addRecent(roomId); onSelect(roomId); setQuery(""); }} />
        </div>
      ) : typing && !inArchiveView ? (
        <div className="room-list scroll" onScroll={onList}><SearchStart rows={rows} onPick={(id) => { addRecent(id); onSelect(id); setQuery(""); searchInput.current?.blur(); }} /></div>
      ) : (
        <div className="list-swipe">
          {loading && !snap // not a list still filling in from the sync cache: chats would land between the ones already shown
            ? <div className="skeleton-list" aria-busy aria-label={t("sidebar.syncing")}>{[0, 1, 2, 3, 4, 5, 6].map((i) => <div key={i} className="skeleton-row" style={{ animationDelay: i * 0.06 + "s" }}><i className="skeleton avatar-sk" /><span><i className="skeleton" style={{ width: 55 - (i % 3) * 8 + "%" }} /><i className="skeleton" style={{ width: 85 - (i % 4) * 10 + "%" }} /></span></div>)}</div>
            : !pagerShown ? listOf(listKey)
            : <div className="pager" ref={pager} onScroll={onPager} onTouchStart={stopGlide}>
              {folders.map((f, i) => {
                const near = Math.abs(i - folders.findIndex((x) => x.id === active)) <= 1 || f.id === kept;
                return (
                  <div key={f.id} data-id={f.id} className={"page" + (f.id === active ? " cur" : "")} aria-hidden={f.id !== active || undefined}>
                    {(near || allPages) && listOf(f.id)}
                  </div>
                );
              })}
            </div>}
        </div>
      )}
      </>}
      <NewChat activeSpace={activeSpace?.roomId} onOpen={(id, space) => (space ? pick(id) : onSelect(id))} />
      {spaceInfo && activeSpace && <RoomInfo room={activeSpace} onClose={() => setSpaceInfo(false)} />}
      {menu && <ChatMenu {...menu} onClose={() => setMenu(null)} />}
      {quick && <QuickSwitch rows={rows} onPick={(id) => { setQuick(false); onSelect(id); }} onClose={() => setQuick(false)} />}
    </aside>
  );
}

/** Esc belongs to whatever is open on top (sheets, menus, mention list, reply/edit bar) or to a field being typed in. */
function busyEsc(e: KeyboardEvent) {
  if (overlayOpen() || document.querySelector(".search-pill, .sched-pill")) return true; // .search-pill, .sched-pill: in-chat search and scheduled mode close themselves
  const t = e.target as HTMLInputElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA") && t.value !== "";
}

/** The chat actions in the context menu. */
/** What the row's menu does, as the row showed it (a saved row's choices are made before its room has loaded). */
function chatOps(row: RoomRow | SnapRow, room: Room) {
  const unread = isUnread(row);
  return {
    unread,
    pin: () => setTag(room, PINNED, !row.pinned),
    archive: () => setTag(room, ARCHIVED, !row.archived),
    read: () => (unread ? markRead(room) : setMarkedUnread(room, true)),
  };
}

function OnlineDot({ room }: { room: Room }) {
  const peer = dmPeer(room);
  const u = peer ? client.getUser(peer) : null;
  useTick(client, [UserEvent.Presence]);
  return u?.presence === "online" ? <i className="online-dot" aria-label={t("seen.online")} /> : null;
}

/** What a row shows of its last message ("You: …", a group's "Sender: …"), and the custom emoji in it, code → mxc. */
function lastPreview(row: RoomRow): { preview: string; emotes?: ReadonlyMap<string, string> } {
  const { last, kept } = row;
  if (row.invite) return { preview: t("room.invite") };
  if (kept) return { preview: kept.preview, emotes: kept.emotes && new Map(kept.emotes) };
  if (!last) return { preview: "" };
  if (isCallStart(last)) return { preview: "📞 " + noticeText(last) }; // names the caller itself
  const who = last.getSender() === me() ? t("common.you") : row.isDM ? "" : bdi(senderName(last).split(" ")[0]);
  return { preview: (who ? who + ": " : "") + previewText(last), emotes: formattedPlain(last.getContent())?.emotes };
}

/** A row as saved for the next open. One still decrypting keeps what it was saved with: its text isn't known yet. */
function snapOf(row: RoomRow, userId: string): SnapRow {
  const { room, last } = row;
  const pending = last?.getType() === EventType.RoomMessageEncrypted && !last.isDecryptionFailure();
  const before = pending ? snapRow(userId, row.id) : undefined;
  const { preview, emotes } = lastPreview(row);
  const mine = last && !isCallStart(last) && last.getSender() === userId && !last.status;
  return {
    id: row.id, isDM: row.isDM, unread: row.unread, spaces: row.spaces, marked: row.marked, archived: row.archived, muted: row.muted,
    name: room.name, avatar: roomAvatarMxc(room) ?? undefined, ts: row.ts, invite: row.invite, pinned: row.pinned,
    mention: row.unread > 0 && unreadCount(room, NotificationCountType.Highlight) > 0,
    draft: row.draft?.body.split("\n")[0],
    ...(before ?? {
      lastId: row.kept?.lastId ?? last?.getId(), preview, emotes: emotes && [...emotes],
      ticks: row.kept?.ticks ?? (mine && last ? (seenBy(room, last).length ? "seen" : "sent") : undefined),
    }),
  };
}

/** The search before typing: frequent chats in a row, recent ones below. Rooms gone or not joined are skipped. */
function SearchStart({ rows, onPick }: { rows: RoomRow[]; onPick: (id: string) => void }) {
  const byId = new Map(rows.filter((r) => !r.invite && !r.room.isSpaceRoom()).map((r) => [r.id, r]));
  const counted = frequentChats().flatMap((id) => byId.get(id) ?? []);
  const frequent = counted.length ? counted : [...byId.values()].filter((r) => r.isDM).sort((a, b) => b.ts - a.ts).slice(0, 8);
  const [recent, setRecent] = useState(recentChats);
  const list = recent.flatMap((id) => byId.get(id) ?? []);
  const arrows = (e: ReactKey<HTMLElement>) => {
    const step = (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0) * (rtl ? -1 : 1);
    if (!step) return;
    const btns = [...e.currentTarget.querySelectorAll("button")];
    btns[btns.indexOf(document.activeElement as HTMLButtonElement) + step]?.focus();
    e.preventDefault();
  };
  return <>
    {frequent.length > 0 && (
      <div className="frequent" onKeyDown={arrows} onWheel={(e) => { if (!e.deltaX) e.currentTarget.scrollBy({ left: rtl ? -e.deltaY : e.deltaY }); }}>
        {frequent.map((r) => (
          <button key={r.id} className="frequent-item" onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(r.id)}>
            <RoomAvatar room={r.room} size={54} /><span>{r.room.name.split(/\s+/)[0]}</span>
          </button>
        ))}
      </div>
    )}
    {list.length > 0 && <>
      <h3 className="band recent-band">{t("search.recent")}<button onMouseDown={(e) => e.preventDefault()} onClick={() => { clearRecent(); setRecent([]); }}>{t("search.clearAll")}</button></h3>
      {list.map((r) => {
        const peer = r.isDM ? dmPeer(r.room) : undefined; // the new-chat picker's line: the Matrix id; groups: member count
        return (
          <button key={r.id} className="user-row recent-row" onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(r.id)}>
            <RoomAvatar room={r.room} size={42} />
            <span><b>{r.room.name}</b><small dir={peer ? "ltr" : undefined}>{peer ?? t("room.members", { count: r.room.getJoinedMemberCount() })}</small></span>
          </button>
        );
      })}
    </>}
  </>;
}

type ItemProps = { row: RoomRow | SnapRow; active: boolean; sig: unknown; onClick: () => void; onMenu: (x: number, y: number) => void };
const nameOf = (r: RoomRow | SnapRow) => ("room" in r ? r.room.name : r.name);

/** What a row shows, worked out when the list renders: the SDK changes events and rooms in place, so the old props can't
 *  be compared with the new. Typing, presence and ticks re-render themselves. The callbacks are left out: they only use
 *  the row's id and setters. */
function rowSig(r: RoomRow) {
  const l = r.last, k = r.kept;
  return [r.id, r.ts, r.unread, r.pinned, r.archived, r.marked, r.muted, r.invite, r.isDM, r.draft?.body,
    k?.lastId, k?.preview, k?.ticks, r.room.name, roomAvatarMxc(r.room), unreadCount(r.room, NotificationCountType.Highlight),
    l?.getId(), l?.status, l?.getType(), l?.isDecryptionFailure(), l?.isRedacted(), l?.replacingEventId(), l?.sender?.name].join("\u0000");
}
const RoomItem = memo(RoomItemInner, (a, b) => a.active === b.active && a.sig === b.sig);

/** A chat's row, live or as saved (until the client has loaded its cache): one component, so the live list takes the
 *  saved one's place without drawing a row again. */
function RoomItemInner({ row, active, onClick, onMenu }: ItemProps) {
  const live = "room" in row ? row : undefined, room = live?.room, last = live?.last, kept = live ? undefined : (row as SnapRow);
  const { click, handlers } = useLongPress(row.invite ? undefined : onMenu);
  let { preview, emotes } = live ? lastPreview(live) : { preview: kept!.preview, emotes: kept!.emotes && new Map(kept!.emotes) };
  const typers = useTyping(room);
  const typing = row.invite ? [] : typers;
  if (typing.length) preview = row.isDM ? t("typing.dm") : t("typing.single", { a: bdi(typing[0].name.split(" ")[0]) });
  const draft = !typing.length && (live ? live.draft?.body.split("\n")[0] : kept!.draft);
  if (draft) { preview = draft; emotes = room && emoteMap(room); } // composer text: this room's emoji
  const mine = last && room && !row.invite && !isCallStart(last) && last.getSender() === me(); // sent/seen, like in the chat
  const saved = live ? live.kept?.ticks : !kept!.draft && kept!.ticks;
  const muted = !!row.muted;
  const bumped = useChange(row.unread);
  const previewChanged = useChange(preview, 350);
  const mentioned = room ? row.unread > 0 && unreadCount(room, NotificationCountType.Highlight) > 0 : kept!.mention;
  return (
    <button className={"room-item" + (active && HILITE ? " active" : "")} data-room={row.id} onClick={click(onClick)} {...handlers}>
      <span className="avatar-wrap"><Avatar mxc={room ? roomAvatarMxc(room) : kept!.avatar} name={nameOf(row)} id={row.id} size={52} />{room && row.isDM && !row.invite && <OnlineDot room={room} />}</span>
      <div className="room-item-body">
        <div className="room-item-top">
          <span className="room-name">{nameOf(row)}</span>
          {muted && <span className="room-muted" aria-label={t("chat.muted")}><Icon name="bellOff" size={14} /></span>}
          <span className={"room-time" + (row.pinned ? " pinned" : "")}>{row.pinned && <span className="pin-mark" role="img" aria-label={t("chat.pinned")}><Icon name="pin" size={13} /></span>}{mine ? <Ticks ev={last} room={room} /> : saved && <SavedTicks seen={saved === "seen"} />}{listTime(row.ts)}</span>
        </div>
        <div className="room-item-bottom">
          <span className={"room-preview" + (typing.length ? " typing" : "") + (previewChanged ? " changed" : "")}>{draft && <span className="draft">{t("sidebar.draft")} </span>}{typing.length ? preview : <EmoteText text={preview} emotes={emotes} />}{typing.length > 0 && <Dots />}</span>
          {mentioned && <span className="badge">@</span>}
          {(row.unread > 0 || row.invite) ? <span className={"badge" + (muted ? " muted" : "") + (bumped ? " bump" : "")}>{row.invite ? "!" : num(row.unread)}</span>
            : row.marked && <span className={"badge dot" + (muted ? " muted" : "")} aria-label={t("folder.unread")} />}
        </div>
      </div>
    </button>
  );
}

function ChatMenu({ row, x, y, onClose }: Menu & { onClose: () => void }) {
  // a saved row (the client is still loading): the choice is made now and carried out once its room is in
  const roomOf = async () => { if (!("room" in row)) await whenSynced(); return client.getRoom(row.id); }; // gone since: nothing to do
  const run = (fn: (room: Room) => Promise<unknown>) => { onClose(); roomOf().then((r) => r && fn(r)).catch((e) => alertDialog(errText(e))); };
  const unread = isUnread(row);
  const op = (k: "pin" | "archive" | "read") => run((room) => chatOps(row, room)[k]());
  const name = "room" in row ? row.room.name : row.name;
  return (
    <ContextMenu x={x} y={y} target=".room-item" onClose={onClose}>
        <button role="menuitem" onClick={() => op("pin")}>
          <Icon name="pin" /> {row.pinned ? t("msg.unpin") : t("msg.pin")}</button>
        <button role="menuitem" onClick={() => op("archive")}>
          <Icon name="archive" /> {row.archived ? t("chat.unarchive") : t("archive")}</button>
        <button role="menuitem" onClick={() => op("read")}>
          <Icon name={unread ? "checks" : "unread"} /> {unread ? t("chat.markRead") : t("chat.markUnread")}</button>
        <button role="menuitem" onClick={() => run((room) => setMuted(room, !row.muted))}>
          <Icon name={row.muted ? "bell" : "bellOff"} /> {row.muted ? t("chat.unmute") : t("chat.mute")}</button>
        <button role="menuitem" className="danger-item"
          onClick={() => confirmDialog(t("chat.leaveQ", { name }), { danger: true }).then((y) => y && run((room) => leaveAndForget(room)))}>
          <Icon name="trash" /> {t("chat.leave")}</button>
    </ContextMenu>
  );
}

/** Saved folders, the base ones named in the current language. */
const snapFolders = (f: Folder[]) => f.map((x) => BASE_FOLDERS.find((b) => b.id === x.id) ?? x);

/** The tabs' underline slides to the active tab; the first placement and resizes don't animate. */
function useTabLine(nav: RefObject<HTMLElement | null>, indicator: RefObject<HTMLSpanElement | null>, deps: unknown[], follow: (() => void) | null) {
  const last = useRef<string>(undefined);
  useLayoutEffect(() => {
    const bar = nav.current, ind = indicator.current, tab = bar?.querySelector<HTMLElement>("button.on");
    if (!bar || !ind) return;
    if (!tab) { ind.style.opacity = "0"; return; }
    if (follow) { // the pages drive it (Sidebar's syncTabs): no transition of its own to lag behind them
      ind.classList.remove("ready");
      ind.style.opacity = "1";
      follow();
      const ro = new ResizeObserver(follow);
      bar.querySelectorAll("button").forEach((b) => ro.observe(b));
      ro.observe(bar);
      return () => ro.disconnect();
    }
    // the pill slides only to a newly chosen tab: same tab (dropped after a reorder, tabs shown again) and it is put there
    if (tab.dataset.id === last.current) ind.classList.remove("ready");
    last.current = tab.dataset.id;
    const place = () => { ind.style.opacity = "1"; ind.style.width = tab.offsetWidth + "px"; ind.style.transform = `translateX(${tab.offsetLeft}px)`; };
    place();
    requestAnimationFrame(() => ind.classList.add("ready"));
    const ro = new ResizeObserver(() => { ind.classList.remove("ready"); place(); requestAnimationFrame(() => ind.classList.add("ready")); });
    bar.querySelectorAll("button").forEach((b) => ro.observe(b)); // a tab before the active one gaining or losing its badge moves the active tab without resizing it
    ro.observe(bar); // the tab moves without resizing when the bar does: RTL measures from the right, and the phone's width settles after the first paint

    return () => ro.disconnect();
  }, deps);
}

/** The frosted top (bar, search, banner, tabs) floats over the list: its height, as --top-h on the sidebar, is the
 *  space the lists leave above their first row. The search's fold is added back: the list does not move with it. */
function useTopHeight() {
  const top = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = top.current, side = el?.parentElement;
    if (!el || !side) return;
    // not while typing: the search unfolds over a moment, and the list's top gap would shrink and grow back with it
    const set = () => { if (!side.classList.contains("typing")) side.style.setProperty("--top-h", (el.getBoundingClientRect().bottom - side.getBoundingClientRect().top) + "px"); };
    // searching, the bar slides away: the list keeps the room of what is left (the pill; the tabs and banners are gone then)
    const head = el.querySelector<HTMLElement>(".sidebar-head");
    const left = () => side.style.setProperty("--typ-h", el.offsetHeight - (head?.offsetHeight ?? 0) + "px");
    set(); left();
    const ro = new ResizeObserver(() => { set(); left(); });
    // border-box: the status bar's inset is padding, and Android applies it after the first paint (the list is up by then)
    ro.observe(el, { box: "border-box" });
    return () => ro.disconnect();
  }, []);
  return top;
}
const TOP_SPACE = { Header: ({ context }: { context?: ReactNode }) => <><div className="top-space" />{context}</> };
/** Telegram: the search folds away on phones; with a mouse (desktop, Telegram Desktop) it stays */
/** The search folds only once the list has scrolled past it (its height plus margin): folded sooner, the bar shrinks
 *  while the first row is still below it, leaving an empty gap. Telegram: the list meets the bar's bottom. */
/** A tapped folder's glide (Telegram's tab switch: quick, easing out) */
const GLIDE_MS = 300;
const FOLD_AT = 44; // the search pill (38px) and the 6px under it
const TOUCH = matchMedia("(hover: none), (pointer: coarse)").matches;
const FOLDS = TOUCH;
/** Phones show the open chat over the list: no accent fill on its row there, only the tap's ripple and press shade (desktop keeps it) */
const HILITE = !TOUCH;
/** Telegram: the list's scrollbar shows while it scrolls (and a while after) or under the mouse, hidden otherwise */
function useScrollbar() {
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const on = (scrolling: boolean) => { clearTimeout(timer.current); if (scrolling) setShown(true); else timer.current = setTimeout(() => setShown(false), 800); };
  useEffect(() => () => clearTimeout(timer.current), []);
  return { cls: shown ? " scrolling" : "", on };
}

/** Rows drawn on a list's first paint: Virtuoso otherwise draws none until it has measured, and the saved list and
 *  the live one replacing it each flashed empty for a frame. */
const firstRows = (rows: unknown[]) => Math.min(rows.length, 20);

const SavedTicks = ({ seen }: { seen: boolean }) =>
  <span className={"tick" + (seen ? " read" : "")}><Icon name={seen ? "checks" : "check"} size={15} /></span>;

/** An empty folder still scrolls (the search folds in it too), so it sits in a scroller like the lists do. */
const EmptyList = ({ onScroll, head }: { onScroll?: (e: React.UIEvent<HTMLElement>) => void; head?: ReactNode }) =>
  <div className="room-list scroll empty-scroll" onScroll={onScroll}><div>{head}<p className="empty-list">{t("sidebar.empty")}</p></div></div>;

