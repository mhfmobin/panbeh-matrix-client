import { t } from "../i18n.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { MatrixEvent, type Room } from "matrix-js-sdk";
import { cancelScheduled, canSchedule, onScheduledChange, scheduledIn, scheduleMessage, sendScheduledNow, type Scheduled } from "../matrix.ts";
import { usePromise } from "../hooks.ts";
import { clampPick, earliestPick, formatMessage, num, scheduleDays, scheduleLabel, wheelHours, wheelMinutes } from "../logic.ts";
import { Icon } from "../icons.tsx";
import { errText, me, previewText, Sheet } from "./common.tsx";
import { alertDialog, confirmDialog } from "./dialog.tsx";

const ROW = 44;
const pad2 = (n: number) => num(n).padStart(2, num(0));

/** One snapping column: the row nearest the centre when scrolling settles is the value. */
function Wheel({ label, items, value, onChange }: { label: string; items: [number, string][]; value: number; onChange: (v: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const uid = useId();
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
    <div className="wheel" ref={ref} role="listbox" tabIndex={0} aria-label={label} aria-activedescendant={`${uid}-${idx}`} onKeyDown={onKey}>
      {items.map(([v, text], i) => (
        <div key={v} id={`${uid}-${i}`} role="option" aria-selected={i === idx} className={i === idx ? "on" : undefined} onClick={() => go(i)}>{text}</div>
      ))}
    </div>
  );
}

/** A Jalali day, hour and minute wheel for a message to go out; starts at the earliest allowed time unless `initial` is given. */
export function SchedulePicker({ initial, onPick, onClose }: { initial?: number; onPick: (ts: number) => void; onClose: () => void }) {
  const [at, setAt] = useState(() => clampPick(Math.floor((initial ?? earliestPick()) / 60_000) * 60_000));
  useEffect(() => { // the clock moves on: re-clamp, so a time that has come up (or midnight) pushes the selection forward
    const id = setInterval(() => setAt((a) => clampPick(a)), 30_000);
    return () => clearInterval(id);
  }, []);
  const days = scheduleDays().filter((d) => wheelHours(d.ts).length); // today drops out once the earliest pick is tomorrow
  const day = days.findLast((d) => d.ts <= at)?.ts ?? days[0].ts;
  const d = new Date(at), hour = d.getHours(), minute = d.getMinutes();
  const set = (ts: number) => setAt(clampPick(ts));
  return (
    <Sheet title={t("schedule.title")} onClose={onClose}>
      <div className="wheels">
        <Wheel label={t("schedule.day")} items={days.map((x) => [x.ts, x.label])} value={day} onChange={(v) => set(new Date(v).setHours(hour, minute))} />
        <div className="tpick" dir="ltr">
          <Wheel label={t("schedule.time")} items={wheelHours(day).map((h) => [h, pad2(h)])} value={hour} onChange={(h) => set(new Date(day).setHours(h, minute))} />
          <span className="colon">:</span>
          <Wheel label={t("schedule.minute")} items={wheelMinutes(day, hour).map((m) => [m, pad2(m)])} value={minute} onChange={(m) => set(new Date(day).setHours(hour, m))} />
        </div>
      </div>
      <button className="primary" onClick={() => onPick(at)}>{t("schedule.sendAt", { when: scheduleLabel(at) })}</button>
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

const preview = (s: Scheduled) =>
  s.content ? previewText(new MatrixEvent({ type: s.type, content: s.content, sender: me(), room_id: s.roomId })) : t("schedule.otherDevice");

/** Scheduled messages of a chat: send now, change (text and time), delete. */
export function ScheduledList({ room, list, onClose }: { room: Room; list: Scheduled[]; onClose: () => void }) {
  const [editing, setEditing] = useState<Scheduled | null>(null);
  const [busy, setBusy] = useState(false);
  const act = (fn: () => Promise<unknown>) => { setBusy(true); fn().catch((e) => alertDialog(errText(e))).finally(() => setBusy(false)); };
  useEffect(() => { if (!list.length && !editing) onClose(); }, [list.length]);
  if (editing) return <EditScheduled room={room} s={editing} onDone={() => setEditing(null)} />;
  return (
    <Sheet title={t("schedule.list", { count: list.length })} onClose={onClose}>
      <div className="scheduled-list">
        {list.map((s) => (
          <div key={s.id} className="scheduled-item">
            <small className="scheduled-when"><Icon name="clock" size={16} /> {scheduleLabel(s.sendAt)}</small>
            <p dir="auto" className={s.content ? undefined : "muted"}>{preview(s)}</p>
            <div className="scheduled-actions">
              <button className="row-btn" disabled={busy} onClick={() => act(() => sendScheduledNow(s.id))}><Icon name="send" size={16} /> {t("schedule.sendNow")}</button>
              {s.content && <button className="icon-btn" disabled={busy} title={t("common.edit")} aria-label={t("common.edit")} onClick={() => setEditing(s)}><Icon name="edit" size={18} /></button>}
              <button className="icon-btn" disabled={busy} title={t("common.delete")} aria-label={t("common.delete")}
                onClick={() => confirmDialog(t("schedule.deleteQ"), { danger: true }).then((y) => y && act(() => cancelScheduled(s.id)))}><Icon name="trash" size={18} /></button>
            </div>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

/** Change a scheduled message: the text (text messages) and the time. The new one is scheduled before the old one goes. */
function EditScheduled({ room, s, onDone }: { room: Room; s: Scheduled; onDone: () => void }) {
  const c = s.content!;
  const text = c.msgtype === "m.text" || c.msgtype === "m.emote" || c.msgtype === "m.notice";
  const [body, setBody] = useState(String(c.body ?? ""));
  const [picking, setPicking] = useState(!text);
  const [busy, setBusy] = useState(false);
  const save = async (sendAt: number) => {
    setBusy(true);
    try {
      let next = c;
      if (text && body.trim() !== c.body) {
        const html = formatMessage(body.trim(), []);
        next = { ...c, body: body.trim(), format: undefined, formatted_body: undefined, ...(html && { format: "org.matrix.custom.html", formatted_body: html.html }) };
        next = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined));
      }
      await scheduleMessage(room, next, sendAt, s.type);
      await cancelScheduled(s.id);
      onDone();
    } catch (e) { alertDialog(errText(e)); }
    setBusy(false);
  };
  if (picking) return <SchedulePicker initial={s.sendAt} onPick={(ts) => void save(ts)} onClose={text ? () => setPicking(false) : onDone} />;
  return (
    <Sheet title={t("schedule.editTitle")} onClose={onDone}>
      <textarea className="send-caption" rows={4} dir="auto" value={body} onChange={(e) => setBody(e.target.value)} aria-label={t("composer.text")} />
      <p className="muted">{scheduleLabel(s.sendAt)}</p>
      <button disabled={busy} onClick={() => setPicking(true)}><Icon name="clock" size={18} /> {t("schedule.changeTime")}</button>
      <button className="primary" disabled={busy || !body.trim()} onClick={() => void save(s.sendAt)}>{t("common.save")}</button>
    </Sheet>
  );
}
