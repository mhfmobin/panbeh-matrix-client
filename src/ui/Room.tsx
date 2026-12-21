import { useSwap } from "./motionHooks.ts";
import { rtl, t } from "../i18n.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { reducedMotion } from "./useDismiss.ts";
import { ClientEvent, KnownMembership, RoomEvent, SyncState, ThreadEvent, type MatrixEvent, type Room as SdkRoom } from "matrix-js-sdk";
import { addDirect, client, dmPeer, isDirect, isEncrypted, loadEvent, setBlocked, type Scheduled } from "../matrix.ts";
import { usePresence, useSyncStatus, useTick, useTyping } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { useLongPress } from "./useLongPress.ts";
import { clock, heldTab, neshanUrl, num, stamp, stepMatch, textDir, type MediaKind } from "../logic.ts";
import { geoClick, isNative } from "../native.ts";
import { Avatar, bdi, ContextMenu, Dots, errText, me, RoomAvatar, senderName, SyncLabel } from "./common.tsx";
import type { SnapRow } from "../listSnapshot.ts";
import { Timeline, type Jumper, type Place, type TimelineHandle } from "./Timeline.tsx";
import { PinnedBar, PinnedView, PinsHead } from "./Pinned.tsx";
import { ThreadHead, ThreadList, ThreadQuote } from "./Threads.tsx";
import { NowPlaying } from "./Voice.tsx";
import { CallBar, CallButton, useCalls } from "./Call.tsx";
import { SavedHost, type Saved } from "./Saved.tsx";
import { Composer, DropZone, focusComposerNext, type Mode } from "./Composer.tsx";
import { getDraft, setDraft, takeShared } from "../drafts.ts";
import { queueSend, queuedIn } from "../sendQueue.ts";
import { loadThreads, unreadThreads } from "../chats.ts";
import { copyMessages, copyTextOf, type Actions } from "./Message.tsx";
import { WhoSheet } from "./RoomInfo.tsx";
import { RoomInfo, UserProfile } from "./ChatInfo.tsx";
import { Row } from "./InfoFrame.tsx";
import { ForwardSheet } from "./Forward.tsx";
import { pendingJump, SearchCtx, SearchList, useChatSearch, type SearchMark } from "./Search.tsx";
import { MediaViewer, pageAround, timelineMedia } from "./Media.tsx";
import { Predecessor, Upgraded } from "./Admin.tsx";
import { liveBeacons, onBeaconChange, sharingIn, stopSharing, useLiveLocation } from "../liveLocation.ts";
import { alertDialog, confirmDialog } from "./dialog.tsx";
import { useExit } from "./useDismiss.ts";
import { isMuted, setMuted } from "../notify.ts";
import { overlayOpen, pushBack } from "../back.ts";
import { IdentityBanner } from "./Verify.tsx";
import { bumpOpen } from "../searchRecent.ts";
import { ScheduledView, useScheduled } from "./Scheduled.tsx";

/** saved: the chat as it was saved, shown until the live timeline stands exactly where it does; landed: the chat has slid in. */
export function Room({ room, peek, onBack, saved, landed, onTaken }: { room: SdkRoom; peek?: boolean; onBack: () => void; saved?: Saved | null; landed?: boolean; onTaken?: () => void }) {
  useTick(room, ["Room.myMembership", "Room.name"]);
  const seen = usePresence(isDirect(room) && room.getMyMembership() === KnownMembership.Join ? dmPeer(room) : undefined);
  const status = useSyncStatus();
  // lazy-loaded sync only has members who spoke recently; thread replies (/relations) bring none, so senders showed as IDs
  // ponytail: whole member list per opened room; fetch single profiles instead if huge rooms get slow
  useEffect(() => { room.loadMembersIfNeeded().catch(() => {}); }, [room]);
  useEffect(() => { loadThreads(room).catch(() => {}); }, [room]); // for the unread thread and mention buttons
  useEffect(() => { bumpOpen(room.roomId); }, [room.roomId]); // feeds the search's frequent chats
  const [mode, setMode] = useState<Mode>(null);
  const [files, setFiles] = useState<File[]>(() => takeShared(room.roomId));
  // scheduled mode: its own composer (mounted on first open, hidden after: typed text survives), mode and files
  const [scheduled, setScheduled] = useState(false), [schedMounted, setSchedMounted] = useState(false);
  const [schedMode, setSchedMode] = useState<Mode>(null);
  const [schedFiles, setSchedFiles] = useState<File[]>([]);
  const [editing, setEditing] = useState<Scheduled | null>(null);
  const sched = useScheduled(room);
  useEffect(() => { if (!schedMode) setEditing(null); }, [schedMode]); // an edit cancelled (Esc, the bar's X) leaves nothing stale
  // the two screens slide over each other (styles.css, data-vt); no View Transitions or reduced motion: just the swap
  const showScheduled = (on: boolean) => {
    const apply = () => { setScheduled(on); if (on) setSchedMounted(true); };
    if (!document.startViewTransition || reducedMotion()) return apply();
    const root = document.documentElement;
    root.dataset.vt = on ? "in" : "out";
    void document.startViewTransition(() => flushSync(apply)).finished.finally(() => delete root.dataset.vt);
  };
  useEffect(() => { // Android Back and Esc leave it (registered when it opens: a thread opened later closes first)
    if (!scheduled) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !overlayOpen() && !(e.target as Element | null)?.closest?.(".thread-panel")) { e.preventDefault(); showScheduled(false); } };
    addEventListener("keydown", onKey);
    const off = pushBack(() => (overlayOpen() ? false : showScheduled(false)));
    return () => { removeEventListener("keydown", onKey); off(); };
  }, [scheduled]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [threadList, setThreadList] = useState(false); // the panel shows the threads list instead of a thread
  const [listMine, setListMine] = useState(false); // the list's tab survives it remounting under a thread
  const fromList = useRef(false); // the open thread came from a card: back returns to the list
  const [viewing, setViewing] = useState<MatrixEvent | null>(null);
  const [info, setInfo] = useState(false);
  const [infoTab, setInfoTab] = useState<MediaKind>();
  const [who, setWho] = useState<{ ev: MatrixEvent; start: string } | null>(null); // who reacted to / has seen a message; start: its first tab
  const showSeen = useCallback((ev: MatrixEvent) => setWho({ ev, start: "seen" }), []);
  const showReactions = useCallback((ev: MatrixEvent, key?: string) => setWho({ ev, start: key ? heldTab(key) : "all" }), []); // a key: a held pill
  const [profile, setProfile] = useState<string | null>(null);
  const [forwarding, setForwarding] = useState<MatrixEvent[] | null>(null);
  const [sel, setSel] = useState<ReadonlySet<string> | null>(null); // multi-select: event ids of the main timeline
  const forward1 = useCallback((ev: MatrixEvent | MatrixEvent[]) => setForwarding([ev].flat()), []);
  // search mode: the term, the current match (by id: new matches arriving shift the indexes; null = the newest), list view
  const [search, setSearch] = useState<{ term: string; id: string | null; list: boolean } | null>(null);
  const openSearch = useCallback((term = "") => setSearch({ term, id: null, list: false }), []);

  const isOpen = useRef(false), setTermRef = useRef<(t: string) => void>(() => {}), inputRef = useRef<HTMLInputElement>(null);
  isOpen.current = !!search;
  const jumper = useRef<Jumper>(null);
  const take = useTakeover(room, saved ?? null, !!landed && !peek, onTaken);
  const mainRef = useRef<HTMLDivElement>(null), topRef = useRef<HTMLDivElement>(null);
  useTopInset(mainRef, topRef);
  const threadJumper = useRef<Jumper>(null);
  const panelRef = useRef<HTMLElement>(null), threadTopRef = useRef<HTMLDivElement>(null);
  useEffect(() => { // Ctrl+F (Sidebar's shortcuts)
    const open = (e: Event) => { // detail: a tapped #hashtag
      if (room.getMyMembership() === KnownMembership.Invite) return;
      const d = (e as CustomEvent<string | undefined>).detail;
      setPins(false); // a tag tapped on the pinned page searches the chat
      if (!isOpen.current) { setScheduled(false); openSearch(d); }
      else if (d) setTermRef.current(d); // already open: a tag replaces the term, Ctrl+F only refocuses
      else inputRef.current?.focus();
    };
    addEventListener("panbeh-search", open);
    return () => removeEventListener("panbeh-search", open);
  }, [room, openSearch]);

  useEffect(() => { // Android Back closes search (registered when it opens: a thread opened later closes first)
    if (search) return pushBack(() => (overlayOpen() ? false : setSearch(null)));
  }, [!!search]);
  useEffect(() => { // Escape closes it on desktop, unless a menu, dialog, reply bar or selection has its own Escape
    if (!search) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !overlayOpen() && !(e.target as Element | null)?.closest?.(".thread-panel")) { e.preventDefault(); setSearch(null); } };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [!!search]);

  // the matches, and the one in view; the previous term's stay (outline included) until the new term's land
  const cs = useChatSearch(room, search?.term ?? "");
  const matches = cs.matches ?? [];
  const sinceTerm = useRef<typeof cs.matches>(null); // the matches that were showing when the term last changed
  const stale = cs.matches === sinceTerm.current;
  const at = !matches.length ? -1 : Math.max(0, search?.id ? matches.findIndex((e) => e.getId() === search.id) : 0);
  const cur = search && !stale && at >= 0 ? matches[at] : undefined;
  const curId = cur?.getId();
  const curRoot = cur?.threadRootId && cur.threadRootId !== curId ? cur.threadRootId : null;
  const markId = useRef<string | null>(null), markHit = useRef<SearchMark["threadHit"]>(null);
  if (!search) { markId.current = null; markHit.current = null; }
  else if (cur) {
    markId.current = curRoot ?? curId!;
    const mates = curRoot ? matches.filter((e) => e.threadRootId === curRoot) : [];
    markHit.current = curRoot ? { rootId: curRoot, reply: cur, nth: mates.indexOf(cur) + 1, of: mates.length } : null;
  }
  const [tooOld, setTooOld] = useState(false);
  const skipJump = useRef<string | null>(null);
  const jumpCur = async () => {
    setTooOld(false);
    let root = curRoot;
    if (!root && isEncrypted(room)) { // a hit from the search index made before it kept threads: the server knows
      const r = (await loadEvent(room, curId!).catch(() => null))?.threadRootId;
      if (r && r !== curId) root = r;
    }
    // a thread reply isn't in the main timeline (the SDK won't open a window on one): its root is
    const ok = await jumper.current?.(root ?? curId!, root || isEncrypted(room) ? undefined : 50).catch(() => false);
    if (!ok) setTooOld(true); // stays until retried or another match is chosen: it was a failure to open, not a clock
  };
  useEffect(() => { // jump when the current match changes (older() appends don't change it)
    if (!curId) return;
    if (skipJump.current === curId) { skipJump.current = null; return; } // a list row tap: pickRow does the jump
    void jumpCur();
  }, [curId]);
  const mark: SearchMark | null = useMemo(() => search && ({ term: cs.shown, currentId: markId.current, threadHit: markHit.current, open: (id: string) => void jump(id) }),
    [cs.shown, curId, cs.matches]);
  const setTerm = (term: string) => { skipJump.current = null; sinceTerm.current = cs.matches; setSearch((s) => s && { ...s, term, id: null }); };
  setTermRef.current = setTerm;
  const goTo = (ev: MatrixEvent | undefined) => ev && setSearch((s) => s && { ...s, id: ev.getId()! });
  const wantOlder = useRef<{ from: string; was: typeof cs.matches } | null>(null); // ↑ past the oldest found: the next page, then on
  const step = (dir: "older" | "newer") => {
    skipJump.current = null; setTooOld(false);
    const j = stepMatch(at, matches.length, dir);
    if (j !== at) goTo(matches[j]);
    else if (dir === "older" && cs.more && !cs.paging && cur) { wantOlder.current = { from: cur.getId()!, was: cs.matches }; void cs.older(); }
  };
  useEffect(() => {
    const w = wantOlder.current;
    if (!w || cs.paging || cs.matches === w.was) return; // wait for the rescan after the page
    wantOlder.current = null;
    goTo(matches[matches.findIndex((e) => e.getId() === w.from) + 1]); // none new: stays, the bar says whether more remain
  }, [cs.matches, cs.paging]);

  // search mode swaps the composer for the counter bar, and with it what --composer-h holds
  const composerBox = useRef<HTMLDivElement>(null), schedBox = useRef<HTMLDivElement>(null), barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = composerBox.current?.parentElement, bar = barRef.current;
    if (!search || !host || !bar) return; // out of search the composer sets it itself
    const ro = new ResizeObserver(() => host.style.setProperty("--composer-h", bar.offsetHeight + "px")); // the hidden composer says nothing
    ro.observe(bar);
    return () => { ro.disconnect(); host.style.removeProperty("--composer-h"); };
  }, [!!search]);
  const lp = useLongPress(room.getMyMembership() === KnownMembership.Invite ? undefined : () => openSearch());

  useEffect(() => { // Escape leaves selection mode (not while the forward sheet is open: that closes first)
    if (!sel || forwarding) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setSel(null); } };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [!!sel, !!forwarding]);

  const [pins, setPins] = useState(false); // the pinned messages page, a mode like scheduled
  const showPins = () => { setSearch(null); setSel(null); showScheduled(false); setPins(true); };
  useEffect(() => { // Esc / Android back leave it
    if (!pins) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !overlayOpen() && !(e.target as Element | null)?.closest?.(".thread-panel")) { e.preventDefault(); setPins(false); } };
    addEventListener("keydown", onKey);
    const off = pushBack(() => (overlayOpen() ? false : setPins(false)));
    return () => { removeEventListener("keydown", onKey); off(); };
  }, [pins]);

  const actions: Actions = useMemo(() => ({
    reply: (ev: MatrixEvent) => setMode({ kind: "reply", ev }),
    edit: (ev: MatrixEvent) => setMode({ kind: "edit", ev }),
    thread: (ev: MatrixEvent) => {
      if (!room.getThread(ev.getId()!)) room.createThread(ev.getId()!, ev, [], true);
      fromList.current = false;
      setThreadList(false);
      setThreadId(ev.getId()!);
    },
    view: setViewing,
    info: showSeen,
    reactions: showReactions,
    profile: setProfile,
    forward: forward1,
    jump: (id: string) => void searchJump(id),
    select: (ev: MatrixEvent) => setSel((s) => { // toggle; empty = leave selection mode
      const n = new Set(s);
      if (!n.delete(ev.getId()!)) n.add(ev.getId()!);
      return n.size ? n : null;
    }),
    selection: sel ?? undefined,
  }), [room, sel]);

  const picked = sel ? [...sel].map((id) => room.findEventById(id)).filter((e) => !!e).sort((a, b) => a.getTs() - b.getTs()) : []; // timeline order
  const copySel = () => {
    const text = picked.map((e) => [e, copyTextOf(e)] as const).filter(([, t]) => t)
      .map(([e, t]) => (picked.length === 1 ? t : `${senderName(e)}, [${stamp(e.getTs())}]:\n${t}`)).join("\n\n");
    if (text) void copyMessages(text);
    setSel(null);
  };
  const canDel = picked.length > 0 && picked.every((e) => e.getSender() === me() || room.currentState.maySendRedactionForEvent(e, me()));
  const delSel = async () => {
    if (!(await confirmDialog(t("msg.deleteN", { count: picked.length }), { danger: true }))) return;
    Promise.all(picked.map((e) => client.redactEvent(room.roomId, e.getId()!))).catch(() => {}); // failures: sendQueue.ts
    setSel(null);
  };

  // live location: our sharing in this room, and other people's live beacons
  const [, bumpLive] = useState(0);
  useEffect(() => onBeaconChange(room, () => bumpLive((n) => n + 1)), [room]);
  useLiveLocation();
  const myShare = sharingIn(room.roomId);
  const others = liveBeacons(room).filter((b) => b.userId !== me());
  const typing = useTyping(room).map((m) => bdi(m.name.split(" ")[0]));
  const subtitle = typing.length
    ? (typing.length > 2 ? t("typing.more", { a: typing[0], b: typing[1], count: typing.length - 2 }) : typing.length === 2 ? t("typing.two", { a: typing[0], b: typing[1] }) : t("typing.single", { a: typing[0] }))
    : seen.text ?? t("room.members", { count: room.getJoinedMemberCount() });
  const panelBack = () => { // a thread opened from the list goes back to it; everything else closes the panel
    if (threadId && fromList.current) setThreadId(null);
    else { setThreadId(null); setThreadList(false); }
  };
  const panelOpen = !!threadId || threadList;
  useEffect(() => { // Android back: same as the panel's own
    if (panelOpen) return pushBack(() => (overlayOpen() ? false : (panelBack(), undefined)));
  }, [panelOpen, threadId]);
  const openFromList = (root: MatrixEvent) => {
    actions.thread!(root);
    fromList.current = true;
    setThreadList(true);
  };
  const liveThread = threadId ? room.getThread(threadId) : null;
  const [threadShown, threadClosing] = useExit(!!liveThread || threadList, 240);
  const lastThread = useRef(liveThread);
  const listLive = threadList && !threadId, wasList = useRef(false);
  if (liveThread) lastThread.current = liveThread;
  if (liveThread || listLive) wasList.current = listLive;
  const thread = liveThread ?? (threadShown && !wasList.current ? lastThread.current : null); // keeps rendering while the panel slides out
  const showList = listLive || (threadShown && !liveThread && wasList.current);
  useTopInset(panelRef, threadTopRef, thread?.id ?? (showList ? "list" : "")); // a new .room-top mounts when the panel swaps views

  async function jump(id: string, maxPages?: number) {
    if (saved) { take.plain(); await new Promise((r) => setTimeout(r)); } // the saved messages can't go there
    const ev = await loadEvent(room, id).catch(() => null);
    const root = ev?.threadRootId;
    if (root && root !== id) { // thread replies aren't in the main timeline: open their thread
      const rootEv = await loadEvent(room, root).catch(() => null);
      if (!rootEv) return false;
      if (threadId !== root) threadJumper.current = null; // the open thread's jumper is the wrong one until the new one renders
      actions.thread!(rootEv);
      for (let i = 0; i < 10 && !threadJumper.current; i++) await new Promise((r) => setTimeout(r, 100));
      return (await threadJumper.current?.(id, maxPages)) ?? true; // the thread is open even if the reply isn't found
    }
    return jumper.current?.(id, maxPages) ?? false;
  }

  const pickRow = (i: number) => { // a row in the list: back to the timeline at that match (a thread reply opens its thread)
    const ev = matches[i], id = ev?.getId();
    if (id && id !== curId) skipJump.current = id; // the effect would jump too
    setSearch((s) => s && { ...s, id: id ?? s.id, list: false });
    const reply = !!ev?.threadRootId && ev.threadRootId !== id;
    if (id) requestAnimationFrame(() => void searchJump(id, reply || isEncrypted(room) ? undefined : 50)); // also when it was already current: the user lands on it
  };
  const searchJump = async (id: string, maxPages?: number) => { if (!(await jump(id, maxPages))) alertDialog(t("room.tooOld")); };
  const pinActions: Actions = useMemo(() => {
    const go = (id: string) => { setPins(false); requestAnimationFrame(() => void jumpRef.current(id)); }; // after the chat is back
    return { ...actions, thread: undefined, select: undefined, selection: undefined, jump: go, pinned: { goTo: (ev) => go(ev.getId()!) } };
  }, [actions]);
  // a result picked in the sidebar: on mount (room just opened) and via event (room already open)
  const jumpRef = useRef(searchJump);
  jumpRef.current = searchJump;
  useEffect(() => {
    const take = async () => {
      const p = pendingJump.current;
      if (p?.roomId !== room.roomId) return;
      pendingJump.current = null;
      for (let i = 0; i < 10 && !jumper.current; i++) await new Promise((r) => setTimeout(r, 100)); // Timeline not rendered yet
      jumpRef.current(p.eventId, 50);
    };
    take();
    window.addEventListener("panbeh-jump", take);
    return () => window.removeEventListener("panbeh-jump", take);
  }, [room.roomId]);

  useSwap(() => topRef.current?.querySelector(":scope > .room-head"), sel ? "select" : search ? "search" : "chat");
  return (
    <section className={"room" + (thread || showList ? " with-thread" : "") + (threadClosing ? " thread-leaving" : "") + (sel ? " selecting" : "")}>
      <div className="room-main" ref={mainRef}>
        <div className="room-top" ref={topRef}>
        {sel ? (
          <header className="room-head select-bar" role="toolbar" aria-label={t("select.bar")}>
            <button className="icon-btn" onClick={() => setSel(null)} title={t("select.cancel")} aria-label={t("select.cancel")}><Icon name="close" /></button>
            <b className="select-count">{t("select.count", { count: sel.size })}</b>
            <button className="icon-btn" onClick={copySel} title={t("common.copy")} aria-label={t("common.copy")}><Icon name="copy" /></button>
            <button className="icon-btn" onClick={() => setForwarding(picked)} title={t("msg.forward")} aria-label={t("msg.forward")}><Icon name="forward" /></button>
            <button className="icon-btn" disabled={!canDel} onClick={delSel} title={t("common.delete")} aria-label={t("common.delete")}><Icon name="trash" /></button>
          </header>
        ) : search ? (
        <header className="room-head">
          <button className="icon-btn back search-back" onClick={() => setSearch(null)} title={t("search.close")} aria-label={t("search.close")}><Icon name="back" /></button>
          <label className="room-head-info search-pill">
            <Icon name="search" size={18} />
            <input autoFocus ref={inputRef} value={search.term} onChange={(e) => setTerm(e.target.value)} placeholder={t("common.search")} aria-label={t("search.inChat")} />
            <button className="icon-btn" onClick={() => (search.term ? setTerm("") : setSearch(null))} title={t("common.close")} aria-label={t("common.close")}><Icon name="close" size={18} /></button>
          </label>
        </header>
        ) : scheduled ? (
        <header className="room-head">
          <button className="icon-btn back" onClick={() => showScheduled(false)} aria-label={t("common.back")}><Icon name="back" /></button>
          <div className="room-head-info sched-pill">
            <RoomAvatar room={room} size={40} />
            <div className="room-head-text">
              <HeadName name={t("schedule.screen")} />
              <span>{t("schedule.count", { count: sched.list.length })}</span>
            </div>
          </div>
        </header>
        ) : pins ? (
        <PinsHead room={room} onBack={() => setPins(false)} />
        ) : (
        <header className="room-head">
          <button className="icon-btn back" onClick={onBack} aria-label={t("common.back")}><Icon name="back" /></button>
          {room.getMyMembership() !== KnownMembership.Invite && <button className="room-head-info" onClick={lp.click(() => setInfo(true))} {...lp.handlers} aria-label={t("room.info")}>
            <RoomAvatar room={room} size={40} />
            <div className="room-head-text">
              <HeadName name={room.name} />
              {status ? <span className="typing"><SyncLabel status={status} /></span>
                : <span className={typing.length || seen.online ? "typing" : ""}>{subtitle}{typing.length > 0 && <Dots />}</span>}
            </div>
          </button>}
          {room.getMyMembership() !== KnownMembership.Invite && <div className="room-head-end">
            <ThreadsButton room={room} onOpen={() => { fromList.current = false; setThreadId(null); setThreadList(!panelOpen); }} /* a toggle: open, or close whatever the panel shows */ />
            {isDirect(room) && <CallButton room={room} />}
            <MoreMenu room={room} onSearch={openSearch} />
          </div>}
        </header>
        )}
        <NowPlaying onJump={(id) => jump(id)} />
        {room.getMyMembership() !== KnownMembership.Invite && !pins && <>
            <CallBar room={room} />
            <Predecessor room={room} />
            {(myShare || others.length > 0) && (
              <div className="banner live-loc">
                <Icon name="location" size={16} />
                <span>
                  {myShare && <>{t("loc.mineUntil", { time: clock(myShare.until) })}{others.length ? " · " : ""}</>}
                  {others.length === 1
                    ? <><a href={neshanUrl(others[0].lat, others[0].lon)} target="_blank" rel="noreferrer noopener" onClick={geoClick(others[0].lat, others[0].lon, others[0].name)}>{bdi(others[0].name)}</a> {t("loc.oneSharing")}</>
                    : others.length > 1 ? <>{t("loc.nSharing", { count: others.length })}</> : null}
                </span>
                {myShare && <button onClick={() => stopSharing(client, room.roomId).catch((e) => alertDialog(errText(e)))}>{t("loc.stop")}</button>}
              </div>
            )}
            <PinnedBar room={room} onJump={jump} onList={showPins} />
            <IdentityBanner room={room} onVerify={actions.profile} />
        </>}
        </div>
        {room.getMyMembership() === KnownMembership.Invite ? (
          <Invite room={room} onProfile={setProfile} />
        ) : (
          <DropZone off={pins} onFiles={(f) => (scheduled ? setSchedFiles : setFiles)((x) => [...x, ...f])}>
            <SearchCtx.Provider value={mark}>
              <div className={"search-tl" + (scheduled || pins ? " away" : "")} inert={!!search?.list || scheduled || pins}>{/* stays mounted under the list: it keeps its scroll place */}
                {saved && <SavedHost saved={saved} />}
                {(!saved || take.place) && <div className={"live-tl" + (saved ? " under" : "")} inert={!!saved}>
                  <Timeline key={take.n} room={room} actions={actions} jumpRef={jumper} peek={peek || !!saved} openAt={take.place} onStill={take.still} onLost={take.lost} handleRef={take.handle} />
                </div>}
              </div>
              {search?.list && <SearchList s={cs} onPick={pickRow} />}
              {pins && <PinnedView room={room} actions={pinActions} onClose={() => setPins(false)} />}
            </SearchCtx.Provider>
            {scheduled && <ScheduledView room={room} list={sched.list} onEdit={(s, ev) => { setEditing(s); setSchedMode({ kind: "edit", ev }); }} />}
            {schedMounted && <div hidden={!scheduled} ref={schedBox}>
              <Upgraded room={room}><Composer room={room} threadId={null} mode={schedMode} setMode={setSchedMode} files={schedFiles} setFiles={setSchedFiles} idle={!scheduled}
                scheduled={{ edit: editing, doneEditing: () => { setEditing(null); setSchedMode(null); } }} /></Upgraded>
            </div>}
            <div hidden={!!search || scheduled || pins} ref={composerBox}>{/* stays mounted: the draft and files survive */}
              <Upgraded room={room}><Composer room={room} threadId={null} mode={mode} setMode={setMode} files={files} setFiles={setFiles} idle={scheduled || pins} sched={sched}
                onOpenScheduled={() => showScheduled(true)} /></Upgraded>
            </div>
            {search && <>
              {!search.list && <div className="search-steps">
                <button className="search-step" disabled={at < 0 || cs.paging || (stepMatch(at, matches.length, "older") === at && !cs.more)} onClick={() => step("older")} title={t("search.stepOlder")} aria-label={t("search.stepOlder")}><Icon name="up" /></button>
                <button className="search-step" disabled={at < 0 || stepMatch(at, matches.length, "newer") === at} onClick={() => step("newer")} title={t("search.stepNewer")} aria-label={t("search.stepNewer")}><Icon name="down" /></button>
              </div>}
              <div className="search-bar" ref={barRef}>
                <div className="search-bar-pill">
                  {!cs.ready || !cs.matches ? <span />
                    : cs.more ? <button disabled={cs.paging} onClick={() => void cs.older()}>{cs.paging ? t("search.searching") : t("search.deeper")}</button>
                    : <span className="search-note">{t("search.end")}</span>}
                  {(() => { const c = !cs.ready || !cs.matches ? "" : matches.length ? t("search.counter", { n: num(at + 1), m: num(Math.max(cs.total ?? 0, matches.length)) }) : t("search.noResults"); return <b key={c}>{c}</b>; })()}
                  {tooOld ? <button onClick={() => void jumpCur()}>{t("search.retry")}</button>
                    : matches.length > 0 ? <button onClick={() => setSearch((x) => x && { ...x, list: !x.list })}>{search.list ? t("search.showChat") : t("search.showList")}</button> : <span />}
                </div>
              </div>
            </>}
          </DropZone>
        )}
      </div>
      {(thread || showList) && (
        <aside className={"thread-panel" + (threadClosing ? " closing" : "")} inert={threadClosing} ref={panelRef}>
          {showList && <ThreadList room={room} onOpen={openFromList} onBack={panelBack} topRef={threadTopRef} mine={listMine} setMine={setListMine} />}
          {thread && <><ThreadHead room={room} title={t("thread.title")} onBack={panelBack} topRef={threadTopRef}
            menu={{ onList: () => { setThreadId(null); setThreadList(true); }, /* Task 4: the threads list */ onShowInChat: () => { fromList.current = false; setThreadId(null); setThreadList(false); void jump(thread.id); } }}>
            <ThreadQuote room={room} rootId={thread.id} onJump={() => void threadJumper.current?.(thread.id)} />
          </ThreadHead>
          <ThreadView key={thread.id} room={room} threadId={thread.id} jumpRef={threadJumper} view={setViewing} info={showSeen} reactions={showReactions} profile={setProfile} forward={forward1} /></>}
        </aside>
      )}
      {info && <RoomInfo room={room} tab={infoTab} forward={forward1} onClose={() => { setInfo(false); setInfoTab(undefined); }} onSearch={openSearch} />}
      {who && <WhoSheet key={who.ev.getId() + who.start} room={room} ev={who.ev} start={who.start} onClose={() => setWho(null)} />}
      {profile && <UserProfile userId={profile} room={room} onClose={() => setProfile(null)} />}
      {forwarding && <ForwardSheet evs={forwarding} onClose={() => setForwarding(null)} onSent={() => setSel(null)} />}
      {viewing && <MediaViewer items={() => timelineMedia(room, viewing)} load={(older) => pageAround(room, viewing, older)} start={viewing} onClose={() => setViewing(null)} onJump={(ev) => jump(ev.getId()!)} actions={{ reply: !viewing.threadRootId || viewing.isThreadRoot ? actions.reply : undefined, forward: forward1, showAll: () => { setViewing(null); setInfoTab("media"); setInfo(true); } }} />}
    </section>
  );
}

type ThreadProps = { room: SdkRoom; threadId: string; jumpRef: RefObject<Jumper | null>; view: (ev: MatrixEvent) => void; info: (ev: MatrixEvent) => void; reactions: (ev: MatrixEvent, key?: string) => void; profile: (id: string) => void; forward: (ev: MatrixEvent | MatrixEvent[]) => void };
function ThreadView({ room, threadId, jumpRef: jumper, view, info, reactions, profile, forward }: ThreadProps) {
  const [mode, setMode] = useState<Mode>(null);
  const [files, setFiles] = useState<File[]>([]);

  const actions: Actions = useMemo(() => ({
    reply: (ev: MatrixEvent) => setMode({ kind: "reply", ev }),
    edit: (ev: MatrixEvent) => setMode({ kind: "edit", ev }),
    view,
    info,
    reactions,
    profile,
    forward,
    jump: (id: string) => void jumper.current?.(id),
  }), [view, info, reactions, profile, forward]);
  return (
    <DropZone onFiles={(f) => setFiles((x) => [...x, ...f])}>
      <Timeline room={room} thread={room.getThread(threadId)!} actions={actions} jumpRef={jumper} />
      <Upgraded room={room}><Composer room={room} threadId={threadId} mode={mode} setMode={setMode} files={files} setFiles={setFiles} /></Upgraded>
    </DropZone>
  );
}

function Invite({ room, onProfile }: { room: SdkRoom; onProfile: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const act = (fn: () => Promise<unknown>) => { setBusy(true); fn().catch((e) => alertDialog(errText(e))).finally(() => setBusy(false)); };
  // our own invite event: who sent it and their note (getDMInviter only knows direct invites)
  const mine = room.getMember(me())?.events.member;
  const from = mine?.getSender(), reason = mine?.getContent().reason as string | undefined;
  const dm = !!room.getDMInviter();
  const inviter = from ? room.getMember(from) : null;
  // some servers send the invite without the sender's profile: ask for it
  const [profile, setProfile] = useState<{ displayname?: string; avatar_url?: string }>();
  useEffect(() => { if (from) client.getProfileInfo(from).then(setProfile, () => {}); }, [from]);
  const name = profile?.displayname || inviter?.name || from || "";
  const photo = profile?.avatar_url || inviter?.getMxcAvatarUrl();
  const title = dm && from ? name : room.name;
  const topic = !dm && room.currentState.getStateEvents("m.room.topic", "")?.getContent().topic;
  const block = async () => {
    if (!(await confirmDialog(t("profile.blockQ", { name: bdi(name) }), { danger: true }))) return;
    act(async () => { await setBlocked(from!, true); await client.leave(room.roomId); });
  };
  const face = (size: number) => <Avatar mxc={photo} name={name} id={from!} size={size} />;
  return (
    <div className="invite">
      <div className="invite-scroll">
        <div className="ti-hero">
          {dm && from ? face(110) : <RoomAvatar room={room} size={110} />}
          <h1><bdi>{title}</bdi></h1>
          {dm && from !== title && <span className="sub invite-id">{from}</span>}
          {topic && <p dir="auto">{topic}</p>}
        </div>
        {((!dm && from) || isEncrypted(room) || reason) && <div className="ti-card">
          {!dm && from && <button className="ti-row" onClick={() => onProfile(from)}>
            {face(42)}<span><b dir="auto">{name}</b><small>{t("invite.inviter")}{name !== from && <> · <bdi dir="ltr">{from}</bdi></>}</small></span>
          </button>}
          {isEncrypted(room) && <Row icon="lock" title={t("invite.encrypted")} sub={t("invite.encryptedSub")} />}
          {reason && <Row icon="info" title={<span dir="auto">{reason}</span>} sub={t("invite.message")} />}
        </div>}
      </div>
      <div className="invite-foot">
        <div className="invite-actions">
          <button disabled={busy} onClick={() => act(() => client.leave(room.roomId))}>{t("invite.decline")}</button>
          <button className="primary" disabled={busy} onClick={() => act(() => join(room))}>{t(dm ? "invite.accept" : "invite.join")}</button>
        </div>
        {from && <button className="invite-block" disabled={busy} onClick={() => void block()}>{t("invite.block")}</button>}
      </div>
    </div>
  );
}

/** Join; for a DM invite also record it in m.direct. */
async function join(room: SdkRoom) {
  const inviter = room.getDMInviter();
  await client.joinRoom(room.roomId);
  if (inviter) await addDirect(inviter, room.roomId);
}

/** The live timeline taking over from the saved one: mounted behind it once the chat has slid in, where that one stands;
 *  then, as soon as it holds still there and nobody is scrolling, it's the one shown. */
function useTakeover(room: SdkRoom, saved: Saved | null, on: boolean, onTaken?: () => void) {
  const [place, setPlace] = useState<Place>();
  const [n, again] = useState(0);
  const at = useRef<Place>(undefined), handle = useRef<TimelineHandle>(null), timer = useRef(0), now = useRef({ on, onTaken });
  now.current = { on, onTaken };
  const sent = useRef(false); // a message of ours went out: it's only in the live one
  const open = () => !!saved && now.current.on; // not left meanwhile: a late timer mustn't touch the chat opened next
  useEffect(() => () => { clearTimeout(timer.current); now.current.on = false; }, []);
  const wait = (f: () => void) => { clearTimeout(timer.current); timer.current = window.setTimeout(f, 50); };
  /** The saved one goes and the chat opens as it would have without it. */
  const plain = () => {
    clearTimeout(timer.current);
    if (!saved) return;
    flushSync(() => { setPlace(undefined); again((x) => x + 1); now.current.onTaken?.(); });
  };
  const begin = (tries = 0) => {
    if (!open()) return;
    const p = saved!.handle.current?.place();
    if (p) { at.current = p; setPlace(p); } else if (tries > 60) plain(); else wait(() => begin(tries + 1)); // 3 s: nothing in it to show
  };
  useEffect(() => {
    if (!saved || !on) return;
    begin();
    const out = (ev: MatrixEvent) => { if (ev.status) sent.current = true; };
    room.on(RoomEvent.Timeline, out);
    return () => { clearTimeout(timer.current); room.off(RoomEvent.Timeline, out); };
  }, [saved, on]);
  const still = () => {
    const s = saved?.handle.current;
    if (!s || !open()) return;
    if (s.moving() && !sent.current) return wait(still);
    const p = s.place(), was = at.current!;
    if (p && !sent.current && (p.pos.id !== was.pos.id || Math.abs(p.pos.off - was.pos.off) > 0.5 || p.bottom !== was.bottom)) {
      at.current = p;
      return handle.current?.aim(p);
    }
    flushSync(() => now.current.onTaken?.());
    handle.current?.arrived();
  };
  /** loaded: its messages are there, but it couldn't be made to stand where the saved one does. */
  const lost = (loaded: boolean) => {
    if (!open()) return;
    if (loaded || sent.current || client.getSyncState() === SyncState.Syncing) return plain();
    client.once(ClientEvent.Sync, () => { if (open()) { setPlace(undefined); again((x) => x + 1); begin(); } }); // offline: the saved ones stay till then
  };
  return { place, n, handle, still, lost, plain };
}

/** A chat tapped before the client has loaded it (the list drawn from last time): its screen opens at once, named and
 *  pictured from the saved list, and the chat itself takes over as soon as it's loaded. */
export function RoomOpening({ row, saved, onBack }: { row: SnapRow; saved?: Saved | null; onBack: () => void }) {
  const main = useRef<HTMLDivElement>(null), top = useRef<HTMLDivElement>(null), foot = useRef<HTMLDivElement>(null);
  useTopInset(main, top);
  useLayoutEffect(() => { // as the composer does
    const host = main.current, el = foot.current;
    if (!host || !el) return;
    const ro = new ResizeObserver(() => host.style.setProperty("--composer-h", el.offsetHeight + "px"));
    host.style.setProperty("--composer-h", el.offsetHeight + "px");
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const status = useSyncStatus();
  // usable before the client is ready: what's typed becomes the chat's draft, a send waits in the outbox and goes out
  // with it once the first sync is in (the chat itself takes over then, with these as its own sending messages)
  const [text, setText] = useState(() => getDraft(row.id)?.body ?? "");
  const [sent, setSent] = useState(() => queuedIn(row.id));
  useEffect(() => setDraft(row.id, text), [row.id, text]); // as the composer does: it reads it when it takes over
  const send = () => {
    const body = text.trim();
    if (!body) return;
    queueSend(row.id, body);
    setSent((q) => [...q, body]);
    setText("");
  };
  return (
    <section className="room">
      <div className="room-main" ref={main}>
        <div className="room-top" ref={top}><header className="room-head">
          <button className="icon-btn back" onClick={onBack} aria-label={t("common.back")}><Icon name="back" /></button>
          <div className="room-head-info">
            <Avatar mxc={row.avatar} name={row.name} id={row.id} size={40} />
            <div className="room-head-text"><HeadName name={row.name} /><span className="typing"><SyncLabel status={status ?? "updating"} /></span></div>
          </div>
        </header>
        {saved?.room && <PinnedBar room={saved.room} onJump={async () => true} onList={() => {}} />}
        </div>
        <div className={"room-opening" + (saved ? " filled" : "")}>
          {saved ? <SavedHost saved={saved} /> : <span className="spinner" />}
          {sent.length > 0 && <div className="opening-sent">{sent.map((body, i) => (
            <div key={i} className="msg mine first last"><div className="msg-col"><div className="bubble" dir="auto">
              <div className="msg-text" dir="auto">{body}</div>
              <span className="msg-meta" dir={rtl ? "rtl" : "ltr"}><span className="tick"><Icon name="clock" size={13} /></span></span>
            </div></div></div>
          ))}</div>}
        </div>
        {!row.invite && <div className="composer" ref={foot}><div className="composer-row">
          <button className={"send-btn" + (text.trim() ? " ready" : "")} onClick={send} onMouseDown={(e) => e.preventDefault()} disabled={!text.trim()} aria-label={t("composer.send")}><Icon name="send" /></button>
          <div className="composer-field">
            <textarea className="composer-text opening-text"
              // focused when the chat takes over: the composer takes the focus, so the keyboard stays up
              onFocus={() => focusComposerNext(row.id)} onBlur={() => focusComposerNext(null)} rows={1} dir="auto" value={text} placeholder={t("composer.message")} aria-label={t("composer.message")}
              onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !isNative) { e.preventDefault(); send(); } }} />
          </div>
        </div></div>}
      </div>
    </section>
  );
}

/** The header and the bars under it float over the messages: their height, as --top-h on the chat, is where the
 *  list starts and where jumps land. Same idea as the composer's --composer-h. */
function useTopInset(main: RefObject<HTMLElement | null>, top: RefObject<HTMLDivElement | null>, on: unknown = true) {
  useEffect(() => {
    const host = main.current, el = top.current;
    if (!on || !host || !el) return;
    const ro = new ResizeObserver(() => host.style.setProperty("--top-h", el.offsetHeight + "px"));
    ro.observe(el);
    return () => { ro.disconnect(); host.style.removeProperty("--top-h"); };
  }, [on]);
}

/** The header's way to the threads list, there once the chat has a thread; the badge counts unread ones. */
function ThreadsButton({ room, onOpen }: { room: SdkRoom; onOpen: () => void }) {
  useTick(room, [ThreadEvent.New, ThreadEvent.Update, ThreadEvent.NewReply, RoomEvent.Receipt, RoomEvent.UnreadNotifications]);
  if (!room.getThreads().some((th) => th.length > 0)) return null;
  const n = unreadThreads(room).length;
  return (
    <button className="icon-btn head-threads" onClick={onOpen} title={t("thread.list")} aria-label={t("thread.list")}>
      <Icon name="thread" />{n > 0 && <span className="badge">{num(n)}</span>}
    </button>
  );
}

/** ⋮ in the chat header: what doesn't fit in it. A DM's voice call is the 📞 beside it; a group's calls are both in here. */
function MoreMenu({ room, onSearch }: { room: SdkRoom; onSearch: () => void }) {
  const calls = useCalls(room);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const dm = isDirect(room);
  const muted = isMuted(room); // read when the menu renders: it's only on screen while open
  const pick = (f: () => void) => () => { setAt(null); f(); };
  return (
    <>
      <button className="icon-btn room-more" title={t("room.more")} aria-label={t("room.more")} aria-haspopup="menu"
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ x: rtl ? r.left : r.right, y: r.bottom + 6 }); }}>
        <Icon name="more" />
      </button>
      {at && (
        <ContextMenu x={at.x} y={at.y} target=".room-more" onClose={() => setAt(null)}>
          {/* Telegram's: mute on top */}
          <button role="menuitem" onClick={pick(() => void setMuted(room, !muted).catch((e) => alertDialog(errText(e))))}>
            <Icon name={muted ? "bell" : "bellOff"} /> {muted ? t("chat.unmute") : t("chat.mute")}</button>
          {calls.ok && !dm && <button role="menuitem" onClick={pick(() => calls.start(false))}><Icon name="phone" /> {t("call.voice")}</button>}
          {calls.ok && <button role="menuitem" onClick={pick(() => calls.start(true))}><Icon name="video" /> {t("call.video")}</button>}
          {calls.legacy && <button role="menuitem" onClick={pick(() => calls.start(true, true))}><Icon name="video" /> {t("call.legacyVideo")}</button>}
          <button role="menuitem" onClick={pick(onSearch)}><Icon name="search" /> {t("common.search")}</button>
        </ContextMenu>
      )}
    </>
  );
}

/** The header's name: a long one fades out at its own end (Telegram's) instead of an ellipsis. */
function HeadName({ name }: { name: string }) {
  const ref = useRef<HTMLElement>(null);
  const [long, setLong] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => setLong(el.scrollWidth > el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [name]);
  return <b ref={ref} dir={textDir(name)} className={long ? "long" : undefined}>{name}</b>;
}

