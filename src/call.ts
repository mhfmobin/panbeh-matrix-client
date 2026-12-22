import { LOCALE, t } from "./i18n.ts";
import { useSyncExternalStore } from "react";
import { AutoDiscovery, RoomState, CallEvent, CallFeedEvent, createNewMatrixCall, EventType, MatrixEventEvent, RelationType, RoomEvent, type IRoomTimelineData, type MatrixCall, type MatrixEvent, type Room } from "matrix-js-sdk";
import { CallErrorCode, CallState } from "matrix-js-sdk/lib/webrtc/call.js";
import { CallEventHandlerEvent } from "matrix-js-sdk/lib/webrtc/callEventHandler.js";
import type { CallFeed } from "matrix-js-sdk/lib/webrtc/callFeed.js";
import type { MCallInviteNegotiate } from "matrix-js-sdk/lib/webrtc/callEventTypes.js";
import { MatrixRTCSessionManagerEvents, getCallNotificationExpiry, isLivekitTransportConfig, MatrixRTCSessionEvent, type IRTCNotificationContent, type LivekitTransportConfig, type MatrixRTCSession } from "matrix-js-sdk/lib/matrixrtc/index.js";
import type { ConnectionQuality, LocalAudioTrack, LocalVideoTrack, Participant, RemoteTrack, Room as LkRoom } from "livekit-client";
import { avatarUrl, client, isDirect, isEncrypted, loadEvent, pastFirstSync, whenSynced } from "./matrix.ts";
import { callNotice, isMuted, ringbackTone, ringtone, waitingTone } from "./notify.ts";
import { watchMutedTalk } from "./callAudio.ts";
import { senderName } from "./ui/common.tsx";
import { alertDialog, confirmDialog } from "./ui/dialog.tsx";
import { batchNotes, ENDED_MS, legacyEnd, PEER_WAIT_MS, peerGone, canRejoin, type EndReason, type NoteEv, type NoteOut } from "./callView.ts";
import { isGroupCallAlert, isLegacyRing, isRing, isVideoOffer } from "./logic.ts";
import { legacyCallsOn, loadPrefs } from "./ui/Settings.tsx";
import { fakeShare, phoneSharing, phoneShareSupported, republishPhoneShare, startPhoneShare, stopPhoneShare } from "./phoneShare.ts";
import { isHeadless, isIOS, isNative, nativeCallActive, nativeCancelCall, nativeSetAudioRoute, nativeShowCall, nativeSpeaker, toDataUrl, watchAudioRoutes, type CallAction, type Routes } from "./native.ts";
import { isWindowVisible, showWindow } from "./desktop.ts";

/**
 * Two kinds of call:
 * - MatrixRTC (what Element Call / Element X speak): membership and E2EE keys via the SDK, media via LiveKit. Groups and our own DMs.
 * - legacy 1:1 m.call.* (old Element, FluffyChat, Nheko…): the SDK's peer-to-peer MatrixCall. Answered, and used to call those people back.
 */

type Common = {
  room: Room; video: boolean;
  since?: number; // first time someone else was in the call
  min: boolean; speaker: boolean; facing: "user" | "environment";
  routes?: Routes; // Android 12+: where audio can go and where it goes now
  held?: { mic: boolean }; // Android: a phone call put ours on hold; whether our mic was on before
  lowData?: boolean; lowDataOff?: boolean; // low-data mode on now; turned off by hand for this call (auto stays out)
  reconnecting?: boolean; // network dropped; LiveKit / ICE is trying to get it back
  notes?: { id: number; out: NoteOut }[]; // groups: who joined or left, batched, each for 3 s, at most two at once
  note?: CallNote; // something about our own camera or microphone, for a few seconds
  listenOnly?: boolean; // no microphone, and we joined anyway
  peerLost?: boolean; // 1:1: the other side's connection dropped, and we're waiting for them
  rejoining?: { mic: boolean; cam: boolean; screen: boolean }; // our connection is gone for good and we're making a new one: what to send again
};
export type Active = Common & ({ kind: "rtc"; session: MatrixRTCSession; lk: LkRoom } | { kind: "legacy"; mc: MatrixCall });
/** ev: the m.rtc.notification or m.call.invite. mc: the SDK's legacy call (not in Android's headless page, which leaves VoIP off). */
export type Incoming = { room: Room; ev: MatrixEvent; video: boolean; mc?: MatrixCall };
export type CallNote = { id: number; text: string; action?: { label: string; run: () => void } };
/** A one-on-one call that ended by something other than our own hang-up: said on screen for a moment. */
export type Ended = { room: Room; video: boolean; legacy: boolean; min: boolean; reason: EndReason; duration?: number };
type Snap = { active?: Active; incoming?: Incoming; ended?: Ended; joining?: Room; tick: number };

let snap: Snap = { tick: 0 };
const subs = new Set<() => void>();
const set = (p: Partial<Snap>) => { snap = { ...snap, ...p, tick: snap.tick + 1 }; subs.forEach((f) => f()); };
const patch = (p: Partial<Common>) => { if (snap.active) set({ active: { ...snap.active, ...p } }); };
const bump = () => set({});
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
export const useCall = () => useSyncExternalStore(subscribe, () => snap);
export const getCall = () => snap;
/** The page before joining a group call: nothing is opened in Matrix until Join. */
export const openJoin = (room: Room) => set({ joining: room });
export const closeJoin = () => { if (snap.joining) set({ joining: undefined }); };

// ---------- finding the SFU ----------

let transport: Promise<LivekitTransportConfig | undefined> | undefined;
/** Our homeserver's LiveKit: MSC4143 /rtc/transports (newer Synapse), else .well-known rtc_foci (any server). */
export const ourTransport = () => transport ??= (async () => {
  const fromHs = await client.cachedRtcTransports.wait().catch(() => undefined);
  const list = fromHs?.length ? fromHs
    : (await AutoDiscovery.getRawClientConfig(client.getDomain()!).catch(() => undefined))?.["org.matrix.msc4143.rtc_foci"];
  return (Array.isArray(list) ? list : []).find(isLivekitTransportConfig);
})();

/**
 * LiveKit JWT from lk-jwt-service. The legacy endpoint names us "@user:server:DEVICE", the identity our m.call.member keys are filed under.
 * Clients on sticky m.rtc.member events (/get_token, hashed identities) still end up in the same LiveKit room, which lk-jwt-service
 * names after the Matrix room and slot for both endpoints. The SDK reads both kinds of membership, so calls mix.
 */
// ponytail: /sfu/get only; switch to sticky m.rtc.member + /get_token together once our servers support MSC4354 sticky events
async function sfuToken(tr: LivekitTransportConfig, roomId: string): Promise<{ url: string; jwt: string }> {
  const openid_token = await client.getOpenIdToken();
  const r = await fetch(tr.livekit_service_url.replace(/\/+$/, "") + "/sfu/get", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ room: roomId, openid_token, device_id: client.getDeviceId() }),
  });
  if (!r.ok) throw new Error(t("call.sfuDown", { status: String(r.status) }));
  return r.json();
}

/** LiveKit, fetched by the first group call: most sessions never place one, and it's a big share of the bundle.
 *  Everything that touches it runs inside a group call, i.e. after call() loaded it. */
export let LK!: typeof import("livekit-client");

/** Per-participant media keys handed out by the SDK's MatrixRTC encryption manager. */
const newKeys = () => new (class extends LK.BaseKeyProvider {
  constructor() { super({ ratchetWindowSize: 0, keyringSize: 256 }); }
  async set(key: Uint8Array, index: number, identity: string) {
    this.onSetEncryptionKey(await LK.createKeyMaterialFromBuffer(key.slice().buffer), identity, index);
  }
})();

// ---------- devices (desktop/web) ----------

/** The mic, camera and speaker picked on the call screen, and noise suppression; unset = the system's default. */
type Devices = { audioinput?: string; videoinput?: string; audiooutput?: string; noiseSuppression?: boolean };
const DEVICES_KEY = "panbeh.callDevices";
export const loadDevices = (): Devices => { try { return JSON.parse(localStorage.getItem(DEVICES_KEY) ?? "{}"); } catch { return {}; } };
const saveDevices = (p: Devices) => { try { localStorage.setItem(DEVICES_KEY, JSON.stringify({ ...loadDevices(), ...p })); } catch { /* not remembered */ } };
const audioCapture = (d = loadDevices()) => ({ deviceId: d.audioinput, noiseSuppression: d.noiseSuppression ?? true, echoCancellation: true, autoGainControl: true });

/** What we send, picked in settings: camera, screen share and audio (calls and voice messages). */
const camPreset = () => ({ "360": LK.VideoPresets.h360, "540": LK.VideoPresets.h540, "720": LK.VideoPresets.h720, "1080": LK.VideoPresets.h1080 })[loadPrefs().camQuality];
const phoneOpts = () => ({ source: LK.Track.Source.ScreenShare, simulcast: false, videoEncoding: screenPreset().encoding });
const screenPreset = () => ({ "720": LK.ScreenSharePresets.h720fps15, "1080": LK.ScreenSharePresets.h1080fps15, "1080hi": LK.ScreenSharePresets.h1080fps30 })[loadPrefs().screenQuality];
/** LiveKit's AudioPresets speech, music and musicHighQuality; spelled out so voice messages don't pull LiveKit in. */
export const AUDIO_BPS = { low: 24_000, normal: 48_000, high: 96_000 };
const cam = () => ({ resolution: camPreset().resolution });

/** Switches a device now and for later calls. */
export async function setDevice(kind: MediaDeviceKind, deviceId: string) {
  saveDevices({ [kind]: deviceId });
  const a = snap.active;
  if (a?.kind === "rtc") await a.lk.switchActiveDevice(kind, deviceId);
  else if (a && kind === "audioinput") await client.getMediaHandler().setAudioInput(deviceId);
  else if (a && kind === "videoinput") await client.getMediaHandler().setVideoInput(deviceId);
  else if (a) for (const el of document.querySelectorAll<HTMLAudioElement>("audio.call-audio")) await el.setSinkId(deviceId);
  if (kind === "audiooutput") await sinkOf(boost)?.(deviceId).catch(() => {}); // boosted audio no longer follows the element
  bump();
}

export async function setNoiseSuppression(on: boolean) {
  saveDevices({ noiseSuppression: on });
  const a = snap.active;
  if (a?.kind === "rtc") await (a.lk.localParticipant.getTrackPublication(LK.Track.Source.Microphone)?.audioTrack as LocalAudioTrack | undefined)?.restartTrack(audioCapture());
  else if (a) await client.getMediaHandler().setAudioSettings(audioCapture());
  bump();
}

/** The legacy stack's MediaHandler starts from our picks too. */
function legacyDevices() {
  const d = loadDevices(), mh = client.getMediaHandler();
  mh.restoreMediaSettings(d.audioinput ?? "", d.videoinput ?? "");
  void mh.setAudioSettings(audioCapture(d));
}

// ---------- camera and microphone ----------

let noteTimer: ReturnType<typeof setTimeout> | undefined, noteId = 0;
function showNote(text: string, action?: CallNote["action"]) {
  patch({ note: { id: ++noteId, text, action } });
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => patch({ note: undefined }), action ? 8000 : 4000);
}

/** Microphone and camera for a new call, or what we can get of them: no camera = a voice call, no microphone = listening
 *  only, where that makes sense (mayListen: a group, or answering). undefined = they'd rather not join just to listen. */
async function openMedia(video: boolean, mayListen: boolean) {
  const d = loadDevices();
  const camera = { ...cam(), facingMode: "user" as const, deviceId: d.videoinput };
  if (video) {
    const both = await LK.createLocalTracks({ audio: audioCapture(d), video: camera }).catch(() => undefined);
    if (both) return { tracks: both, note: undefined, listenOnly: false };
  }
  try {
    return { tracks: await LK.createLocalTracks({ audio: audioCapture(d), video: false }), note: video ? t("call.noCamera") : undefined, listenOnly: false };
  } catch (e) {
    if (!mayListen) throw e;
    if (!await confirmDialog(t("call.listenOnlyQ"), { ok: t("call.listen") })) return;
    return { tracks: [], note: t("call.listening"), listenOnly: true };
  }
}

/** Talking while muted gets a hint. Follows the published microphone, whichever track it is now. */
function mutedHint(track: MediaStreamTrack) {
  return watchMutedTalk(track, () => { if (snap.active && !myMedia(snap.active).mic && !snap.active.held) showNote(t("call.mutedHint")); });
}

/** Computers: a remembered device that comes back is used again; a new one is offered; losing the current one says so. */
function watchDevices() {
  if (isNative || !navigator.mediaDevices?.addEventListener) return () => {};
  let known: MediaDeviceInfo[] | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const list = async () => (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications");
  void list().then((l) => { known = l; });
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const before = known, now = known = await list();
      if (!before || !snap.active) return;
      const has = (l: MediaDeviceInfo[], d: MediaDeviceInfo) => l.some((x) => x.deviceId === d.deviceId && x.kind === d.kind);
      const picks = loadDevices();
      for (const d of now.filter((d) => !has(before, d))) {
        const kind = d.kind;
        if (picks[kind] === d.deviceId) await setDevice(kind, d.deviceId).catch(() => {});
        else if (kind !== "videoinput") showNote(t("call.newDevice", { name: d.label }), { label: t("call.useIt"), run: () => void setDevice(kind, d.deviceId).catch(() => {}) });
      }
      const gone = before.find((d) => !has(now, d));
      if (gone) {
        const a = snap.active;
        if (a?.kind === "rtc" && picks[gone.kind] === gone.deviceId) await a.lk.switchActiveDevice(gone.kind, "default").catch(() => {});
        showNote(t("call.deviceGone", { name: gone.label }));
      }
    }, 500);
  };
  navigator.mediaDevices.addEventListener("devicechange", changed);
  return () => { clearTimeout(timer); navigator.mediaDevices.removeEventListener("devicechange", changed); };
}

// ---------- the call ----------

let cleanup: (() => void)[] = [];

let endedTimer: ReturnType<typeof setTimeout> | undefined;
/** The "ended" screen stays: it's being looked at or touched. */
export const keepEnded = () => clearTimeout(endedTimer);
export function dismissEnded() {
  keepEnded();
  if (snap.ended) set({ ended: undefined });
}

/** Starts (ring = true) or joins the room's call. One call at a time. */
/** join: the lobby's choice (groups). The microphone is always opened and published, muted if `mic` is off, so unmuting later is instant. */
export async function call(room: Room, video: boolean, ring = true, legacy = false, join?: { mic: boolean; cam: boolean }) {
  if (snap.active) {
    if (snap.active.room === room) return patch({ min: false });
    await hangup();
  }
  stopRinging();
  dismissEnded();
  if (legacy) return placeLegacy(room, video);
  LK ??= await import("livekit-client");
  // mic (and camera) first: if they're refused, nobody gets rung for nothing
  if (join) video = join.cam;
  const got = await openMedia(video, !isDirect(room) || !ring);
  if (!got) return;
  closeJoin();
  const media = got.tracks;
  video = media.some((t) => t.kind === LK.Track.Kind.Video);
  const mine = await ourTransport();
  const session = client.matrixRTC.getRoomSession(room);
  // everyone meets on the SFU of whoever was in the call first
  const oldest = session.getOldestMembership();
  const theirs = oldest?.getTransport(oldest);
  const sfu = theirs && isLivekitTransportConfig(theirs) ? theirs : mine;
  if (!sfu) { media.forEach((t) => t.stop()); throw new Error(t("call.noSupport")); }
  const e2ee = isEncrypted(room);
  const p = loadPrefs();
  // lk and its keys are replaced if the connection is lost and we join again; wants: what we were sending
  let lk!: LkRoom, keys: ReturnType<typeof newKeys>, worker: Worker | undefined, over = false;
  let wants = { mic: !got.listenOnly && (join?.mic ?? true), cam: video };
  let stopHint: (() => void) | undefined, stopTone: (() => void) | undefined;
  const quiet = () => { stopTone?.(); stopTone = undefined; };

  const onKey = (key: Uint8Array, index: number, _m: unknown, identity: string) => void keys.set(key, index, identity);
  // 1:1: the call is over once the other side has left; a dropped connection gets PEER_WAIT_MS to come back
  let peerTimer: ReturnType<typeof setTimeout> | undefined;
  const onMembers = (_?: unknown, __?: unknown, leftReason?: string) => {
    const a = snap.active;
    // while our own connection is down LiveKit's list says nothing about them
    if (a?.kind !== "rtc" || a.lk !== lk || !isDirect(room) || !a.since || lk.state !== LK.ConnectionState.Connected) return;
    const me = client.getUserId();
    const verdict = peerGone({
      inLivekit: [...lk.remoteParticipants.values()].some((p) => userOf(session, p.identity) !== me),
      hasMembership: session.memberships.some((m) => m.userId !== me), leftReason, waiting: !!a.peerLost,
    });
    if (verdict === "end") return void hangup("ended");
    if (verdict === "wait" && !a.peerLost) {
      peerTimer = setTimeout(() => void hangup("lost"), PEER_WAIT_MS);
      patch({ peerLost: true });
    } else if (verdict === "stay" && a.peerLost) {
      clearTimeout(peerTimer);
      patch({ peerLost: false });
    }
  };
  // low-data mode: tracks that show up later get it too; "auto" follows our own connection (on after 5s poor, off after 15s fine)
  let lowTimer: ReturnType<typeof setTimeout> | undefined;

  /** A new LiveKit room with everything wired to it; it becomes the call's. */
  const newRoom = () => {
    keys = newKeys();
    worker?.terminate();
    worker = e2ee ? new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), { type: "module" }) : undefined;
    const r = lk = new LK.Room({
      adaptiveStream: true, dynacast: true,
      publishDefaults: {
        audioPreset: { maxBitrate: AUDIO_BPS[p.audioQuality] }, dtx: false,
        videoEncoding: camPreset().encoding,
        screenShareEncoding: screenPreset().encoding, screenShareSimulcastLayers: [],
      },
      audioCaptureDefaults: audioCapture(), videoCaptureDefaults: { ...cam(), deviceId: loadDevices().videoinput }, audioOutput: { deviceId: loadDevices().audiooutput },
      e2ee: worker ? { keyProvider: keys, worker } : undefined,
    });
    const onTrack = (t: RemoteTrack, _pub?: unknown, who?: Participant) => { // plays even with the call screen minimized
      if (t.kind === LK.Track.Kind.Audio) {
        const el = Object.assign(t.attach(), { className: "call-audio" });
        document.body.append(el);
        if (who) { audioOf.set(el, who.identity); applyVolume(userOf(session, who.identity)); }
      }
      applyVisible();
    };
    const offTrack = (t: RemoteTrack) => t.detach().forEach((el) => el.remove());
    const onPeople = () => {
      if (!snap.active?.since && r.remoteParticipants.size) patch({ since: Date.now() });
      else bump();
      if (r.remoteParticipants.size) quiet();
      onMembers();
    };
    const said = (kind: NoteEv["kind"]) => (p: Participant) => { if (!isDirect(room)) addNote({ kind, name: nameOf(room, userOf(session, p.identity)) }); };
    const sending = () => { if (r.state === LK.ConnectionState.Connected) wants = { mic: r.localParticipant.isMicrophoneEnabled, cam: r.localParticipant.isCameraEnabled }; };
    let heard: MediaStreamTrack | undefined;
    const listen = () => {
      const track = r.localParticipant.getTrackPublication(LK.Track.Source.Microphone)?.audioTrack?.mediaStreamTrack;
      if (track === heard) return;
      stopHint?.();
      stopHint = (heard = track) && mutedHint(track);
    };
    r.on(LK.RoomEvent.LocalTrackPublished, listen).on(LK.RoomEvent.TrackUnmuted, listen);
    r.on(LK.RoomEvent.TrackSubscribed, onTrack).on(LK.RoomEvent.TrackUnsubscribed, offTrack).on(LK.RoomEvent.TrackPublished, applyVisible)
      .on(LK.RoomEvent.ParticipantConnected, onPeople).on(LK.RoomEvent.ParticipantDisconnected, bump)
      .on(LK.RoomEvent.ParticipantDisconnected, (_p, reason) => onMembers(undefined, undefined, reason === undefined ? undefined : LK.DisconnectReason[reason]))
      .on(LK.RoomEvent.ParticipantConnected, said("join")).on(LK.RoomEvent.ParticipantDisconnected, said("leave"))
      .on(LK.RoomEvent.Reconnecting, () => patch({ reconnecting: true })).on(LK.RoomEvent.SignalReconnecting, () => patch({ reconnecting: true }))
      .on(LK.RoomEvent.Reconnected, () => { patch({ reconnecting: false }); onPeople(); }).on(LK.RoomEvent.ConnectionQualityChanged, bump)
      .on(LK.RoomEvent.TrackMuted, bump).on(LK.RoomEvent.TrackUnmuted, bump).on(LK.RoomEvent.ActiveSpeakersChanged, bump)
      .on(LK.RoomEvent.TrackMuted, sending).on(LK.RoomEvent.TrackUnmuted, sending).on(LK.RoomEvent.LocalTrackPublished, sending)
      .on(LK.RoomEvent.LocalTrackPublished, bump).on(LK.RoomEvent.LocalTrackUnpublished, bump)
      .on(LK.RoomEvent.ConnectionStateChanged, bump)
      .on(LK.RoomEvent.Disconnected, (reason) => {
        if (snap.active?.kind !== "rtc" || snap.active.lk !== r) return;
        if (!canRejoin(reason === undefined ? undefined : LK.DisconnectReason[reason])) return void hangup("ended");
        if (joined) void rejoin();
      })
      .on(LK.RoomEvent.AudioPlaybackStatusChanged, () => { if (!r.canPlaybackAudio) void r.startAudio(); });
    const onQuality = (q: ConnectionQuality, who: Participant) => {
      if (!who.isLocal || loadPrefs().lowData !== "auto" || snap.active?.lowDataOff) return;
      const poor = q === LK.ConnectionQuality.Poor || q === LK.ConnectionQuality.Lost;
      clearTimeout(lowTimer);
      if (poor !== !!snap.active?.lowData) lowTimer = setTimeout(() => void setLowData(poor), poor ? 5000 : 15000);
    };
    const reapply = () => { if (snap.active?.lowData) void setLowData(true); };
    r.on(LK.RoomEvent.ConnectionQualityChanged, onQuality).on(LK.RoomEvent.TrackSubscribed, reapply).on(LK.RoomEvent.LocalTrackPublished, reapply);
    const a = snap.active;
    if (a?.kind === "rtc") set({ active: { ...a, lk: r } });
    else set({ active: { kind: "rtc", room, session, lk: r, video, min: false, speaker: video, facing: "user" } });
    return r;
  };
  /** Connects the current room; false = we hung up meanwhile. */
  const connect = async (r: LkRoom, url: string, jwt: string) => {
    await r.connect(url, jwt);
    if (e2ee) await r.setE2EEEnabled(true);
    return !over && lk === r;
  };
  let joined = false;

  /** LiveKit gave up on the connection: a new one, for half a minute. We stay in the Matrix call meanwhile. */
  const rejoin = async () => {
    joined = false;
    patch({ reconnecting: true, rejoining: { ...wants, screen: phoneSharing() } });
    document.querySelectorAll("audio.call-audio").forEach((el) => el.remove());
    const until = Date.now() + PEER_WAIT_MS;
    for (let wait = 1000; !over && Date.now() < until; wait = Math.min(wait * 2, 8000)) {
      await new Promise<void>((done) => {
        const go = () => { clearTimeout(timer); removeEventListener("online", go); done(); };
        const timer = setTimeout(go, Math.min(wait, Math.max(0, until - Date.now())));
        addEventListener("online", go);
      });
      if (over) return;
      let r: LkRoom | undefined;
      try {
        const { url, jwt } = await sfuToken(sfu, room.roomId);
        if (over) return;
        // the server drops us from the call while we're away, and the SDK may have given up putting us back: without a
        // membership nobody sends us their media keys. So join afresh.
        await session.leaveRoomSession(5000);
        if (over) return;
        joinMatrix(false);
        r = newRoom();
        session.reemitEncryptionKeys();
        if (!await connect(r, url, jwt)) return;
        const send = snap.active?.rejoining ?? { ...wants, screen: false };
        if (send.mic) await r.localParticipant.setMicrophoneEnabled(true);
        if (send.cam) await r.localParticipant.setCameraEnabled(true, { ...cam(), facingMode: snap.active!.facing, deviceId: loadDevices().videoinput });
        await republishPhoneShare(r, phoneOpts()); // the capture never stopped (unless it ended meanwhile): publish it to the new room
        if (over) return void r.disconnect();
        joined = true;
        patch({ reconnecting: false, rejoining: undefined });
        onMembers();
        scanHands();
        return;
      } catch (e) {
        console.warn("rejoin failed", e);
        r?.removeAllListeners();
        void r?.disconnect();
      }
    }
    if (!over) void hangup("lost");
  };

  const joinMatrix = (notify: boolean) => {
    const [userId, deviceId] = [client.getSafeUserId(), client.getDeviceId()!];
    session.joinRTCSession({ userId, deviceId, memberId: `${userId}:${deviceId}` }, [{ ...(mine ?? sfu), livekit_alias: room.roomId }], undefined, {
      notificationType: notify ? (isDirect(room) ? "ring" : "notification") : undefined, // the SDK only sends it if we're the first one in
      callIntent: video ? "video" : "audio",
      manageMediaKeys: e2ee,
    });
  };

  session.on(MatrixRTCSessionEvent.EncryptionKeyChanged, onKey);
  session.on(MatrixRTCSessionEvent.MembershipsChanged, onMembers);
  session.on(MatrixRTCSessionEvent.MembershipsChanged, scanHands);
  newRoom();
  // 1:1 nobody picks up: give up when our ring would have expired anyway
  const noAnswer = ring && isDirect(room) ? setTimeout(() => { if (!snap.active?.since) void hangup("noAnswer"); }, 90_000) : undefined;
  cleanup = [
    () => { session.off(MatrixRTCSessionEvent.EncryptionKeyChanged, onKey); session.off(MatrixRTCSessionEvent.MembershipsChanged, onMembers); session.off(MatrixRTCSessionEvent.MembershipsChanged, scanHands); },
    () => { over = true; clearTimeout(noAnswer); clearTimeout(lowTimer); clearTimeout(peerTimer); worker?.terminate(); stopHint?.(); quiet(); },
    watchDevices(),
    leaveOnUnload(),
  ];

  try {
    const { url, jwt } = await sfuToken(sfu, room.roomId);
    if (over) return media.forEach((t) => t.stop()); // hung up meanwhile
    joinMatrix(ring);
    if (ring && isDirect(room)) stopTone = ringbackTone();
    session.reemitEncryptionKeys();
    if (!await connect(lk, url, jwt)) return media.forEach((t) => t.stop());
    joined = true;
    if (!snap.active?.since && lk.remoteParticipants.size) patch({ since: Date.now() });
    scanHands();
    for (const t of media) await lk.localParticipant.publishTrack(t);
    if (join && !join.mic && !got.listenOnly) await lk.localParticipant.setMicrophoneEnabled(false); // keeps the track
    if (got.listenOnly) patch({ listenOnly: true });
    if (got.note) showNote(got.note);
    if (p.lowData === "on") await setLowData(true);
    if (isNative) nativeAudioOn(room, video);
  } catch (e) {
    media.forEach((t) => t.stop()); // not published yet = not stopped by the disconnect
    await hangup();
    throw e;
  }
}

function leaveOnUnload() {
  const f = () => void hangup();
  addEventListener("pagehide", f);
  return () => removeEventListener("pagehide", f);
}

/** `reason`: why it ended, when it wasn't our own tap (which needs no explaining). */
export async function hangup(reason?: EndReason) {
  const a = snap.active;
  if (!a) return;
  const ended = reason && isDirect(a.room) ? { room: a.room, video: a.video, legacy: a.kind === "legacy", min: a.min, reason, duration: a.since ? Date.now() - a.since : undefined } : undefined;
  keepEnded();
  stopPhoneShare();
  if (ended) endedTimer = setTimeout(dismissEnded, ENDED_MS);
  set({ active: undefined, ended });
  hands.clear();
  reactions.clear();
  visible = undefined;
  volumes.clear();
  void boost?.close();
  boost = undefined;
  clearTimeout(noteBatch);
  pendingNotes = [];
  cleanup.forEach((f) => f());
  cleanup = [];
  if (isNative) nativeCallActive(false, false);
  if (a.kind === "legacy") {
    if (!a.mc.callHasEnded()) a.mc.hangup(CallErrorCode.UserHangup, false);
    document.querySelectorAll("audio.call-audio").forEach((el) => el.remove());
    return;
  }
  await a.lk.disconnect().catch(() => {});
  document.querySelectorAll("audio.call-audio").forEach((el) => el.remove()); // disconnecting doesn't unsubscribe them
  await a.session.leaveRoomSession(5000).catch(() => {});
}

export const minimize = (min: boolean) => patch({ min });

/** A LiveKit identity's call membership: "@user:server:DEVICE" for legacy memberships, hashed for newer clients. */
export const membershipOf = (session: MatrixRTCSession, identity: string) =>
  session.memberships.find((m) => m.rtcBackendIdentity === identity || `${m.userId}:${m.deviceId}` === identity);
export const userOf = (session: MatrixRTCSession, identity: string) =>
  membershipOf(session, identity)?.userId ?? identity.slice(0, identity.lastIndexOf(":"));
const nameOf = (room: Room, userId: string) => room.getMember(userId)?.name ?? userId;

let pendingNotes: NoteEv[] = [], noteBatch: ReturnType<typeof setTimeout> | undefined, outId = 0;
/** Join/leave events are collected for 600 ms, then shown as batchNotes says, 3 s each, two at most. */
function addNote(ev: NoteEv) {
  pendingNotes.push(ev);
  if (noteBatch) return;
  noteBatch = setTimeout(() => {
    noteBatch = undefined;
    const added = batchNotes(pendingNotes).map((out) => ({ id: ++outId, out }));
    pendingNotes = [];
    patch({ notes: [...(snap.active?.notes ?? []), ...added].slice(-2) });
    for (const n of added) setTimeout(() => patch({ notes: snap.active?.notes?.filter((x) => x.id !== n.id) }), 3000);
  }, 600);
}

/** What we're sending, for the control buttons. */
export function myMedia(a: Active) {
  if (a.kind === "legacy") return { mic: !a.mc.isMicrophoneMuted(), cam: !a.mc.isLocalVideoMuted() && a.mc.hasLocalUserMediaVideoTrack, screen: a.mc.isScreensharing() };
  if (a.rejoining) return { ...a.rejoining, screen: phoneSharing() };
  const p = a.lk.localParticipant;
  return { mic: p.isMicrophoneEnabled, cam: p.isCameraEnabled, screen: p.isScreenShareEnabled };
}

export async function toggleMic() {
  const a = snap.active;
  if (a?.kind === "legacy") await a.mc.setMicrophoneMuted(!a.mc.isMicrophoneMuted());
  else if (a?.rejoining) patch({ rejoining: { ...a.rejoining, mic: !a.rejoining.mic } });
  else if (a) await a.lk.localParticipant.setMicrophoneEnabled(!a.lk.localParticipant.isMicrophoneEnabled);
  bump();
}
/** pick: which camera, from the preview. */
export async function setCam(on: boolean, pick?: { deviceId?: string; facing?: "user" | "environment" }) {
  const a = snap.active;
  if (!a) return;
  const facingMode = pick?.facing ?? a.facing, deviceId = pick?.deviceId ?? (pick?.facing ? undefined : loadDevices().videoinput);
  if (a.kind === "legacy") {
    if (pick?.deviceId) await client.getMediaHandler().setVideoInput(pick.deviceId);
    await a.mc.setLocalVideoMuted(!on); // unmuting a voice call upgrades it to video
  } else if (a.rejoining) patch({ rejoining: { ...a.rejoining, cam: on } });
  else await a.lk.localParticipant.setCameraEnabled(on, { ...cam(), facingMode, deviceId });
  if (on && pick?.facing) patch({ facing: pick.facing });
  if (isNative) nativeCallActive(true, on, a.room); // camera in the background service, proximity sensor off for video
  bump();
}
export async function flipCam() {
  const a = snap.active;
  if (!a) return;
  // every camera in turn (front, back, the other back ones…), by device id
  // ponytail: only the cameras Android's WebView lists; some phones hide ultra-wide/tele behind one logical camera
  const track = () => a.kind === "legacy" ? a.mc.localUsermediaStream?.getVideoTracks()[0]
    : a.lk.localParticipant.getTrackPublication(LK.Track.Source.Camera)?.videoTrack?.mediaStreamTrack;
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && d.deviceId);
  const next = cams[(cams.findIndex((d) => d.deviceId === track()?.getSettings().deviceId) + 1) % cams.length];
  if (!next) return;
  if (a.kind === "legacy") await client.getMediaHandler().setVideoInput(next.deviceId);
  else await a.lk.switchActiveDevice("videoinput", next.deviceId);
  patch({ facing: track()?.getSettings().facingMode === "environment" ? "environment" : "user" }); // mirrors the preview
}
export async function toggleScreen() {
  const a = snap.active;
  if (a?.kind === "legacy") await a.mc.setScreensharingEnabled(!a.mc.isScreensharing());
  else if (a && (isNative || fakeShare) && await phoneShareSupported()) {
    if (phoneSharing()) stopPhoneShare();
    else if (a.rejoining) return; // no new capture while we're between rooms
    else await startPhoneShare(a.lk, phoneOpts(), bump).catch((e) => { if (e?.message !== "refused") console.warn("phone share", e); });
  } else if (a) await a.lk.localParticipant.setScreenShareEnabled(!a.lk.localParticipant.isScreenShareEnabled, { audio: true, contentHint: "detail" });
  bump();
}
/** Android 12+: call audio to the earpiece, speaker, a wired or a Bluetooth headset (the routes event then updates the button). */
export const setAudioRoute = (id: number) => nativeSetAudioRoute(id);
/** Low-data mode (MatrixRTC): everyone's video at the lowest simulcast layer, and ours sent at its lowest. byUser: off by hand, auto stays out. */
// ponytail: dynacast may re-enable our higher layers when someone asks for them; legacy calls have no layers and aren't covered
export async function setLowData(on: boolean, byUser = false) {
  const a = snap.active;
  if (a?.kind !== "rtc") return;
  const q = on ? LK.VideoQuality.LOW : LK.VideoQuality.HIGH;
  for (const p of a.lk.remoteParticipants.values()) for (const pub of p.videoTrackPublications.values()) pub.setVideoQuality(q);
  for (const pub of a.lk.localParticipant.videoTrackPublications.values()) (pub.videoTrack as LocalVideoTrack | undefined)?.setPublishingQuality(q);
  patch({ lowData: on, ...(byUser ? { lowDataOff: !on } : {}) });
}

/** Who joined us and when: the membership's time, else LiveKit's, else last. */
export function joinedAt(a: Active, identity: string): number {
  if (a.kind !== "rtc") return Infinity;
  return membershipOf(a.session, identity)?.createdTs() ?? (a.lk.remoteParticipants.get(identity) ?? (a.lk.localParticipant.identity === identity ? a.lk.localParticipant : undefined))?.joinedAt?.getTime() ?? Infinity;
}

// ponytail: audio of people off screen keeps flowing; only their video is switched off
let visible: Set<string> | undefined;
/** Only these people's cameras and screens are received (the tiles on the page); audio is untouched. New publications follow the last set. */
export function setVisible(identities: Set<string>) {
  visible = identities;
  applyVisible();
}
function applyVisible() {
  const a = snap.active;
  if (a?.kind !== "rtc" || !visible) return;
  for (const p of a.lk.remoteParticipants.values()) for (const pub of p.trackPublications.values()) {
    if (pub.kind !== LK.Track.Kind.Video || (pub.source !== LK.Track.Source.Camera && pub.source !== LK.Track.Source.ScreenShare)) continue;
    const on = visible.has(p.identity);
    if (pub.isEnabled !== on) pub.setEnabled(on);
    if (on && a.lowData) pub.setVideoQuality(LK.VideoQuality.LOW);
  }
}

/** Volume per person, for this call only: 0-2. Past 1 the audio goes through a gain node, where the browser can pick the speaker. */
const volumes = new Map<string, number>();
const audioOf = new WeakMap<HTMLAudioElement, string>(); // a call-audio element → its participant's identity
const gains = new WeakMap<HTMLAudioElement, GainNode>();
let boost: AudioContext | undefined;
const sinkOf = (c?: AudioContext) => (c as (AudioContext & { setSinkId?(id: string): Promise<void> }) | undefined)?.setSinkId?.bind(c);
// a function: native.ts and this file import each other, so isNative isn't there yet at load. ponytail: no boost on the phone app until the owner tries the CI build
export const canBoost = () => !isNative && typeof AudioContext !== "undefined" && "setSinkId" in AudioContext.prototype;
export const volumeOf = (userId: string) => volumes.get(userId) ?? 1;
export function setVolume(userId: string, v: number) {
  volumes.set(userId, Math.min(Math.max(v, 0), canBoost() ? 2 : 1));
  applyVolume(userId);
}
function applyVolume(userId: string) {
  const a = snap.active;
  if (a?.kind !== "rtc") return;
  const v = volumeOf(userId);
  for (const p of a.lk.remoteParticipants.values()) {
    if (userOf(a.session, p.identity) !== userId) continue;
    let viaGain = false;
    for (const el of document.querySelectorAll<HTMLAudioElement>("audio.call-audio")) {
      if (audioOf.get(el) !== p.identity) continue;
      let g = gains.get(el);
      if (!g && v > 1) { // an element can only be routed once, and stays routed
        boost ??= new AudioContext();
        const out = loadDevices().audiooutput;
        if (out) void sinkOf(boost)?.(out).catch(() => {});
        gains.set(el, g = boost.createGain());
        boost.createMediaElementSource(el).connect(g).connect(boost.destination);
      }
      if (g) { g.gain.value = v; viaGain = true; }
    }
    p.setVolume(viaGain ? 1 : v);
  }
}

/** Android: a phone call put ours on hold (Telecom): mic off and their audio silenced until it gives the call back. */
export async function hold(on: boolean) {
  const a = snap.active;
  if (!a || !!a.held === on) return;
  const mic = myMedia(a).mic;
  if (on ? mic : a.held?.mic && !mic) await toggleMic();
  document.querySelectorAll<HTMLAudioElement>("audio.call-audio").forEach((el) => { el.muted = on; });
  patch({ held: on ? { mic } : undefined });
}
export function toggleSpeaker() {
  const a = snap.active;
  if (!a) return;
  nativeSpeaker(!a.speaker);
  patch({ speaker: !a.speaker });
}

// ---------- raised hands and reactions (MatrixRTC; Element Call's events) ----------

/** Raised hands: membership event id → the 🖐️ m.reaction on it. Reactions on screen: membership event id → emoji. */
const hands = new Map<string, { id: string; ts: number }>();
const reactions = new Map<string, string>();
const HAND = "🖐️", REACTION = "io.element.call.reaction";
/** When the hand went up, if it is up. */
export const handTs = (membershipId?: string) => membershipId ? hands.get(membershipId)?.ts : undefined;
export const reactionOf = (membershipId?: string) => membershipId ? reactions.get(membershipId) : undefined;
/** What Element Call offers; name is its key for the reaction's sound. */
export const REACTIONS: [string, string][] = [["👍", "thumbsup"], ["👏", "clapping"], ["🎉", "party"], ["😄", "laugh"], ["🥰", "heart"], ["👌", "ok"], ["💡", "lightbulb"], ["👎", "thumbsdown"]];

const myMembership = (session: MatrixRTCSession) =>
  session.memberships.find((m) => m.userId === client.getUserId() && m.deviceId === client.getDeviceId());

/** Hands already up when we join (or after memberships change): 🖐️ reactions on the current membership events. */
function scanHands() {
  const a = snap.active;
  if (a?.kind !== "rtc") return;
  const rel = a.room.getUnfilteredTimelineSet().relations;
  hands.clear();
  for (const m of a.session.memberships) {
    const r = rel.getChildEventsForEvent(m.eventId, RelationType.Annotation, EventType.Reaction)?.getRelations()
      .find((e) => !e.isRedacted() && e.getSender() === m.sender && e.getContent()["m.relates_to"]?.key === HAND);
    if (r) hands.set(m.eventId, { id: r.getId()!, ts: r.getTs() });
  }
  bump();
}

/** Live hands, lowered hands (redactions) and reactions in the room we're calling in. */
function onCallReaction(ev: MatrixEvent) {
  const rel = ev.getContent()["m.relates_to"];
  if (ev.getType() === EventType.Reaction && rel?.key === HAND && rel.event_id) hands.set(rel.event_id, { id: ev.getId()!, ts: ev.getTs() });
  else if (ev.getType() === EventType.RoomRedaction) {
    for (const [m, r] of hands) if (r.id === ev.getAssociatedId()) hands.delete(m);
  } else if (ev.getType() === REACTION && rel?.event_id && typeof ev.getContent().emoji === "string" && ev.getSender() !== client.getUserId()) {
    showReaction(rel.event_id, [...new Intl.Segmenter().segment(ev.getContent().emoji)][0]?.segment ?? ""); // one emoji, however long the string
  } else return;
  bump();
}

function showReaction(membershipId: string, emoji: string) {
  if (!emoji.trim()) return;
  reactions.set(membershipId, emoji);
  setTimeout(() => { if (reactions.get(membershipId) === emoji) { reactions.delete(membershipId); bump(); } }, 3000);
  bump();
}

export async function toggleHand() {
  const a = snap.active, mine = a?.kind === "rtc" ? myMembership(a.session) : undefined;
  if (!a || !mine) return;
  const up = hands.get(mine.eventId);
  if (up) {
    hands.delete(mine.eventId);
    bump();
    await client.redactEvent(a.room.roomId, up.id);
    return;
  }
  const r = await client.sendEvent(a.room.roomId, EventType.Reaction, { "m.relates_to": { rel_type: RelationType.Annotation, event_id: mine.eventId, key: HAND } } as never);
  hands.set(mine.eventId, { id: r.event_id, ts: Date.now() });
  bump();
}

/** Any emoji: Element Call shows names it doesn't know as their emoji. */
export async function react(emoji: string, name = REACTIONS.find(([e]) => e === emoji)?.[1] ?? "generic") {
  const a = snap.active, mine = a?.kind === "rtc" ? myMembership(a.session) : undefined;
  if (!a || !mine) return;
  showReaction(mine.eventId, emoji);
  await client.sendEvent(a.room.roomId, REACTION as never, { "m.relates_to": { rel_type: RelationType.Reference, event_id: mine.eventId }, emoji, name } as never);
}

// ---------- legacy 1:1 calls ----------

/** Rejects with the reason a legacy call failed to start (no mic, no TURN…), or resolves once it's under way. */
async function legacyStart(mc: MatrixCall, go: () => Promise<void>) {
  let err: unknown;
  const onErr = (e: { err?: unknown }) => { err = e.err ?? e; };
  mc.on(CallEvent.Error, onErr as never);
  try { await go(); } finally { mc.off(CallEvent.Error, onErr as never); }
  if (err) throw err; // getUserMedia's NotAllowedError etc., which errText understands
}

/**
 * TURN credentials arrive a moment after startup, and a legacy call keeps the ICE servers it was created with. A call made or
 * answered right after a cold start (Android answering from the notification) would get none, not even STUN, and never connect
 * across NATs. Wait for them, and hand them to an incoming call's peer connection before it starts gathering.
 */
async function withTurn(mc?: MatrixCall) {
  await client.checkTurnServers().catch(() => false);
  const ice = client.getTurnServers(), pc = mc?.peerConn;
  if (pc && ice.length) pc.setConfiguration({ ...pc.getConfiguration(), iceServers: ice });
}

/** What ICE had to work with, for the "couldn't connect" message: TURN from our server, and the kinds of address each side offered. */
async function iceReport(mc: MatrixCall) {
  const local = new Set<string>(), remote = new Set<string>();
  (await mc.peerConn?.getStats().catch(() => undefined))?.forEach((r) => {
    if (r.type === "local-candidate") local.add(r.candidateType);
    else if (r.type === "remote-candidate") remote.add(r.candidateType);
  });
  const list = (s: Set<string>) => [...s].join(", ") || "-";
  return `TURN: ${client.getTurnServers().length ? "yes" : "no"} | local: ${list(local)} | remote: ${list(remote)} | ICE: ${mc.peerConn?.iceConnectionState ?? "-"} | ${mc.state}`;
}

/** Puts a legacy call on screen and follows it until it ends. */
function showLegacy(room: Room, mc: MatrixCall, video: boolean) {
  dismissEnded();
  set({ active: { kind: "legacy", room, mc, video, min: false, speaker: video, facing: "user" } });
  const audio = Object.assign(document.createElement("audio"), { className: "call-audio", autoplay: true });
  document.body.append(audio); // plays even with the call screen minimized
  const out = loadDevices().audiooutput;
  if (out && "setSinkId" in audio) audio.setSinkId(out).catch(() => {});
  const seen = new WeakSet<CallFeed>();
  const onFeeds = () => {
    for (const f of mc.getFeeds()) if (!seen.has(f)) { seen.add(f); f.on(CallFeedEvent.MuteStateChanged, bump); f.on(CallFeedEvent.NewStream, onFeeds); }
    if (audio.srcObject !== (mc.remoteUsermediaStream ?? null)) audio.srcObject = mc.remoteUsermediaStream ?? null;
    bump();
  };
  // stuck before connecting (no mic, or ICE finds no way through): say why instead of "connecting…" forever
  let stuck: ReturnType<typeof setTimeout> | undefined;
  let stopTone: (() => void) | undefined, stopHint: (() => void) | undefined;
  const watch = (s: CallState) => {
    clearTimeout(stuck);
    if ([CallState.InviteSent, CallState.Ringing, CallState.Connected, CallState.Ended].includes(s) || snap.active?.since) return;
    stuck = setTimeout(async () => {
      const still = () => snap.active?.kind === "legacy" && snap.active.mc === mc && !snap.active.since;
      if (!still()) return;
      const report = await iceReport(mc); // before hanging up closes the connection
      if (!still()) return;
      console.warn("legacy call didn't connect", report);
      void hangup();
      alertDialog(mc.state === CallState.WaitLocalMedia
        ? t("call.noMedia")
        : t("call.noTurn") + "\n\n" + report);
    }, 30_000);
  };
  const onState = (s: CallState) => {
    watch(s);
    if (s === CallState.InviteSent) stopTone ??= ringbackTone();
    else if (s === CallState.Connected || s === CallState.Ended) { stopTone?.(); stopTone = undefined; }
    const mic = mc.localUsermediaStream?.getAudioTracks()[0];
    if (mic && s === CallState.Connected) stopHint ??= mutedHint(mic);
    if (s === CallState.Connected && !snap.active?.since) patch({ since: Date.now() });
    else if (s === CallState.Ended) end();
    else bump();
  };
  // their hangup, decline, no answer, ICE failure; our own failure to start has its dialog instead
  const end = () => {
    const code = mc.hangupReason as string | undefined, since = !!snap.active?.since;
    const ours = mc.hangupParty === "local";
    if (ours && !since && code !== "invite_timeout" && code !== "ice_failed") return void hangup();
    const rejected = !ours && !since && mc.direction === "outbound" && (!code || code === "user_hangup");
    void hangup(legacyEnd(code, rejected, since));
  };
  const onHangup = end;
  // ICE dropping after we were connected = the network went; the SDK restarts ICE by itself
  const onIce = function (this: RTCPeerConnection) {
    if (snap.active?.since) patch({ reconnecting: ["disconnected", "failed"].includes(this.iceConnectionState) });
  };
  let pc: RTCPeerConnection | undefined;
  const onPc = (p: RTCPeerConnection) => { pc?.removeEventListener("iceconnectionstatechange", onIce); pc = p; p.addEventListener("iceconnectionstatechange", onIce); };
  if (mc.peerConn) onPc(mc.peerConn); // incoming calls have one already
  const onReplaced = (next: MatrixCall) => { // glare: we called each other at once and the SDK kept their call
    cleanup.forEach((f) => f());
    audio.remove();
    showLegacy(room, next, video);
  };
  mc.on(CallEvent.FeedsChanged, onFeeds).on(CallEvent.State, onState).on(CallEvent.Hangup, onHangup).on(CallEvent.Replaced, onReplaced).on(CallEvent.PeerConnectionCreated, onPc);
  cleanup = [() => {
    mc.off(CallEvent.FeedsChanged, onFeeds).off(CallEvent.State, onState).off(CallEvent.Hangup, onHangup).off(CallEvent.Replaced, onReplaced).off(CallEvent.PeerConnectionCreated, onPc);
    pc?.removeEventListener("iceconnectionstatechange", onIce);
    clearTimeout(stuck);
    stopTone?.();
    stopHint?.();
  }, watchDevices(), leaveOnUnload()];
  watch(mc.state);
  onFeeds();
  if (isNative) nativeAudioOn(room, video);
}

/** Android: call audio mode, routed to a headset if there is one, else the speaker for video; then follows the routes as they change. */
function nativeAudioOn(room: Room, video: boolean) {
  nativeCallActive(true, video, room);
  const known = new Set<string>(), start = Date.now(); // headsets that were there when the call began (audio mode may list them a moment late) aren't new
  cleanup.push(watchAudioRoutes((routes) => {
    for (const r of routes.routes) {
      if (r.kind !== "wired" && r.kind !== "bluetooth" || known.has(String(r.id))) continue;
      known.add(String(r.id));
      if (Date.now() - start > 3000) showNote(t("call.newDevice", { name: r.name }));
    }
    patch({ routes, speaker: routes.routes.length ? routes.routes.find((r) => r.id === routes.current)?.kind === "speaker" : !!snap.active?.speaker });
  }));
}

async function placeLegacy(room: Room, video: boolean) {
  legacyDevices();
  await withTurn(); // createCall copies the TURN servers we have now
  let note: string | undefined;
  if (video) { // no camera, or it's refused: a voice call rather than none
    const probe = await navigator.mediaDevices.getUserMedia({ video: true }).catch(() => undefined);
    probe?.getTracks().forEach((track) => track.stop());
    if (!probe) { video = false; note = t("call.noCamera"); }
  }
  const mc = client.createCall(room.roomId);
  if (!mc) throw new Error(t("call.noDevice"));
  showLegacy(room, mc, video);
  if (note) showNote(note);
  try {
    await legacyStart(mc, () => video ? mc.placeVideoCall() : mc.placeVoiceCall()); // the SDK gets mic/camera before inviting
  } catch (e) {
    await hangup();
    throw e;
  }
}

async function answerLegacy(room: Room, mc: MatrixCall, video: boolean) {
  if (snap.active) await hangup();
  stopRinging();
  if (mc.callHasEnded()) return;
  legacyDevices();
  await withTurn(mc);
  showLegacy(room, mc, video);
  try {
    await legacyStart(mc, () => mc.answer(true, video));
  } catch (e) {
    await hangup();
    throw e;
  }
}

/** The SDK's call for an invite. A cold-started app replayed the invite from its cache before the SDK listened, so build it ourselves then. */
async function legacyCallFor(room: Room, invite: MatrixEvent) {
  const h = client.callEventHandler, c = invite.getContent<MCallInviteNegotiate>();
  if (!h) return;
  const known = h.calls.get(c.call_id);
  if (known || !isLegacyRing(c, invite.getTs(), client.getSafeUserId())) return known;
  const mc = createNewMatrixCall(client, room.roomId, { forceTURN: client.forceTURN });
  if (!mc) return;
  mc.callId = c.call_id;
  await mc.initWithInvite(invite);
  h.calls.set(mc.callId, mc);
  // candidates that came before we were listening
  for (const ev of room.getLiveTimeline().getEvents()) {
    if (ev.getType() === EventType.CallCandidates && ev.getContent().call_id === mc.callId) await mc.onRemoteIceCandidatesReceived(ev);
  }
  return mc;
}

const rejectedByUs = (room: Room, callId: string) => room.getLiveTimeline().getEvents()
  .some((e) => e.getType() === EventType.CallReject && e.getSender() === client.getUserId() && e.getContent().call_id === callId);

const inviteOf = (room: Room, callId: string) =>
  room.getLiveTimeline().getEvents().findLast((e) => e.getType() === EventType.CallInvite && e.getContent().call_id === callId);

/** Our decline of a legacy invite, for when there's no MatrixCall to reject() (headless page). */
function rejectInvite(roomId: string, invite: MatrixEvent) {
  const c = invite.getContent(), v1 = String(c.version) === "1";
  return client.sendEvent(roomId, v1 ? EventType.CallReject : EventType.CallHangup,
    { call_id: c.call_id, party_id: client.getDeviceId(), version: v1 ? "1" : 0 } as never).catch(() => {});
}

// ---------- ringing ----------

let stopRing: (() => void)[] = [];

/** missed: it stopped without any of our devices answering or declining (caller gave up, or it timed out). */
function stopRinging(missed = false) {
  const i = snap.incoming;
  if (missed && i) void callNotice(i.room, i.video ? t("call.missedVideo") : t("call.missedVoice"));
  stopRing.forEach((f) => f());
  stopRing = [];
  if (isNative && snap.incoming && !snap.active) nativeCallActive(false, false); // a ring that woke the lock screen lets it sleep again
  if (snap.incoming) set({ incoming: undefined });
}

/** Already ringing, in a call in that same room, muted or ignored: don't ring. In another call, it rings as call waiting. */
const shouldRing = (room: Room, from: string) => !snap.incoming && snap.active?.room !== room && !isMuted(room) && !client.isUserIgnored(from);

/** Rings for an m.rtc.notification if it's a ring meant for us, still fresh, and we're not in that call already. */
// ponytail: our own checks, not the SDK's parseCallNotificationContent: that one rejects rings in rooms without an m.rtc.slot, i.e. most of today's
function ring(room: Room, ev: MatrixEvent) {
  const c = ev.getContent<IRTCNotificationContent>(), me = client.getSafeUserId();
  const until = getCallNotificationExpiry(c, ev.getTs());
  const session = client.matrixRTC.getRoomSession(room);
  const inIt = session.memberships.some((m) => m.userId === me); // already in it (another device)
  if (ev.getSender() === me || inIt || isMuted(room) || client.isUserIgnored(ev.getSender()!)) return;
  const video = c["m.call.intent"] === "video";
  if (isGroupCallAlert(c, until, me)) return void callNotice(room, t(video ? "call.groupVideo" : "call.groupVoice", { name: senderName(ev) }), true);
  if (!isRing(c, until, me) || !shouldRing(room, ev.getSender()!)) return;
  startRinging({ room, ev, video }, until);
  // stops when the caller gives up or one of our devices answers
  const onMembers = () => {
    if (session.memberships.some((m) => m.userId === me)) stopRinging();
    else if (!session.memberships.length) stopRinging(true);
  };
  session.on(MatrixRTCSessionEvent.MembershipsChanged, onMembers);
  stopRing.push(() => session.off(MatrixRTCSessionEvent.MembershipsChanged, onMembers));
}

/** Rings for a legacy invite: with the SDK's call (VoIP on), or just the event (headless page, which only shows the notification). */
function ringLegacy(room: Room, ev: MatrixEvent, mc?: MatrixCall) {
  const c = ev.getContent<MCallInviteNegotiate>();
  if (mc?.callHasEnded() || !isLegacyRing(c, ev.getTs(), client.getSafeUserId()) || ev.getSender() === client.getUserId() || !shouldRing(room, ev.getSender()!)) return;
  // off by default: say so instead of ringing. No reject, so the user's other apps still ring.
  if (!legacyCallsOn()) return void callNotice(room, t("call.legacyOff", { name: senderName(ev) }));
  startRinging({ room, ev, mc, video: isVideoOffer(c) }, ev.getTs() + c.lifetime);
  if (!mc) return; // headless: onEvent stops it on the hangup / answer events
  // caller gave up, or answered/declined on another of our devices
  const onEnd = () => stopRinging(mc.hangupReason !== CallErrorCode.AnsweredElsewhere && !rejectedByUs(room, mc.callId));
  mc.on(CallEvent.Hangup, onEnd);
  stopRing.push(() => mc.off(CallEvent.Hangup, onEnd));
}

/** Rings until `until`: Android's call notification in the background, our ring screen and tone otherwise. */
function startRinging(i: Incoming, until: number) {
  const { room, ev, video } = i;
  keepEnded();
  set({ incoming: i, ended: undefined });
  const timer = setTimeout(() => stopRinging(true), until - Date.now());
  stopRing = [() => clearTimeout(timer)];

  // ponytail: call waiting is only our banner and beep, even with the app in the background (where the call keeps the page alive)
  if (snap.active) return void stopRing.push(waitingTone());
  if (isNative && (isHeadless || document.visibilityState === "hidden")) {
    void (async () => {
      const icon = await avatarUrl(room.getAvatarFallbackMember()?.getMxcAvatarUrl() ?? room.getMxcAvatarUrl(), 96)?.catch(() => undefined);
      if (snap.incoming?.ev !== ev) return;
      nativeShowCall({ roomId: room.roomId, eventId: ev.getId()!, caller: isIOS && loadPrefs().notifyPreview === "none" ? t("app.name") : room.name, video, timeout: until - Date.now(), icon: icon && await toDataUrl(icon).catch(() => undefined) });
    })();
    stopRing.push(() => nativeCancelCall(room.roomId));
    return;
  }
  stopRing.push(ringtone());
  if (!isWindowVisible() && "Notification" in window && Notification.permission === "granted") {
    const n = new Notification(room.name, { body: video ? t("call.ringVideo") : t("call.ringVoice"), tag: "call:" + room.roomId, requireInteraction: true, lang: LOCALE, dir: "auto" });
    n.onclick = () => { showWindow(); n.close(); };
    stopRing.push(() => n.close());
  }
}

const sendDecline = (roomId: string, eventId: string) =>
  client.sendEvent(roomId, EventType.RTCDecline, { "m.relates_to": { rel_type: RelationType.Reference, event_id: eventId } } as never).catch(() => {});

/** Declines a ring, whichever kind it is. */
function declineEvent(room: Room, ev: MatrixEvent, mc?: MatrixCall) {
  if (ev.getType() !== EventType.CallInvite) return void sendDecline(room.roomId, ev.getId()!);
  if (mc) mc.reject();
  else void rejectInvite(room.roomId, ev);
}

export function decline() {
  const i = snap.incoming;
  if (!i) return;
  stopRinging();
  declineEvent(i.room, i.ev, i.mc);
}

export async function answer(video: boolean) {
  const i = snap.incoming;
  if (i?.mc) await answerLegacy(i.room, i.mc, video);
  else if (i) await call(i.room, video, false);
}

const LEGACY_ENDS: string[] = [EventType.CallHangup, EventType.CallReject, EventType.CallSelectAnswer, EventType.CallAnswer];

function onEvent(ev: MatrixEvent, room: Room) {
  const type = ev.getType();
  if (snap.active?.kind === "rtc" && snap.active.room === room) onCallReaction(ev);
  if (type === EventType.RTCNotification) return ring(room, ev);
  // legacy invites: the SDK hands us its call (Incoming below) when VoIP is on; the headless page only has the event
  if (type === EventType.CallInvite) return void (!client.callEventHandler && ringLegacy(room, ev));
  if (LEGACY_ENDS.includes(type)) { // headless: caller gave up, or another of our devices answered/declined
    const i = snap.incoming;
    const ends = type !== EventType.CallAnswer || ev.getSender() === client.getUserId(); // an answer only ends our ring if it's ours
    if (ends && i && !i.mc && i.ev.getType() === EventType.CallInvite && i.ev.getContent().call_id === ev.getContent().call_id) {
      stopRinging(type === EventType.CallHangup && ev.getSender() !== client.getUserId());
    }
    return;
  }
  if (type !== EventType.RTCDecline) return;
  const of = ev.getContent()["m.relates_to"]?.event_id;
  // declined on another of our devices
  if (ev.getSender() === client.getUserId() && snap.incoming?.ev.getId() === of) stopRinging();
  // the other side of our 1:1 declined
  const a = snap.active;
  if (ev.getSender() !== client.getUserId() && a?.room === room && !a.since && isDirect(room)) void hangup("declined");
}

/** Listens for rings and declines. Returns an unsubscribe. */
export function startCalls() {
  const onTimeline = (ev: MatrixEvent, room: Room | undefined, toStart: boolean | undefined, _removed: boolean, data: IRoomTimelineData) => {
    if (toStart || !data?.liveEvent || !room || !pastFirstSync()) return;
    if (ev.getType() === EventType.RoomMessageEncrypted && !ev.isDecryptionFailure()) ev.once(MatrixEventEvent.Decrypted, () => onEvent(ev, room));
    else onEvent(ev, room);
  };
  const onIncoming = (mc: MatrixCall) => {
    const room = client.getRoom(mc.roomId), ev = room && inviteOf(room, mc.callId);
    if (room && ev) ringLegacy(room, ev, mc);
  };
  client.on(RoomEvent.Timeline, onTimeline);
  client.on(CallEventHandlerEvent.Incoming, onIncoming);
  return () => { client.off(RoomEvent.Timeline, onTimeline); client.off(CallEventHandlerEvent.Incoming, onIncoming); };
}

/** Buttons on Android's call notification. */
export async function onNativeCall(a: CallAction) {
  if (a.action === "hangup") return hangup();
  if (a.action === "hold" || a.action === "unhold") return hold(a.action === "hold");
  const room = client.getRoom(a.roomId);
  if (!room) return;
  const i = snap.incoming;
  if (i?.ev.getId() === a.eventId) return a.action === "decline" ? decline() : a.action === "answer" ? answer(a.video) : undefined;
  // not ringing here: the app was cold-started, or this is the headless page
  const ev = await loadEvent(room, a.eventId).catch(() => null);
  if (!ev) return;
  const legacy = ev.getType() === EventType.CallInvite;
  if (legacy && !legacyCallsOn()) return nativeCancelCall(room.roomId); // a ring shown before legacy calls were turned off
  // only a real ring for us, never just any event: a minute's grace for a tap at the end of the ring, then a cold start
  const me = client.getSafeUserId(), then = Date.now() - 60_000;
  const real = legacy ? isLegacyRing(ev.getContent<MCallInviteNegotiate>(), ev.getTs(), me, then)
    : isRing(ev.getContent<IRTCNotificationContent>(), getCallNotificationExpiry(ev.getContent<IRTCNotificationContent>(), ev.getTs()), me, then);
  if (ev.getSender() === me || !real) return;
  const mc = legacy ? await legacyCallFor(room, ev) : undefined;
  if (a.action === "decline") return declineEvent(room, ev, mc);
  if (a.action === "answer") return legacy ? mc && answerLegacy(room, mc, a.video) : call(room, a.video, false);
  if (legacy) ringLegacy(room, ev, mc); // tapped: show the ring screen
  else ring(room, ev);
}

/**
 * Rooms with someone in a call, for the chat list: one store for every row, no listener per row.
 * Filled from the SDK's SessionStarted/SessionEnded, plus one scan after the first sync (sessions
 * that were already going on are not announced).
 */
const inCall = new Set<string>(), inCallSubs = new Set<() => void>();
let inCallWired = false;
function setInCall(id: string, on: boolean) {
  if (on === inCall.has(id)) return;
  if (on) inCall.add(id); else inCall.delete(id);
  inCallSubs.forEach((f) => f());
}
function wireInCall() {
  if (inCallWired) return;
  inCallWired = true;
  const rtc = client.matrixRTC;
  rtc.on(MatrixRTCSessionManagerEvents.SessionStarted, (id, s) => setInCall(id, s.memberships.length > 0));
  rtc.on(MatrixRTCSessionManagerEvents.SessionEnded, (id) => setInCall(id, false));
  void whenSynced().then(() => {
    for (const room of client.getRooms()) if (room.currentState.getStateEvents(EventType.GroupCallMemberPrefix).length) setInCall(room.roomId, rtc.getRoomSession(room).memberships.length > 0);
  });
}
export function useRoomInCall(roomId: string): boolean {
  return useSyncExternalStore((f) => { wireInCall(); inCallSubs.add(f); return () => { inCallSubs.delete(f); }; }, () => inCall.has(roomId));
}

/**
 * Synapse can answer two near-simultaneous state changes in two syncs, the second one's `state` block
 * still holding the first one's old value; the SDK then puts that old value back over the newer one.
 * For call memberships that left a finished call looking alive ("1 person · Join" forever).
 * So a call membership never replaces a newer one.
 */
const setStateEvents = RoomState.prototype.setStateEvents;
RoomState.prototype.setStateEvents = function (this: RoomState, evs: MatrixEvent[], ...rest: [never?]) {
  return setStateEvents.call(this, evs.filter((e) => e.getType() !== EventType.GroupCallMemberPrefix || (this.getStateEvents(e.getType(), e.getStateKey()!)?.getTs() ?? 0) <= e.getTs()), ...rest);
};
