import { rtl, t } from "../i18n.ts";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type KeyboardEvent as ReactKey, type RefObject } from "react";
import { Virtuoso } from "react-virtuoso";
import { EventType, NotificationCountType, type Room } from "matrix-js-sdk";
import { client, dmPeer, seenBy, whenSynced } from "../matrix.ts";
import { setMuted } from "../notify.ts";
import { isCallStart, useFolderOrder, useFolders, useRooms, useSyncStatus, type RoomRow } from "../hooks.ts";
import { ARCHIVED, leaveAndForget, markRead, PINNED, setMarkedUnread, setTag, unreadCount } from "../chats.ts";
import { BASE_FOLDERS, inFolder, inSpaceFolder, isUnread, moveFolder, moveWithin, normalize, num, type Folder } from "../logic.ts";
import { setHasSpaces, setSpaceLayout, useRailRoom, useRailUi, useWide } from "../layoutPref.ts";
import { loadSnapshot, saveSnapshot, snapRow, type SnapRow } from "../listSnapshot.ts";
import { useSortableTabs } from "./useSortableTabs.ts";
import { overlayOpen, pushBack } from "../back.ts";
import { setBadge } from "../desktop.ts";
import logo from "../logo.svg";
import { Icon } from "../icons.tsx";
import { lockNow, useLockConf } from "../lock.ts";
import { ContextMenu, errText, RoomAvatar, roomAvatarMxc, SyncLabel } from "./common.tsx";
import { RoomItem, TOUCH, lastPreview, nameOf, rowSig } from "./ChatRow.tsx";
import { NewChat } from "./NewChat.tsx";
import { LayoutMenu, SpacesRail } from "./SpacesRail.tsx";
import { RoomInfo } from "./ChatInfo.tsx";
import { MessageResults, requestJump } from "./Search.tsx";
import { findInVoiceText } from "./VoiceText.tsx"; // a voice message found by its text opens where the words are said
import { addRecent, clearRecent, frequentChats, recentChats } from "../searchRecent.ts";
import { QuickSwitch } from "./QuickSwitch.tsx";
import { CallsList } from "./Calls.tsx";
import { alertDialog, confirmDialog } from "./dialog.tsx";
import { SCROLL_ANIM } from "./InfoFrame.tsx";
import { reducedMotion } from "./useDismiss.ts";

type Props = { loading?: boolean; selected?: string; onSelect: (id: string) => void; onSettings: () => void; banner?: ReactNode };
const FOLDER_KEY = (userId = client.getUserId()) => `panbeh.folder:${userId}`;
const SPACE_KEY = (userId = client.getUserId()) => `panbeh.space:${userId}`; // the space picked in the spaces sidebar
const BASE_IDS = new Set(BASE_FOLDERS.map((f) => f.id));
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

  const [, setOrder] = useFolderOrder();
  const live = useFolders();
  // until the client has loaded its cache: the list as it was last shown (listSnapshot.ts), then the live one
  const snap = loading ? loadSnapshot(client.getUserId()!) : null;
  const allFolders = snap ? snapFolders(snap.folders) : live;
  const listed: (RoomRow | SnapRow)[] = snap?.rows ?? rows;
  // Spaces sidebar (wide screens, the default there): the spaces leave the tabs for a column of their own, and the tabs
  // (All, Unread, DMs, Groups) show the picked space's chats. Phones, and "tabs" in settings, keep one tab per space.
  // wide: list and chat side by side, where the column is drawn (folded when not shown, so it can slide); room: wide enough
  // for the column beside a roomy chat (layoutPref.ts RAIL_MIN), where it shows if chosen and the switch is offered
  const railUi = useRailUi(), wide = useWide(), room = useRailRoom();
  const [space, setSpace] = useState(() => localStorage.getItem(SPACE_KEY()) ?? "home");
  const spaceFolders = allFolders.filter((f) => !BASE_IDS.has(f.id));
  useEffect(() => { if (!loading) setHasSpaces(spaceFolders.length > 0); }, [loading, spaceFolders.length]);
  const curSpace = railUi && spaceFolders.some((f) => f.id === space) ? space : "home";
  const folders = railUi ? allFolders.filter((f) => BASE_IDS.has(f.id)) : allFolders;
  const inF = (r: RoomRow | SnapRow, id: string) => (railUi ? inSpaceFolder(r, curSpace, id) : inFolder(r, id));
  const active = folders.some((f) => f.id === folder) ? folder : "all";
  const q = normalize(query.trim());
  const archived = listed.filter((r) => inFolder(r, "archive"));
  const inArchiveView = archive && !q && archived.length > 0;
  const inCalls = calls && !q;
  const conf = useLockConf();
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
  const posKey = (id: string) => (curSpace === "home" ? id : curSpace + "\n" + id); // each space's lists keep their own place
  const startTop = (key: string) => {
    const saved = pos.current.get(posKey(key)) ?? 0;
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
    if (!searchList) pos.current.set(posKey(listKey), st);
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
  }, [listKey, curSpace, inCalls, typing, searchList]);
  const shown = listed.filter((r) => (q ? normalize(nameOf(r)).includes(q) : inF(r, inArchiveView ? "archive" : active)));
  const unreadIn = (id: string) => listed.filter((r) => isUnread(r) && inF(r, id)).length;
  const unreadAll = (id: string) => listed.filter((r) => isUnread(r) && inFolder(r, id)).length; // the spaces sidebar's badges
  const unreadChats = listed.filter((r) => isUnread(r) && !r.muted).length;
  useEffect(() => { // saved as it's shown, for the next open
    if (loading) return;
    const userId = client.getUserId()!;
    saveSnapshot(userId, () => ({ rows: rows.map((r) => snapOf(r, userId)), folders: allFolders }));
  });
  useEffect(() => { document.title = unreadChats ? t("app.titleUnread", { count: unreadChats }) : t("app.name"); setBadge(unreadChats); }, [unreadChats]);
  useEffect(() => () => setBadge(0), []); // signed out or switching accounts

  const nav = useRef<HTMLElement>(null);
  const indicator = useRef<HTMLSpanElement>(null);
  const allIds = allFolders.map((f) => f.id);
  const { dragging, barProps } = useSortableTabs(nav, folders.map((f) => f.id), (from, to) =>
    setOrder(railUi ? moveWithin(allIds, folders.map((f) => f.id), from, to) : moveFolder(allIds, from, to)));
  const [layoutMenu, setLayoutMenu] = useState<{ x: number; y: number } | null>(null);
  const [newReq, setNewReq] = useState<{ first: "space" | "join"; n: number }>();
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

  const activeSpace = spaces.find((s) => s.roomId === (railUi ? curSpace : active));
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
  const pickSpace = (id: string) => { setSpace(id); localStorage.setItem(SPACE_KEY(), id); setArchive(false); setCalls(false); setQuery(""); };
  // switching layouts keeps the same chats in view: a space's tab becomes that space in the sidebar, and back
  const wasRail = useRef(railUi);
  useEffect(() => {
    const was = wasRail.current;
    wasRail.current = railUi;
    if (railUi && !BASE_IDS.has(folder) && spaceFolders.some((f) => f.id === folder)) { pickSpace(folder); pick("all"); }
    else if (!railUi && was && space !== "home" && spaceFolders.some((f) => f.id === space)) { pick(space); pickSpace("home"); }
  }, [railUi]);
  // Moving between spaces: the list (and the header's picture and name) rise into place from the side the new space sits
  // on in the column, the way a page turns; changing layouts fades the tabs into their new set.
  const swipeBox = useRef<HTMLDivElement>(null);
  const lastSpace = useRef(curSpace);
  useLayoutEffect(() => {
    const was = lastSpace.current;
    lastSpace.current = curSpace;
    if (was === curSpace || reducedMotion()) return;
    const order = ["home", ...spaceFolders.map((f) => f.id)], dir = order.indexOf(curSpace) >= order.indexOf(was) ? 1 : -1;
    const ease = "cubic-bezier(0.2, 0.8, 0.2, 1)";
    swipeBox.current?.animate([{ opacity: 0, transform: `translateY(${dir * 18}px)` }, { opacity: 1, transform: "none" }], { duration: 280, easing: ease });
    for (const el of top.current?.querySelectorAll<HTMLElement>(".sidebar-head > .logo, .sidebar-title") ?? [])
      el.animate([{ opacity: 0, transform: `translateY(${dir * 8}px)` }, { opacity: 1, transform: "none" }], { duration: 240, easing: ease });
  }, [curSpace]);
  const firstLayout = useRef(true);
  useLayoutEffect(() => {
    if (firstLayout.current) { firstLayout.current = false; return; }
    if (reducedMotion()) return;
    nav.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
    swipeBox.current?.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
  }, [railUi]);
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
  // Telegram: the bar scrolls with the pages, the pill near its middle, so the next tabs are in sight before they're reached.
  // Where the reader had scrolled the bar (off the pill's middle) when the pages set off eases away over that first page.
  const barFrom = useRef<{ p: number; off: number } | null>(null); // null: the pages are still, the bar is the reader's
  const barMid = (tab: HTMLElement) => tab.offsetLeft + tab.offsetWidth / 2 - nav.current!.clientWidth / 2; // RTL too: both negative
  const holdBar = (p: number) => {
    const tab = folders[p] && tabOf(folders[p].id);
    barFrom.current = tab ? { p, off: nav.current!.scrollLeft - barMid(tab) } : null;
  };
  const barAt = (a: HTMLElement, b: HTMLElement, k: number, gone: number) => {
    const from = barFrom.current;
    if (from) nav.current!.scrollLeft = barMid(a) + (barMid(b) - barMid(a)) * k + from.off * (1 - Math.min(1, gone));
  };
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
      if (a && b) { pillAt(a, b, k); barAt(a, b, k, k); }
      folders.forEach((f, j) => tabOf(f.id)?.style.setProperty("--on", String(j === dst ? k : j === src ? 1 - k : 0)));
      return;
    }
    const p = Math.min(Math.abs(el.scrollLeft) / (el.clientWidth || 1), folders.length - 1), i = Math.floor(p);
    const a = tabOf(folders[i].id), b = folders[i + 1] ? tabOf(folders[i + 1].id) : a;
    if (a && b) { pillAt(a, b, p - i); barAt(a, b, p - i, Math.abs(p - (barFrom.current?.p ?? p))); }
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
    holdBar(src);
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
    barFrom.current = null;
    const f = pageAt(el);
    if (f && f.id !== active) pick(f.id);
  };
  const settleTimer = useRef(0);
  const onPager = () => {
    const el = pager.current;
    if (!el) return;
    if (!paging.current) {
      paging.current = true;
      if (!glide.current) holdBar(Math.round(Math.abs(el.scrollLeft) / (el.clientWidth || 1)));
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
  const backState = useRef({ query, typing, archive, calls, active, pick, curSpace, pickSpace });
  backState.current = { query, typing, archive, calls, active, pick, curSpace, pickSpace };
  useEffect(() => pushBack(() => {
    const b = backState.current;
    if (b.typing) { setQuery(""); (document.activeElement as HTMLElement | null)?.blur(); return true; }
    if (b.calls) { setCalls(false); return true; }
    if (b.archive) { setArchive(false); return true; }
    if (b.active !== BASE_FOLDERS[0].id) { b.pick(BASE_FOLDERS[0].id); return true; }
    if (b.curSpace !== "home") { b.pickSpace("home"); return true; }
    return false;
  }, { low: true }), []);
  const item = (r: RoomRow | SnapRow, fromSearch = false) => (
    <RoomItem row={r} active={r.id === selected} sig={"room" in r ? rowSig(r) : r} onClick={() => { if (fromSearch) addRecent(r.id); onSelect(r.id); }} onMenu={(x, y) => setMenu({ row: r, x, y })} />
  );

  /** A folder's list. The shown one scrolls the bar's fold and keeps its place; the others wait beside it. */
  const listOf = (id: string) => {
    const main = id === listKey, list = main ? shown : listed.filter((r) => inF(r, id));
    // in a space picked in the sidebar its settings row heads the All tab; the archive is Home's
    const head = id === "all" ? (curSpace === "home" ? archiveRow : spaceRow(curSpace)) : railUi ? null : spaceRow(id);
    // keyed by the space: another space's list starts at its own place, not scrolled where this one was
    return list.length === 0 ? <EmptyList key={curSpace} onScroll={main ? onList : undefined} head={head} />
      : <Virtuoso key={curSpace} className={"room-list" + (main ? scroll.cls : "")} isScrolling={main ? scroll.on : undefined} initialScrollTop={startTop(id)} data={list} onScroll={main ? onList : undefined} onScrollEnd={main ? onEnd : undefined}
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

  const inSpace = railUi && curSpace !== "home" && activeSpace;
  return (
    <>
    {wide && <SpacesRail shown={railUi} spaces={spaceFolders} current={curSpace} unread={unreadAll} onPick={pickSpace}
      onMove={(from, to) => setOrder(moveWithin(allIds, spaceFolders.map((f) => f.id), from, to))}
      onAdd={(first) => setNewReq((r) => ({ first, n: (r?.n ?? 0) + 1 }))} />}
    <aside className={"sidebar" + (folded ? " folded" : "") + (typing ? " typing" : "")}>
      <div className="sidebar-top" ref={top}>
        <header className="sidebar-head">
          {inArchiveView || inCalls
            ? <button className="icon-btn" onClick={() => inCalls ? setCalls(false) : setArchive(false)} title={t("common.back")} aria-label={t("common.back")}><Icon name="back" /></button>
            : railUi ? null // the sidebar's Home is the logo, and the picked space is lit there
            : <img className="logo" src={logo} alt="" />}
          {status ? <SyncLabel status={status} /> : <h1 className="sidebar-title">{inSpace ? inSpace.name : t("app.name")}</h1>}
          <button className="icon-btn search-icon" tabIndex={folded ? 0 : -1} aria-hidden={!folded} onClick={() => searchInput.current?.focus()} title={t("common.search")} aria-label={t("sidebar.searchChats")}><Icon name="search" /></button>
          {room && !railUi && !inCalls && !inArchiveView && <button className="icon-btn" onClick={() => setSpaceLayout("rail")} title={t("sidebar.showAsRail")} aria-label={t("sidebar.showAsRail")}><Icon name="space" /></button>}
          {!inCalls && !inArchiveView && <button className="icon-btn" onClick={() => setCalls(true)} title={t("calls.title")} aria-label={t("calls.title")}><Icon name="phone" /></button>}
          {conf && !inCalls && !inArchiveView && <button className="icon-btn lock-now" onClick={lockNow} title={t("lock.lockNow")} aria-label={t("lock.lockNow")}><Icon name="lock" /></button>}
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
              onContextMenu={room ? (e) => { e.preventDefault(); setLayoutMenu({ x: e.clientX, y: e.clientY }); } : undefined}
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
          <MessageResults term={query} onPick={(roomId, eventId) => { void findInVoiceText(roomId, eventId, query); requestJump(roomId, eventId); addRecent(roomId); onSelect(roomId); setQuery(""); }} />
        </div>
      ) : typing && !inArchiveView ? (
        <div className="room-list scroll" onScroll={onList}><SearchStart rows={rows} onPick={(id) => { addRecent(id); onSelect(id); setQuery(""); searchInput.current?.blur(); }} /></div>
      ) : (
        <div className="list-swipe" ref={swipeBox}>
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
      <NewChat activeSpace={activeSpace?.roomId} request={newReq} onOpen={(id, isSpace) => (!isSpace ? onSelect(id) : railUi ? pickSpace(id) : pick(id))} />
      {layoutMenu && <LayoutMenu {...layoutMenu} now={railUi ? "rail" : "tabs"} target=".folders" onClose={() => setLayoutMenu(null)} />}
      {spaceInfo && activeSpace && <RoomInfo room={activeSpace} onClose={() => setSpaceInfo(false)} />}
      {menu && <ChatMenu {...menu} onClose={() => setMenu(null)} />}
      {quick && <QuickSwitch rows={rows} onPick={onSelect} onClose={() => setQuick(false)} />}
    </aside>
    </>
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
export function useTabLine(nav: RefObject<HTMLElement | null>, indicator: RefObject<HTMLSpanElement | null>, deps: unknown[], follow: (() => void) | null) {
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
    // The bar slides up while searching (a transform): leaving the search the banner's resize fires mid-slide, and the
    // rect would carry the slide's offset (56px short, kept until the next resize). Measure the layout box, without it.
    const set = () => {
      if (side.classList.contains("typing")) return;
      const slid = new DOMMatrix(getComputedStyle(el).transform).m42;
      side.style.setProperty("--top-h", (el.getBoundingClientRect().bottom - slid - side.getBoundingClientRect().top) + "px");
    };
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
const FOLDS = TOUCH;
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

/** An empty folder still scrolls (the search folds in it too), so it sits in a scroller like the lists do. */
const EmptyList = ({ onScroll, head }: { onScroll?: (e: React.UIEvent<HTMLElement>) => void; head?: ReactNode }) =>
  <div className="room-list scroll empty-scroll" onScroll={onScroll}><div>{head}<p className="empty-list">{t("sidebar.empty")}</p></div></div>;

