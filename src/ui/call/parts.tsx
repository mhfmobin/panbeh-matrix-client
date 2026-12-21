import { t } from "../../i18n.ts";
import { useEffect, useState, type ReactNode } from "react";
import { Icon, type IconName } from "../../icons.tsx";
import { ContextMenu, errText } from "../common.tsx";
import { CallState } from "matrix-js-sdk/lib/webrtc/call.js";
import { isDirect } from "../../matrix.ts";
import { fmtDuration, num } from "../../logic.ts";
import { LK } from "../../call.ts";
import { phoneSharing, phoneShareSupported, fakeShare } from "../../phoneShare.ts";
import { handTs, hangup, membershipOf, myMedia, setAudioRoute, setCam, toggleHand, toggleMic, toggleScreen, toggleSpeaker, type Active, type CallNote } from "../../call.ts";
import type { RowKey } from "../../callView.ts";
import { isNative, type AudioRoute } from "../../native.ts";
import { CameraPreview } from "./CameraPreview.tsx";
import { alertDialog } from "../dialog.tsx";

/** The line under the name, on the call screen and in the minimized bar: held, reconnecting, ringing, connecting, or the length. */
export function callStatus(a: Active, now: number, others: boolean) {
  return a.held ? t("call.held") : a.reconnecting ? t("call.reconnecting") : a.peerLost ? t("call.peerLost") : a.kind === "legacy"
    ? (a.since ? fmtDuration(now - a.since) : a.mc.state === CallState.InviteSent ? t("call.ringing") : t("boot.connecting"))
    : a.lk.state !== LK.ConnectionState.Connected ? t("boot.connecting")
    : !a.since ? (isDirect(a.room) ? t("call.ringing") : t("call.waitingOthers"))
    : !others ? t("call.alone") : fmtDuration(now - a.since);
}

export const run = (p: Promise<unknown> | void) => { p?.catch((e) => alertDialog(errText(e))); };

export function CallBtn({ icon, label, on, ok, danger, onClick }: { icon: IconName; label: string; on?: boolean; ok?: boolean; danger?: boolean; onClick: () => void }) {
  return (
    <button className={"call-btn" + (on ? " on" : "") + (ok ? " ok" : "") + (danger ? " end" : "")} onClick={onClick} title={label} aria-label={label} aria-pressed={on}>
      <Icon name={icon} size={26} />
    </button>
  );
}

/** Date.now(), re-rendering every second while on. */
export function useClock(on: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export const ROUTE_LABELS: Record<AudioRoute["kind"], string> = { earpiece: t("route.earpiece"), speaker: t("call.speaker"), wired: t("route.wired"), bluetooth: t("route.bluetooth") };
export const ROUTE_ICONS: Record<AudioRoute["kind"], IconName> = { earpiece: "phone", speaker: "speaker", wired: "headphones", bluetooth: "bluetooth" };

/** The drifting gradient behind a call; green grows from the photo when the call connects (not when it's reopened). */
export function CallBg({ state, tone = "dm" }: { state: "ringing" | "connected"; tone?: "dm" | "group" | "video" }) {
  return <div className={"call-bg " + tone + (state === "connected" ? " connected" : "")} aria-hidden><i /><b><i /></b></div>;
}

/** Minimize, then the lock or the name and status, then ⋮. onStatus: a tap on the status line. */
export function CallTop({ onMinimize, encrypted, title, status, onStatus, menu, chip }:
  { onMinimize: () => void; encrypted: boolean; title?: string; status?: string; onStatus?: () => void; menu?: ReactNode; chip?: ReactNode }) {
  const lock = encrypted && <span className="call-lock" title={t("call.encrypted")} role="img" aria-label={t("call.encrypted")}><Icon name="lock" size={14} /></span>;
  return (
    <header className="call-head">
      <button className="icon-btn" onClick={onMinimize} title={t("call.minimize")} aria-label={t("call.minimize")}><Icon name="shrink" /></button>
      <div className="call-top-mid" onClick={onStatus}>
        {title ? <><b><bdi>{title}</bdi> {lock}</b><span>{status}</span></> : lock}
        {chip}
      </div>
      <span className="call-top-end">{menu}</span>
    </header>
  );
}

export type MenuItem = { icon: IconName; label: string; checked?: boolean; run: () => void };

/** The top bar's ⋮. */
export function CallMenu({ items }: { items: MenuItem[] }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  if (!items.length) return null;
  return <>
    <button className="icon-btn" title={t("room.more")} aria-label={t("room.more")} aria-haspopup="menu"
      onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ x: r.left, y: r.bottom + 4 }); }}><Icon name="more" /></button>
    {at && <ContextMenu x={at.x} y={at.y} target=".call-screen" onClose={() => setAt(null)}>
      {items.map((i) => <button key={i.label} role="menuitem" onClick={() => { setAt(null); i.run(); }}>
        <Icon name={i.icon} /> {i.label}{i.checked && <Icon name="check" size={18} />}</button>)}
    </ContextMenu>}
  </>;
}

/** The bottom row, a label under each button. routes: Android's outputs; with a headset around the speaker button opens them. */
export function CallRow({ keys, a, emojiOn, onEmoji, onRoutes }: { keys: RowKey[]; a: Active; emojiOn: boolean; onEmoji: () => void; onRoutes: () => void }) {
  const m = myMedia(a);
  const [preview, setPreview] = useState(false);
  const [phoneOk, setPhoneOk] = useState(false); // Android can share its screen (MatrixRTC calls only)
  useEffect(() => { if (a.kind === "rtc" && (isNative || fakeShare)) void phoneShareSupported().then(setPhoneOk); }, [a.kind]);
  const phone = phoneSharing();
  const routes = a.routes?.routes ?? [];
  const route = routes.find((r) => r.id === a.routes?.current)?.kind ?? (a.speaker ? "speaker" : "earpiece");
  const headset = routes.some((r) => r.kind === "wired" || r.kind === "bluetooth");
  const button: Record<RowKey, () => ReactNode> = {
    speaker: () => <RowBtn icon={ROUTE_ICONS[route]} text={headset ? ROUTE_LABELS[route] : t("call.speaker")} label={headset ? t("call.output", { route: ROUTE_LABELS[route] }) : t("call.speaker")}
      on={headset ? route !== "earpiece" : a.speaker} onClick={headset ? onRoutes : toggleSpeaker} />,
    share: () => <RowBtn icon="screen" text={t("call.lbl.share")} label={t("call.share")} on={m.screen} onClick={() => run(toggleScreen())} />,
    video: () => <RowBtn icon={m.cam ? "video" : "videoOff"} text={t("call.lbl.video")} label={t("composer.camera")} on={m.cam} onClick={() => m.cam ? run(setCam(false)) : setPreview(true)} />,
    mute: () => <RowBtn icon={m.mic ? "mic" : "micOff"} text={t("call.lbl.mute")} label={t("call.mic")} on={!m.mic} onClick={() => run(toggleMic())} />,
    hand: () => a.kind === "rtc" && <RowBtn icon="hand" text={t("call.lbl.hand")} label={t("call.raiseHand")}
      on={handTs(membershipOf(a.session, a.lk.localParticipant.identity)?.eventId) !== undefined} onClick={() => run(toggleHand())} />,
    emoji: () => <RowBtn icon="smile" text={t("call.lbl.emoji")} label={t("msg.react")} on={emojiOn} onClick={onEmoji} />,
    end: () => <RowBtn icon="hangup" text={t(keys.includes("hand") ? "call.lbl.leave" : "call.end")} label={t("call.end")} danger onClick={() => run(hangup())} />,
  };
  return <>
    <div className="call-controls call-row" data-n={keys.length}>{keys.map((k) => <span key={k}>{button[k]()}</span>)}</div>
    {preview && <CameraPreview onClose={() => setPreview(false)} sharing={phone}
      onPhone={phoneOk ? async () => { await toggleScreen(); if (phone === phoneSharing()) return; setPreview(false); } : undefined} onShare={async (pick) => { await setCam(true, pick).catch((e) => alertDialog(errText(e))); setPreview(false); }} />}
  </>;
}

function RowBtn({ text, ...p }: Parameters<typeof CallBtn>[0] & { text: string }) {
  return <><CallBtn {...p} /><small aria-hidden>{text}</small></>;
}

export function CallNoteView({ note }: { note?: CallNote }) {
  const [last, setLast] = useState<CallNote>(); // kept 0.25s after it goes, to fade out
  useEffect(() => { if (note) { setLast(note); return; } const id = setTimeout(() => setLast(undefined), 250); return () => clearTimeout(id); }, [note]);
  const n = note ?? last;
  return n ? <div className={"call-note" + (note ? "" : " out")} key={n.id} role="status">{n.text}{n.action && <button onClick={n.action.run}>{n.action.label}</button>}</div> : null;
}

/** Who joined or left (groups): quiet lines above the bottom row, each fades out by itself. */
export function CallNotes({ a }: { a: Active }) {
  return a.notes?.length ? <div className="call-joins">{a.notes.map(({ id, out }) => <div className="call-join-note" key={id} role="status">{
    "name" in out ? t(out.kind === "join" ? "call.joinedOne" : "call.leftOne", { name: out.name }) : t(out.kind === "join" ? "call.joinedMany" : "call.leftMany", { count: num(out.count) })}</div>)}</div> : null;
}

/** "You are sharing your screen" with Stop. */
export function SharingBar({ onStop }: { onStop: () => void }) {
  return <div className="call-sharing"><span>{t("call.sharingNow")}</span><button onClick={onStop}>{t("call.stopSharing")}</button></div>;
}
