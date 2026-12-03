import { t } from "../i18n.ts";
import { useState } from "react";
import { EventType, RelationType, RoomEvent, type MatrixEvent, type Room } from "matrix-js-sdk";
import { client, seenBy } from "../matrix.ts";
import { useTick } from "../hooks.ts";
import { num, stamp } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { Avatar, Sheet } from "./common.tsx";
import { useSlider } from "./useSlider.ts";
import { UserProfile } from "./ChatInfo.tsx";
import { ReactionKey } from "./Emoji.tsx";

/** Who has read one of my messages, and when. */
export function SeenBy({ room, ev, onClose }: { room: Room; ev: MatrixEvent; onClose: () => void }) {
  useTick(client, [RoomEvent.Receipt]);
  const seen = seenBy(room, ev);
  const [profile, setProfile] = useState<string | null>(null);
  return (
    <Sheet title={t("msg.seenBy")} onClose={onClose}>
      {seen.length === 0 && <p className="muted">{t("seen.none")}</p>}
      {seen.map(({ userId, member, ts }) => (
        <button key={userId} className="user-row" onClick={() => setProfile(userId)}>
          <Avatar mxc={member?.getMxcAvatarUrl()} name={member?.name ?? userId} id={userId} size={42} />
          <span><b>{member?.name ?? userId}</b>{ts > 0 && <small>{stamp(ts)}</small>}</span>
          <Icon name="checks" size={18} />
        </button>
      ))}
      {profile && <UserProfile userId={profile} room={room} onClose={() => setProfile(null)} onOpened={onClose} />}
    </Sheet>
  );
}

/** Who reacted to a message, with what; one tab per emoji when there are several. */
export function ReactedBy({ room, ev, onClose }: { room: Room; ev: MatrixEvent; onClose: () => void }) {
  useTick(client, [RoomEvent.Timeline, RoomEvent.Redaction]);
  const [key, setKey] = useState<string | null>(null); // null = all
  const pill = useSlider<HTMLDivElement>();
  const [profile, setProfile] = useState<string | null>(null);
  const groups = (room.relations.getChildEventsForEvent(ev.getId()!, RelationType.Annotation, EventType.Reaction)
    ?.getSortedAnnotationsByKey() ?? []).filter(([, set]) => set.size > 0);
  const rows = groups.filter(([k]) => key === null || k === key)
    .flatMap(([k, set]) => [...set].filter((e) => !e.isRedacted()).map((e) => ({ k, e })));
  return (
    <Sheet title={t("reactions.title")} onClose={onClose}>
      {groups.length > 1 && (
        <div className="segmented reacted-tabs" data-pill ref={pill}>
          <button className={key === null ? "on" : ""} onClick={() => setKey(null)}>{t("folder.all")} {num(groups.reduce((n, [, set]) => n + set.size, 0))}</button>
          {groups.map(([k, set]) => <button key={k} className={key === k ? "on" : ""} onClick={() => setKey(k)}><ReactionKey k={k} ev={[...set][0]} /> {num(set.size)}</button>)}
        </div>
      )}
      {rows.length === 0 && <p className="muted">{t("reactions.none")}</p>}
      {rows.map(({ k, e }) => {
        const id = e.getSender()!, m = room.getMember(id);
        return (
          <button key={e.getId()} className="user-row" onClick={() => setProfile(id)}>
            <Avatar mxc={m?.getMxcAvatarUrl()} name={m?.name ?? id} id={id} size={42} />
            <span><b>{m?.name ?? id}</b><small>{stamp(e.getTs())}</small></span>
            <span className="reacted-key"><ReactionKey k={k} ev={e} /></span>
          </button>
        );
      })}
      {profile && <UserProfile userId={profile} room={room} onClose={() => setProfile(null)} onOpened={onClose} />}
    </Sheet>
  );
}
