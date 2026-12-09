import "./strictCsp.ts"; // first: see the file
import "./polyfills.ts"; // before anything that loads matrix-js-sdk
import { langChosen, t } from "./i18n.ts";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ClientEvent } from "matrix-js-sdk";
import { cancelAdd, client, finishOAuth, isAdding, isOAuthCallback, logout, pastFirstSync, recoveryState, savedSession, start } from "./matrix.ts";
import { startLastMessages, useTick } from "./hooks.ts";
import { onNotifyButton, startNotifications } from "./notify.ts";
import { startSearchIndex } from "./searchIndex.ts";
import { startSendQueue } from "./sendQueue.ts";
import { isHeadless, isNative, onCallAction, onNotifyAction, onOpenLink, onOpenRoom, onShare, requestNotifyPermission, setBackgroundService } from "./native.ts";
import { onNativeCall, startCalls } from "./call.ts";
import { startBackButton } from "./back.ts";
import { drainLinks, handleIncomingLink } from "./openTarget.ts";
import { isDesktop, onDesktopLink } from "./desktop.ts";
import { parseMatrixHash } from "./uri.ts";
import { isMarkedUnread, setMarkedUnread } from "./chats.ts";
import { startMotionWatch } from "./motion.ts";
import { LangPick, Login } from "./ui/Login.tsx";
import { BootSidebar, Sidebar } from "./ui/Sidebar.tsx";
import { loadSnapshot } from "./listSnapshot.ts";
import { Room, RoomOpening } from "./ui/Room.tsx";
import { ShareSheet } from "./ui/Forward.tsx";
import { shareInto } from "./drafts.ts";
import { NowPlaying } from "./ui/Voice.tsx";
import { UpdateBanner, applyPrefs, loadPrefs, notesAfterUpdate, setSettingsOpener, skipNotes, type View } from "./ui/Settings.tsx";
import { VerificationListener } from "./ui/Verify.tsx";
import { Settings, warm as warmLazy } from "./ui/lazy.tsx";
import { CallBar, CallLayer } from "./ui/Call.tsx";
import { alertDialog } from "./ui/dialog.tsx";
import { errText } from "./ui/common.tsx";
import { Icon } from "./icons.tsx";
import { LockScreen } from "./ui/Lock.tsx";
import { useLocked } from "./lock.ts";
import "@fontsource-variable/vazirmatn";
import "./styles.css";
import "./ui/ripple.ts";

// the wallpaper's gradient is laid out on the screen's height, which the keyboard (or the emoji panel taking its place) doesn't change
const screenH = () => document.documentElement.style.setProperty("--screen-h", screen.height + "px");
screenH();
startMotionWatch();
addEventListener("resize", screenH); // rotation
import logo from "./logo.svg";

applyPrefs();
// the website opens offline too (the Android and desktop apps load from their own files)
if (import.meta.env.PROD && !isNative && !isDesktop && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
// web: let the browser offer Panbeh for matrix: links; the hash form is picked up by Shell (see parseMatrixHash)
try { navigator.registerProtocolHandler?.("matrix", location.origin + location.pathname + "#/?uri=%s"); } catch { /* unsupported or not secure */ }

function App() {
  const [phase, setPhase] = useState<"boot" | "login" | "ready" | "error">((savedSession() && !isAdding()) || isOAuthCallback() ? "boot" : "login");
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
    } else if (s && !isAdding()) start(s).then(() => setPhase("ready"), (e) => { console.error(e); setBootError(e); setPhase("error"); });
  }, []);
  if (phase === "login") return <Login onDone={() => setPhase("ready")} initialError={loginError} onCancel={savedSession() ? cancelAdd : undefined} />;
  if (phase === "boot") return <Boot />;
  if (phase === "error") return (
    <div className="splash wallpaper">
      <img className="login-logo" src={logo} alt="" />
      {t("boot.failed")}
      {bootError !== undefined && <small className="muted boot-error" dir="auto">{errText(bootError)}</small>}
      <button className="primary" onClick={() => location.reload()}>{t("common.retry")}</button>
      <button className="danger" onClick={() => logout()}>{t("common.signOut")}</button>
    </div>
  );
  return <Shell />;
}

function Shell() {
  useTick(client, [ClientEvent.Sync]);
  const [roomId, setRoomId] = useState<string | undefined>(() => location.hash.slice(1) || undefined);
  const [settings, setSettings] = useState<View | null>(null);
  const [share, setShare] = useState<{ text: string; files: File[] } | null>(null);
  const [shareN, setShareN] = useState(0); // remounts an already-open chat so it picks up what was shared
  const [security, setSecurity] = useState<string>("ok");
  const refreshSecurity = () => recoveryState().then(setSecurity, () => {});

  const synced = pastFirstSync(); // not isInitialSyncComplete(): that drops while offline or reconnecting, closing what was open
  useEffect(() => { if (synced) refreshSecurity(); }, [synced]);
  useEffect(startNotifications, []);
  useEffect(startSearchIndex, []);
  useEffect(startSendQueue, []);
  useEffect(notesAfterUpdate, []);
  useEffect(() => setSettingsOpener(setSettings), []);
  useEffect(startCalls, []);
  useEffect(() => (synced ? startLastMessages() : undefined), [synced]);
  // Android call notification buttons: answering may have cold-started the app, so wait for the rooms
  useEffect(() => (synced ? onCallAction((a) => void onNativeCall(a).catch((e) => alertDialog(errText(e)))) : undefined), [synced]);
  useEffect(startBackButton, []);
  useEffect(() => onOpenRoom((id) => { location.hash = id; }), []);
  useEffect(() => onNotifyAction((a) => void onNotifyButton(a)), []);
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
  // phones: a finger down on a chat starts building it off-screen, so the time until the tap lands (~0.1s) is already
  // spent on it. Dropped when the finger scrolls instead (pointercancel) or holds for the menu; it sends no read receipt.
  const [peek, setPeek] = useState<string | null>(null);
  useEffect(() => {
    let t = 0;
    const down = (e: PointerEvent) => {
      const id = (e.target as Element).closest?.<HTMLElement>(".sidebar .room-item")?.dataset.room;
      if (!id || !matchMedia("(max-width: 700px)").matches) return;
      setPeek(id);
      clearTimeout(t);
      t = window.setTimeout(() => setPeek(null), 450); // a long press (500ms) is the menu, not an open
    };
    const cancel = () => { clearTimeout(t); setPeek(null); };
    addEventListener("pointerdown", down, true);
    addEventListener("pointercancel", cancel, true);
    return () => { cancel(); removeEventListener("pointerdown", down, true); removeEventListener("pointercancel", cancel, true); };
  }, []);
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
  const shown = room ?? (phone ? usable(peek) ?? lastRoom.current : null);
  // phones: the chat is built while still off-screen and slides in once its messages are showing (building it in the slide's
  // first frame held the slide back); one more frame lets them settle. Capped, for chats with nothing to wait for.
  const [built, setBuilt] = useState(false);
  useEffect(() => {
    if (!room) { setBuilt(false); return; }
    const t0 = performance.now();
    let id = 0, seen = false;
    const next = () => { id = requestAnimationFrame(() => {
      if (seen || performance.now() - t0 > 400) { setBuilt(true); return; }
      // Virtuoso keeps its list hidden until it has placed itself at the bottom: rows in the DOM aren't enough. No
      // timeline at all (an invite): nothing to wait for.
      const list = document.querySelector<HTMLElement>('.main [data-testid="virtuoso-item-list"]');
      seen = list ? list.style.visibility !== "hidden" && list.childElementCount > 0 : !document.querySelector(".main .timeline-wrap");
      next();
    }); };
    next();
    return () => cancelAnimationFrame(id);
  }, [!room]);
  const slideIn = !!room && (built || !phone);
  // tapped before the cache has loaded: the chat's screen at once, from the saved list
  const opening = roomId && !synced ? loadSnapshot(client.getUserId()!)?.rows.find((r) => r.id === roomId) : undefined;
  const locked = useLocked();
  const open = (id?: string) => { location.hash = id ?? ""; };

  return (
    <>
    <div className={"app" + (slideIn || opening ? " room-open" : "")} inert={locked}>
      <Sidebar loading={!synced} selected={roomId} onSelect={open} onSettings={() => setSettings("main")}
        banner={<>
          <UpdateBanner />
          {security !== "ok" && (
            <button className="banner" onClick={() => setSettings("privacy")}>
              <Icon name="lock" size={16} /> {security === "unlock" ? t("banner.verify") : t("banner.setupRecovery")}
            </button>
          )}
          {!room && <NowPlaying />}
          {!room && <CallBar />}
        </>} />
      <main className="main wallpaper" inert={!room && !!shown}>
        {shown ? <Room key={shown.roomId + ":" + shareN} room={shown} peek={!room} onBack={() => open()} />
          : opening ? <RoomOpening row={opening} onBack={() => open()} /> : <div className="pill center">{t("main.pick")}</div>}
      </main>
      {share && <ShareSheet onClose={() => setShare(null)} onPick={(id) => { shareInto(id, share.text, share.files); setShare(null); setShareN((n) => n + 1); open(id); }} />}
      {settings && <Settings start={settings} security={security} onClose={() => setSettings(null)} onSecurityChange={refreshSecurity} />}
      <VerificationListener onTrustChange={refreshSecurity} />
      <CallLayer />
    </div>
    {locked && <LockScreen />}
    </>
  );
}

/** Starting: the chat list as last shown, if there is one (the app opens on it at once), else the splash. */
function Boot() {
  const locked = useLocked();
  const [roomId, setRoomId] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const f = () => setRoomId(location.hash.slice(1));
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  const s = isOAuthCallback() ? null : savedSession();
  const snap = s && loadSnapshot(s.userId);
  if (!s || !snap) return <Splash text={t("boot.starting")} />;
  const opening = roomId ? snap.rows.find((r) => r.id === roomId) : undefined; // tapped already: its screen at once
  return (
    <>
      <div className={"app" + (opening ? " room-open" : "")} inert={locked}>
        <BootSidebar userId={s.userId} />
        <main className="main wallpaper">
          {opening ? <RoomOpening row={opening} onBack={() => { location.hash = ""; }} /> : <div className="pill center">{t("main.pick")}</div>}
        </main>
      </div>
      {locked && <LockScreen />}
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
  start(s).then(() => { startNotifications(); startSearchIndex(); startCalls(); onCallAction((a) => void onNativeCall(a)); }, (e) => console.error("headless start failed", e));
}

if (isHeadless) headless();
else {
  if (!langChosen) skipNotes(); // a new install: nothing new to it
  createRoot(document.getElementById("root")!).render(langChosen ? <App /> : <LangPick />); // a new install picks its language first
  warmLazy();
}
