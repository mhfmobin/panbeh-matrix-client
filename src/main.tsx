import "./strictCsp.ts"; // first: see the file
import "./polyfills.ts"; // before anything that loads matrix-js-sdk
import { langChosen, t } from "./i18n.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ClientEvent } from "matrix-js-sdk";
import { beforeStart, cancelAdd, client, finishOAuth, isAdding, isOAuthCallback, logout, pastFirstSync, recoveryState, savedSession, start } from "./matrix.ts";
import { startLastMessages, useTick } from "./hooks.ts";
import { onNotifyButton, startNotifications } from "./notify.ts";
import { startUnsentReads } from "./unsentReads.ts";
import { startSearchIndex } from "./searchIndex.ts";
import { startVoiceTextCleanup } from "./voiceTextStore.ts";
import { startAutoVoiceText } from "./ui/VoiceText.tsx";
import { startSendQueue } from "./sendQueue.ts";
import { watchStorage } from "./storageLost.ts";
import { isIOS, isHeadless, isNative, setSecure, onCallAction, onNotifyAction, onOpenLink, onOpenRoom, onShare, requestNotifyPermission, setBackgroundService } from "./native.ts";
import { onNativeCall, startCalls } from "./call.ts";
import { startBackButton } from "./back.ts";
import { drainLinks, handleIncomingLink } from "./openTarget.ts";
import { isDesktop, onDesktopLink } from "./desktop.ts";
import { parseMatrixHash } from "./uri.ts";
import { isMarkedUnread, setMarkedUnread, startUnreadRecount } from "./chats.ts";
import { startMotionWatch, whenStill } from "./motion.ts";
import { startWarm } from "./warm.ts";
import { LangPick, Login } from "./ui/Login.tsx";
import { Sidebar } from "./ui/Sidebar.tsx";
import { useRailUi } from "./layoutPref.ts";
import { loadSnapshot } from "./listSnapshot.ts";
import { Room, RoomOpening } from "./ui/Room.tsx";
import { SavedTimeline, useSaved } from "./ui/Saved.tsx";
import { FILL_MS } from "./ui/Timeline.tsx";
import { setOpening } from "./calm.ts";
import { chatClosed, startChatCache } from "./chatCache.ts";
import { ShareSheet } from "./ui/Forward.tsx";
import { shareInto } from "./drafts.ts";
import { NowPlaying } from "./ui/Voice.tsx";
import { Settings, UpdateBanner, applyPrefs, loadPrefs, notesAfterUpdate, setSettingsOpener, skipNotes, type View } from "./ui/Settings.tsx";
import { VerificationListener } from "./ui/Verify.tsx";
import { ScanLayer } from "./ui/ScanLink.tsx";
import { CallBar, CallLayer } from "./ui/Call.tsx";
import { alertDialog } from "./ui/dialog.tsx";
import { copyText, errText, toast } from "./ui/common.tsx";
import { Icon } from "./icons.tsx";
import { LockScreen } from "./ui/Lock.tsx";
import { lockConf, lockSeq, useLocked, useLockPhase } from "./lock.ts";

import "@fontsource-variable/vazirmatn";
import "./styles.css";
import "./ui/ripple.ts";

// a build's own typeface for the iOS app: fonts/<name>-<weight>.ttf, not in the repository (IOS.md)
if (isIOS) for (const [path, url] of Object.entries(import.meta.glob<string>("../fonts/*.{ttf,woff2}", { eager: true, query: "?url", import: "default" }))) {
  const weight = { Regular: "400", Medium: "500", Bold: "700", Heavy: "800 900" }[path.match(/-(\w+)\.\w+$/)?.[1] ?? "Regular"];
  document.fonts.add(new FontFace("Panbeh Own", `url("${url}")`, { weight, display: "block" }));
}

// the wallpaper's gradient is laid out on the screen's height, which the keyboard (or the emoji panel taking its place) doesn't change
const screenH = () => document.documentElement.style.setProperty("--screen-h", screen.height + "px");
screenH();
startMotionWatch();
addEventListener("resize", screenH); // rotation
import logo from "./logo.svg";

void setSecure(lockConf()?.secure ?? false); // at start; the Java side also reads its own copy before the first frame

if (isIOS) watchStorage();
beforeStart(startChatCache); // the background page's too
beforeStart(startUnreadRecount); // encrypted chats' counts, in both pages
beforeStart(() => startUnsentReads(client)); // in both pages too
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
  if (phase === "error") return <BootError error={bootError} />;
  return <Shell started={phase === "ready"} />;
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
  const ready = usable(roomId);
  // a chat's first screen (below) sliding in as the client gets ready: the real one takes its place once it has landed
  const [waits, setWaits] = useState<string | null>(null);
  const room = waits === roomId ? null : ready;
  // phones: a finger down on a chat starts building it off-screen, so the time until the tap lands (~0.1s) is already
  // spent on it. Dropped when the finger scrolls instead (pointercancel) or holds for the menu; it sends no read receipt.
  // Not on iOS: WebKit takes what appears under a finger for a hover menu and then sends no click, so the chat never opened.
  const [peek, setPeek] = useState<string | null>(null);
  useEffect(() => {
    if (isIOS) return;
    let t = 0;
    const down = (e: PointerEvent) => {
      const id = (e.target as Element).closest?.<HTMLElement>(".sidebar .room-item")?.dataset.room;
      if (!id || !matchMedia("(max-width: 700px)").matches) return;
      setPeek(id);
      setOpening(id);
      clearTimeout(t);
      t = window.setTimeout(drop, 600); // a long press (500ms) is the menu, not an open
    };
    const up = () => { clearTimeout(t); t = window.setTimeout(drop, 400); }; // its click comes next, if it was a tap
    // opened: dropped once it has slid in (below), not in the middle of the slide
    const drop = () => { if (location.hash.length < 2) { setPeek(null); setOpening(null); } };
    const cancel = () => { clearTimeout(t); setPeek(null); setOpening(null); };
    addEventListener("pointerdown", down, true);
    addEventListener("pointerup", up, true);
    addEventListener("pointercancel", cancel, true);
    return () => { cancel(); removeEventListener("pointerdown", down, true); removeEventListener("pointerup", up, true); removeEventListener("pointercancel", cancel, true); };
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
  // phones: one screenful of the chat (ui/Saved.tsx) is drawn off-screen while the finger is still down on it, so the slide
  // starts as it's lifted. built: the chat drawn so
  const [built, setBuilt] = useState<string | null>(null), [landed, setLanded] = useState(false);
  // tapped before the cache has loaded: the chat's screen at once, from the saved list
  const rowOf = (id?: string | null) => (id && (!synced || waits === id) ? loadSnapshot(client.getUserId()!)?.rows.find((r) => r.id === id) : undefined);
  const opening = rowOf(roomId);
  const lastRow = useRef(opening); // it slides away on back, as a chat does
  useEffect(() => {
    if (opening) { lastRow.current = opening; return; }
    if (!lastRow.current) return;
    const t = setTimeout(() => { lastRow.current = null as never; gone((n) => n + 1); }, roomId ? 0 : 350);
    return () => clearTimeout(t);
  }, [opening?.id]);
  const firstRow = opening ?? (phone && !shown && !roomId ? rowOf(peek) ?? lastRow.current : undefined);
  const here = !!(room || opening);
  useEffect(() => { // held for the slide only
    if (!opening) return setWaits(null);
    setWaits(opening.id);
    if (!landed) return;
    let dead = false;
    void whenStill().then(() => { if (!dead) setWaits(null); });
    return () => { dead = true; };
  }, [opening?.id, landed]);
  const [saved, taken] = useSaved(roomId ?? peek ?? lastRoom.current?.roomId ?? lastRow.current?.id, shown, phone);
  useEffect(() => { if (room) return () => chatClosed(room.roomId); }, [room?.roomId]);
  const slid = useRef(false); // in, or on its way: a chat opened from this one doesn't slide
  const slideIn = here && (!phone || slid.current || built === roomId);
  const target = here ? roomId! : phone ? peek : null;
  useEffect(() => {
    slid.current = slideIn;
    if (!target) return setBuilt(null);
    if (slideIn || built === target) return;
    const t0 = performance.now();
    let id = 0, seen = false;
    const next = () => { id = requestAnimationFrame(() => {
      if (seen || performance.now() - t0 > FILL_MS + 100) return setBuilt(target); // capped: nothing saved nor loaded of it
      // Virtuoso (a chat with nothing to draw ahead) keeps its list hidden until it has placed itself at the bottom: rows in
      // the DOM aren't enough. No timeline at all (an invite): nothing to wait for. One more frame: it's been painted.
      const list = document.querySelector<HTMLElement>('.main [data-testid="virtuoso-item-list"]');
      seen = list ? list.style.visibility !== "hidden" && list.childElementCount > 0 && !document.querySelector(".main [data-aiming]") : !!document.querySelector(".main .room") && !document.querySelector(".main .timeline-wrap, .main .saved-box");
      next();
    }); };
    next();
    return () => cancelAnimationFrame(id);
  }, [target, slideIn]);
  useLayoutEffect(() => {
    if (!slideIn) return;
    // the bars in their sliding look in the same frame the slide starts: added on the slide's start (motion.ts), it
    // restyled the whole page again in the slide's first frame
    if (phone) document.documentElement.classList.add("moving");
    let left = false;
    requestAnimationFrame(() => requestAnimationFrame(() => void whenStill().then(() => { if (!left) { setLanded(true); setPeek(null); setOpening(null); } })));
    return () => { left = true; setLanded(false); setPeek(null); setOpening(null); };
  }, [slideIn]);
  const locked = useLocked();
  const lockPhase = useLockPhase();
  const railUi = useRailUi(); // the spaces sidebar takes a column of its own
  const open = (id?: string) => { setRoomId(id); location.hash = id ?? ""; }; // at once: hashchange comes a task or two later

  return (
    <>
    <div className={"app" + (slideIn ? " room-open" : target ? " room-building" : "") + (railUi ? " with-rail" : "")} inert={locked}>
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
      <main className="main wallpaper" inert={!target && !!(shown || firstRow)}>
        {shown ? <Room key={shown.roomId + ":" + shareN} room={shown} peek={!room} onBack={() => open()} saved={saved?.id === shown.roomId ? saved : null} landed={landed} onTaken={() => taken(saved)} />
          : firstRow ? <RoomOpening key={firstRow.id} row={firstRow} saved={saved?.id === firstRow.id ? saved : null} onBack={() => open()} /> : <div className="pill center">{t("main.pick")}</div>}
        {saved && <SavedTimeline key={"saved:" + saved.id} saved={saved} reading={here && landed && roomId === saved.id} />}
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
    <div className="splash-logo"><i /><i /><img className="login-logo" src={logo} alt="" /></div>
    <div className="splash-name">{t("app.name")}</div>
    <div className="splash-bar"><i /></div>
    <span className="muted">{text}</span>
  </div>
);

/** The app couldn't start (the saved session is kept: see the effect above). The real message is in a box you can copy. */
const BootError = ({ error }: { error: unknown }) => (
  <div className="splash splash-err wallpaper">
    <div className="splash-logo"><img className="login-logo" src={logo} alt="" />
      <svg className="splash-badge" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" aria-hidden><circle cx="12" cy="12" r="12" fill="#e53935" stroke="none" /><path d="M12 6.5v7M12 17.5v.01" /></svg>
    </div>
    <h1>{t("boot.failed")}</h1>
    <p className="muted">{t("boot.failedHint")}</p>
    {error !== undefined && (
      <div className="boot-det">
        <span><b>{t("boot.details")}</b><code dir="auto">{errText(error)}</code></span>
        <button className="icon-btn" aria-label={t("common.copy")} onClick={() => copyText(errText(error)).then(() => toast(t("msg.copied")), () => {})}><Icon name="copy" size={18} /></button>
      </div>
    )}
    <button className="primary" onClick={() => location.reload()}><Icon name="reset" size={20} />{t("common.retry")}</button>
    <button className="danger" onClick={() => logout()}>{t("common.signOut")}</button>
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
