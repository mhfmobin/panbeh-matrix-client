import { t } from "../../i18n.ts";
import { useEffect, useMemo } from "react";
import { type Room } from "matrix-js-sdk";
import { call, loadDevices, setDevice, setNoiseSuppression } from "../../call.ts";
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

/** Everyone in a group call: name, hand, mic, connection. */
export function People({ room, tiles }: { room: Room; tiles: TileData[] }) {
  const people = tiles.filter((p) => !p.screen).sort((x, y) => Number(!!y.hand) - Number(!!x.hand)); // hands first, like a queue
  return <div className="call-people">{people.map((p) => {
    const m = room.getMember(p.userId);
    return (
      <div key={p.key}>
        <Avatar mxc={m?.getMxcAvatarUrl()} name={m?.name ?? p.userId} id={p.userId} size={32} />
        <span>{p.local ? t("common.you") : m?.name ?? p.userId}{p.quality && QUALITY[p.quality] && <small>{QUALITY[p.quality]}</small>}</span>
        {p.hand && <span aria-label={t("call.handUp")}>🖐️</span>}
        {p.micOff && <Icon name="micOff" size={16} />}
      </div>
    );
  })}</div>;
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

export const ROUTE_LABELS: Record<AudioRoute["kind"], string> = { earpiece: t("route.earpiece"), speaker: t("call.speaker"), wired: t("route.wired"), bluetooth: t("route.bluetooth") };
export const ROUTE_ICONS: Record<AudioRoute["kind"], IconName> = { earpiece: "phone", speaker: "speaker", wired: "headphones", bluetooth: "bluetooth" };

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
