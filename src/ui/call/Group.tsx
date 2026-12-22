import { t } from "../../i18n.ts";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { type Room } from "matrix-js-sdk";
import { isDirect, isEncrypted } from "../../matrix.ts";
import { bottomRow, offPageSpeaker, pages, PER_PAGE, spotlight, stripOf, tileOrder, videoLayout, voiceCols } from "../../callView.ts";
import { LK, call, minimize, myMedia, react, REACTIONS, setAudioRoute, setLowData, setVisible, toggleScreen, type Active } from "../../call.ts";
import { fmtDuration } from "../../logic.ts";
import { phoneSharing } from "../../phoneShare.ts";
import { isIOS, isNative, nativeImmersive, nativePip } from "../../native.ts";
import { pushBack } from "../../back.ts";
import { Icon } from "../../icons.tsx";
import { Avatar } from "../common.tsx";
import { Pages } from "./Pages.tsx";
import { EmojiPanel } from "../Emoji.tsx";
import { run, useClock, callStatus, CallBg, CallTop, CallMenu, CallRow, CallNoteView, CallNotes, SharingBar, type MenuItem } from "./parts.tsx";
import { enterPip, TileData, tilesOf, Tile } from "./Tile.tsx";
import { People, Devices, Routes, useWide } from "./panels.tsx";
import { OneToOne } from "./OneToOne.tsx";

const group_ = (a: Active) => a.kind === "rtc" && !isDirect(a.room);
const canShare = !isNative && !!navigator.mediaDevices?.getDisplayMedia;

export function CallScreen({ a, closing }: { a: Active; closing?: boolean }) {
  useEffect(() => pushBack(() => { minimize(true); }), []);
  const hide = () => { minimize(true); if (!isNative || isIOS) void enterPip(a); }; // the click is the user gesture PiP needs
  const wide = useWide();
  const now = useClock(!!a.since);
  const { tiles, others } = tilesOf(a);
  const m = myMedia(a);
  const status = callStatus(a, now, !!others);
  const one = a.kind === "legacy" || isDirect(a.room);
  const [stats, setStats] = useState(false); // tap the status line: numbers on every feed
  const [focus, setFocus] = useState<string | null>(null); // a feed blown up to most of the screen
  const main = group_(a) ? undefined : tiles.find((t) => t.key === focus); // groups pin instead (GroupScreen) // gone (left, stopped sharing) = back to the grid
  const pip = !main && tiles.length === 2 && others === 1; // 1:1: the other side fills the screen, we're in the corner
  const group = a.kind === "rtc" && !isDirect(a.room);
  const hasVideo = m.cam || tiles.some((t) => t.video && !t.local);
  // one-on-one with no picture of theirs (and nothing shared): their photo, not tiles
  const person = one && !tiles.some((t) => t.screen || (t.video && !t.local));
  useEffect(() => { // Android: leaving the app during a video call shrinks it to picture-in-picture
    if (!isNative || !hasVideo) return;
    nativePip(true);
    return () => nativePip(false);
  }, [hasVideo]);
  const [pin, setPin] = useState<string>(); // a pinned tile (group calls), also set from the people list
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
  const tile = (t: TileData, focused = false, onFocus: (() => void) | null = () => setFocus(focused ? null : t.key)) =>
    <Tile key={t.key} room={a.room} t={t} mirror={t.local && !t.screen && a.facing === "user"} focused={focused} stats={stats} onFocus={onFocus ?? undefined} />;
  return (
    <div className={"call-screen" + (panel === "people" && wide ? " side-open" : "") + (one ? " one" : "") + (closing ? " closing" : "") + (immersive ? " immersive" : "") + (bare ? " bare" : "")} role="dialog" aria-label={t("call.call")} onClick={onTap} ref={screen}
      onPointerMove={(e) => { if (bare && e.pointerType === "mouse") setBare(false); }}>
      <CallBg state={a.since ? "connected" : "ringing"} tone={hasVideo && !person ? "video" : group ? "group" : "dm"} />
      <CallTop onMinimize={hide} encrypted={isEncrypted(a.room)} title={person ? undefined : a.room.name} status={status} onStatus={() => setStats(!stats)} menu={<CallMenu items={menu} />}
        chip={a.lowData && <button className="call-chip" onClick={(e) => { e.stopPropagation(); run(setLowData(false, true)); }} title={t("call.lowDataOff")}>{t("call.lowData")} ✕</button>} />
      {person ? (
        <OneToOne room={a.room} them={tiles.find((t) => !t.local)} mine={tiles.find((t) => t.local)} status={status} timer={!!a.since && status === fmtDuration(now - a.since)}
          mirror={a.facing === "user"} stats={stats} />
      ) : main ? (
        <div className="call-grid focus">
          {tile(main, true)}
          <div className="call-strip">{tiles.filter((t) => t !== main).map((t) => tile(t))}</div>
        </div>
      ) : group ? (
        <GroupScreen room={a.room} tiles={tiles} tile={tile} pin={pin} setPin={setPin} />
      ) : (
        <div className={"call-grid" + (pip ? " pip" : "")} data-n={tiles.length}>
          {tiles.map((t) => tile(t))}
        </div>
      )}
      {((group && m.screen) || phoneSharing()) && (
        <SharingBar onStop={() => run(toggleScreen())} />
      )}
      <CallNotes a={a} />
      <CallNoteView note={a.note} />
      <CallRow a={a} keys={bottomRow({ native: isNative, group, legacy: a.kind === "legacy", canShare })}
        emojiOn={panel === "reactions"} onEmoji={() => toggle("reactions")} onRoutes={() => setPanel(panel === "routes" ? null : "routes")} />
      {panel === "emoji" && (
        <div className="react-picker"><EmojiPanel onEmoji={(e) => { setPanel(null); run(react(e)); }} onClose={() => setPanel(null)} /></div>
      )}
      {panel === "people" && <People room={a.room} tiles={tiles} pin={pin} onPin={setPin} onClose={() => setPanel(null)} />}
      {panel && panel !== "emoji" && panel !== "people" && (
        <div className="call-panel-backdrop" onClick={() => setPanel(null)}>
          <div className="call-panel" onClick={(e) => e.stopPropagation()}>
            {panel === "devices" ? <Devices />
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


/** Tiles in the order they joined: you first, then by join time. Moves only on a join, a leave or a share, never because someone speaks. */
export function useStableOrder(tiles: TileData[]): string[] {
  const seen = useRef(new Map<string, number>()); // ponytail: first sighting wins, so a membership arriving late never reshuffles
  const m = seen.current, live = new Set(tiles.map((t) => t.key));
  for (const k of m.keys()) if (!live.has(k)) m.delete(k);
  for (const t of tiles) if (!m.has(t.key)) m.set(t.key, Number.isFinite(t.joined) ? t.joined! : Date.now());
  const order = tileOrder(tiles.map((t) => ({ key: t.key, joined: m.get(t.key)!, local: t.local })));
  const last = useRef(order);
  if (last.current.join("\n") !== order.join("\n")) last.current = order;
  return last.current;
}

/** Phones (and narrow windows) get two columns and six tiles a page. */
const phoneQ = window.matchMedia("(max-width: 700px)");
const usePhone = () => useSyncExternalStore((cb) => { phoneQ.addEventListener("change", cb); return () => phoneQ.removeEventListener("change", cb); }, () => phoneQ.matches);

/** A group's tiles. No camera or share anywhere: round photos that scroll. Otherwise pages of video tiles. */
function GroupScreen({ room, tiles, tile, pin, setPin }: { room: Room; tiles: TileData[]; pin?: string; setPin: (k: string | undefined) => void; tile: (t: TileData, focused?: boolean, onFocus?: (() => void) | null) => ReactNode }) {
  const order = useStableOrder(tiles), phone = usePhone();
  const byKey = new Map(tiles.map((t) => [t.key, t]));
  const voice = !tiles.some((t) => t.video);
  const list = pages(order, phone ? PER_PAGE.phone : PER_PAGE.computer);
  const [page, setPage] = useState(0);
  const cur = Math.min(page, list.length - 1);
  const since = useRef(new Map<string, number>()); // when each share was first seen: the newest one is big
  const live = new Set(order);
  for (const k of since.current.keys()) if (!live.has(k)) since.current.delete(k);
  const shares = tiles.filter((t) => t.screen).map((t) => { if (!since.current.has(t.key)) since.current.set(t.key, Date.now()); return { key: t.key, since: since.current.get(t.key)!, local: t.local }; });
  const big = spotlight({ pin, shares, present: order });
  const talker = tiles.find((t) => t.speaking && !t.local && !t.screen)?.key;
  const strip = big ? stripOf(order, big, talker, phone ? 3 : 4) : [];
  useEffect(() => { if (pin && !live.has(pin)) setPin(undefined); }, [order.join("\n"), pin]); // the pinned one left
  const sig = order.join("\n") + "|" + voice + "|" + big + "|" + strip.join("\n");
  useEffect(() => { // only the people on screen (the big tile and its strip, else this page and its neighbours) send us video
    const ids = new Set<string>();
    for (const k of big ? [big, ...strip] : voice ? order : list.slice(Math.max(cur - 1, 0), cur + 2).flat()) { const id = byKey.get(k)?.identity; if (id) ids.add(id); }
    setVisible(ids);
  }, [cur, sig, phone]);
  const pinTo = (k: string) => (byKey.get(k)?.local && byKey.get(k)?.screen ? null : () => setPin(k)); // your own share can't be pinned
  if (big) return (
    <div className={"call-grid focus group" + (phone ? "" : " side")}>
      {tile(byKey.get(big)!, true, () => setPin(undefined))}
      <div className="call-strip">{strip.map((k) => tile(byKey.get(k)!, false, pinTo(k)))}</div>
    </div>
  );
  if (voice) {
    const cols = voiceCols(order.length);
    return <div className="call-voice" data-cols={cols}>{order.map((k) => <VoiceTile key={k} room={room} t={byKey.get(k)!} size={cols === 2 ? 96 : 72} />)}</div>;
  }
  const off = offPageSpeaker(list, cur, tiles.filter((t) => t.speaking && !t.local).map((t) => t.key));
  const who = off && byKey.get(off.key);
  const attrs = (keys: string[]) => {
    const layout = videoLayout(keys.length, phone), cols = layout === "one" ? 1 : layout === "stack" ? 1 : phone || keys.length <= 4 ? 2 : 3;
    return { "data-layout": layout, "data-cols": cols, style: { "--cols": cols, "--rows": Math.ceil(keys.length / cols) } as React.CSSProperties };
  };
  return <Pages list={list} onPage={setPage} attrs={attrs} render={(k) => tile(byKey.get(k)!, false, pinTo(k))}
    speaker={off && who ? { name: room.getMember(who.userId)?.name ?? who.userId, page: off.page } : undefined} />;
}

/** One person in a voice call: a round photo, a ring while they speak, badges for muted and hand. */
function VoiceTile({ room, t: td, size }: { room: Room; t: TileData; size: number }) {
  const m = room.getMember(td.userId), name = td.local ? t("common.you") : m?.name ?? td.userId;
  return (
    <div className={"call-vtile" + (td.speaking ? " speaking" : "")}>
      <span className="call-vphoto">
        <Avatar mxc={m?.getMxcAvatarUrl()} name={m?.name ?? td.userId} id={td.userId} size={size} />
        {td.micOff && <i className="call-vmuted" aria-label={t("call.mic")}><Icon name="micOff" size={14} /></i>}
        {td.hand && <span className="call-vhand" aria-label={t("call.handUp")}>🖐️</span>}
        {td.reaction && <span key={td.reaction} className="call-reaction" aria-hidden>{td.reaction}</span>}
      </span>
      <span className="call-vname"><bdi>{name}</bdi></span>
    </div>
  );
}

export const QUALITY: Partial<Record<string, string>> = { poor: t("call.poor"), lost: t("call.lost") };
