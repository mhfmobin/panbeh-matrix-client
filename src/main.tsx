import "./strictCsp.ts"; // first: see the file
import "./polyfills.ts"; // before anything that loads matrix-js-sdk
import { langChosen, t } from "./i18n.ts";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ClientEvent, KnownMembership, type Room as SdkRoom } from "matrix-js-sdk";
import { cancelAdd, client, finishOAuth, isAdding, isOAuthCallback, logout, pastFirstSync, recoveryState, savedSession, start } from "./matrix.ts";
import { startLastMessages, useTick } from "./hooks.ts";
import { onNotifyButton, startNotifications } from "./notify.ts";
import { startSearchIndex } from "./searchIndex.ts";
import { startVoiceTextCleanup } from "./voiceTextStore.ts";
import { startAutoVoiceText } from "./ui/VoiceText.tsx";
import { startSendQueue } from "./sendQueue.ts";
import { isHeadless, isNative, setSecure, onCallAction, onNotifyAction, onOpenLink, onOpenRoom, onShare, requestNotifyPermission, setBackgroundService } from "./native.ts";
import { onNativeCall, startCalls } from "./call.ts";
import { startBackButton } from "./back.ts";
import { drainLinks, handleIncomingLink } from "./openTarget.ts";
import { isDesktop, onDesktopLink } from "./desktop.ts";
import { parseMatrixHash } from "./uri.ts";
import { isMarkedUnread, setMarkedUnread } from "./chats.ts";
import { startMotionWatch } from "./motion.ts";
import { startWarm } from "./warm.ts";
import { LangPick, Login } from "./ui/Login.tsx";
import { Sidebar } from "./ui/Sidebar.tsx";
import { useRailUi } from "./layoutPref.ts";
import { loadSnapshot, snapRow, type SnapRow } from "./listSnapshot.ts";
import { Room, RoomOpening } from "./ui/Room.tsx";
import { preloadChat } from "./ui/Timeline.tsx";
import { reducedMotion } from "./ui/useDismiss.ts";
import { ShareSheet } from "./ui/Forward.tsx";
import { shareInto } from "./drafts.ts";
import { NowPlaying } from "./ui/Voice.tsx";
import { Settings, UpdateBanner, applyPrefs, loadPrefs, notesAfterUpdate, setSettingsOpener, skipNotes, type View } from "./ui/Settings.tsx";
import { VerificationListener } from "./ui/Verify.tsx";
import { ScanLayer } from "./ui/ScanLink.tsx";
import { CallBar, CallLayer } from "./ui/Call.tsx";
import { alertDialog } from "./ui/dialog.tsx";
import { errText } from "./ui/common.tsx";
import { Icon } from "./icons.tsx";
import { LockScreen } from "./ui/Lock.tsx";
import { lockConf, lockSeq, useLocked, useLockPhase } from "./lock.ts";

import "@fontsource-variable/vazirmatn";
import "./styles.css";
import "./ui/ripple.ts";

// the wallpaper's gradient is laid out on the screen's height, which the keyboard (or the emoji panel taking its place) doesn't change
const screenH = () => document.documentElement.style.setProperty("--screen-h", screen.height + "px");
screenH();
startMotionWatch();
addEventListener("resize", screenH); // rotation
import logo from "./logo.svg";

void setSecure(lockConf()?.secure ?? false); // at start; the Java side also reads its own copy before the first frame

applyPrefs();
// the website opens offline too (the Android and desktop apps load from their own files)
if (import.meta.env.PROD && !isNative && !isDesktop && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
// web: let the browser offer Panbeh for matrix: links; the hash form is picked up by Shell (see parseMatrixHash)
try { navigator.registerProtocolHandler?.("matrix", location.origin + location.pathname + "#/?uri=%s"); } catch { /* unsupported or not secure */ }

function App() {
  const [phase, setPhase] = useState<"boot" | "login" | "ready" | "error">((savedSession() && !isAdding()) || isOAuthCallback() ? "boot" : "login");
  // started in the first render, not an effect: start() makes the client before its first await, so the shell below draws
  // the saved list with a client (no rooms yet) from the first frame, and stays the same shell once it's ready
  const [starting] = useState(() => { const s = savedSession(); return s && !isAdding() && !isOAuthCallback() ? start(s) : null; });
  const [loginError, setLoginError] = useState<unknown>();
  const [bootError, setBootError] = useState<unknown>();
  useEffect(() => {
    const s = savedSession();
    // keep the session on failure: dropping it silently would orphan this device and its crypto store
    // adding an account: the saved one must not boot underneath the login screen
    if (isOAuthCallback()) {
      const before = s?.userId;
      finishOAuth().then(() => setPhase("ready"), (e) => {
      console.error(e);
      // active account changed = login worked, only startup failed
      if (savedSession()?.userId !== before) { setBootError(e); return setPhase("error"); }
      setLoginError(e);
      setPhase("login");
      });
    } else if (starting) starting.then(() => setPhase("ready"), (e) => { console.error(e); setBootError(e); setPhase("error"); });
  }, []);
  if (phase === "login") return <Login onDone={() => setPhase("ready")} initialError={loginError} onCancel={savedSession() ? cancelAdd : undefined} />;
  if (phase === "boot") { // nothing saved to show (first start): the splash until it's ready
    const s = isOAuthCallback() ? null : savedSession();
    if (!s || !loadSnapshot(s.userId)) return <Splash text={t("boot.starting")} />;
  }
  if (phase === "error") return (
    <div className="splash wallpaper">
      <img className="login-logo" src={logo} alt="" />
      {t("boot.failed")}
      {bootError !== undefined && <small className="muted boot-error" dir="auto">{errText(bootError)}</small>}
      <button className="primary" onClick={() => location.reload()}>{t("common.retry")}</button>
      <button className="danger" onClick={() => logout()}>{t("common.signOut")}</button>
    </div>
  );
  return <Shell started={phase === "ready"} />;
}

/** A saved row for a chat's opening shell, or a minimal one if the list hasn't saved this chat yet. */
function rowFor(room: SdkRoom): SnapRow {
  return snapRow(client.getUserId()!, room.roomId) ?? {
    id: room.roomId, name: room.name, avatar: room.getMxcAvatarUrl() ?? undefined, ts: 0,
    invite: room.getMyMembership() === KnownMembership.Invite, pinned: false, mention: false,
    isDM: false, unread: 0, spaces: [], preview: "",
  };
}

/** The app. Before the client has started (started false) it shows the saved list, already the real one: the same
 *  components that show the live list, so nothing is drawn again when it's ready. What needs the client waits. */
function Shell({ started }: { started: boolean }) {
  useTick(client, [ClientEvent.Sync]);
  const [roomId, setRoomId] = useState<string | undefined>(() => location.hash.slice(1) || undefined);
  const [settings, setSettings] = useState<View | null>(null);
  const [share, setShare] = useState<{ text: string; files: File[] } | null>(null);
  const [shareN, setShareN] = useState(0); // remounts an already-open chat so it picks up what was shared
  const [security, setSecurity] = useState<string>("ok");
  const refreshSecurity = () => recoveryState().then(setSecurity, () => {});

  const synced = pastFirstSync(); // not isInitialSyncComplete(): that drops while offline or reconnecting, closing what was open
  useEffect(() => { if (synced) refreshSecurity(); }, [synced]);
  useEffect(() => (started ? startNotifications() : undefined), [started]);
  useEffect(() => (started ? startSearchIndex() : undefined), [started]);
  useEffect(() => (started ? startVoiceTextCleanup() : undefined), [started]);
  useEffect(() => (started ? startAutoVoiceText() : undefined), [started]); // not in the headless page: only while the app is open
  useEffect(() => (started ? startSendQueue() : undefined), [started]);
  useEffect(() => (started ? notesAfterUpdate() : undefined), [started]);
  useEffect(() => setSettingsOpener(setSettings), []);
  useEffect(() => (started ? startCalls() : undefined), [started]);
  useEffect(() => (synced ? startLastMessages() : undefined), [synced]);
  useEffect(() => (synced ? startWarm() : undefined), [synced]); // the listed chats ready before they're tapped
  // Android call notification buttons: answering may have cold-started the app, so wait for the rooms
  useEffect(() => (synced ? onCallAction((a) => void onNativeCall(a).catch((e) => alertDialog(errText(e)))) : undefined), [synced]);
  useEffect(startBackButton, []);
  useEffect(() => onOpenRoom((id) => { location.hash = id; }), []);
  useEffect(() => (started ? onNotifyAction((a) => void onNotifyButton(a)) : undefined), [started]);
  useEffect(() => { // links from outside (Android intents, desktop protocol handler, web handler) wait here until the first sync
    const off = [onOpenLink(handleIncomingLink), onDesktopLink(handleIncomingLink)];
    return () => off.forEach((f) => f());
  }, []);
  useEffect(() => (synced ? drainLinks() : undefined), [synced]);
  useEffect(() => onShare((text, files) => setShare({ text, files })), []);
  useEffect(() => { // Android: first start asks for notification permission, then keeps syncing in the background
    if (!isNative || !loadPrefs().notify) return;
    requestNotifyPermission().then((p) => setBackgroundService(p === "granted"), () => {});
  }, []);
  useEffect(() => { // opening a chat clears its "mark as unread"
    const r = roomId && synced ? client.getRoom(roomId) : null;
    if (r && isMarkedUnread(r)) setMarkedUnread(r, false).catch(() => {});
  }, [roomId, synced]);
  useEffect(() => {
    const onHash = () => {
      // a pasted matrix.to-style hash (#/!room:server/$event) is a link, not a room id
      if (parseMatrixHash(location.hash)) { handleIncomingLink(location.hash); history.replaceState(null, "", location.pathname + location.search); return; }
      setRoomId(location.hash.slice(1) || undefined);
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  // left/declined/kicked rooms linger in the SDK; treat them as closed. Joined spaces are folders, not chats.
  const usable = (id?: string | null) => {
    const r = id && synced ? client.getRoom(id) : null;
    return r && ["join", "invite"].includes(r.getMyMembership()) && !(r.isSpaceRoom() && r.getMyMembership() === "join") ? r : null;
  };
  const room = usable(roomId);
  // phones slide the chat away on back: it stays mounted, in that same render (an effect would first show the
  // placeholder for a frame and then mount the chat again, which was the flash), until the slide ends
  const lastRoom = useRef(room);
  const [, gone] = useState(0);
  useEffect(() => {
    if (room) { lastRoom.current = room; return; }
    if (!lastRoom.current) return;
    const t = setTimeout(() => { lastRoom.current = null; gone((n) => n + 1); }, 350);
    return () => clearTimeout(t);
  }, [room]);
  const phone = matchMedia("(max-width: 700px)").matches;
  const reduce = reducedMotion();
  const shown = room ?? (phone ? lastRoom.current : null);
  // tapped before the cache has loaded: the chat's screen at once, from the saved list
  const opening = roomId && !synced ? loadSnapshot(client.getUserId()!)?.rows.find((r) => r.id === roomId) : undefined;
  const wantOpen = !!(room || opening);
  // phones: start the first page's network/decrypt while the shell slides; the Timeline waits on it when it mounts
  useEffect(() => { if (phone && room) preloadChat(room); }, [phone, room]);
  // Phones: the light shell is parked off-screen for two frames so its layer is painted before the slide starts; the
  // full Room (timeline and its loading work) mounts once the slide ends. The transition itself stays the CSS one.
  const [stage, setStage] = useState<"closed" | "preparing" | "open">("closed");
  const [slideDone, setSlideDone] = useState(false);
  const slideStarted = useRef(false);
  useEffect(() => {
    if (!wantOpen) { setStage("closed"); setSlideDone(false); slideStarted.current = false; return; }
    if (!phone || reduce) { setStage("open"); setSlideDone(true); slideStarted.current = false; return; }
    setSlideDone(false);
    setStage((s) => (s === "closed" ? "preparing" : s));
    slideStarted.current = false;
    const root = document.documentElement;
    root.classList.add("moving");
    let a = 0, b = 0;
    a = requestAnimationFrame(() => { b = requestAnimationFrame(() => { slideStarted.current = true; setStage("open"); }); });
    return () => { cancelAnimationFrame(a); cancelAnimationFrame(b); if (!slideStarted.current) root.classList.remove("moving"); };
  }, [wantOpen, phone, reduce]);
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => { // the slide is over: the full Room may take over from its shell
    const el = mainRef.current;
    if (!el || !phone || reduce) return;
    const end = (e: TransitionEvent) => { if (e.target === el && e.propertyName === "transform") setSlideDone(true); };
    el.addEventListener("transitionend", end);
    return () => el.removeEventListener("transitionend", end);
  }, [phone, reduce]);
  useEffect(() => { // fallback if no transitionend arrives (skipped transition)
    if (!phone || reduce || !wantOpen || stage !== "open" || slideDone) return;
    const t = setTimeout(() => {
      document.documentElement.classList.remove("moving"); // no transitionrun came to let motion.ts clear it
      setSlideDone(true);
    }, 450);
    return () => clearTimeout(t);
  }, [phone, reduce, wantOpen, stage, slideDone]);
  const closing = !wantOpen && !!shown && shown === lastRoom.current;
  const sliding = phone && !reduce && (wantOpen || closing); // keeps each screen's own layer through the slide
  // phones: the slide carries the light shell; the full Room mounts once it has landed (desktop mounts at once)
  const showFull = !wantOpen || !phone || reduce || (stage === "open" && slideDone);
  const shellRow = showFull ? undefined : opening ?? (shown ? rowFor(shown) : undefined);
  const locked = useLocked();
  const lockPhase = useLockPhase();
  const railUi = useRailUi(); // the spaces sidebar takes a column of its own
  const open = (id?: string) => { location.hash = id ?? ""; };

  return (
    <>
    <div className={"app" + (wantOpen && (stage === "open" || reduce) ? " room-open" : "") + (wantOpen && stage === "preparing" ? " preparing" : "") + (sliding ? " sliding" : "") + (railUi ? " with-rail" : "")} inert={locked}>
      <Sidebar loading={!synced} selected={roomId} onSelect={open} onSettings={() => setSettings("main")}
        banner={<>
          <UpdateBanner />
          {security !== "ok" && (
            <button className="banner" onClick={() => setSettings("privacy")}>
              <Icon name="lock" size={16} /> {security === "unlock" ? t("banner.verify") : t("banner.setupRecovery")}
            </button>
          )}
          {!room && started && <NowPlaying />}
          {!room && started && <CallBar />}
        </>} />
      <main ref={mainRef} className="main wallpaper" inert={(!room && !!shown) || (wantOpen && !showFull)}>
        {showFull ? (
          shown ? <Room key={shown.roomId + ":" + shareN} room={shown} onBack={() => open()} />
            : opening ? <RoomOpening row={opening} onBack={() => open()} /> : <div className="pill center">{t("main.pick")}</div>
        ) : shellRow ? <RoomOpening key={shellRow.id} row={shellRow} shell onBack={() => open()} />
          : <div className="pill center">{t("main.pick")}</div>}
      </main>
      {share && started && <ShareSheet onClose={() => setShare(null)} onPick={(id) => { shareInto(id, share.text, share.files); setShare(null); setShareN((n) => n + 1); open(id); }} />}
      {settings && <Settings start={settings} security={security} onClose={() => setSettings(null)} onSecurityChange={refreshSecurity} />}
      {started && <><VerificationListener onTrustChange={refreshSecurity} />
      <ScanLayer />
      <CallLayer /></>}
    </div>
    {lockPhase !== "off" && <LockScreen key={lockSeq()} leaving={lockPhase === "leaving"} />}
    </>
  );
}

const Splash = ({ text }: { text: string }) => (
  <div className="splash wallpaper">
    <img className="login-logo" src={logo} alt="" /><span className="spinner inline" /> {text}
  </div>
);

/** The background service's copy of the app (Android, app closed): sync and notify, nothing on screen. */
function headless() {
  const s = savedSession();
  if (!s || !loadPrefs().notify) return setBackgroundService(false);
  onNotifyAction((a) => void onNotifyButton(a)); // before start: a button may be what woke the service
  start(s).then(() => { startNotifications(); startSearchIndex(); startVoiceTextCleanup(); startCalls(); onCallAction((a) => void onNativeCall(a)); }, (e) => console.error("headless start failed", e));
}

if (isHeadless) headless();
else {
  if (!langChosen) skipNotes(); // a new install: nothing new to it
  createRoot(document.getElementById("root")!).render(langChosen ? <App /> : <LangPick />); // a new install picks its language first
}
