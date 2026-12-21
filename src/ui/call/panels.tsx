import { ROUTE_ICONS, ROUTE_LABELS } from "./parts.tsx";
import { t } from "../../i18n.ts";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type Room } from "matrix-js-sdk";
import { canBoost, loadDevices, setDevice, setNoiseSuppression, setVolume, volumeOf } from "../../call.ts";
import { peopleOrder } from "../../callView.ts";
import { BottomSheet } from "../InfoFrame.tsx";
import { usePromise } from "../../hooks.ts";
import { num } from "../../logic.ts";
import { type AudioRoute } from "../../native.ts";
import { type ShareSource } from "../../desktop.ts";
import { pushBack } from "../../back.ts";
import { Icon, type IconName } from "../../icons.tsx";
import { Avatar, Select } from "../common.tsx";
import { run } from "./parts.tsx";
import { TileData } from "./Tile.tsx";
import { QUALITY } from "./Group.tsx";

/** Desktop (Windows/X11): which screen or window to share. */
export function SourcePicker({ sources, onDone }: { sources: ShareSource[]; onDone: (id: string | null) => void }) {
  useEffect(() => pushBack(() => onDone(null)), [onDone]);
  const screens = sources.filter((s) => s.id.startsWith("screen:")), windows = sources.filter((s) => !s.id.startsWith("screen:"));
  const grid = (list: ShareSource[]) => (
    <div className="source-grid">
      {list.map((s) => (
        <button key={s.id} onClick={() => onDone(s.id)}><img src={s.thumb} alt="" /><span>{s.name}</span></button>
      ))}
    </div>
  );
  return (
    <div className="source-picker" role="dialog" aria-label={t("call.share")} onClick={() => onDone(null)}>
      <div onClick={(e) => e.stopPropagation()}>
        <h3>{t("call.shareWhat")}</h3>
        {screens.length > 0 && <><h4>{t("call.screens")}</h4>{grid(screens)}</>}
        {windows.length > 0 && <><h4>{t("call.windows")}</h4>{grid(windows)}</>}
        <button className="source-cancel" onClick={() => onDone(null)}>{t("common.dismiss")}</button>
      </div>
    </div>
  );
}

const wideQ = window.matchMedia("(min-width: 1000px)");
export const useWide = () => useSyncExternalStore((cb) => { wideQ.addEventListener("change", cb); return () => wideQ.removeEventListener("change", cb); }, () => wideQ.matches);

/** Everyone in a group call: hands in the order they went up, then who is speaking, then name. Tap someone: pin them, set their volume.
 *  A bottom sheet on a phone, a side panel (the call narrows) on a wide window. */
export function People({ room, tiles, pin, onPin, onClose }: { room: Room; tiles: TileData[]; pin?: string; onPin: (key: string | undefined) => void; onClose: () => void }) {
  const wide = useWide();
  const [open, setOpen] = useState<string>();
  const [, redraw] = useState(0);
  const speaking = (list: TileData[]) => new Set(list.filter((p) => p.speaking).map((p) => p.key));
  const latest = useRef(tiles);
  latest.current = tiles;
  const [sampled, setSampled] = useState(() => speaking(tiles)); // the order follows who speaks at most every 2 s
  useEffect(() => { const id = setInterval(() => setSampled(speaking(latest.current)), 2000); return () => clearInterval(id); }, []);
  const people = tiles.filter((p) => !p.screen);
  const nameOf = (p: TileData) => p.local ? t("common.you") : room.getMember(p.userId)?.name ?? p.userId;
  const order = peopleOrder(people.map((p) => ({ key: p.key, name: nameOf(p), hand: p.handAt, speaking: sampled.has(p.key) })));
  const byKey = new Map(people.map((p) => [p.key, p]));
  const queue = people.filter((p) => p.handAt !== undefined).sort((x, y) => x.handAt! - y.handAt!).map((p) => p.key);
  const max = canBoost() ? 200 : 100;
  const list = <div className="call-people">{order.map((k) => {
    const p = byKey.get(k)!, m = room.getMember(p.userId), n = queue.indexOf(k) + 1, sel = open === k && !p.local;
    return (
      <div key={k} className={"call-prow" + (sel ? " open" : "")}>
        <button className="call-pmain" disabled={p.local} aria-expanded={p.local ? undefined : sel} onClick={() => setOpen(sel ? undefined : k)}>
          <Avatar mxc={m?.getMxcAvatarUrl()} name={m?.name ?? p.userId} id={p.userId} size={36} />
          <span className="call-pname"><bdi>{nameOf(p)}</bdi>{p.quality && QUALITY[p.quality] && <small>{QUALITY[p.quality]}</small>}</span>
          {n > 0 && <span className="call-pnum" aria-label={t("call.handUp")}>🖐️ {num(n)}</span>}
          {p.micOff && <Icon name="micOff" size={18} />}
        </button>
        {sel && (
          <div className="call-pdetail">
            <button className={"call-ppin" + (pin === k ? " on" : "")} onClick={() => { onPin(pin === k ? undefined : k); if (!wide) onClose(); }}>{pin === k ? t("call.unpinPerson") : t("call.pinPerson")}</button>
            <label><span>{t("call.volume")}</span>
              <input type="range" min={0} max={max} step={5} value={Math.round(volumeOf(p.userId) * 100)} aria-valuetext={num(Math.round(volumeOf(p.userId) * 100)) + "%"}
                onChange={(e) => { setVolume(p.userId, Number(e.target.value) / 100); redraw((x) => x + 1); }} />
              <bdi>{num(Math.round(volumeOf(p.userId) * 100))}%</bdi></label>
          </div>
        )}
      </div>
    );
  })}</div>;
  if (!wide) return <BottomSheet label={t("call.participants")} title={t("call.participants")} className="call-people-sheet" onClose={onClose}>{list}</BottomSheet>;
  return <aside className="call-people-side" aria-label={t("call.participants")} onClick={(e) => e.stopPropagation()}>
    <header><b>{t("call.participants")}</b><button className="icon-btn" onClick={onClose} aria-label={t("common.dismiss")}><Icon name="close" /></button></header>
    {list}
  </aside>;
}

const DEVICE_KINDS: [MediaDeviceKind, string][] = [["audioinput", t("call.mic")], ["videoinput", t("composer.camera")], ["audiooutput", t("call.speaker")]];
const canPickOutput = "setSinkId" in HTMLMediaElement.prototype;

/** Desktop/web: which mic, camera and speaker the call uses (remembered for later calls), and noise suppression. */
export function Devices() {
  const devices = usePromise(useMemo(() => navigator.mediaDevices.enumerateDevices(), []));
  const d = loadDevices();
  return <>
    {DEVICE_KINDS.map(([kind, label]) => {
      const list = devices?.filter((x) => x.kind === kind && x.deviceId) ?? [];
      if (!list.length || (kind === "audiooutput" && !canPickOutput)) return null;
      return (
        <label key={kind}>{label}
          <Select value={d[kind] ?? ""} onChange={(v) => run(setDevice(kind, v))}
            options={[...(d[kind] ? [] : [["", t("call.systemDefault")] as [string, string]]), ...list.map((x, i): [string, string] => [x.deviceId, x.label || `${label} ${num(i + 1)}`])]} />
        </label>
      );
    })}
    <label className="switch-row"><span>{t("call.noise")}</span>
      <input type="checkbox" role="switch" checked={d.noiseSuppression ?? true} onChange={(e) => run(setNoiseSuppression(e.target.checked))} /></label>
  </>;
}

/** Android: where call audio goes. */
export function Routes({ routes, current, onPick }: { routes: AudioRoute[]; current: number; onPick: (r: AudioRoute) => void }) {
  return <>{routes.map((r) => (
    <button key={r.id} className={r.id === current ? "on" : ""} onClick={() => onPick(r)} aria-pressed={r.id === current}>
      <Icon name={ROUTE_ICONS[r.kind]} />
      {r.kind === "bluetooth" && r.name ? r.name : ROUTE_LABELS[r.kind]}
      {r.id === current && <Icon name="check" size={18} />}
    </button>
  ))}</>;
}
