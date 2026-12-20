import { t } from "../i18n.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { EventType, type Room } from "matrix-js-sdk";
import { MatrixRTCSessionEvent } from "matrix-js-sdk/lib/matrixrtc/index.js";
import { CallState } from "matrix-js-sdk/lib/webrtc/call.js";
import type { CallFeed } from "matrix-js-sdk/lib/webrtc/callFeed.js";
import type { ConnectionQuality, Track, VideoTrack } from "livekit-client";
import { allowCalls, client, isDirect } from "../matrix.ts";
import { LK, answer, call, decline, dismissEnded, flipCam, getCall, handOf, hangup, loadDevices, membershipOf, minimize, myMedia, ourTransport, react, reactionOf, REACTIONS, setAudioRoute, setDevice, setLowData, setCam, setNoiseSuppression, toggleHand, toggleMic, toggleScreen, toggleSpeaker, useCall, type Active, type Ended, type Incoming } from "../call.ts";
import { usePromise, useTick } from "../hooks.ts";
import { useExit } from "./useDismiss.ts";
import { fmtDuration, fmtStats, num, parseStats, type Stats } from "../logic.ts";
import { isNative, nativeImmersive, nativePip, type AudioRoute } from "../native.ts";
import { onPickSource, type ShareSource } from "../desktop.ts";
import { pushBack } from "../back.ts";
import { Icon, type IconName } from "../icons.tsx";
import { Avatar, errText, me, RoomAvatar, Select } from "./common.tsx";
import { loadPrefs } from "./Settings.tsx";
import { alertDialog, confirmDialog } from "./dialog.tsx";
import { EmojiPanel } from "./Emoji.tsx";

const run = (p: Promise<unknown> | void) => { p?.catch((e) => alertDialog(errText(e))); };
const canShare = !isNative && !!navigator.mediaDevices?.getDisplayMedia;

/**
 * Starts a call after ending another one. legacy: a peer-to-peer m.call.* call (DMs only); unset = MatrixRTC, or legacy in a DM
 * when our server has no SFU and developer options are on. MatrixRTC needs power to send m.call.member, which an admin can grant.
 */
export async function start(room: Room, video: boolean, legacy?: boolean) {
  const { active } = getCall();
  if (active && active.room !== room && !(await confirmDialog(t("call.endCurrentQ"), { ok: t("call.endAndCall"), danger: true }))) return;
  legacy ??= loadPrefs().dev && isDirect(room) && !(await ourTransport());
  if (!legacy && !room.currentState.maySendStateEvent(EventType.GroupCallMemberPrefix, me())) {
    if (!room.currentState.maySendStateEvent(EventType.RoomPowerLevels, me())) return alertDialog(t("call.notEnabled"));
    if (!(await confirmDialog(t("call.enableQ")))) return;
    await allowCalls(room.roomId);
  }
  await call(room, video, true, legacy);
}

/** Calls from the chat header: with an SFU, or in a DM with developer options on (legacy calls need none).
 *  legacy: developer options in a DM with an SFU, where an old-style call is picked by hand. */
export function useCalls(room: Room) {
  const sfu = usePromise(ourTransport());
  const dm = isDirect(room), dev = loadPrefs().dev;
  return { ok: !!sfu || (dm && dev), legacy: dm && !!sfu && dev, start: (video: boolean, legacy?: boolean) => run(start(room, video, legacy)) };
}

/** The 📞 in a DM's header; developer options: right-click / long-press picks a legacy call. Video is in the ⋮ menu. */
export function CallButton({ room }: { room: Room }) {
  const calls = useCalls(room);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [menuShown, menuClosing] = useExit(!!menu);
  const lastMenu = useRef(menu);
  if (menu) lastMenu.current = menu;
  const m = menu ?? lastMenu.current;
  if (!calls.ok) return null;
  const pick = calls.legacy ? (e: React.MouseEvent) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); } : undefined;
  return (
    <>
      <button className="icon-btn" onClick={() => calls.start(false)} onContextMenu={pick} title={t("call.voice")} aria-label={t("call.voice")}><Icon name="phone" /></button>
      {menuShown && m && (
        <div className={"chat-menu-backdrop msg-menu-backdrop" + (menuClosing ? " closing" : "")} onClick={() => setMenu(null)}>
          <div className="chat-menu msg-menu" role="menu" style={{ left: Math.max(8, Math.min(m.x - 260, innerWidth - 268)), top: m.y }}>
            <button role="menuitem" onClick={() => { setMenu(null); calls.start(false, false); }}><Icon name="phone" /> {t("call.call")}</button>
            <button role="menuitem" onClick={() => { setMenu(null); calls.start(false, true); }}><Icon name="phone" /> {t("call.legacy")}</button>
          </div>
        </div>
      )}
    </>
  );
}

/** Thin bar under the header: back to a minimized call, or join the one going on in this room. */
export function CallBar({ room }: { room?: Room }) {
  const { active } = useCall();
  const session = room ? client.matrixRTC.getRoomSession(room) : undefined;
  useTick(session, [MatrixRTCSessionEvent.MembershipsChanged]);
  const now = useClock(!!active?.since);
  if (active?.min) return (
    <button className="call-bar" onClick={() => minimize(false)}>
      <Icon name="phone" size={18} /> <b>{active.room.name}</b>
      <span>{active.since ? fmtDuration(now - active.since) : t("boot.connecting")}</span>
    </button>
  );
  if (!room || active || !session?.memberships.length) return null;
  return (
    <button className="call-bar" onClick={() => run(start(room, false, false))}>
      <Icon name="phone" size={18} /> <b>{t("call.ongoing")}</b>
      <span>{t("call.peopleJoin", { count: new Set(session.memberships.map((m) => m.userId)).size })}</span>
    </button>
  );
}

/** The incoming ring and the call screen; mounted once by the app shell. */
export function CallLayer() {
  const { active, incoming, ended } = useCall();
  const showing = !!active && !active.min;
  const [screenShown, screenClosing] = useExit(showing, 220);
  const lastActive = useRef(active);
  if (active) lastActive.current = active;
  useEffect(() => { if (showing || !active) void leavePip(); }, [showing, !active]); // back on the call screen, or it ended
  const [pick, setPick] = useState<{ sources: ShareSource[]; done: (id: string | null) => void } | null>(null);
  useEffect(() => onPickSource((sources) => new Promise((done) => setPick({ sources, done }))), []);
  if (incoming && !active) return <IncomingCall room={incoming.room} video={incoming.video} />;
  if (!active && ended && !ended.min) return <EndedCall e={ended} />;
  return <>
    {screenShown && lastActive.current && <CallScreen a={lastActive.current} closing={screenClosing} />}
    {active && incoming && <Waiting i={incoming} />}
    {pick && <SourcePicker sources={pick.sources} onDone={(id) => { pick.done(id); setPick(null); }} />}
  </>;
}

/** Desktop (Windows/X11): which screen or window to share. */
function SourcePicker({ sources, onDone }: { sources: ShareSource[]; onDone: (id: string | null) => void }) {
  useEffect(() => pushBack(() => onDone(null)), [onDone]);
  const screens = sources.filter((s) => s.id.startsWith("screen:")), windows = sources.filter((s) => !s.id.startsWith("screen:"));
  const grid = (list: ShareSource[]) => (
    <div className="source-grid">
      {list.map((s) => (
        <button key={s.id} onClick={() => onDone(s.id)}><img src={s.thumb} alt="" /><span>{s.name}</span></button>
      ))}
    </div>
  );
  return (
    <div className="source-picker" role="dialog" aria-label={t("call.share")} onClick={() => onDone(null)}>
      <div onClick={(e) => e.stopPropagation()}>
        <h3>{t("call.shareWhat")}</h3>
        {screens.length > 0 && <><h4>{t("call.screens")}</h4>{grid(screens)}</>}
        {windows.length > 0 && <><h4>{t("call.windows")}</h4>{grid(windows)}</>}
        <button className="source-cancel" onClick={() => onDone(null)}>{t("common.dismiss")}</button>
      </div>
    </div>
  );
}

/** Call waiting: someone else rings while we're in a call. */
function Waiting({ i }: { i: Incoming }) {
  return (
    <div className="call-waiting" role="alertdialog" aria-label={t("call.incoming")}>
      <RoomAvatar room={i.room} size={40} />
      <div><b>{i.room.name}</b><span>{i.video ? t("call.incomingVideo") : t("call.incomingVoice")}</span></div>
      <button className="call-btn end" onClick={decline} title={t("invite.decline")} aria-label={t("invite.decline")}><Icon name="hangup" size={22} /></button>
      <button className="call-btn ok" onClick={() => run(answer(false))} title={t("call.endAndAnswer")} aria-label={t("call.endAndAnswer")}><Icon name="phone" size={22} /></button>
    </div>
  );
}

// plain for now: the Telegram layout with "call again" comes with the incoming screen
function EndedCall({ e }: { e: Ended }) {
  return (
    <div className="call-screen incoming call-ended" role="status" onClick={dismissEnded}>
      <div className="call-who">
        <RoomAvatar room={e.room} size={112} />
        <h2>{e.room.name}</h2>
        <span>{t(`call.end.${e.reason}`)}{e.reason === "ended" && e.duration ? " · " + fmtDuration(e.duration) : ""}</span>
      </div>
    </div>
  );
}

function IncomingCall({ room, video }: { room: Room; video: boolean }) {
  useEffect(() => pushBack(() => { decline(); }), []);
  return (
    <div className="call-screen incoming" role="dialog" aria-label={t("call.incoming")}>
      <div className="call-who">
        <RoomAvatar room={room} size={112} />
        <h2>{room.name}</h2>
        <span>{video ? t("call.incomingVideo") : t("call.incomingVoice")}</span>
      </div>
      <div className="call-controls">
        <CallBtn icon="hangup" label={t("invite.decline")} danger onClick={decline} />
        <CallBtn icon="phone" label={t("call.answer")} ok onClick={() => run(answer(false))} />
        {video && <CallBtn icon="video" label={t("call.answerVideo")} ok onClick={() => run(answer(true))} />}
      </div>
    </div>
  );
}

function CallScreen({ a, closing }: { a: Active; closing?: boolean }) {
  useEffect(() => pushBack(() => { minimize(true); }), []);
  const hide = () => { minimize(true); if (!isNative) void enterPip(a); }; // the click is the user gesture PiP needs
  const now = useClock(!!a.since);
  const { tiles, others } = tilesOf(a);
  const m = myMedia(a);
  const status = a.held ? t("call.held") : a.reconnecting ? t("call.reconnecting") : a.peerLost ? t("call.peerLost") : a.notice ? a.notice : a.kind === "legacy"
    ? (a.since ? fmtDuration(now - a.since) : a.mc.state === CallState.InviteSent ? t("call.ringing") : t("boot.connecting"))
    : a.lk.state !== LK.ConnectionState.Connected ? t("boot.connecting")
    : !a.since ? (isDirect(a.room) ? t("call.ringing") : t("call.waitingOthers"))
    : !others ? t("call.alone") : fmtDuration(now - a.since);
  const [stats, setStats] = useState(false); // tap the status line: numbers on every feed
  const [focus, setFocus] = useState<string | null>(null); // a feed blown up to most of the screen
  const main = tiles.find((t) => t.key === focus); // gone (left, stopped sharing) = back to the grid
  const pip = !main && tiles.length === 2 && others === 1; // 1:1: the other side fills the screen, we're in the corner
  // big groups: at most 9 tiles, us and whoever is sharing, speaking or has a hand up first; "+N" opens the list
  const rank = (t: TileData) => (t.local ? 8 : 0) + (t.screen ? 4 : 0) + (t.speaking ? 2 : 0) + (t.hand ? 1 : 0);
  const grid = tiles.length > MAX_TILES ? [...tiles].sort((x, y) => rank(y) - rank(x)).slice(0, MAX_TILES - 1) : tiles;
  const group = a.kind === "rtc" && !isDirect(a.room);
  const hasVideo = m.cam || tiles.some((t) => t.video && !t.local);
  useEffect(() => { // Android: leaving the app during a video call shrinks it to picture-in-picture
    if (!isNative || !hasVideo) return;
    nativePip(true);
    return () => nativePip(false);
  }, [hasVideo]);
  const [panel, setPanel] = useState<"devices" | "people" | "reactions" | "emoji" | "routes" | null>(null);
  const toggle = (p: "devices" | "people" | "reactions") => setPanel(panel === p ? null : p);
  // a video fills the screen (spotlit, or the other side of a 1:1): edge to edge, controls float over it and hide after a while, a tap brings them back
  const immersive = !!(main ?? (pip ? tiles.find((t) => !t.local) : undefined))?.video;
  const [bare, setBare] = useState(false);
  const [poke, setPoke] = useState(0);
  useEffect(() => {
    if (!immersive || bare || panel) return;
    const t = setTimeout(() => setBare(true), 4000);
    return () => clearTimeout(t);
  }, [immersive, bare, panel, poke]);
  useEffect(() => { if (!immersive) setBare(false); }, [immersive]);
  useEffect(() => {
    if (!isNative || !immersive) return;
    nativeImmersive(true);
    return () => nativeImmersive(false);
  }, [immersive]);
  const screen = useRef<HTMLDivElement>(null);
  useEffect(() => { // how tall the floating controls are, for what sits just above them
    const el = screen.current, bar = el?.querySelector<HTMLElement>(".call-controls");
    if (!immersive || !el || !bar) return;
    const ro = new ResizeObserver(() => el.style.setProperty("--controls-h", bar.offsetHeight + "px"));
    ro.observe(bar);
    return () => ro.disconnect();
  }, [immersive]);
  const onTap = (e: React.MouseEvent) => {
    if (!immersive) return;
    if (bare) setBare(false);
    else if ((e.target as Element).closest("button, [role=button], .call-panel-backdrop, .react-picker")) setPoke((n) => n + 1); // using the controls keeps them up
    else setBare(true);
  };
  // Android: the audio button shows where call audio goes; with a headset around it opens the list, otherwise it toggles the speaker
  const routes = a.routes?.routes ?? [];
  const route = routes.find((r) => r.id === a.routes?.current)?.kind ?? (a.speaker ? "speaker" : "earpiece");
  const headset = routes.some((r) => r.kind === "wired" || r.kind === "bluetooth");
  const speakerBtn = () => headset ? setPanel(panel === "routes" ? null : "routes") : toggleSpeaker();
  const tile = (t: TileData, focused = false) =>
    <Tile key={t.key} room={a.room} t={t} mirror={t.local && !t.screen && a.facing === "user"} focused={focused} stats={stats} onFocus={() => setFocus(focused ? null : t.key)} />;
  return (
    <div className={"call-screen" + (closing ? " closing" : "") + (immersive ? " immersive" : "") + (bare ? " bare" : "")} role="dialog" aria-label={t("call.call")} onClick={onTap} ref={screen}
      onPointerMove={(e) => { if (bare && e.pointerType === "mouse") setBare(false); }}>
      <header className="call-head">
        <button className="icon-btn" onClick={hide} title={t("call.minimize")} aria-label={t("call.minimize")}><Icon name="down" /></button>
        <div role="button" tabIndex={0} aria-pressed={stats} title={t("call.stats")} onClick={() => setStats(!stats)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setStats(!stats); }}>
          <b>{a.room.name}</b><span>{status}</span></div>
        {a.lowData && <button className="call-chip" onClick={() => run(setLowData(false, true))} title={t("call.lowDataOff")}>{t("call.lowData")} ✕</button>}
      </header>
      {main ? (
        <div className="call-grid focus">
          {tile(main, true)}
          <div className="call-strip">{tiles.filter((t) => t !== main).map((t) => tile(t))}</div>
        </div>
      ) : (
        <div className={"call-grid" + (pip ? " pip" : "")} data-n={grid.length + (grid.length < tiles.length ? 1 : 0)}>
          {grid.map((t) => tile(t))}
          {grid.length < tiles.length && (
            <button className="call-tile call-more" onClick={() => setPanel("people")}>+{num(tiles.length - grid.length)}</button>
          )}
        </div>
      )}
      {a.note && <div className="call-note" key={a.note.id}>{a.note.text}{a.note.action && <button onClick={a.note.action.run}>{a.note.action.label}</button>}</div>}
      <div className="call-controls">
        <CallBtn icon={m.mic ? "mic" : "micOff"} label={t("call.mic")} on={!m.mic} onClick={() => run(toggleMic())} />
        <CallBtn icon={m.cam ? "video" : "videoOff"} label={t("composer.camera")} on={!m.cam} onClick={() => run(setCam(!m.cam))} />
        {isNative && m.cam && <CallBtn icon="flip" label={t("call.flip")} onClick={() => run(flipCam())} />}
        {isNative && <CallBtn icon={ROUTE_ICONS[route]} label={headset ? t("call.output", { route: ROUTE_LABELS[route] }) : t("call.speaker")} on={headset ? panel === "routes" || route !== "earpiece" : a.speaker} onClick={speakerBtn} />}
        {canShare && <CallBtn icon="screen" label={t("call.share")} on={m.screen} onClick={() => run(toggleScreen())} />}
        {group && <CallBtn icon="hand" label={t("call.raiseHand")} on={handOf(membershipOf(a.session, a.lk.localParticipant.identity)?.eventId)} onClick={() => run(toggleHand())} />}
        {a.kind === "rtc" && <CallBtn icon="smile" label={t("msg.react")} on={panel === "reactions"} onClick={() => toggle("reactions")} />}
        {group && <CallBtn icon="group" label={t("call.participants")} on={panel === "people"} onClick={() => toggle("people")} />}
        {!isNative && <CallBtn icon="settings" label={t("call.devices")} on={panel === "devices"} onClick={() => toggle("devices")} />}
        <CallBtn icon="hangup" label={t("call.end")} danger onClick={() => run(hangup())} />
      </div>
      {panel === "emoji" && (
        <div className="react-picker"><EmojiPanel onEmoji={(e) => { setPanel(null); run(react(e)); }} onClose={() => setPanel(null)} /></div>
      )}
      {panel && panel !== "emoji" && (
        <div className="call-panel-backdrop" onClick={() => setPanel(null)}>
          <div className="call-panel" onClick={(e) => e.stopPropagation()}>
            {panel === "devices" ? <Devices />
              : panel === "people" ? <People room={a.room} tiles={tiles} />
              : panel === "reactions" ? <div className="call-reactions">{REACTIONS.map(([emoji, name]) => (
                <button key={name} onClick={() => { setPanel(null); run(react(emoji, name)); }} aria-label={emoji}>{emoji}</button>
              ))}<button onClick={() => setPanel("emoji")} title={t("call.allEmoji")} aria-label={t("call.allEmoji")}><Icon name="plus" /></button></div>
              : <Routes routes={routes} current={a.routes?.current ?? -1} onPick={(r) => { setPanel(null); run(setAudioRoute(r.id)); }} />}
          </div>
        </div>
      )}
    </div>
  );
}

const MAX_TILES = 9;
const QUALITY: Partial<Record<string, string>> = { poor: t("call.poor"), lost: t("call.lost") };

/** Everyone in a group call: name, hand, mic, connection. */
function People({ room, tiles }: { room: Room; tiles: TileData[] }) {
  const people = tiles.filter((p) => !p.screen).sort((x, y) => Number(!!y.hand) - Number(!!x.hand)); // hands first, like a queue
  return <div className="call-people">{people.map((p) => {
    const m = room.getMember(p.userId);
    return (
      <div key={p.key}>
        <Avatar mxc={m?.getMxcAvatarUrl()} name={m?.name ?? p.userId} id={p.userId} size={32} />
        <span>{p.local ? t("common.you") : m?.name ?? p.userId}{p.quality && QUALITY[p.quality] && <small>{QUALITY[p.quality]}</small>}</span>
        {p.hand && <span aria-label={t("call.handUp")}>🖐️</span>}
        {p.micOff && <Icon name="micOff" size={16} />}
      </div>
    );
  })}</div>;
}

const DEVICE_KINDS: [MediaDeviceKind, string][] = [["audioinput", t("call.mic")], ["videoinput", t("composer.camera")], ["audiooutput", t("call.speaker")]];
const canPickOutput = "setSinkId" in HTMLMediaElement.prototype;

/** Desktop/web: which mic, camera and speaker the call uses (remembered for later calls), and noise suppression. */
function Devices() {
  const devices = usePromise(useMemo(() => navigator.mediaDevices.enumerateDevices(), []));
  const d = loadDevices();
  return <>
    {DEVICE_KINDS.map(([kind, label]) => {
      const list = devices?.filter((x) => x.kind === kind && x.deviceId) ?? [];
      if (!list.length || (kind === "audiooutput" && !canPickOutput)) return null;
      return (
        <label key={kind}>{label}
          <Select value={d[kind] ?? ""} onChange={(v) => run(setDevice(kind, v))}
            options={[...(d[kind] ? [] : [["", t("call.systemDefault")] as [string, string]]), ...list.map((x, i): [string, string] => [x.deviceId, x.label || `${label} ${num(i + 1)}`])]} />
        </label>
      );
    })}
    <label className="switch-row"><span>{t("call.noise")}</span>
      <input type="checkbox" role="switch" checked={d.noiseSuppression ?? true} onChange={(e) => run(setNoiseSuppression(e.target.checked))} /></label>
  </>;
}

const ROUTE_LABELS: Record<AudioRoute["kind"], string> = { earpiece: t("route.earpiece"), speaker: t("call.speaker"), wired: t("route.wired"), bluetooth: t("route.bluetooth") };
const ROUTE_ICONS: Record<AudioRoute["kind"], IconName> = { earpiece: "phone", speaker: "speaker", wired: "headphones", bluetooth: "bluetooth" };

/** Android: where call audio goes. */
function Routes({ routes, current, onPick }: { routes: AudioRoute[]; current: number; onPick: (r: AudioRoute) => void }) {
  return <>{routes.map((r) => (
    <button key={r.id} className={r.id === current ? "on" : ""} onClick={() => onPick(r)} aria-pressed={r.id === current}>
      <Icon name={ROUTE_ICONS[r.kind]} />
      {r.kind === "bluetooth" && r.name ? r.name : ROUTE_LABELS[r.kind]}
      {r.id === current && <Icon name="check" size={18} />}
    </button>
  ))}</>;
}

/** Desktop/web: the other side's video (a shared screen first) in a floating window while the call is minimized. */
async function enterPip(a: Active) {
  if (!document.pictureInPictureEnabled) return;
  const remote = tilesOf(a).tiles.filter((t) => t.video && !t.local).sort((x, y) => Number(y.screen) - Number(x.screen))[0]?.video;
  if (!remote) return;
  const v = Object.assign(document.createElement("video"), { muted: true, playsInline: true });
  v.srcObject = remote instanceof MediaStream ? remote : new MediaStream([remote.mediaStreamTrack]);
  try {
    await v.play();
    await v.requestPictureInPicture();
  } catch { /* refused: the minimized bar is enough */ }
}
const leavePip = () => document.pictureInPictureElement ? document.exitPictureInPicture().catch(() => {}) : undefined;

/** One feed on the call screen: a camera or a shared screen, from LiveKit (track) or a legacy call (stream). */
type TileData = {
  key: string; userId: string; local: boolean; screen: boolean; video?: VideoTrack | MediaStream; micOff: boolean; speaking: boolean;
  hand?: boolean; reaction?: string; quality?: ConnectionQuality; // group calls
  stats?: () => Promise<RTCStatsReport | undefined>; // for the stats overlay: this feed's video, else its audio
};

/** Everyone's camera (or avatar), plus any screen being shared; others = how many other people are in the call. */
function tilesOf(a: Active): { tiles: TileData[]; others: number } {
  if (a.kind === "legacy") {
    const mc = a.mc, them = mc.getOpponentMember()?.userId ?? mc.invitee ?? "";
    const feed = (f: CallFeed | undefined, local: boolean, screen: boolean): TileData[] => !f ? [] : [{
      key: (local ? "me" : "them") + (screen ? ":screen" : ""), userId: local ? me() : them, local, screen,
      video: !f.isVideoMuted() && f.stream.getVideoTracks().length ? f.stream : undefined, micOff: f.isAudioMuted(), speaking: false,
      stats: async () => mc.peerConn?.getStats(),
    }];
    const remote = feed(mc.remoteUsermediaFeed, false, false);
    return { others: 1, tiles: [ // while it rings, the other side is their avatar
      ...(remote.length ? remote : [{ key: "them", userId: them, local: false, screen: false, micOff: false, speaking: false }]),
      ...feed(mc.remoteScreensharingFeed, false, true), ...feed(mc.localUsermediaFeed, true, false), ...feed(mc.localScreensharingFeed, true, true)] };
  }
  const others = [...a.lk.remoteParticipants.values()];
  const tiles = [...others, a.lk.localParticipant].flatMap((p) => {
    const m = membershipOf(a.session, p.identity);
    const userId = m?.userId ?? p.identity.slice(0, p.identity.lastIndexOf(":"));
    const video = (src: Track.Source) => { const pub = p.getTrackPublication(src); return pub && !pub.isMuted ? pub.videoTrack : undefined; };
    const t = { userId, local: p.isLocal, micOff: !p.isMicrophoneEnabled, speaking: p.isSpeaking, hand: handOf(m?.eventId), reaction: reactionOf(m?.eventId), quality: p.connectionQuality };
    const cam = video(LK.Track.Source.Camera), mic = p.getTrackPublication(LK.Track.Source.Microphone)?.audioTrack, screen = video(LK.Track.Source.ScreenShare);
    return [{ ...t, key: p.identity + LK.Track.Source.Camera, screen: false, video: cam, stats: async () => (cam ?? mic)?.getRTCStatsReport() }]
      .concat(p.isScreenShareEnabled ? [{ ...t, key: p.identity + LK.Track.Source.ScreenShare, screen: true, video: screen, stats: async () => screen?.getRTCStatsReport() }] : []);
  });
  return { tiles, others: others.length };
}

function Tile({ room, t: td, mirror, focused, stats, onFocus }: { room: Room; t: TileData; mirror: boolean; focused: boolean; stats: boolean; onFocus: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const { video } = td;
  useEffect(() => {
    const el = ref.current;
    if (!video || !el) return;
    if (video instanceof MediaStream) {
      el.srcObject = video;
      return () => { el.srcObject = null; };
    }
    video.attach(el);
    return () => { video.detach(el); };
  }, [video]);
  const m = room.getMember(td.userId);
  return (
    <div className={"call-tile" + (td.local ? " local" : "") + (td.speaking ? " speaking" : "") + (focused ? " main" : "")}>
      {video ? <video ref={ref} autoPlay playsInline muted className={(td.screen || focused ? "contain" : "") + (mirror ? " mirror" : "")} />
        : <Avatar mxc={m?.getMxcAvatarUrl()} name={m?.name ?? td.userId} id={td.userId} size={88} />}
      <span className="call-name">
        {td.quality && QUALITY[td.quality] && <i className={"call-quality " + td.quality} title={QUALITY[td.quality]} />}
        {td.local ? t("common.you") : m?.name ?? td.userId}{td.micOff && <Icon name="micOff" size={14} />}
      </span>
      {stats && td.stats && <StatsBox get={td.stats} local={td.local} />}
      {td.hand && !td.screen && <span className="call-hand" aria-label={t("call.handUp")}>🖐️</span>}
      {td.reaction && !td.screen && <span key={td.reaction} className="call-reaction" aria-hidden>{td.reaction}</span>}
      <button className="call-focus" onClick={onFocus} title={focused ? t("call.backToAll") : t("call.focus")} aria-label={focused ? t("call.backToAll") : t("call.focus")}>
        <Icon name={focused ? "shrink" : "expand"} size={18} />
      </button>
    </div>
  );
}

/** A feed's numbers, sampled every second while the overlay is on. */
function StatsBox({ get, local }: { get: () => Promise<RTCStatsReport | undefined>; local: boolean }) {
  const getter = useRef(get);
  getter.current = get; // a new closure every render; the polling keeps going
  const [s, setS] = useState<Stats>();
  useEffect(() => {
    let prev: Stats | undefined, live = true;
    const sample = async () => {
      const r = await getter.current().catch(() => undefined);
      if (live && r) setS(prev = parseStats(r.values(), local ? "out" : "in", prev));
    };
    void sample();
    const t = setInterval(sample, 1000);
    return () => { live = false; clearInterval(t); };
  }, [local]);
  const text = s && fmtStats(s);
  return text ? <span className="call-stats" dir="ltr">{text}</span> : null;
}

function CallBtn({ icon, label, on, ok, danger, onClick }: { icon: IconName; label: string; on?: boolean; ok?: boolean; danger?: boolean; onClick: () => void }) {
  return (
    <button className={"call-btn" + (on ? " on" : "") + (ok ? " ok" : "") + (danger ? " end" : "")} onClick={onClick} title={label} aria-label={label} aria-pressed={on}>
      <Icon name={icon} size={26} />
    </button>
  );
}

/** Date.now(), re-rendering every second while on. */
function useClock(on: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}
