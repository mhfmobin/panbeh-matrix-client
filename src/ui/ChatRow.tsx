import { usePop } from "./motionHooks.ts";
import { memo } from "react";
import { Capacitor } from "@capacitor/core";
import { NotificationCountType, UserEvent, type Room } from "matrix-js-sdk";
import { t } from "../i18n.ts";
import { client, dmPeer, emoteMap } from "../matrix.ts";
import { isCallStart, useTick, useTyping, type RoomRow } from "../hooks.ts";
import { unreadCount } from "../chats.ts";
import { led, listTime, num } from "../logic.ts";
import { type SnapRow } from "../listSnapshot.ts";
import { Icon } from "../icons.tsx";
import { Avatar, bdi, Dots, formattedPlain, me, noticeText, previewText, roomAvatarMxc, senderName } from "./common.tsx";
import { EmoteText } from "./Emoji.tsx";
import { useRoomInCall } from "../call.ts";
import { Ticks } from "./Message.tsx";
import { useLongPress } from "./useLongPress.ts";

function OnlineDot({ room }: { room: Room }) {
  const peer = dmPeer(room);
  const u = peer ? client.getUser(peer) : null;
  useTick(client, [UserEvent.Presence]);
  return u?.presence === "online" ? <i className="online-dot" aria-label={t("seen.online")} /> : null;
}

/** What a row shows of its last message ("You: …", a group's "Sender: …"), and the custom emoji in it, code → mxc. */
export function lastPreview(row: RoomRow): { preview: string; emotes?: ReadonlyMap<string, string> } {
  const { last, kept } = row;
  if (row.invite) return { preview: t("room.invite") };
  if (kept) return { preview: kept.preview, emotes: kept.emotes && new Map(kept.emotes) };
  if (!last) return { preview: "" };
  if (isCallStart(last)) return { preview: "📞 " + noticeText(last) }; // names the caller itself
  const who = last.getSender() === me() ? t("common.you") : row.isDM ? "" : bdi(senderName(last).split(" ")[0]);
  return { preview: (who ? who + ": " : "") + previewText(last), emotes: formattedPlain(last.getContent())?.emotes };
}


export type ItemProps = { row: RoomRow | SnapRow; active: boolean; sig: unknown; onClick: () => void; onMenu: (x: number, y: number) => void };
export const nameOf = (r: RoomRow | SnapRow) => ("room" in r ? r.room.name : r.name);

/** What a row shows, worked out when the list renders: the SDK changes events and rooms in place, so the old props can't
 *  be compared with the new. Typing, presence and ticks re-render themselves. The callbacks are left out: they only use
 *  the row's id and setters. */
export function rowSig(r: RoomRow) {
  const l = r.last, k = r.kept;
  return [r.id, r.ts, r.unread, r.pinned, r.archived, r.marked, r.muted, r.invite, r.isDM, r.draft?.body,
    k?.lastId, k?.preview, k?.ticks, r.room.name, roomAvatarMxc(r.room), unreadCount(r.room, NotificationCountType.Highlight),
    l?.getId(), l?.status, l?.getType(), l?.isDecryptionFailure(), l?.isRedacted(), l?.replacingEventId(), l?.sender?.name].join("\u0000");
}
export const RoomItem = memo(RoomItemInner, (a, b) => a.active === b.active && a.sig === b.sig);

function RowView({ row, className, onClick, press, picked }: { row: RoomRow | SnapRow; className: string; onClick: () => void; press?: object; picked?: boolean }) {
  const live = "room" in row ? row : undefined, room = live?.room, last = live?.last, kept = live ? undefined : (row as SnapRow);
  let { preview, emotes } = live ? lastPreview(live) : { preview: kept!.preview, emotes: kept!.emotes && new Map(kept!.emotes) };
  const inCall = useRoomInCall(row.id);
  const typers = useTyping(room);
  const typing = row.invite ? [] : typers;
  if (typing.length) preview = row.isDM ? t("typing.dm") : t("typing.single", { a: bdi(typing[0].name.split(" ")[0]) });
  const draft = !typing.length && (live ? live.draft?.body.split("\n")[0] : kept!.draft);
  if (draft) { preview = draft; emotes = room && emoteMap(room); } // composer text: this room's emoji
  const mine = last && room && !row.invite && !isCallStart(last) && last.getSender() === me(); // sent/seen, like in the chat
  const saved = live ? live.kept?.ticks : !kept!.draft && kept!.ticks;
  const muted = !!row.muted;
  const mentioned = room ? row.unread > 0 && unreadCount(room, NotificationCountType.Highlight) > 0 : kept!.mention;
  const pop = usePop<HTMLSpanElement>(row.invite ? "!" : row.unread);
  return (
    <button className={className} data-room={row.id} onClick={onClick} {...press} {...(picked === undefined ? {} : { role: "checkbox", "aria-checked": picked })}>
      <span className="avatar-wrap"><Avatar mxc={room ? roomAvatarMxc(room) : kept!.avatar} name={nameOf(row)} id={row.id} size={52} />{room && row.isDM && !row.invite && <OnlineDot room={room} />}{inCall && !picked && <span className="call-mark" role="img" aria-label={t("call.ongoing")}><Icon name="phone" size={11} /></span>}{picked && <span className="pick-badge" aria-hidden><Icon name="check" size={12} /></span>}</span>
      <div className="room-item-body">
        <div className="room-item-top">
          <span className="room-name">{led(nameOf(row))}</span>
          {muted && <span className="room-muted" aria-label={t("chat.muted")}><Icon name="bellOff" size={14} /></span>}
          <span className={"room-time" + (row.pinned ? " pinned" : "")}>{row.pinned && <span className="pin-mark" role="img" aria-label={t("chat.pinned")}><Icon name="pin" size={13} /></span>}{mine ? <Ticks ev={last} room={room} /> : saved && <SavedTicks seen={saved === "seen"} />}{listTime(row.ts)}</span>
        </div>
        <div className="room-item-bottom">
          <span className={"room-preview" + (typing.length ? " typing" : "")}>{draft && <span className="draft">{t("sidebar.draft")} </span>}{typing.length ? preview : <EmoteText text={led(preview)} emotes={emotes} />}{typing.length > 0 && <Dots />}</span>
          {mentioned && <span className="badge">@</span>}
          {(row.unread > 0 || row.invite) ? <span ref={pop} className={"badge" + (muted ? " muted" : "")}>{row.invite ? "!" : num(row.unread)}</span>
            : row.marked && <span className={"badge dot" + (muted ? " muted" : "")} aria-label={t("folder.unread")} />}
        </div>
      </div>
    </button>
  );
}

/** A chat's row, live or as saved (until the client has loaded its cache): one component, so the live list takes the
 *  saved one's place without drawing a row again. */
function RoomItemInner({ row, active, onClick, onMenu }: ItemProps) {
  const { click, handlers } = useLongPress(row.invite ? undefined : onMenu);
  return <RowView row={row} className={"room-item" + (active && HILITE ? " active" : "")} onClick={click(onClick)} press={handlers} />;
}

/** The same row to choose from (new group, forward): no menu, no highlight. `picked` set makes it a checkbox with a tick on the avatar. */
function PickRowInner({ row, picked, onClick }: { row: RoomRow; picked?: boolean; onClick: () => void }) {
  return <RowView row={row} className="room-item" onClick={onClick} picked={picked} />;
}
export const PickRow = memo(PickRowInner, (a, b) => a.picked === b.picked && rowSig(a.row) === rowSig(b.row));

const SavedTicks = ({ seen }: { seen: boolean }) =>
  <span className={"tick" + (seen ? " read" : "")}><Icon name={seen ? "checks" : "check"} size={15} /></span>;


export const TOUCH = matchMedia("(hover: none), (pointer: coarse)").matches;
/** Phones show the open chat over the list: no accent fill on its row there, only the tap's ripple and press shade (desktop keeps it).
 *  iOS marks it, gray, as its split views do: an iPad shows both (on an iPhone no chat is open while the list shows) */
const HILITE = !TOUCH || Capacitor.getPlatform() === "ios";
