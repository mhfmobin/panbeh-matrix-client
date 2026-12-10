import { rtl, t } from "../i18n.ts";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { KnownMembership, type MatrixEvent, type Room as SdkRoom } from "matrix-js-sdk";
import { addDirect, client, dmPeer, isDirect, loadEvent } from "../matrix.ts";
import { usePresence, useSyncStatus, useTick, useTyping } from "../hooks.ts";
import { Icon } from "../icons.tsx";
import { clock, neshanUrl, num, stamp, textDir, type MediaKind } from "../logic.ts";
import { geoClick } from "../native.ts";
import { Avatar, bdi, ContextMenu, Dots, errText, me, RoomAvatar, senderName, SyncLabel } from "./common.tsx";
import type { SnapRow } from "../listSnapshot.ts";
import { Timeline, type Jumper } from "./Timeline.tsx";
import { PinnedBar } from "./Pinned.tsx";
import { ThreadHead, ThreadList, ThreadQuote } from "./Threads.tsx";
import { NowPlaying } from "./Voice.tsx";
import { CallBar, CallButton, useCalls } from "./Call.tsx";
import { Composer, DropZone, type Mode } from "./Composer.tsx";
import { takeShared } from "../drafts.ts";
import { loadThreads, unreadThreads } from "../chats.ts";
import { copyMessages, copyTextOf, type Actions } from "./Message.tsx";
import { ReactedBy, SeenBy } from "./RoomInfo.tsx";
import { RoomInfo, UserProfile } from "./ChatInfo.tsx";
import { ForwardSheet } from "./Forward.tsx";
import { pendingJump, SearchSheet } from "./Search.tsx";
import { MediaViewer, pageAround, timelineMedia } from "./Media.tsx";
import { Predecessor, Upgraded } from "./Admin.tsx";
import { liveBeacons, onBeaconChange, sharingIn, stopSharing, useLiveLocation } from "../liveLocation.ts";
import { alertDialog, confirmDialog } from "./dialog.tsx";
import { useExit } from "./useDismiss.ts";
import { isMuted, setMuted } from "../notify.ts";
import { overlayOpen, pushBack } from "../back.ts";
import { IdentityBanner } from "./Verify.tsx";

export function Room({ room, peek, onBack }: { room: SdkRoom; peek?: boolean; onBack: () => void }) {
  useTick(room, ["Room.myMembership", "Room.name"]);
  const seen = usePresence(isDirect(room) && room.getMyMembership() === KnownMembership.Join ? dmPeer(room) : undefined);
  const status = useSyncStatus();
  // lazy-loaded sync only has members who spoke recently; thread replies (/relations) bring none, so senders showed as IDs
  // ponytail: whole member list per opened room; fetch single profiles instead if huge rooms get slow
  useEffect(() => { room.loadMembersIfNeeded().catch(() => {}); }, [room]);
  useEffect(() => { loadThreads(room).catch(() => {}); }, [room]); // for the unread thread and mention buttons
  const [mode, setMode] = useState<Mode>(null);
  const [files, setFiles] = useState<File[]>(() => takeShared(room.roomId));
  const [threadId, setThreadId] = useState<string | null>(null);
  const [threadList, setThreadList] = useState(false); // the panel shows the threads list instead of a thread
  const [listMine, setListMine] = useState(false); // the list's tab survives it remounting under a thread
  const fromList = useRef(false); // the open thread came from a card: back returns to the list
  const [viewing, setViewing] = useState<MatrixEvent | null>(null);
  const [info, setInfo] = useState(false);
  const [infoTab, setInfoTab] = useState<MediaKind>();
  const [seenFor, setSeenFor] = useState<MatrixEvent | null>(null);
  const [reactionsFor, setReactionsFor] = useState<MatrixEvent | null>(null);
  const [profile, setProfile] = useState<string | null>(null);
  const [forwarding, setForwarding] = useState<MatrixEvent[] | null>(null);
  const [sel, setSel] = useState<ReadonlySet<string> | null>(null); // multi-select: event ids of the main timeline
  const forward1 = useCallback((ev: MatrixEvent | MatrixEvent[]) => setForwarding([ev].flat()), []);
  const [search, setSearch] = useState<string | null>(null); // the sheet's starting query, while open

  const jumper = useRef<Jumper>(null);
  const mainRef = useRef<HTMLDivElement>(null), topRef = useRef<HTMLDivElement>(null);
  useTopInset(mainRef, topRef);
  const threadJumper = useRef<Jumper>(null);
  const panelRef = useRef<HTMLElement>(null), threadTopRef = useRef<HTMLDivElement>(null);
  useEffect(() => { // Ctrl+F (Sidebar's shortcuts)
    const open = (e: Event) => { if (room.getMyMembership() !== KnownMembership.Invite) setSearch((e as CustomEvent<string | undefined>).detail ?? ""); }; // detail: a tapped #hashtag
    addEventListener("panbeh-search", open);
    return () => removeEventListener("panbeh-search", open);
  }, [room]);

  useEffect(() => { // Escape leaves selection mode (not while the forward sheet is open: that closes first)
    if (!sel || forwarding) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setSel(null); } };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [!!sel, !!forwarding]);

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
    info: setSeenFor,
    reactions: setReactionsFor,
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
    : room.getMyMembership() === KnownMembership.Invite ? t("room.invite") // invites carry no member counts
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

  const searchJump = async (id: string, maxPages?: number) => { if (!(await jump(id, maxPages))) alertDialog(t("room.tooOld")); };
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

  return (
    <section className={"room" + (thread || showList ? " with-thread" : "") + (sel ? " selecting" : "")}>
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
        ) : (
        <header className="room-head">
          <button className="icon-btn back" onClick={onBack} aria-label={t("common.back")}><Icon name="back" /></button>
          <button className="room-head-info" onClick={() => setInfo(true)} aria-label={t("room.info")}>
            <RoomAvatar room={room} size={40} />
            <div className="room-head-text">
              <HeadName name={room.name} />
              {status ? <span className="typing"><SyncLabel status={status} /></span>
                : <span className={typing.length || seen.online ? "typing" : ""}>{subtitle}{typing.length > 0 && <Dots />}</span>}
            </div>
          </button>
          {room.getMyMembership() !== KnownMembership.Invite && <div className="room-head-end">
            {isDirect(room) && <CallButton room={room} />}
            <MoreMenu room={room} onSearch={() => setSearch("")} onThreads={() => { fromList.current = false; setThreadId(null); setThreadList(true); }} />
          </div>}
        </header>
        )}
        <NowPlaying onJump={(id) => jump(id)} />
        {room.getMyMembership() !== KnownMembership.Invite && <>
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
            <PinnedBar room={room} onJump={jump} />
            <IdentityBanner room={room} onVerify={actions.profile} />
        </>}
        </div>
        {room.getMyMembership() === KnownMembership.Invite ? (
          <Invite room={room} />
        ) : (
          <DropZone onFiles={(f) => setFiles((x) => [...x, ...f])}>
            <Timeline room={room} actions={actions} jumpRef={jumper} peek={peek} />
            <Upgraded room={room}><Composer room={room} threadId={null} mode={mode} setMode={setMode} files={files} setFiles={setFiles} /></Upgraded>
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
          <ThreadView key={thread.id} room={room} threadId={thread.id} jumpRef={threadJumper} view={setViewing} info={setSeenFor} reactions={setReactionsFor} profile={setProfile} forward={forward1} /></>}
        </aside>
      )}
      {search !== null && <SearchSheet key={search} room={room} initial={search} onJump={(id, server) => searchJump(id, server ? 50 : undefined)} onClose={() => setSearch(null)} />}
      {info && <RoomInfo room={room} tab={infoTab} forward={forward1} onClose={() => { setInfo(false); setInfoTab(undefined); }} onSearch={() => setSearch("")} />}
      {seenFor && <SeenBy room={room} ev={seenFor} onClose={() => setSeenFor(null)} />}
      {reactionsFor && <ReactedBy room={room} ev={reactionsFor} onClose={() => setReactionsFor(null)} />}
      {profile && <UserProfile userId={profile} room={room} onClose={() => setProfile(null)} />}
      {forwarding && <ForwardSheet evs={forwarding} onClose={() => setForwarding(null)} onSent={() => setSel(null)} />}
      {viewing && <MediaViewer items={() => timelineMedia(room, viewing)} load={(older) => pageAround(room, viewing, older)} start={viewing} onClose={() => setViewing(null)} onJump={(ev) => jump(ev.getId()!)} actions={{ reply: !viewing.threadRootId || viewing.isThreadRoot ? actions.reply : undefined, forward: forward1, showAll: () => { setViewing(null); setInfoTab("media"); setInfo(true); } }} />}
    </section>
  );
}

type ThreadProps = { room: SdkRoom; threadId: string; jumpRef: RefObject<Jumper | null>; view: (ev: MatrixEvent) => void; info: (ev: MatrixEvent) => void; reactions: (ev: MatrixEvent) => void; profile: (id: string) => void; forward: (ev: MatrixEvent | MatrixEvent[]) => void };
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

function Invite({ room }: { room: SdkRoom }) {
  const [busy, setBusy] = useState(false);
  const act = (fn: () => Promise<unknown>) => { setBusy(true); fn().catch((e) => alertDialog(errText(e))).finally(() => setBusy(false)); };
  return (
    <div className="invite">
      <RoomAvatar room={room} size={88} />
      <h2>{room.name}</h2>
      <p>{room.getDMInviter() ? t("invite.by", { name: bdi(room.getDMInviter()!) }) : t("invite.you")}</p>
      <div className="invite-actions">
        <button disabled={busy} onClick={() => act(() => client.leave(room.roomId))}>{t("invite.decline")}</button>
        <button className="primary" disabled={busy} onClick={() => act(() => join(room))}>{t("invite.join")}</button>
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

/** A chat tapped before the client has loaded it (the list drawn from last time): its screen opens at once, named and
 *  pictured from the saved list, and the chat itself takes over as soon as it's loaded. */
export function RoomOpening({ row, onBack }: { row: SnapRow; onBack: () => void }) {
  const status = useSyncStatus();
  return (
    <section className="room">
      <div className="room-main">
        <div className="room-top"><header className="room-head">
          <button className="icon-btn back" onClick={onBack} aria-label={t("common.back")}><Icon name="back" /></button>
          <div className="room-head-info">
            <Avatar mxc={row.avatar} name={row.name} id={row.id} size={40} />
            <div className="room-head-text"><HeadName name={row.name} /><span className="typing"><SyncLabel status={status ?? "updating"} /></span></div>
          </div>
        </header></div>
        <div className="room-opening"><span className="spinner" /></div>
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

/** ⋮ in the chat header: what doesn't fit in it. A DM's voice call is the 📞 beside it; a group's calls are both in here. */
function MoreMenu({ room, onSearch, onThreads }: { room: SdkRoom; onSearch: () => void; onThreads: () => void }) {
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
          {room.getThreads().some((th) => th.length > 0) && (() => { const n = unreadThreads(room).length; return (
            <button role="menuitem" onClick={pick(onThreads)}><Icon name="thread" /> {t("thread.list")}{n > 0 && <span className="badge">{num(n)}</span>}</button>); })()}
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

