import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EventType, MatrixEvent, type Room } from "matrix-js-sdk";
import { cancelScheduled, canSchedule, onScheduledChange, scheduledIn, scheduleMessage, sendScheduledNow, type Scheduled } from "../matrix.ts";
import { usePromise } from "../hooks.ts";
import { clampPick, clock, earliestPick, groupScheduled, num, scheduleDays, scheduleLabel, wheelHours, wheelMinutes } from "../logic.ts";
import { rtl, t } from "../i18n.ts";
import { Body, copyMessages } from "./Message.tsx";
import { MessageMenu } from "./MessageMenu.tsx";
import { useLongPress } from "./useLongPress.ts";
import { errText, me, previewText, Sheet } from "./common.tsx";
import { alertDialog, confirmDialog } from "./dialog.tsx";

const ROW = 44;
const pad2 = (n: number) => num(n).padStart(2, num(0));

/** One snapping column: the row nearest the centre when scrolling settles is the value. */
function Wheel({ label, items, value, onChange }: { label: string; items: [number, string][]; value: number; onChange: (v: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const idx = Math.max(0, items.findIndex(([v]) => v === value));
  const key = items.map(([v]) => v).join();
  const latest = useRef({ items, onChange, idx });
  latest.current = { items, onChange, idx };
  useLayoutEffect(() => { ref.current!.scrollTop = idx * ROW; }, [idx, key]); // follows the value and rebuilt lists
  useEffect(() => {
    const el = ref.current!;
    const settle = () => {
      const { items, onChange, idx } = latest.current;
      const i = Math.min(items.length - 1, Math.max(0, Math.round(el.scrollTop / ROW)));
      if (i !== idx) onChange(items[i][0]);
    };
    let timer: ReturnType<typeof setTimeout>;
    const ev = "onscrollend" in window ? "scrollend" : "scroll";
    const on = ev === "scroll" ? () => { clearTimeout(timer); timer = setTimeout(settle, 120); } : settle;
    el.addEventListener(ev, on);
    return () => { el.removeEventListener(ev, on); clearTimeout(timer); };
  }, []);
  const go = (i: number) => ref.current!.scrollTo({ top: Math.min(items.length - 1, Math.max(0, i)) * ROW, behavior: "smooth" });
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    go(Math.round(ref.current!.scrollTop / ROW) + (e.key === "ArrowDown" ? 1 : -1));
  };
  return (
    <div className="wheel" ref={ref} role="spinbutton" tabIndex={0} aria-label={label} aria-valuenow={idx} aria-valuemin={0} aria-valuemax={items.length - 1} aria-valuetext={items[idx]?.[1]} onKeyDown={onKey}>
      {items.map(([v, text], i) => (
        <div key={v} aria-hidden className={i === idx ? "on" : undefined} onClick={() => go(i)}>{text}</div>
      ))}
    </div>
  );
}

/** A Jalali day, hour and minute wheel for a message to go out; starts at the earliest allowed time unless `initial` is given. */
export function SchedulePicker({ initial, onPick, onClose }: { initial?: number; onPick: (ts: number) => void; onClose: () => void }) {
  const [state, setAt] = useState(() => clampPick(Math.floor((initial ?? earliestPick()) / 60_000) * 60_000));
  useEffect(() => { // the clock moves on: re-clamp, so a time that has come up (or midnight) pushes the selection forward
    const id = setInterval(() => setAt((a) => clampPick(a)), 30_000);
    return () => clearInterval(id);
  }, []);
  const days = scheduleDays().filter((d) => wheelHours(d.ts).length); // today drops out once the earliest pick is tomorrow
  const at = clampPick(state); // the lists below use the live clock, so the shown value is clamped on every render too
  const day = days.findLast((d) => d.ts <= at)?.ts ?? days[0].ts;
  const d = new Date(at), hour = d.getHours(), minute = d.getMinutes();
  const set = (ts: number) => setAt(clampPick(ts));
  return (
    <Sheet title={t("schedule.title")} onClose={onClose}>
      <div className="wheels">
        <Wheel label={t("schedule.day")} items={days.map((x) => [x.ts, x.label])} value={day} onChange={(v) => set(new Date(v).setHours(hour, minute))} />
        <div className="tpick" dir="ltr">
          <Wheel label={t("schedule.hour")} items={wheelHours(day).map((h) => [h, pad2(h)])} value={hour} onChange={(h) => set(new Date(day).setHours(h, minute))} />
          <span className="colon">:</span>
          <Wheel label={t("schedule.minute")} items={wheelMinutes(day, hour).map((m) => [m, pad2(m)])} value={minute} onChange={(m) => set(new Date(day).setHours(hour, m))} />
        </div>
      </div>
      <button className="primary" onClick={() => onPick(clampPick(at))}>{t("schedule.sendAt", { when: scheduleLabel(at) })}</button>
    </Sheet>
  );
}

/** The room's scheduled messages, kept fresh: re-read when ours change and when the next one is due to go out. */
export function useScheduled(room: Room) {
  const ok = usePromise(canSchedule());
  const [list, setList] = useState<Scheduled[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => onScheduledChange(() => setTick((t) => t + 1)), []);
  useEffect(() => {
    if (!ok) return;
    let live = true;
    scheduledIn(room.roomId).then((l) => { if (live) setList(l); }, () => {});
    return () => { live = false; };
  }, [ok, room.roomId, tick]);
  useEffect(() => { // once the next one has gone out, it leaves the list
    const next = list[0]?.sendAt;
    if (!next) return;
    const t = setTimeout(() => setTick((x) => x + 1), Math.min(2 ** 31 - 1, Math.max(0, next - Date.now()) + 3000));
    return () => clearTimeout(t);
  }, [list]);
  return { ok: !!ok, list };
}

/** The synthetic event a scheduled message is shown (and edited) as. */
export const scheduledEvent = (s: Scheduled) =>
  new MatrixEvent({ type: s.type, content: s.content ?? {}, sender: me(), room_id: s.roomId, event_id: "~scheduled:" + s.id, origin_server_ts: s.sendAt });

const SHOWN = ["m.text", "m.emote", "m.notice", "m.image", "m.file", "m.location"]; // what Body renders here; the rest gets the muted line
const TEXT = ["m.text", "m.emote", "m.notice"];
const noop = () => {};

function SchedBubble({ room, s, first, last, onEdit }: { room: Room; s: Scheduled; first: boolean; last: boolean; onEdit: (s: Scheduled, ev: MatrixEvent) => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [picking, setPicking] = useState(false);
  const press = useLongPress((x, y) => setMenu((m) => m ?? { x, y }));
  const c = s.content, ev = useMemo(() => scheduledEvent(s), [s]);
  const shown = !!c && (s.type === EventType.Sticker || SHOWN.includes(String(c.msgtype)));
  const media = !!c && (c.msgtype === "m.image" || s.type === EventType.Sticker);
  const body = typeof c?.body === "string" && c.body && s.type !== EventType.Sticker ? c.body : "";
  const act = (fn: () => Promise<unknown>) => void fn().catch((e) => alertDialog(errText(e)));
  const reschedule = (ts: number) => act(async () => { await scheduleMessage(room, c!, ts, s.type); await cancelScheduled(s.id); });
  return (
    <>
    <div className={`msg mine${first ? " first" : ""}${last ? " last" : ""}`} {...press.handlers}
      onClick={(e) => press.click(() => setMenu((m) => m ?? { x: e.clientX, y: e.clientY }))()}>
      <div className="msg-col">
        <div className={"bubble" + (media ? " media" : "")} dir="auto">
          {shown ? <Body ev={ev} room={room} onView={noop} onUser={noop} />
            : <p className="msg-text muted">{c ? previewText(ev) : t("schedule.otherDevice")}</p>}
          <span className="msg-meta" dir={rtl ? "rtl" : "ltr"}><span>{clock(s.sendAt)}</span></span>
        </div>
      </div>
    </div>
      {menu && <MessageMenu {...menu} noReactions mine={[]} onReact={noop} onMore={noop} onClose={() => setMenu(null)} items={[
        { icon: "send", label: t("schedule.sendNow"), run: () => act(() => sendScheduledNow(s.id)) },
        !!c && { icon: "calendar", label: t("schedule.changeTime"), run: () => setPicking(true) },
        !!c && TEXT.includes(String(c.msgtype)) && { icon: "edit", label: t("msg.edit"), run: () => onEdit(s, ev) },
        body && { icon: "copy", label: t("common.copy"), run: () => void copyMessages(body) },
        { icon: "trash", label: t("common.delete"), danger: true, run: () => void confirmDialog(t("schedule.deleteQ"), { danger: true }).then((y) => y && act(() => cancelScheduled(s.id))) },
      ]} />}
      {picking && <SchedulePicker initial={s.sendAt} onPick={(ts) => { setPicking(false); reschedule(ts); }} onClose={() => setPicking(false)} />}
    </>
  );
}

/** A room's scheduled messages as a chat of our own bubbles under day chips; tap or hold one for its menu. */
export function ScheduledView({ room, list, onEdit }: { room: Room; list: Scheduled[]; onEdit: (s: Scheduled, ev: MatrixEvent) => void }) {
  return (
    <div className="sched-view">
      {list.length === 0 && <div className="pill sched-empty">{t("schedule.empty")}</div>}
      {groupScheduled(list).map((g) => (
        <div key={g.day} className="row">
          <div className="pill day">{g.label}</div>
          {g.items.map((s, i) => <SchedBubble key={s.id} room={room} s={s} first={i === 0} last={i === g.items.length - 1} onEdit={onEdit} />)}
        </div>
      ))}
    </div>
  );
}
