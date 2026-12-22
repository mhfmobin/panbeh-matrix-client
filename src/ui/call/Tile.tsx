import { flipCam } from "../../call.ts";
import { phoneSharing } from "../../phoneShare.ts";
import { isNative } from "../../native.ts";
import { run } from "./parts.tsx";
import { t } from "../../i18n.ts";
import { useEffect, useRef, useState } from "react";
import { type Room } from "matrix-js-sdk";
import type { CallFeed } from "matrix-js-sdk/lib/webrtc/callFeed.js";
import type { ConnectionQuality, Track, VideoTrack } from "livekit-client";
import { LK, call, handTs, joinedAt, membershipOf, reactionOf, type Active } from "../../call.ts";
import { fmtStats, parseStats, type Stats } from "../../logic.ts";
import { Icon } from "../../icons.tsx";
import { Avatar, me } from "../common.tsx";
import { QUALITY } from "./Group.tsx";

/** Desktop/web/iOS: the other side's video (a shared screen first) in a floating window while the call is minimized. */
export async function enterPip(a: Active) {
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
export const leavePip = () => document.pictureInPictureElement ? document.exitPictureInPicture().catch(() => {}) : undefined;

/** One feed on the call screen: a camera or a shared screen, from LiveKit (track) or a legacy call (stream). */
export type TileData = {
  key: string; userId: string; local: boolean; screen: boolean; video?: VideoTrack | MediaStream; micOff: boolean; speaking: boolean;
  identity?: string; joined?: number; // group calls: LiveKit identity, and when they joined (ordering)
  hand?: boolean; handAt?: number; reaction?: string; quality?: ConnectionQuality; // group calls
  stats?: () => Promise<RTCStatsReport | undefined>; // for the stats overlay: this feed's video, else its audio
};

/** Everyone's camera (or avatar), plus any screen being shared; others = how many other people are in the call. */
export function tilesOf(a: Active): { tiles: TileData[]; others: number } {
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
    const t = { userId, identity: p.identity, joined: joinedAt(a, p.identity), local: p.isLocal, micOff: !p.isMicrophoneEnabled, speaking: p.isSpeaking, hand: handTs(m?.eventId) !== undefined, handAt: handTs(m?.eventId), reaction: reactionOf(m?.eventId), quality: p.connectionQuality };
    const cam = video(LK.Track.Source.Camera), mic = p.getTrackPublication(LK.Track.Source.Microphone)?.audioTrack, screen = video(LK.Track.Source.ScreenShare);
    return [{ ...t, key: p.identity + LK.Track.Source.Camera, screen: false, video: cam, stats: async () => (cam ?? mic)?.getRTCStatsReport() }]
      .concat(p.isScreenShareEnabled && !(t.local && phoneSharing()) ? [{ ...t, key: p.identity + LK.Track.Source.ScreenShare, screen: true, video: screen, stats: async () => screen?.getRTCStatsReport() }] : []);
  });
  return { tiles, others: others.length };
}

export function Tile({ room, t: td, mirror, focused, stats, onFocus }: { room: Room; t: TileData; mirror: boolean; focused: boolean; stats: boolean; onFocus?: () => void }) {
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
    <div className={"call-tile" + (td.local ? " local" : "") + (td.speaking ? " speaking" : "") + (focused ? " big" : "")}>
      {video ? <video ref={ref} autoPlay playsInline muted className={(td.screen || focused ? "contain" : "") + (mirror ? " mirror" : "")} />
        : <Avatar mxc={m?.getMxcAvatarUrl()} name={m?.name ?? td.userId} id={td.userId} size={88} />}
      <span className="call-name">
        {td.quality && QUALITY[td.quality] && <i className={"call-quality " + td.quality} title={QUALITY[td.quality]} />}
        {td.local ? t("common.you") : m?.name ?? td.userId}{td.micOff && <Icon name="micOff" size={14} />}
      </span>
      {isNative && td.local && !td.screen && video && <button className="call-flip" onClick={() => run(flipCam())} title={t("call.flip")} aria-label={t("call.flip")}><Icon name="flip" size={18} /></button>}
      {stats && td.stats && <StatsBox get={td.stats} local={td.local} />}
      {td.hand && !td.screen && <span className="call-hand" aria-label={t("call.handUp")}>🖐️</span>}
      {td.reaction && !td.screen && <span key={td.reaction} className="call-reaction" aria-hidden>{td.reaction}</span>}
      {onFocus && <button className="call-focus" onClick={onFocus} title={focused ? t("call.backToAll") : t("call.focus")} aria-label={focused ? t("call.backToAll") : t("call.focus")}>
        <Icon name={focused ? "shrink" : "expand"} size={18} />
      </button>}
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
