import { LOCALE, rtl, t } from "../i18n.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ClientEvent, EventType, RoomEvent, RoomStateEvent, type HierarchyRoom, type Room } from "matrix-js-sdk";
import { addToSpace, canEditPacks, client, dmPeer, findDM, isDirect, openDM, removeFromSpace, roomPacks, setBlocked, setRoomAvatar, spaceChildren } from "../matrix.ts";
import { matrixToLink, viaServers } from "../uri.ts";
import { usePresence, usePromise, useTick } from "../hooks.ts";
import { HISTORY, normalize, roleLabel, spaceRooms, type MediaKind } from "../logic.ts";
import { Icon, type IconName } from "../icons.tsx";
import { Avatar, bdi, ContextMenu, copyText, errText, me, RoomAvatar, roomAvatarMxc, toast } from "./common.tsx";
import { useSlider } from "./useSlider.ts";
import { reducedMotion, useDismiss } from "./useDismiss.ts";
import { useLongPress } from "./useLongPress.ts";
import { ChatForm, joinOrKnock, UserPicker } from "./NewChat.tsx";
import { isMuted, muteEnds, setMuted } from "../notify.ts";
import { MediaPanel, PhotoViewer } from "./Media.tsx";
import { Address, Admins, adminsOf, BannedList, canManage, joinRules, KnockRequests, MemberRow, memberOps, Permissions, RoomDetails } from "./Admin.tsx";
import { alertDialog, confirmDialog, editAvatar } from "./dialog.tsx";
import { LinkSheet } from "./LinkSheet.tsx";
import { RoomPacks } from "./Packs.tsx";
import { identityChanged, showVerification, useUserTrust } from "./Verify.tsx";
import { start as startCall } from "./Call.tsx";
import { ourTransport } from "../call.ts";

/** Who the link actually lets in, by join rule (public needs no note). */
const JOIN_HINTS: Record<string, string> = {
  invite: t("roomLink.invite"),
  knock: t("roomLink.knock"),
  restricted: t("roomLink.restricted"),
  knock_restricted: t("roomLink.knockRestricted"),
};
/** Mute choices: hours, or until turned back on. Mentions still notify (they're server push rules above the room's). */
/** What each join rule means, under its radio. */
const JOIN_DESC: Record<string, string> = { public: t("joinHint.public"), invite: t("joinHint.invite"), knock: t("joinHint.knock"), restricted: t("joinHint.restricted"), knock_restricted: t("joinHint.knockRestricted") };
const MUTE_FOR: [string, string][] = [["on", t("mute.on")], ["1", t("mute.for", { span: t("span.hours", { count: 1 }) })], ["8", t("mute.for", { span: t("span.hours", { count: 8 }) })], ["24", t("mute.for", { span: t("span.days", { count: 1 }) })], ["168", t("mute.for", { span: t("span.weeks", { count: 1 }) })], ["ever", t("mute.ever")]];
const MEDIA_TABS: [MediaKind, string][] = [["media", t("media.tabMedia")], ["file", t("media.tabFiles")], ["link", t("media.tabLinks")], ["audio", t("media.tabAudio")]];

type Pg = { kind: "main" | "edit" | "join" | "admins" | "perms" | "banned" | "tech" | "packs" | "invite" | "add" | "new-group" } | { kind: "user" | "common"; id: string };
type Nav = { push: (p: Pg) => void; back: () => void; leave: () => void; onSearch?: () => void };
type Menu = { x: number; y: number; items: ReactNode };

/** Chat, group or space info: a full-screen page (a side panel on wide screens) with a stack of sub-pages. */
export function RoomInfo({ room, onClose, onSearch }: { room: Room; onClose: () => void; onSearch?: () => void }) {
  return <InfoStack room={room} first={{ kind: "main" }} onClose={onClose} onSearch={onSearch} />;
}

/** Someone's profile, in the same page layout. `onOpened`: we navigated away (to their DM, a call), close what opened us too. */
export function UserProfile({ userId, room, onClose, onOpened }: { userId: string; room?: Room; onClose: () => void; onOpened?: () => void }) {
  return <InfoStack room={room} first={{ kind: "user", id: userId }} onClose={onClose} onLeave={onOpened} />;
}

function InfoStack({ room, first, onClose, onSearch, onLeave }: { room?: Room; first: Pg; onClose: () => void; onSearch?: () => void; onLeave?: () => void }) {
  useTick(client, [RoomStateEvent.Events, RoomStateEvent.Members, RoomEvent.Name, ClientEvent.Room, ClientEvent.AccountData, RoomEvent.AccountData]);
  useEffect(() => { room?.loadMembersIfNeeded().catch(() => {}); }, [room]); // spaces open here without Room.tsx loading them
  const [pages, setPages] = useState<Pg[]>([first]);
  const [closing, close] = useDismiss(onClose, 300);
  const box = useRef<HTMLDivElement>(null);
  const nav: Nav = {
    push: (p) => setPages((s) => [...s, p]),
    back: () => (pages.length > 1 ? setPages((s) => s.slice(0, -1)) : close()),
    leave: () => { close(); onLeave?.(); },
    onSearch: onSearch && (() => { close(); onSearch(); }),
  };
  useEffect(() => { // Esc (and Android back, which sends Esc to the topmost overlay) goes back one page
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const open = [...document.querySelectorAll("[role=dialog], [role=menu], [role=listbox]")].filter((el) => !el.closest(".closing"));
      const top = box.current?.lastElementChild;
      if (!top || open[open.length - 1] !== top) return;
      e.preventDefault();
      (top.querySelector(".ti-bar [data-back]") as HTMLButtonElement | null)?.click();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  useFlyBack(closing && pages.length === 1 && first.kind === "main", box);
  return createPortal(
    <div ref={box} className={"ti-stack" + (closing ? " closing" : "")}>
      {pages.map((p, i) => (
        <Page key={i + p.kind + ("id" in p ? p.id : "")} pg={p} room={room} nav={nav} top={i === pages.length - 1} first={i === 0} />
      ))}
    </div>,
    document.body,
  );
}

/** The header avatar flies back from the hero when the info closes; measured where it lands once the chat has slid back. */
function useFlyBack(on: boolean, box: React.RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    if (!on || reducedMotion()) return;
    const page = box.current?.firstElementChild as HTMLElement | null;
    const from = page?.querySelector<HTMLElement>(".ti-hero:not(.big) .ti-av .avatar"), to = document.querySelector<HTMLElement>(".room-head-info .avatar");
    const scroll = page?.querySelector<HTMLElement>(".ti-scroll");
    if (!from || !to || !scroll || scroll.scrollTop > 20) return;
    const main = document.querySelector<HTMLElement>(".main"), st = main?.style.cssText ?? "";
    if (main) { main.style.transition = "none"; main.style.translate = "none"; main.style.filter = "none"; }
    const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
    if (main) { main.style.cssText = st; void main.offsetWidth; }
    fly(from, a, b, [from, to]);
  }, [on]);
}

/** A copy of `el` moves from rect a to rect b; `hide` stay hidden meanwhile. */
function fly(el: HTMLElement, a: DOMRect, b: DOMRect, hide: HTMLElement[]) {
  const ghost = el.cloneNode(true) as HTMLElement;
  ghost.classList.add("ti-fly");
  Object.assign(ghost.style, { left: a.left + "px", top: a.top + "px", width: a.width + "px", height: a.height + "px" });
  document.body.append(ghost);
  hide.forEach((h) => { h.style.visibility = "hidden"; });
  ghost.animate([{ transform: "none" }, { transform: `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width})` }],
    { duration: 320, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }).finished.then(() => { ghost.remove(); hide.forEach((h) => { h.style.visibility = ""; }); });
}

// ---------- one page ----------

function Page({ pg, room, nav, top, first }: { pg: Pg; room?: Room; nav: Nav; top: boolean; first: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const [closing, back] = useDismiss(nav.back, first ? 0 : 280); // the first page leaves with the whole stack
  const pnav = { ...nav, back: first ? nav.back : back };
  useEffect(() => { if (top) ref.current?.focus({ preventScroll: true }); }, [top]);
  useLayoutEffect(() => { // opened from the chat header: its avatar flies into the hero
    const from = document.querySelector<HTMLElement>(".room-head-info .avatar"), to = ref.current?.querySelector<HTMLElement>(".ti-hero .ti-av .avatar");
    if (!first || pg.kind !== "main" || !from || !to || reducedMotion()) return;
    const el = ref.current!;
    el.style.animation = "none"; // where it lands once the page has slid in
    const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
    el.style.animation = "";
    fly(to, a, b, [to]);
  }, []);
  const body = !room && pg.kind !== "user" ? null : pg.kind === "main" ? <MainPage room={room!} nav={pnav} />
    : pg.kind === "user" ? <UserPage userId={pg.id} room={room} nav={pnav} />
    : <SubPage pg={pg} room={room!} nav={pnav} />;
  return (
    <section ref={ref} className={"ti-page" + (closing ? " closing" : "")} role="dialog" aria-modal tabIndex={-1} inert={!top}>
      {body}
    </section>
  );
}

/** Top bar: back, then the title that fades in as the hero scrolls away (`plain`: always shown), then the page's buttons.
 *  Not plain: Telegram's floating frosted pills (back circle, title pill, one pill for the buttons) over a shade. */
function Bar({ nav, title, sub, avatar, plain, children }: { nav: Nav; title: string; sub?: string; avatar?: ReactNode; plain?: boolean; children?: ReactNode }) {
  return (
    <header className={"ti-bar" + (plain ? " plain" : "")}>
      <button className="icon-btn" data-back onClick={nav.back} aria-label={t("common.back")}><Icon name="back" /></button>
      <div className="ti-title">
        {avatar}
        {plain && !sub ? <h2 dir="auto">{title}</h2> : <div><b dir="auto">{title}</b>{sub && <small>{sub}</small>}</div>}
      </div>
      {children && <div className="ti-ends">{children}</div>}
    </header>
  );
}

/** Scrolls under the bar; sets --p (0 → 1 over the first 150px) on the page for the hero → bar hand-over. */
function Scroll({ children, onScroll, sref }: { children: ReactNode; onScroll?: (top: number) => void; sref?: React.RefObject<HTMLDivElement | null> }) {
  const own = useRef<HTMLDivElement>(null), ref = sref ?? own;
  return (
    <div className="ti-scroll" ref={ref} onScroll={(e) => {
      const y = e.currentTarget.scrollTop;
      e.currentTarget.parentElement!.style.setProperty("--p", Math.min(y / 150, 1).toFixed(3));
      onScroll?.(y);
    }}>{children}</div>
  );
}

function Row({ icon, title, sub, onClick, end, className = "" }: { icon?: IconName; title: ReactNode; sub?: ReactNode; onClick?: (e: React.MouseEvent) => void; end?: ReactNode; className?: string }) {
  const inner = <>{icon && <Icon name={icon} size={22} />}<span><b>{title}</b>{sub && <small>{sub}</small>}</span>{end}</>;
  return onClick ? <button className={"ti-row " + className} onClick={onClick}>{inner}</button> : <div className={"ti-row " + className}>{inner}</div>;
}

const Tiles = ({ list }: { list: ([IconName, string, (e: React.MouseEvent) => void, boolean?] | false)[] }) => (
  <div className="ti-actions">
    {list.filter((x) => !!x).map(([icon, label, run, off]) => (
      <button key={label} disabled={off} onClick={run}><Icon name={icon} size={22} /><span>{label}</span></button>
    ))}
  </div>
);

/** Avatar + name + subtitle. Pull down at the top (or wheel up) and a photo fills the width with the name over it. */
function Hero({ name, sub, subOn, badge, photo, avatar, big, setBig }: { name: string; sub?: string; subOn?: boolean; badge?: ReactNode; photo?: string | null; avatar: (size: number) => ReactNode; big: boolean; setBig: (b: boolean) => void }) {
  const [viewing, setViewing] = useState(false);
  return (
    <section className={"ti-hero" + (big ? " big" : "")}>
      <div className="ti-av">
        <button onClick={() => (photo ? setViewing(true) : undefined)} aria-label={t("profile.viewPhoto")} disabled={!photo}>{avatar(big ? Math.min(innerWidth, 420) : 96)}</button>
      </div>
      <div className="ti-name">
        <h1 dir="auto">{name}{badge}</h1>
        {sub && <div className={"sub" + (subOn ? " on" : "")}>{sub}</div>}
      </div>
      {viewing && photo && <PhotoViewer mxc={photo} name={name} onClose={() => setViewing(false)} />}
    </section>
  );
}

/** Pull-to-enlarge on the scroller; scrolling down shrinks it back. */
function usePull(enabled: boolean) {
  const [big, setBig] = useState(false);
  const y0 = useRef<number | null>(null);
  const sref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sref.current;
    if (!el || !enabled) return;
    const down = (e: PointerEvent) => { y0.current = el.scrollTop <= 0 ? e.clientY : null; };
    const move = (e: PointerEvent) => { if (y0.current !== null && e.clientY - y0.current > 60) { setBig(true); y0.current = null; } };
    const up = () => { y0.current = null; };
    const wheel = (e: WheelEvent) => { if (el.scrollTop <= 0 && e.deltaY < -30) setBig(true); else if (e.deltaY > 0) setBig(false); };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    el.addEventListener("wheel", wheel, { passive: true });
    return () => { el.removeEventListener("pointerdown", down); el.removeEventListener("pointermove", move); removeEventListener("pointerup", up); el.removeEventListener("wheel", wheel); };
  }, [enabled]);
  return { big, setBig, sref, onScroll: (y: number) => { if (y > 30) setBig(false); } };
}

/** Sticky tabs with a sliding underline; swipe the panel sideways for the next or previous tab. */
function Tabs<K extends string>({ tabs, tab, setTab, children }: { tabs: [K, string][]; tab: K; setTab: (k: K) => void; children: ReactNode }) {
  const ink = useSlider<HTMLElement>();
  const [slide, setSlide] = useState("");
  const at = useRef<{ x: number; y: number } | null>(null);
  const go = (k: K) => {
    const i = tabs.findIndex(([x]) => x === tab), j = tabs.findIndex(([x]) => x === k);
    if (i === j) return;
    setSlide((j > i) !== rtl ? "slide-r" : "slide-l"); // the new panel comes from the side its tab is on
    setTab(k);
    const nav = ink.current!, sc = nav.closest(".ti-scroll")!;
    if (sc.scrollTop > nav.offsetTop - 64) sc.scrollTop = nav.offsetTop - 64; // keep the tabs at the top, not the old tab's scroll
  };
  useEffect(() => { ink.current?.querySelector("button.on")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [tab]);
  return (
    <>
      <nav className="ti-tabs" role="tablist" ref={ink} data-pill>
        {tabs.map(([k, label]) => <button key={k} role="tab" aria-selected={k === tab} className={k === tab ? "on" : ""} onClick={() => go(k)}>{label}</button>)}
      </nav>
      <div key={tab} className={"ti-panel " + slide} role="tabpanel"
        onPointerDown={(e) => { at.current = { x: e.clientX, y: e.clientY }; }}
        onPointerUp={(e) => {
          if (!at.current) return;
          const dx = e.clientX - at.current.x, dy = e.clientY - at.current.y;
          at.current = null;
          if (Math.abs(dx) < 60 || Math.abs(dx) < 2 * Math.abs(dy)) return;
          const i = tabs.findIndex(([x]) => x === tab) + ((dx < 0) !== rtl ? 1 : -1); // drag toward the start edge = next tab
          if (tabs[i]) go(tabs[i][0]);
        }}>{children}</div>
    </>
  );
}

/** A context menu for a tile or row: at the element, or at the pointer. */
function useMenu() {
  const [menu, setMenu] = useState<Menu | null>(null);
  const open = (e: { clientX: number; clientY: number; currentTarget: EventTarget }, items: ReactNode) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect?.();
    setMenu({ x: r ? r.left + r.width / 2 : e.clientX, y: r ? r.bottom : e.clientY, items });
  };
  const ui = menu && <ContextMenu x={menu.x} y={menu.y} target=".ti-page button" onClose={() => setMenu(null)}><div onClick={() => setMenu(null)}>{menu.items}</div></ContextMenu>;
  return [open, ui] as const;
}
const Item = ({ icon, label, danger, check, onClick }: { icon?: IconName; label: string; danger?: boolean; check?: boolean; onClick: () => void }) => (
  <button role={check === undefined ? "menuitem" : "menuitemradio"} aria-checked={check} className={danger ? "danger-item" : undefined} onClick={onClick}>
    {check === undefined ? <Icon name={icon ?? "info"} /> : <span className="menu-check">{check && <Icon name="check" />}</span>} {label}
  </button>
);

/** busy-free run-and-alert: the server's answer re-renders through useTick */
const run = (fn: () => Promise<unknown>) => { fn().catch((e) => alertDialog(errText(e))); };

function muteItems(room: Room) {
  const muted = isMuted(room), until = muted ? muteEnds(room) : undefined;
  const cur = !muted ? "on" : until ? "until" : "ever";
  const opts: [string, string][] = until ? [...MUTE_FOR, ["until", t("mute.until", { when: new Date(until).toLocaleString(LOCALE, { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" }) })]] : MUTE_FOR;
  return opts.map(([v, label]) => <Item key={v} label={label} check={v === cur}
    onClick={() => v !== "until" && run(() => setMuted(room, v !== "on", Number(v) ? Date.now() + Number(v) * 3600_000 : undefined))} />);
}

const leaveRoom = (room: Room, nav: Nav) => {
  const space = room.isSpaceRoom();
  void confirmDialog(space ? t("info.leaveSpaceQ") : t("info.leaveChatQ"), { danger: true }).then((y) => y && run(async () => {
    await client.leave(room.roomId);
    if (location.hash.slice(1) === room.roomId) location.hash = "";
    nav.leave();
  }));
};
const blockUser = (userId: string, name: string) => {
  const blocked = client.isUserIgnored(userId);
  void (blocked ? Promise.resolve(true) : confirmDialog(t("profile.blockQ", { name: bdi(name) }), { danger: true })).then((y) => y && run(() => setBlocked(userId, !blocked)));
};
const roomLink = (room: Room) => {
  const a = room.getCanonicalAlias(); // an alias needs no via; a bare room id does, or people outside it can't join over federation
  return a ? matrixToLink(a) : matrixToLink(room.roomId, undefined, viaServers(room.getJoinedMembers().map((m) => m.userId)));
};
const canEdit = (room: Room) => [EventType.RoomName, EventType.RoomTopic, EventType.RoomAvatar].some((x) => room.currentState.maySendStateEvent(x, me())) || canManage(room);
const topicOf = (room: Room): string => room.currentState.getStateEvents(EventType.RoomTopic, "")?.getContent().topic ?? "";
/** Rooms both of us are in (not DMs): from my own room list, so no server call. */
const commonRooms = (userId: string) => client.getRooms().filter((r) => r.getMyMembership() === "join" && !r.isSpaceRoom() && !isDirect(r) && r.getMember(userId)?.membership === "join");

// ---------- the main page: group, DM, space ----------

function MainPage({ room, nav }: { room: Room; nav: Nav }) {
  const space = room.isSpaceRoom(), dm = isDirect(room) && !space;
  const peer = dm ? dmPeer(room) : undefined;
  const seen = usePresence(peer);
  const trust = useUserTrust(peer ?? "");
  const sfu = usePromise(useMemo(() => ourTransport(), []));
  const photo = roomAvatarMxc(room);
  const pull = usePull(!!photo);
  const [menu, menuUi] = useMenu();
  const [qr, setQr] = useState<"room" | "user" | null>(null);
  const [tab, setTab] = useState<string>(space ? "chats" : dm ? "media" : "members");
  const [mediaOn, setMediaOn] = useState(dm); // the media panel mounts on first visit and then keeps what it fetched
  const search = useRef<HTMLInputElement>(null);
  const can = (type: string) => room.currentState.maySendStateEvent(type, me());
  const topic = topicOf(room);
  const muted = isMuted(room);
  const enc = room.hasEncryptionStateEvent();
  const knocks = room.canInvite(me()) ? room.getMembersWithMembership("knock").length : 0;
  const members = room.getJoinedMemberCount();
  const name = room.name;
  const sub = space ? [t("info.space1"), t("info.chatsCount", { count: spaceChildren(room.roomId).length }), t("room.members", { count: members })].join(" · ")
    : dm ? seen.text ?? undefined : t("room.members", { count: members });
  const verified = dm && trust?.isCrossSigningVerified();
  const showTab = (k: string) => { setTab(k); if (MEDIA_TABS.some(([m]) => m === k)) setMediaOn(true); };
  const call = (video: boolean) => { nav.leave(); startCall(room, video).catch((e) => alertDialog(errText(e))); };
  const ruleLabel = joinRules(room).label(room.getJoinRule());

  const tiles = space ? [
    room.canInvite(me()) && ["plus", t("info.inviteShort"), () => nav.push({ kind: "invite" })],
    ["link", t("info.link"), () => setQr("room")],
    ["list", t("info.addChat"), () => nav.push({ kind: "add" }), !can(EventType.SpaceChild)],
  ] : [
    [muted ? "bellOff" : "bell", muted ? t("info.unmute") : t("info.mute"), (e: React.MouseEvent) => menu(e, muteItems(room))],
    ...(dm ? [["phone", t("call.voice"), () => call(false), !sfu], ["video", t("call.video"), () => call(true), !sfu]]
      : [["phone", t("info.call"), (e: React.MouseEvent) => menu(e, <><Item icon="phone" label={t("call.voice")} onClick={() => call(false)} /><Item icon="video" label={t("call.video")} onClick={() => call(true)} /></>), !sfu]]),
    nav.onSearch && ["search", t("common.search"), nav.onSearch],
    !dm && (room.canInvite(me()) ? ["plus", t("info.inviteShort"), () => nav.push({ kind: "invite" })] : ["link", t("info.link"), () => setQr("room")]),
  ];
  const more = (e: React.MouseEvent) => menu(e, dm ? <>
    <Item icon="link" label={t("profile.linkQr")} onClick={() => setQr("user")} />
    {peer && trust?.known && !verified && <Item icon="lock" label={t("profile.verify")} onClick={() => verify(peer)} />}
    <Item icon="info" label={t("info.tech")} onClick={() => nav.push({ kind: "tech" })} />
    {peer && <Item icon="flag" danger label={client.isUserIgnored(peer) ? t("profile.unblock") : t("profile.block")} onClick={() => blockUser(peer, name)} />}
    <Item icon="close" danger label={t("info.leaveChat")} onClick={() => leaveRoom(room, nav)} />
  </> : <>
    {space && can(EventType.SpaceChild) && <Item icon="plus" label={t("info.addChat")} onClick={() => nav.push({ kind: "add" })} />}
    <Item icon="search" label={t("info.searchMembers")} onClick={() => { showTab("members"); setTimeout(() => search.current?.focus(), 50); }} />
    <Item icon="link" label={space ? t("info.spaceLink") : t("info.chatLink")} onClick={() => setQr("room")} />
    {canEdit(room) && <Item icon="settings" label={space ? t("info.spaceSettings") : t("info.groupSettings")} onClick={() => nav.push({ kind: "edit" })} />}
    <Item icon="info" label={t("info.tech")} onClick={() => nav.push({ kind: "tech" })} />
    <Item icon="close" danger label={space ? t("info.leaveSpace") : t("info.leaveChat")} onClick={() => leaveRoom(room, nav)} />
  </>);

  const tabs: [string, string][] = space ? [["chats", t("info.chatsTab")], ["members", t("info.membersTab")]]
    : dm ? [...MEDIA_TABS, ["common", t("info.common")]] : [["members", t("info.membersTab")], ...MEDIA_TABS];

  return (
    <>
      <Bar nav={nav} title={name} sub={sub} avatar={<RoomAvatar room={room} size={36} />}>
        {canEdit(room) && <button className="icon-btn" onClick={() => nav.push({ kind: "edit" })} title={t("info.edit")} aria-label={t("info.edit")}><Icon name="pencil" /></button>}
        <button className="icon-btn" onClick={more} title={t("info.more")} aria-label={t("info.more")}><Icon name="more" /></button>
      </Bar>
      <Scroll sref={pull.sref} onScroll={pull.onScroll}>
        <Hero name={name} sub={sub} subOn={dm && seen.online} photo={photo} big={pull.big} setBig={pull.setBig}
          badge={verified ? <Icon name="check" size={16} /> : enc && !space ? <Icon name="lock" size={16} /> : null}
          avatar={(s) => <RoomAvatar room={room} size={s} />} />
        <Tiles list={tiles as Parameters<typeof Tiles>[0]["list"]} />
        <div className="ti-card ti-info">
          {topic && <Row icon="info" title={<p className="topic" dir="auto">{topic}</p>} sub={t("info.topic")} />}
          {dm && peer && <IdRow id={peer} onQr={() => setQr("user")} />}
          {dm && peer && <TrustRow userId={peer} />}
          {!dm && (
            <Row icon="link" title={<bdi dir="ltr">{room.getCanonicalAlias() ?? `matrix.to/#/${room.roomId}`}</bdi>}
              sub={`${space ? t("info.spaceLink") : t("info.chatLink")} · ${ruleLabel}`} onClick={() => setQr("room")} end={<span className="ti-end"><Icon name="qr" /></span>} />
          )}
          {!space && (roomPacks(room).length > 0 || canEditPacks(room)) && (
            <Row icon="smile" title={t("info.packs")} sub={roomPacks(room).length ? t("info.packCount", { count: roomPacks(room).length }) : t("info.makePack")} onClick={() => nav.push({ kind: "packs" })} />
          )}
          {!space && (enc
            ? <Row icon="lock" title={t("info.e2eeOn")} sub={dm ? t("info.e2eeOnDm") : t("info.e2eeOnHint")} onClick={() => nav.push({ kind: "tech" })} />
            : <Row icon="lock" title={t("info.e2eeOff")} sub={t("info.e2eeOffHint")} onClick={() => nav.push({ kind: "tech" })} />)}
        </div>
        {knocks > 0 && (
          <div className="ti-card"><Row icon="user" title={t("info.knockCount", { count: knocks })} onClick={() => showTab("members")} end={<em>{knocks.toLocaleString(LOCALE)}</em>} /></div>
        )}
        {!dm && room.canInvite(me()) && ( // Telegram: "add members" is its own card above the tabs
          <div className="ti-card"><Row icon="plus" className="accent" title={t("info.invite")} onClick={() => nav.push({ kind: "invite" })} /></div>
        )}
        <Tabs tabs={tabs} tab={tab} setTab={showTab}>
          {tab === "members" ? <MembersTab room={room} nav={nav} search={search} />
            : tab === "chats" ? <ChatsTab room={room} nav={nav} />
            : tab === "common" && peer ? <CommonList userId={peer} nav={nav} /> : null}
          {mediaOn && !space && (
            <div hidden={!MEDIA_TABS.some(([m]) => m === tab)}>
              <MediaPanel room={room} tab={(MEDIA_TABS.find(([m]) => m === tab)?.[0] ?? "media")} onJump={nav.leave} />
            </div>
          )}
        </Tabs>
      </Scroll>
      {menuUi}
      {qr === "room" && <LinkSheet title={space ? t("info.spaceLink") : t("info.chatLink")} onClose={() => setQr(null)} hint={JOIN_HINTS[room.getJoinRule()]} link={roomLink(room)} />}
      {qr === "user" && peer && <LinkSheet title={t("profile.link")} link={matrixToLink(peer)} onClose={() => setQr(null)} />}
    </>
  );
}

const verify = (userId: string) => run(async () => showVerification(await client.getCrypto()!.requestVerificationDM(userId, findDM(userId) ?? await openDM(userId))));

function IdRow({ id, onQr }: { id: string; onQr?: () => void }) {
  return (
    <Row icon="user" title={<bdi dir="ltr">{id}</bdi>} sub={t("info.idCopy")}
      onClick={() => copyText(id).then(() => toast(t("msg.copied")), () => alertDialog(t("admin.copyFailed")))}
      end={onQr && <span className="ti-end" role="button" aria-label={t("profile.linkQr")} onClick={(e) => { e.stopPropagation(); onQr(); }}><Icon name="qr" /></span>} />
  );
}

function TrustRow({ userId }: { userId: string }) {
  const trust = useUserTrust(userId);
  if (!trust?.known || userId === me()) return null;
  const btn = <span className="small-btn">{t("info.verify")}</span>;
  if (identityChanged(trust)) return <Row icon="shield" className="ti-bad" title={t("profile.identityChanged")} sub={t("info.changedHint")} onClick={() => verify(userId)} end={btn} />;
  if (trust.isCrossSigningVerified()) return <Row icon="lock" className="ti-ok" title={t("profile.verified")} sub={t("info.verifiedHint")} />;
  return <Row icon="lock" title={t("profile.unverified")} sub={t("info.verifyHint")} onClick={() => verify(userId)} end={btn} />;
}

function MembersTab({ room, nav, search }: { room: Room; nav: Nav; search: React.RefObject<HTMLInputElement | null> }) {
  const [q, setQ] = useState("");
  const members = room.getMembers().filter((m) => m.membership === "join" || m.membership === "invite")
    .sort((a, b) => +(a.membership === "invite") - +(b.membership === "invite") || b.powerLevel - a.powerLevel || a.name.localeCompare(b.name));
  const shown = members.filter((m) => normalize(m.name + " " + m.userId).includes(normalize(q.trim())));
  const user = (id: string) => nav.push({ kind: "user", id });
  return (
    <>
      <label className="ti-search">
        <Icon name="search" size={18} />
        <input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("info.searchMembers")} aria-label={t("info.searchMembers")} />
      </label>
      <div className="ti-list"><KnockRequests room={room} onUser={user} /></div>
      <div className="ti-list">
        {shown.map((m) => <MemberLine key={m.userId} room={room} userId={m.userId} onUser={user} />)}
        {!shown.length && <p className="ti-empty">{t("info.nobody")}</p>}
      </div>
    </>
  );
}

/** A member row with last seen and the online dot. */
function MemberLine({ room, userId, onUser }: { room: Room; userId: string; onUser: (id: string) => void }) {
  const mine = userId === me();
  const seen = usePresence(mine ? undefined : userId);
  const m = room.getMember(userId)!;
  return <MemberRow room={room} m={m} onUser={onUser} online={seen.online}
    sub={mine ? <small>{t("info.you")}</small> : seen.text ? <small className={seen.online ? "typing" : undefined}>{seen.text}</small> : undefined} />;
}

function ChatsTab({ room, nav }: { room: Room; nav: Nav }) {
  const children = spaceChildren(room.roomId);
  const mayEdit = room.currentState.maySendStateEvent(EventType.SpaceChild, me());
  // names, photos and sizes of the rooms I'm not in, from the server (only rooms it lets me preview are listed)
  const hierarchy = usePromise(useMemo(() => client.getRoomHierarchy(room.roomId, 50, 1)
    .then((r) => new Map(r.rooms.map((x) => [x.room_id, x])), () => new Map<string, HierarchyRoom>()), [room.roomId, children.length]));
  return (
    <>
      {mayEdit && <>
        <Row icon="plus" className="accent" title={t("info.addChat")} onClick={() => nav.push({ kind: "add" })} />
        <Row icon="group" className="accent" title={t("new.group")} onClick={() => nav.push({ kind: "new-group" })} />
      </>}
      <div className="ti-list">
        {children.map((id) => <SpaceChild key={id} space={room} id={id} h={hierarchy?.get(id)} mayEdit={mayEdit} nav={nav} />)}
      </div>
    </>
  );
}

function SpaceChild({ space, id, h, mayEdit, nav }: { space: Room; id: string; h?: HierarchyRoom; mayEdit: boolean; nav: Nav }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const { click, handlers } = useLongPress(mayEdit ? (x, y) => setMenu({ x, y }) : undefined);
  const r = client.getRoom(id), joined = r?.getMyMembership() === "join";
  const name = joined ? r.name : h?.name ?? h?.canonical_alias ?? r?.name ?? id;
  const suggested = space.currentState.getStateEvents(EventType.SpaceChild, id)?.getContent().suggested;
  const join = () => {
    const via: string[] | undefined = space.currentState.getStateEvents(EventType.SpaceChild, id)?.getContent().via;
    run(async () => { const x = await joinOrKnock(id, via); if (x && !x.isSpaceRoom()) { nav.leave(); location.hash = x.roomId; } });
  };
  return (
    <>
      <button className="user-row ti-child" {...handlers} onClick={click(() => { if (joined && !r.isSpaceRoom()) { nav.leave(); location.hash = id; } })}>
        {joined ? <RoomAvatar room={r} size={42} /> : <Avatar mxc={h?.avatar_url} name={name} id={id} size={42} />}
        <span>
          <b>{name}</b>
          <small>{[(r?.isSpaceRoom() || h?.room_type === "m.space") && t("info.space1"), suggested && t("info.suggested"), joined ? t("info.joined") : h ? t("room.members", { count: h.num_joined_members }) : t("info.notMember")].filter(Boolean).join(" · ")}</small>
        </span>
        {joined ? <em className="muted"><Icon name="check" size={18} /></em>
          : <span className="primary join-btn" role="button" onClick={(e) => { e.stopPropagation(); join(); }}>{t("invite.join")}</span>}
      </button>
      {menu && (
        <ContextMenu {...menu} target=".ti-child" onClose={() => setMenu(null)}>
          <Item icon="close" danger label={t("info.removeFromSpace")} onClick={() => { setMenu(null); run(() => removeFromSpace(space.roomId, id)); }} />
        </ContextMenu>
      )}
    </>
  );
}

function CommonList({ userId, nav }: { userId: string; nav: Nav }) {
  const rooms = commonRooms(userId);
  return (
    <div className="ti-list">
      {rooms.map((r) => (
        <button key={r.roomId} className="user-row" onClick={() => { nav.leave(); location.hash = r.roomId; }}>
          <RoomAvatar room={r} size={42} /><span><b>{r.name}</b><small>{t("room.members", { count: r.getJoinedMemberCount() })}</small></span>
        </button>
      ))}
      {!rooms.length && <p className="ti-empty">{t("info.noCommon")}</p>}
    </div>
  );
}

// ---------- a person ----------

function UserPage({ userId, room, nav }: { userId: string; room?: Room; nav: Nav }) {
  const m = room?.getMember(userId);
  const p = usePromise(useMemo(() => client.getProfileInfo(userId).catch(() => undefined), [userId])); // fresher than the room member, but may be missing
  const seen = usePresence(userId === me() ? undefined : userId);
  const trust = useUserTrust(userId);
  const name = p?.displayname ?? m?.name ?? userId;
  const photo = p?.avatar_url ?? m?.getMxcAvatarUrl();
  const pull = usePull(!!photo);
  const [menu, menuUi] = useMenu();
  const [qr, setQr] = useState(false);
  const other = userId !== me();
  const dm = findDM(userId), dmRoom = dm ? client.getRoom(dm) : null; // calls only in a DM they've joined: an invite can't ring
  const sfu = usePromise(useMemo(() => ourTransport(), []));
  const ops = room && !isDirect(room) ? memberOps(room, userId) : null;
  const common = commonRooms(userId);
  const verified = trust?.isCrossSigningVerified();
  const sub = !other ? t("info.you") : m?.membership === "invite" ? t("admin.invited") : seen.text ?? undefined;
  const message = () => run(async () => { location.hash = dm ?? await openDM(userId); nav.leave(); });
  const call = (video: boolean) => { location.hash = dmRoom!.roomId; nav.leave(); startCall(dmRoom!, video).catch((e) => alertDialog(errText(e))); };
  const more = (e: React.MouseEvent) => menu(e, <>
    {trust?.known && !verified && <Item icon="lock" label={t("profile.verify")} onClick={() => verify(userId)} />}
    <Item icon="link" label={t("profile.linkQr")} onClick={() => setQr(true)} />
    <Item icon="flag" danger label={client.isUserIgnored(userId) ? t("profile.unblock") : t("profile.block")} onClick={() => blockUser(userId, name)} />
  </>);
  const role = m && room && !isDirect(room) && m.membership === "join" ? roleLabel(m.powerLevel) ?? t("role.member") : null;

  return (
    <>
      <Bar nav={nav} title={name} sub={sub} avatar={<Avatar mxc={photo} name={name} id={userId} size={36} />}>
        {other && <button className="icon-btn" onClick={more} title={t("info.more")} aria-label={t("info.more")}><Icon name="more" /></button>}
      </Bar>
      <Scroll sref={pull.sref} onScroll={pull.onScroll}>
        <Hero name={name} sub={sub} subOn={seen.online} photo={photo} big={pull.big} setBig={pull.setBig}
          badge={verified && other ? <Icon name="check" size={16} /> : null} avatar={(s) => <Avatar mxc={photo} name={name} id={userId} size={s} />} />
        {other && <Tiles list={[
          ["send", dm ? t("profile.message") : t("profile.startChat"), message],
          ["phone", t("call.voice"), () => call(false), !dmRoom || !sfu],
          ["video", t("call.video"), () => call(true), !dmRoom || !sfu],
          ["link", t("info.link"), () => setQr(true)],
        ]} />}
        <div className="ti-card ti-info">
          <IdRow id={userId} />
          <TrustRow userId={userId} />
          {role && other && <Row icon="group" title={role} sub={t("info.roleIn", { name: bdi(room!.name) })} />}
        </div>
        {ops && (
          <div className="ti-card">
            <h3>{t("admin.title")}</h3>
            {ops.mayRole && <Row icon="shield" title={t("admin.role")} end={<em>{roleLabel(ops.theirs) ?? t("role.member")}</em>}
              onClick={(e) => menu(e, ops.roles.map(([l, label]) => <Item key={l} label={label} check={l === ops.theirs} onClick={() => l !== ops.theirs && run(() => ops.setRole(l))} />))} />}
            {ops.mayKick && <Row icon="close" className="ti-red" title={ops.membership === "invite" ? t("admin.revoke") : t("admin.kick")} onClick={() => run(ops.kick)} />}
            {ops.mayBan && (ops.membership === "ban"
              ? <Row icon="check" title={t("admin.unbanHere")} onClick={() => run(ops.unban)} />
              : <Row icon="flag" className="ti-red" title={t("admin.banHere")} onClick={() => run(ops.ban)} />)}
          </div>
        )}
        {other && (
          <div className="ti-card">
            <Row icon="group" title={t("info.common")} sub={common.slice(0, 3).map((r) => r.name).join(t("list.sep")) || t("info.noCommon")}
              onClick={common.length ? () => nav.push({ kind: "common", id: userId }) : undefined} end={common.length > 0 && <em className="muted">{common.length.toLocaleString(LOCALE)}</em>} />
          </div>
        )}
        <div className="ti-gap" />
      </Scroll>
      {menuUi}
      {qr && <LinkSheet title={t("profile.link")} link={matrixToLink(userId)} onClose={() => setQr(false)} />}
    </>
  );
}

// ---------- ✎ and the pages under it ----------

function SubPage({ pg, room, nav }: { pg: Pg; room: Room; nav: Nav }) {
  const space = room.isSpaceRoom();
  const user = (id: string) => nav.push({ kind: "user", id });
  const plain = (title: string, body: ReactNode, note?: string) => (
    <>
      <Bar nav={nav} title={title} plain />
      <Scroll><div className="ti-body">{body}</div>{note && <p className="ti-note">{note}</p>}<div className="ti-gap" /></Scroll>
    </>
  );
  switch (pg.kind) {
    case "edit": return <EditPage room={room} nav={nav} />;
    case "join": return plain(space ? t("info.spaceType") : t("info.groupType"), <JoinPage room={room} />);
    case "admins": return plain(t("admin.admins"), <Admins room={room} onUser={user} />);
    case "perms": return plain(t("admin.perms"), <Permissions room={room} />);
    case "banned": return plain(t("info.bannedTitle"), room.getMembersWithMembership("ban").length ? <BannedList room={room} onUser={user} /> : <p className="ti-empty">{t("info.noBanned")}</p>);
    case "tech": return plain(t("info.tech"), <RoomDetails room={room} onLeave={nav.leave} />);
    case "packs": return plain(t("info.packs"), <RoomPacks room={room} />);
    case "invite": return plain(t("info.inviteTitle"), <UserPicker exclude={room.getMembers().filter((m) => m.membership === "join" || m.membership === "invite").map((m) => m.userId)}
      onPick={(p) => run(async () => { await client.invite(room.roomId, p.userId); toast(t("info.invited", { name: bdi(p.name || p.userId) })); nav.back(); })} />);
    case "new-group": return plain(t("new.group"), <ChatForm kind="group" space={room.roomId} onDone={(id) => { nav.leave(); location.hash = id; }} />);
    case "add": return plain(t("info.addToSpace"), <AddToSpace room={room} />);
    case "common": return plain(t("info.common"), <CommonList userId={pg.id} nav={nav} />);
    default: return null;
  }
}

function AddToSpace({ room }: { room: Room }) {
  const inSpace = new Set(spaceChildren(room.roomId));
  // visible = minus rooms replaced by an upgrade; a space that contains this one can't go inside it: that would be a loop
  const candidates = client.getVisibleRooms().filter((r) => r.getMyMembership() === "join" && r.roomId !== room.roomId && !inSpace.has(r.roomId)
    && !(r.isSpaceRoom() && spaceRooms(r.roomId, spaceChildren).has(room.roomId)));
  return (
    <>
      {candidates.length === 0 && <p className="ti-empty">{t("info.noCandidates")}</p>}
      {candidates.map((r) => (
        <button key={r.roomId} className="user-row" onClick={() => run(() => addToSpace(room.roomId, r.roomId))}>
          <RoomAvatar room={r} size={42} /><span><b>{r.name}</b></span><Icon name="plus" />
        </button>
      ))}
    </>
  );
}

function EditPage({ room, nav }: { room: Room; nav: Nav }) {
  const space = room.isSpaceRoom(), dm = isDirect(room) && !space;
  const can = (type: string) => room.currentState.maySendStateEvent(type, me());
  // the explicit name, not room.name: that one is computed from members when there's none
  const curName: string = room.currentState.getStateEvents(EventType.RoomName, "")?.getContent().name ?? "";
  const curTopic = topicOf(room);
  const [name, setName] = useState(curName);
  const [topic, setTopic] = useState(curTopic);
  const [busy, setBusy] = useState(false);
  const [menu, menuUi] = useMenu();
  const file = useRef<HTMLInputElement>(null);
  const dirty = name.trim() !== curName || topic.trim() !== curTopic;
  const save = async () => {
    setBusy(true);
    try {
      if (name.trim() !== curName) await client.setRoomName(room.roomId, name.trim()); // "" removes it
      if (topic.trim() !== curTopic) await client.setRoomTopic(room.roomId, topic.trim());
      toast(t("info.saved"));
      nav.back();
    } catch (e) {
      alertDialog(errText(e));
    }
    setBusy(false);
  };
  const photoMenu = (e: React.MouseEvent) => menu(e, <>
    <Item icon="image" label={t("info.choosePhoto")} onClick={() => file.current?.click()} />
    {room.getMxcAvatarUrl() && <Item icon="trash" danger label={t("info.removePhoto")}
      onClick={() => void confirmDialog(t("info.removePhotoQ"), { danger: true }).then((y) => y && run(() => client.sendStateEvent(room.roomId, EventType.RoomAvatar, {}, "")))} />}
  </>);
  const history = room.getHistoryVisibility();
  const historyMenu = (e: React.MouseEvent) => menu(e, Object.entries(HISTORY).map(([v, label]) => (
    <Item key={v} label={label} check={v === history} onClick={() => run(() => client.sendStateEvent(room.roomId, EventType.RoomHistoryVisibility, { history_visibility: v } as never, ""))} />
  )));
  const enc = room.hasEncryptionStateEvent();
  const admins = can(EventType.RoomPowerLevels);
  const banned = room.getMembersWithMembership("ban").length;
  return (
    <>
      <Bar nav={nav} title={dm ? t("info.editChat") : space ? t("info.editSpace") : t("info.editGroup")} plain>
        <button className="icon-btn ti-save" disabled={!dirty || busy} onClick={save} title={t("common.save")} aria-label={t("common.save")}><Icon name="check" size={24} /></button>
      </Bar>
      <Scroll>
        <div className="ti-edit-head">
          {can(EventType.RoomAvatar)
            ? <button className="ti-cam" onClick={photoMenu} aria-label={t("info.setPhoto")}><RoomAvatar room={room} size={96} /><Icon name="camera" size={28} /></button>
            : <RoomAvatar room={room} size={96} />}
          <input ref={file} type="file" accept="image/*" hidden
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void editAvatar(f).then((a) => a && run(() => setRoomAvatar(room.roomId, a))); }} />
        </div>
        <div className="ti-fields">
          <label className="ti-field">
            <input value={name} disabled={!can(EventType.RoomName)} onChange={(e) => setName(e.target.value)} placeholder={curName ? " " : room.name} />
            <span>{dm ? t("info.chatNameOptional") : t("info.name")}</span>
          </label>
          <label className="ti-field">
            <textarea value={topic} rows={2} disabled={!can(EventType.RoomTopic)} onChange={(e) => setTopic(e.target.value)} placeholder=" " />
            <span>{t("info.topic")}</span>
          </label>
        </div>
        <div className="ti-card">
          {!dm && (can(EventType.RoomJoinRules) || can(EventType.RoomCanonicalAlias)) && (
            <Row icon="globe" title={space ? t("info.spaceType") : t("info.groupType")} sub={joinRules(room).label(room.getJoinRule())} onClick={() => nav.push({ kind: "join" })} />
          )}
          {!space && can(EventType.RoomHistoryVisibility) && <Row icon="clock" title={t("admin.historyWho")} sub={HISTORY[history] ?? history} onClick={historyMenu} />}
          {!space && (enc ? <Row icon="lock" title={t("new.e2ee")} sub={t("info.e2eeLocked")} />
            : can(EventType.RoomEncryption) && <Row icon="lock" title={t("new.e2ee")} sub={t("common.off")} end={<span className="small-btn">{t("info.turnOn")}</span>}
              onClick={() => void confirmDialog(t("admin.e2eeQ"), { danger: true }).then((y) => y && run(() => client.sendStateEvent(room.roomId, EventType.RoomEncryption, { algorithm: "m.megolm.v1.aes-sha2" } as never, "")))} />)}
          {!space && (roomPacks(room).length > 0 || canEditPacks(room)) && (
            <Row icon="smile" title={t("info.packs")} sub={roomPacks(room).length ? t("info.packCount", { count: roomPacks(room).length }) : t("info.makePack")} onClick={() => nav.push({ kind: "packs" })} />
          )}
        </div>
        {(admins || (!dm && banned > 0)) && (
          <div className="ti-card">
            {admins && <Row icon="shield" title={t("admin.admins")} sub={t("admin.people", { count: adminsOf(room).length })} onClick={() => nav.push({ kind: "admins" })} />}
            {admins && <Row icon="lock" title={t("admin.perms")} sub={t("admin.permsHint")} onClick={() => nav.push({ kind: "perms" })} />}
            {!dm && <Row icon="flag" title={t("info.bannedTitle")} sub={banned ? t("admin.people", { count: banned }) : t("info.bannedNone")} onClick={() => nav.push({ kind: "banned" })} />}
          </div>
        )}
        <div className="ti-card"><Row icon="info" title={t("info.tech")} sub={t("info.techHint")} onClick={() => nav.push({ kind: "tech" })} /></div>
        <div className="ti-card"><Row className="ti-red" title={space ? t("info.leaveSpace") : t("info.leaveChat")} onClick={() => leaveRoom(room, nav)} /></div>
        <div className="ti-gap" />
      </Scroll>
      {menuUi}
    </>
  );
}

function JoinPage({ room }: { room: Room }) {
  useTick(client, [RoomStateEvent.Events]);
  const j = joinRules(room);
  const can = (type: string) => room.currentState.maySendStateEvent(type, me());
  return (
    <>
      {can(EventType.RoomJoinRules) && <>
        <h3>{t("info.whoJoins")}</h3>
        {j.rules.map((r) => (
          <button key={r} className="ti-row" role="radio" aria-checked={r === j.rule} onClick={() => r !== j.rule && run(() => j.set(r))}>
            <span className={"ti-radio" + (r === j.rule ? " on" : "")} /><span><b>{j.label(r)}</b>{JOIN_DESC[r] && <small>{JOIN_DESC[r]}</small>}</span>
          </button>
        ))}
      </>}
      {can(EventType.RoomCanonicalAlias) && <Address room={room} />}
    </>
  );
}
