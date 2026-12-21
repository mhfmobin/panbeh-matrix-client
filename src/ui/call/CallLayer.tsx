import { useEffect, useRef, useState } from "react";
import { isDirect } from "../../matrix.ts";
import { t } from "../../i18n.ts";
import { myMedia, toggleMic, useCall } from "../../call.ts";
import { useExit } from "../useDismiss.ts";
import { nativeKeepScreenOn, isNative } from "../../native.ts";
import { onPickSource, type ShareSource } from "../../desktop.ts";
import { Waiting, IncomingCall } from "./Incoming.tsx";
import { EndedCall } from "./Ended.tsx";
import { leavePip } from "./Tile.tsx";
import { SourcePicker } from "./panels.tsx";
import { CallScreen } from "./Group.tsx";
import { JoinCall } from "./JoinCall.tsx";

/** The incoming ring and the call screen; mounted once by the app shell. */
export function CallLayer() {
  const { active, incoming, ended, joining } = useCall();
  const showing = !!active && !active.min;
  const [screenShown, screenClosing] = useExit(showing, 220);
  const lastActive = useRef(active);
  if (active) lastActive.current = active;
  useEffect(() => { if (showing || !active) void leavePip(); }, [showing, !active]); // back on the call screen, or it ended
  const awake = showing && !!active && (active.video || myMedia(active).cam || !isDirect(active.room));
  useEffect(() => { // screen stays on with video or in a group; Wake Lock on the web
    if (!awake) return;
    if (isNative) { nativeKeepScreenOn(true); return () => nativeKeepScreenOn(false); }
    let lock: WakeLockSentinel | undefined, dead = false;
    const take = () => { if (!dead && document.visibilityState === "visible") navigator.wakeLock?.request("screen").then((l) => { lock = l; }, () => {}); };
    take();
    document.addEventListener("visibilitychange", take);
    return () => { dead = true; document.removeEventListener("visibilitychange", take); void lock?.release(); };
  }, [awake]);
  useEffect(() => { // M mutes, V is the camera button; not while typing, not with Ctrl/Alt/Meta
    if (!showing) return;
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.ctrlKey || e.altKey || e.metaKey || e.repeat || el.closest?.("input, textarea, select, [contenteditable]")) return;
      if (e.code === "KeyM") { e.preventDefault(); void toggleMic(); }
      else if (e.code === "KeyV") { e.preventDefault(); document.querySelector<HTMLElement>(`.call-row [aria-label="${t("composer.camera")}"]`)?.click(); }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [showing]);
  const [pick, setPick] = useState<{ sources: ShareSource[]; done: (id: string | null) => void } | null>(null);
  useEffect(() => onPickSource((sources) => new Promise((done) => setPick({ sources, done }))), []);
  if (incoming && !active) return <IncomingCall room={incoming.room} video={incoming.video} />;
  if (!active && ended && !ended.min) return <EndedCall e={ended} />;
  return <>
    {screenShown && lastActive.current && <CallScreen a={lastActive.current} closing={screenClosing} />}
    {joining && !active && <JoinCall room={joining} />}
    {active && incoming && <Waiting i={incoming} />}
    {pick && <SourcePicker sources={pick.sources} onDone={(id) => { pick.done(id); setPick(null); }} />}
  </>;
}
