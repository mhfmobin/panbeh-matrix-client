import { t } from "../../i18n.ts";
import { useEffect, useRef, useState } from "react";
import { CallState } from "matrix-js-sdk/lib/webrtc/call.js";
import { isDirect } from "../../matrix.ts";
import { LK, call, flipCam, handOf, hangup, membershipOf, minimize, myMedia, react, REACTIONS, setAudioRoute, setLowData, setCam, toggleHand, toggleMic, toggleScreen, toggleSpeaker, type Active } from "../../call.ts";
import { fmtDuration, num } from "../../logic.ts";
import { isNative, nativeImmersive, nativePip } from "../../native.ts";
import { pushBack } from "../../back.ts";
import { Icon } from "../../icons.tsx";
import { EmojiPanel } from "../Emoji.tsx";
import { run, CallBtn, useClock } from "./parts.tsx";
import { enterPip, TileData, tilesOf, Tile } from "./Tile.tsx";
import { People, Devices, ROUTE_LABELS, ROUTE_ICONS, Routes } from "./panels.tsx";

const canShare = !isNative && !!navigator.mediaDevices?.getDisplayMedia;

export function CallScreen({ a, closing }: { a: Active; closing?: boolean }) {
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
export const QUALITY: Partial<Record<string, string>> = { poor: t("call.poor"), lost: t("call.lost") };
