import { t } from "../../i18n.ts";
import type { Room } from "matrix-js-sdk";
import { Icon } from "../../icons.tsx";
import { HeadName, RoomAvatar } from "../common.tsx";
import { signalLevel, worseSignal } from "../../callView.ts";
import { Tile, type TileData } from "./Tile.tsx";

/** How good the connection is, as four bars: the worse of both ends. */
export function Signal({ level }: { level?: number }) {
  if (level === undefined) return null;
  return <span className="call-signal" data-level={level} role="img" aria-label={t("call.signal")}><i /><i /><i /><i /></span>;
}

/** The middle of a one-on-one call with no picture from the other side: their photo, name and status; ours in the corner when our camera is on. */
export function OneToOne({ room, them, mine, status, timer, mirror, stats }:
  { room: Room; them?: TileData; mine?: TileData; status: string; timer: boolean; mirror: boolean; stats: boolean }) {
  return (
    <div className="call-person">
      <div className="call-rings"><RoomAvatar room={room} size={150} /></div>
      <HeadName name={room.name} as="h2" />
      <p>{timer && <Signal level={worseSignal(signalLevel(them?.quality), signalLevel(mine?.quality))} />}<span>{status}</span></p>
      {them?.micOff && timer && <small><Icon name="micOff" size={14} /> {t("call.theirMicOff")}</small>}
      {mine?.video && <div className="call-own"><Tile room={room} t={mine} mirror={mirror} focused={false} stats={stats} /></div>}
    </div>
  );
}
