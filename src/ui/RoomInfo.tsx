import { t } from "../i18n.ts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { EventType, RelationType, RoomEvent, type MatrixEvent, type Room } from "matrix-js-sdk";
import { client, inMyPack, seenBy } from "../matrix.ts";
import { useTick } from "../hooks.ts";
import { num, shownCustomKey, stamp, whoTabs } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { Avatar } from "./common.tsx";
import { useSlider } from "./useSlider.ts";
import { UserProfile } from "./ChatInfo.tsx";
import { BottomSheet } from "./InfoFrame.tsx";
import { ReactionKey } from "./Emoji.tsx";
import { grab, shortcodeOf } from "./Message.tsx";

const PAGE = 40; // rows drawn at a time: a big group's whole list at once would stall the sheet

/** Who reacted to a message and, on my own, who has read it: a bottom sheet with tabs (all reactions, seen, each emoji).
 *  start: "all", "seen", or "k:" and an emoji, from holding its pill under the message. */
export function WhoSheet({ room, ev, start, onClose }: { room: Room; ev: MatrixEvent; start: string; onClose: () => void }) {
  useTick(room, [RoomEvent.Timeline, RoomEvent.Redaction]);
  const receipts = useTick(room, [RoomEvent.Receipt]);
  const [picked, setPicked] = useState<string>(start);
  const [limit, setLimit] = useState(PAGE);
  const [profile, setProfile] = useState<string | null>(null);
  const pill = useSlider<HTMLElement>();
  const body = useRef<HTMLDivElement>(null);
  const me = client.getUserId()!, mine = ev.getSender() === me;
  const seen = useMemo(() => (mine ? seenBy(room, ev) : []), [room, ev, mine, receipts]); // walks every member: not on a tab change
  const groups = (room.relations.getChildEventsForEvent(ev.getId()!, RelationType.Annotation, EventType.Reaction)?.getSortedAnnotationsByKey() ?? [])
    .map(([k, set]) => ({ k, evs: [...set].filter((e) => !e.isRedacted()) })).filter((g) => g.evs.length > 0);
  const { tabs, tab } = whoTabs(groups.map((g) => g.k), mine, picked);
  const height = useRef(0); // the sheet's, as a tab was tapped
  useLayoutEffect(() => {
    const sheet = body.current!.parentElement!, from = height.current, by = sheet.offsetHeight - from;
    body.current!.scrollTop = 0;
    if (from && by > 0 && !matchMedia("(prefers-reduced-motion: reduce)").matches) // a longer list: the sheet glides up to its new height
      sheet.animate(matchMedia("(min-width: 701px)").matches ? [{ height: from + "px" }, { height: from + by + "px" }] // centred: grows both ways
        : [{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    pill.current?.querySelector("button.on")?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: from ? "smooth" : "auto" });
  }, [tab]);

  const rows = tab === "seen"
    ? seen.map((s) => ({ key: s.userId, id: s.userId, ts: s.ts, end: <Icon name="checks" size={18} /> }))
    : groups.filter((g) => tab === "all" || tab === "k:" + g.k)
      .flatMap((g) => g.evs.map((e) => ({ key: e.getId()!, id: e.getSender()!, ts: e.getTs(), end: <ReactionKey k={g.k} ev={e} /> })))
      .sort((a, b) => +(b.id === me) - +(a.id === me)); // mine first (Telegram's); otherwise as they came
  // someone's custom emoji, shown here: right-clicking its pill used to offer it, but holding the pill opens this sheet now
  const custom = tab === "seen" ? null : shownCustomKey(groups.map((g) => g.k), tab);
  const customFrom = custom ? groups.find((g) => g.k === custom)!.evs[0] : undefined;
  const label = (k: string) => {
    if (k === "all") return <>{t("reactions.title")} {num(groups.reduce((n, g) => n + g.evs.length, 0))}</>;
    if (k === "seen") return <><Icon name="checks" size={16} /> {t("seen.tab")} {num(seen.length)}</>;
    const g = groups.find((x) => "k:" + x.k === k)!;
    return <><span className="who-key"><ReactionKey k={g.k} ev={g.evs[0]} /></span> {num(g.evs.length)}</>;
  };
  const pick = (k: string) => {
    // a shorter list keeps the sheet's height, or the tabs would drop away from under the finger
    const sheet = body.current!.parentElement!;
    height.current = sheet.offsetHeight;
    sheet.style.setProperty("--who-h", height.current + "px");
    setLimit(PAGE);
    setPicked(k);
  };
  const title = tab === "seen" ? t("msg.seenBy") : t("reactions.title");
  return (
    <>
      <BottomSheet className="who-sheet" label={title} title={tabs.length ? undefined : title} onClose={onClose}>
        {tabs.length > 0 && (
          <nav className="ti-tabs" role="tablist" data-pill ref={pill}>
            {tabs.map((k) => <button key={k} role="tab" aria-selected={k === tab} className={k === tab ? "on" : ""} onClick={() => pick(k)}>{label(k)}</button>)}
          </nav>
        )}
        <div className="who-body" ref={body} role={tabs.length ? "tabpanel" : undefined}
          onScroll={(e) => { const el = e.currentTarget; if (limit < rows.length && el.scrollHeight - el.scrollTop - el.clientHeight < 1200) setLimit(limit + PAGE); }}>
          {custom && !inMyPack(custom, "emoticon") && (
            <div className="ti-card who-add">
              <button className="ti-row" onClick={() => grab(shortcodeOf(customFrom) || "emoji", custom, "emoticon")}>
                <Icon name="plus" size={22} /><span><b>{t("reactions.addEmoji")}</b></span>
                <span className="ti-end who-key"><ReactionKey k={custom} ev={customFrom} /></span>
              </button>
            </div>
          )}
          {rows.length === 0 ? (
            <div className="who-empty"><i><Icon name={tab === "seen" ? "checks" : "smile"} size={30} /></i><p>{t(tab === "seen" ? "seen.none" : "reactions.none")}</p></div>
          ) : (
            <div className="ti-card">
              {rows.slice(0, limit).map(({ key, id, ts, end }) => {
                // someone who has left may no longer be a member: the profile we last saw, then their ID
                const m = room.getMember(id), u = m ? undefined : client.getUser(id), name = m?.name ?? u?.displayName ?? id;
                return (
                  <button key={key} className="ti-row" onClick={() => setProfile(id)}>
                    <span className="av-wrap"><Avatar mxc={m?.getMxcAvatarUrl() ?? u?.avatarUrl} name={name} id={id} size={42} /></span>
                    <span><b>{id === me ? t("common.you") : name}</b>{ts > 0 && <small>{stamp(ts)}</small>}</span>
                    <span className="ti-end who-key">{end}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </BottomSheet>
      {profile && <UserProfile userId={profile} room={room} onClose={() => setProfile(null)} onOpened={onClose} />}
    </>
  );
}
