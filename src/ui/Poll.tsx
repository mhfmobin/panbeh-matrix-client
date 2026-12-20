import { t } from "../i18n.ts";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { M_POLL_END, M_POLL_KIND_DISCLOSED, M_POLL_KIND_UNDISCLOSED, M_POLL_RESPONSE, M_POLL_START, PollEvent, type MatrixEvent, type Poll, type Room } from "matrix-js-sdk";
import { PollStartEvent } from "matrix-js-sdk/lib/extensible_events_v1/PollStartEvent.js";
import { PollResponseEvent } from "matrix-js-sdk/lib/extensible_events_v1/PollResponseEvent.js";
import { PollEndEvent } from "matrix-js-sdk/lib/extensible_events_v1/PollEndEvent.js";
import { client } from "../matrix.ts";
import { usePromise, useTick } from "../hooks.ts";
import { dropEmptyRow, moveItem, num, POLL_MAX, pollMaxPicks, pollRows, tallyPoll } from "../logic.ts";
import { Icon, type IconName } from "../icons.tsx";
import { errText, me, parsePoll } from "./common.tsx";
import { BottomSheet } from "./InfoFrame.tsx";
import { alertDialog, confirmDialog } from "./dialog.tsx";

// ponytail: Matrix has no anonymous polls; votes stay signed events, so this only asks clients (ours) not to show names
const ANONYMOUS = "ir.panbeh.poll.anonymous";

// Poll.getResponses() resolves to undefined if a fetch is already running (e.g. the row remounted while scrolling),
// so every PollBody for a poll shares the first call's promise
const responses = new WeakMap<Poll, ReturnType<Poll["getResponses"]>>();
const responsesOf = (poll: Poll) => {
  if (!responses.has(poll)) {
    const p = poll.getResponses();
    p.catch(() => responses.delete(poll)); // retry on next render
    responses.set(poll, p);
  }
  return responses.get(poll)!;
};

/** New poll, or (edit) a replacement for one nobody has voted on yet. Sent with the unstable types, which every client reads.
 *  `head` places the ready «Create» button, so the sheet and the edit page each put it in their own header. */
export function PollEditor({ room, threadId, edit, onDone, head, autoFocus, dirty }: { room: Room; threadId: string | null; edit?: MatrixEvent; onDone: () => void; head: (create: ReactNode) => ReactNode; autoFocus?: boolean; dirty?: { current: boolean } }) {
  const old = edit ? parsePoll(edit) : null;
  const [question, setQuestion] = useState(old?.question.text ?? "");
  const nextId = useRef(0);
  const row = (text: string) => ({ id: nextId.current++, text }); // stable keys, so focus stays put when a row is removed
  const [items, setItems] = useState(() => { // the last row is always a blank one to type into
    const r = old ? old.answers.map((a) => a.text) : [];
    return (r.length < POLL_MAX ? [...r, ...(r.length ? [""] : ["", ""])] : r).map(row);
  });
  const rows = items.map((x) => x.text);
  const [multi, setMulti] = useState((old?.maxSelections ?? 1) > 1);
  const [picked, setPicked] = useState<number | null>(old && old.maxSelections > 1 && old.maxSelections < old.answers.length ? old.maxSelections : null);
  const [hidden, setHidden] = useState(!!old && M_POLL_KIND_UNDISCLOSED.matches(old.rawKind));
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<{ i: number; dy: number } | null>(null);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const y0 = useRef(0);
  const focusAt = useRef<number | null>(null);
  useEffect(() => { if (focusAt.current !== null) inputs.current[focusAt.current]?.focus(); focusAt.current = null; }, [items]);
  const opts = rows.map((a) => a.trim()).filter(Boolean);
  const picks = pollMaxPicks(opts.length, picked);
  const now = JSON.stringify([question.trim(), opts, multi ? picks : 1, hidden]);
  const initial = useRef(now);
  if (dirty) dirty.current = now !== initial.current;

  async function submit() {
    setBusy(true);
    const kind = (hidden ? M_POLL_KIND_UNDISCLOSED : M_POLL_KIND_DISCLOSED).name;
    const keepAnon = edit?.getContent()[ANONYMOUS]; // the form has no anonymous switch, but an edit keeps what the poll had
    const content = { ...PollStartEvent.from(question.trim(), opts, kind, multi ? picks : 1).serialize().content, ...(keepAnon && { [ANONYMOUS]: true }) };
    try {
      if (edit) await client.sendEvent(room.roomId, M_POLL_START.name as never, {
        ...content, "m.new_content": content, "m.relates_to": { rel_type: "m.replace", event_id: edit.getId()! },
      } as never);
      else await client.sendEvent(room.roomId, threadId, M_POLL_START.name as never, content as never);
      onDone();
    } catch (err) {
      alertDialog(errText(err));
      setBusy(false);
    }
  }

  const drop = (i: number, to: number) => setItems((r) => { // the blank last row stays last: it has no grip action and nothing lands below it
    const last = r[r.length - 1].text === "" && r.length < POLL_MAX ? r.length - 2 : r.length - 1;
    return i > last ? r : moveItem(r, i, Math.min(Math.max(to, 0), last));
  });
  const grip = (i: number) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => { e.currentTarget.setPointerCapture(e.pointerId); y0.current = e.clientY; setDrag({ i, dy: 0 }); },
    onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => { if (drag?.i === i) setDrag({ i, dy: e.clientY - y0.current }); },
    onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (drag?.i !== i) return;
      drop(i, i + Math.round(drag.dy / (e.currentTarget.closest(".pe-opt") as HTMLElement).offsetHeight));
      setDrag(null);
    },
    onPointerCancel: () => setDrag(null),
    onKeyDown: (e: React.KeyboardEvent) => { if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); drop(i, i + (e.key === "ArrowUp" ? -1 : 1)); } },
  });
  const create = <button type="button" className="pe-create" disabled={busy || !question.trim() || opts.length < 2} onClick={submit}>{edit ? t("common.save") : t("poll.create")}</button>;
  const tile = (c: string, icon: IconName) => <i className="st-sq" style={{ "--c": c } as CSSProperties}><Icon name={icon} size={19} /></i>;
  return (
    <div className="pe">
      {head(create)}
      <section className="pe-card">
        <h3>{t("poll.question")}</h3>
        <input className="pe-in" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={t("poll.ask")} aria-label={t("poll.question")} dir={question ? "auto" : undefined} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); inputs.current[0]?.focus(); } }} autoFocus={autoFocus} />
      </section>
      <section className="pe-card">
        <h3>{t("poll.options")}</h3>
        {items.map(({ id, text: a }, i) => (
          <div key={id} className={"pe-opt" + (drag?.i === i ? " drag" : "")} style={drag?.i === i ? { translate: `0 ${drag.dy}px` } : undefined}>
            <button type="button" className="pe-grip" disabled={!a && i === rows.length - 1 && rows.length < POLL_MAX} aria-label={t("poll.reorder")} {...grip(i)}><Icon name="list" size={20} /></button>
            <input ref={(el) => { inputs.current[i] = el; }} className="pe-in" value={a} dir={a ? "auto" : undefined} placeholder={t("poll.option", { n: num(i + 1) })} aria-label={t("poll.option", { n: num(i + 1) })}
              onChange={(e) => setItems((r) => pollRows(rows, i, e.target.value).map((text, k) => (k < r.length ? { ...r[k], text } : row(text))))}
              onBlur={() => setItems((r) => (dropEmptyRow(r.map((x) => x.text), i).length < r.length ? r.filter((_, k) => k !== i) : r))}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); inputs.current[i + 1]?.focus(); } if (e.key === "Backspace" && !a && i > 0) { e.preventDefault(); const n = dropEmptyRow(rows, i); if (n === rows) inputs.current[i - 1]?.focus(); else { focusAt.current = i - 1; setItems((r) => r.filter((_, k) => k !== i)); } } }} />
          </div>
        ))}
        {rows.length < POLL_MAX && (
          <button type="button" className="pe-add" onClick={() => { focusAt.current = rows.length; setItems((r) => [...r, row("")]); }}>
            <i className="pe-plus"><Icon name="plus" size={18} /></i>{t("poll.addOptionRow")}
          </button>
        )}
      </section>
      {opts.length < POLL_MAX && <p className="pe-note">{t("poll.moreLeft", { count: POLL_MAX - opts.length })}</p>}
      <section className="pe-card">
        <h3>{t("poll.settings")}</h3>
        <label className="pe-row">{tile("#f5a623", "checks")}<span><b>{t("poll.multi")}</b><small>{t("poll.multiHint")}</small></span>
          <input type="checkbox" role="switch" checked={multi} onChange={(e) => setMulti(e.target.checked)} /></label>
        {multi && (
          <div className="pe-row pe-step"><span><b>{t("poll.maxPicks", { count: num(picks) })}</b></span>
            <button type="button" className="icon-btn" aria-label={t("poll.fewer")} disabled={picks <= 2} onClick={() => setPicked(pollMaxPicks(opts.length, picks - 1))}><Icon name="minus" size={18} /></button>
            <button type="button" className="icon-btn" aria-label={t("poll.more")} disabled={picks >= opts.length} onClick={() => setPicked(pollMaxPicks(opts.length, picks + 1))}><Icon name="plus" size={18} /></button>
          </div>
        )}
        <label className="pe-row">{tile("#8e5cf0", "lock")}<span><b>{t("poll.hidden")}</b><small>{t("poll.hiddenHint")}</small></span>
          <input type="checkbox" role="switch" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /></label>
      </section>
    </div>
  );
}

export function PollEditPage({ room, edit, onClose }: { room: Room; edit: MatrixEvent; onClose: () => void }) {
  const dirty = useRef(false);
  const title = t("poll.editTitle");
  return (
    <BottomSheet className="poll-sheet" label={title} onClose={onClose}
      guard={() => !dirty.current ? null : confirmDialog(t("poll.discardQ"), { ok: t("edit.discard"), danger: true })}>
      <PollEditor room={room} threadId={null} edit={edit} onDone={onClose} dirty={dirty} head={(c) => <div className="pe-head"><b>{title}</b>{c}</div>} />
    </BottomSheet>
  );
}

export function PollBody({ ev, room }: { ev: MatrixEvent; room: Room }) {
  useTick(room, [PollEvent.New]); // the SDK builds the Poll after (decrypting) the start event
  const poll = room.polls.get(ev.getId()!);
  useTick(poll, [PollEvent.Responses, PollEvent.End, PollEvent.Update]);
  const rels = usePromise(useMemo(() => (poll ? responsesOf(poll) : null), [poll]));
  const [pending, setPending] = useState<{ answers: string[]; at: number } | null>(null);
  const [editing, setEditing] = useState(false);

  const p = parsePoll(ev);
  if (!p) return <p className="msg-text muted">{t("poll.invalid")}</p>;
  const ids = p.answers.map((a) => a.id);
  const max = Math.max(1, p.maxSelections);
  const votes = (rels?.getRelations() ?? []).map((r) => {
    const c = r.getContent();
    return { sender: r.getSender()!, ts: r.getTs(), answers: (c[M_POLL_RESPONSE.name] ?? c[M_POLL_RESPONSE.altName])?.answers };
  });
  const { voters, picks } = tallyPoll(votes, ids, max);
  // my vote shows right away; the server's copy takes over once any new response arrives
  const mine = pending && pending.at === votes.length ? pending.answers : picks.get(me()) ?? [];
  const ended = !!poll?.isEnded;
  const undisclosed = M_POLL_KIND_UNDISCLOSED.matches(p.rawKind);
  const anonymous = !!ev.getContent()[ANONYMOUS];
  const results = ended || (!undisclosed && mine.length > 0);
  const total = picks.size;
  const top = Math.max(...ids.map((id) => voters.get(id)!.length));
  const name = (id: string) => room.getMember(id)?.name ?? id;

  function vote(id: string) {
    if (ended || !poll) return;
    const next = mine.includes(id) ? mine.filter((x) => x !== id) : max === 1 ? [id] : [...mine, id].slice(-max);
    setPending({ answers: next, at: votes.length });
    // empty selection = a spoiled vote (MSC3381): a second tap on your only pick takes the vote back
    client.sendEvent(room.roomId, M_POLL_RESPONSE.name as never, PollResponseEvent.from(next, poll.pollId).serialize().content as never)
      .catch((e) => { setPending(null); alertDialog(errText(e)); });
  }

  const canEnd = !!poll && !ended && (ev.getSender() === me() || room.currentState.maySendRedactionForEvent(ev, me()));
  const canEdit = !!rels && !ended && total === 0 && votes.length === 0 && ev.getSender() === me();
  const end = async () => {
    if (!(await confirmDialog(t("poll.endQ")))) return;
    client.sendEvent(room.roomId, M_POLL_END.name as never, PollEndEvent.from(poll!.pollId, "The poll has ended").serialize().content as never)
      .catch((e) => alertDialog(errText(e)));
  };

  return (
    // the bubble toggles its action bar on click; voting shouldn't
    <div className="poll" onClick={(e) => e.stopPropagation()}>
      <b className="poll-q" dir="auto">{p.question.text}</b>
      <small className="poll-kind">
        {ended ? t("poll.ended") : [undisclosed ? t("poll.hidden") : t("poll.poll"), anonymous && t("poll.anon"), max > 1 && t("poll.multi")].filter(Boolean).join(" · ")}
      </small>
      {p.answers.map((a) => {
        const who = voters.get(a.id)!;
        const pct = total ? Math.round((who.length / total) * 100) : 0;
        const on = mine.includes(a.id);
        return (
          <button key={a.id} className={"poll-opt" + (on ? " on" : "") + (ended && who.length && who.length === top ? " win" : "")}
            disabled={ended || !poll} onClick={() => vote(a.id)} title={results && !anonymous && who.length ? who.map(name).join(t("list.sep")) : undefined}>
            <span className={"poll-mark" + (max > 1 ? " square" : "")}>{on && <Icon name="check" size={13} />}</span>
            <span className="poll-text" dir="auto">{a.text}</span>
            {results && <span className="poll-pct">{t("poll.pct", { n: pct })}</span>}
            {results && <span className="poll-bar" style={{ width: pct + "%" }} />}
          </button>
        );
      })}
      <div className="poll-foot">
        <span>{total ? t("poll.votes", { count: total }) : t("poll.noVotes")}</span>
        {canEdit && <button onClick={() => setEditing(true)}>{t("msg.edit")}</button>}
        {canEnd && <button onClick={end}>{t("poll.end")}</button>}
      </div>
      {/* portal: a fixed sheet inside the virtualized bubble would be clipped and catch its clicks */}
      {editing && createPortal(<PollEditPage room={room} edit={ev} onClose={() => setEditing(false)} />, document.body)}
    </div>
  );
}
