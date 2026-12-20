import { t } from "../../i18n.ts";
import { useEffect, useRef, useState } from "react";
import { CallState } from "matrix-js-sdk/lib/webrtc/call.js";
import { isDirect, isEncrypted } from "../../matrix.ts";
import { bottomRow } from "../../callView.ts";
import { LK, call, minimize, myMedia, react, REACTIONS, setAudioRoute, setLowData, type Active } from "../../call.ts";
import { fmtDuration, num } from "../../logic.ts";
import { isNative, nativeImmersive, nativePip } from "../../native.ts";
import { pushBack } from "../../back.ts";
import { Icon } from "../../icons.tsx";
import { EmojiPanel } from "../Emoji.tsx";
import { run, useClock, CallBg, CallTop, CallMenu, CallRow, CallNoteView, type MenuItem } from "./parts.tsx";
import { enterPip, TileData, tilesOf, Tile } from "./Tile.tsx";
import { People, Devices, Routes } from "./panels.tsx";
import { OneToOne } from "./OneToOne.tsx";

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
  const one = a.kind === "legacy" || isDirect(a.room);
  const [stats, setStats] = useState(false); // tap the status line: numbers on every feed
  const [focus, setFocus] = useState<string | null>(null); // a feed blown up to most of the screen
  const main = tiles.find((t) => t.key === focus); // gone (left, stopped sharing) = back to the grid
  const pip = !main && tiles.length === 2 && others === 1; // 1:1: the other side fills the screen, we're in the corner
  // big groups: at most 9 tiles, us and whoever is sharing, speaking or has a hand up first; "+N" opens the list
  const rank = (t: TileData) => (t.local ? 8 : 0) + (t.screen ? 4 : 0) + (t.speaking ? 2 : 0) + (t.hand ? 1 : 0);
  const grid = tiles.length > MAX_TILES ? [...tiles].sort((x, y) => rank(y) - rank(x)).slice(0, MAX_TILES - 1) : tiles;
  const group = a.kind === "rtc" && !isDirect(a.room);
  const hasVideo = m.cam || tiles.some((t) => t.video && !t.local);
  // one-on-one with no picture of theirs (and nothing shared): their photo, not tiles
  const person = one && !tiles.some((t) => t.screen || (t.video && !t.local));
  useEffect(() => { // Android: leaving the app during a video call shrinks it to picture-in-picture
    if (!isNative || !hasVideo) return;
    nativePip(true);
    return () => nativePip(false);
  }, [hasVideo]);
  const [panel, setPanel] = useState<"devices" | "people" | "reactions" | "emoji" | "routes" | null>(null);
  const toggle = (p: "reactions") => setPanel(panel === p ? null : p);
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
  const routes = a.routes?.routes ?? [];
  const menu: MenuItem[] = [
    ...(group ? [{ icon: "group" as const, label: t("call.participants"), run: () => setPanel("people") }] : []),
    ...(!isNative ? [{ icon: "settings" as const, label: t("call.devices"), run: () => setPanel("devices") }] : []),
    ...(isNative && routes.some((r) => r.kind === "wired" || r.kind === "bluetooth") ? [{ icon: "speaker" as const, label: t("call.outputs"), run: () => setPanel("routes") }] : []),
    { icon: "clock", label: t("call.stats"), checked: stats, run: () => setStats(!stats) },
    ...(a.kind === "rtc" ? [{ icon: "video" as const, label: t("call.lowData"), checked: !!a.lowData, run: () => run(setLowData(!a.lowData, true)) }] : []),
  ];
  const tile = (t: TileData, focused = false) =>
    <Tile key={t.key} room={a.room} t={t} mirror={t.local && !t.screen && a.facing === "user"} focused={focused} stats={stats} onFocus={() => setFocus(focused ? null : t.key)} />;
  return (
    <div className={"call-screen" + (one ? " one" : "") + (closing ? " closing" : "") + (immersive ? " immersive" : "") + (bare ? " bare" : "")} role="dialog" aria-label={t("call.call")} onClick={onTap} ref={screen}
      onPointerMove={(e) => { if (bare && e.pointerType === "mouse") setBare(false); }}>
      <CallBg state={a.since ? "connected" : "ringing"} tone={hasVideo && !person ? "video" : group ? "group" : "dm"} />
      <CallTop onMinimize={hide} encrypted={isEncrypted(a.room)} title={person ? undefined : a.room.name} status={status} onStatus={() => setStats(!stats)} menu={<CallMenu items={menu} />} />
      {a.lowData && <button className="call-chip" onClick={() => run(setLowData(false, true))} title={t("call.lowDataOff")}>{t("call.lowData")} ✕</button>}
      {person ? (
        <OneToOne room={a.room} them={tiles.find((t) => !t.local)} mine={tiles.find((t) => t.local)} status={status} timer={!!a.since && status === fmtDuration(now - a.since)}
          mirror={a.facing === "user"} stats={stats} />
      ) : main ? (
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
      <CallNoteView note={a.note} />
      <CallRow a={a} keys={bottomRow({ native: isNative, group, legacy: a.kind === "legacy", canShare })}
        emojiOn={panel === "reactions"} onEmoji={() => toggle("reactions")} onRoutes={() => setPanel(panel === "routes" ? null : "routes")} />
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
