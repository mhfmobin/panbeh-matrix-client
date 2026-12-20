import { useEffect, useRef, useState } from "react";
import { call, useCall } from "../../call.ts";
import { useExit } from "../useDismiss.ts";
import { onPickSource, type ShareSource } from "../../desktop.ts";
import { Waiting, IncomingCall } from "./Incoming.tsx";
import { EndedCall } from "./Ended.tsx";
import { leavePip } from "./Tile.tsx";
import { SourcePicker } from "./panels.tsx";
import { CallScreen } from "./Group.tsx";

/** The incoming ring and the call screen; mounted once by the app shell. */
export function CallLayer() {
  const { active, incoming, ended } = useCall();
  const showing = !!active && !active.min;
  const [screenShown, screenClosing] = useExit(showing, 220);
  const lastActive = useRef(active);
  if (active) lastActive.current = active;
  useEffect(() => { if (showing || !active) void leavePip(); }, [showing, !active]); // back on the call screen, or it ended
  const [pick, setPick] = useState<{ sources: ShareSource[]; done: (id: string | null) => void } | null>(null);
  useEffect(() => onPickSource((sources) => new Promise((done) => setPick({ sources, done }))), []);
  if (incoming && !active) return <IncomingCall room={incoming.room} video={incoming.video} />;
  if (!active && ended && !ended.min) return <EndedCall e={ended} />;
  return <>
    {screenShown && lastActive.current && <CallScreen a={lastActive.current} closing={screenClosing} />}
    {active && incoming && <Waiting i={incoming} />}
    {pick && <SourcePicker sources={pick.sources} onDone={(id) => { pick.done(id); setPick(null); }} />}
  </>;
}
