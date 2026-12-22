import { t } from "../i18n.ts";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { EventType, type IPublicRoomsChunkRoom, type Room } from "matrix-js-sdk";
import { addToSpace, client, createChat, findDM, openDM } from "../matrix.ts";
import { aliasLocalpart, profileGap, supportsRestricted, viewChain } from "../logic.ts";
import { usePromise } from "../hooks.ts";
import { Icon, type IconName } from "../icons.tsx";
import { Avatar, errText, me, toast } from "./common.tsx";
import { Bar, FramePage, FrameStack, Scroll, type FrameNav } from "./InfoFrame.tsx";
import { Card, SelectRow, SwitchRow } from "./Settings.tsx";
import { alertDialog, confirmDialog, editAvatar } from "./dialog.tsx";
import { openScanner } from "./ScanLink.tsx";
import { useDismiss } from "./useDismiss.ts";
import { MemberStep, PeopleCard, PersonRow, SearchPill, usePeople, type Person } from "./People.tsx";
export type { Person };

type View = "new" | "group" | "group-2" | "space" | "space-2" | "join";
const PARENT: Partial<Record<View, View>> = { "group-2": "group", "space-2": "space" };

/** The pencil button; it opens the new-chat pages (a stack like Settings').
 *  `onOpen(id, true)` = a space: shown as a folder, not opened as a chat. */
export function NewChat({ activeSpace, onOpen, request }: { activeSpace?: string; onOpen: (roomId: string, space: boolean) => void;
  /** Opened from elsewhere (the spaces sidebar's +) straight at a new space or joining one; `n` counts the asks. */
  request?: { first: "new" | "space" | "join"; n: number } }) {
  const [open, setOpen] = useState<false | "new" | "space" | "join">(false);
  useEffect(() => { if (request?.n) setOpen(request.first); }, [request?.n]);
  return (
    <>
      <button className="fab" onClick={() => setOpen("new")} aria-label={t("new.chat")} title={t("new.chat")}><Icon name="pencil" size={24} /></button>
      {open && <NewStack activeSpace={activeSpace} first={open === "new" ? undefined : open} onClose={() => setOpen(false)} onOpen={onOpen} />}
    </>
  );
}

/** Spaces I may add rooms to. */
export const addableSpaces = () => client.getRooms().filter((r) => r.isSpaceRoom() && r.getMyMembership() === "join" &&
  r.currentState.maySendStateEvent(EventType.SpaceChild, me()));

export type ChatDraft = { kind: "group" | "space"; picked: Person[]; name: string; topic: string; avatar: File | null; isPublic: boolean; alias: string; encrypted: boolean; parent: string; spaceJoin: boolean };
export const newDraft = (kind: ChatDraft["kind"], parent: string): ChatDraft =>
  ({ kind, picked: [], name: "", topic: "", avatar: null, isPublic: false, alias: "", encrypted: true, parent, spaceJoin: true });

function NewStack({ activeSpace, first, onClose, onOpen }: { activeSpace?: string; first?: "space" | "join"; onClose: () => void; onOpen: (roomId: string, space: boolean) => void }) {
  const [view, setView] = useState<View>(first ?? "new");
  const [closing, close] = useDismiss(onClose, 300);
  const [handoff, setHandoff] = useState(false);
  // all group/space state lives here, so going 2 → 1 → 2 keeps everything
  const [draft, setDraft] = useState(() => newDraft(first === "space" ? "space" : "group", ""));
  const chain = viewChain(view, PARENT, "new");
  const start = (kind: ChatDraft["kind"]) => {
    // the open folder only if I may add rooms to it: otherwise the picker hides it, yet it would still be used
    setDraft(newDraft(kind, addableSpaces().some((s) => s.roomId === activeSpace) ? activeSpace! : ""));
    setView(kind);
  };
  // a chat slides in over these pages on a phone (styles.css: .handoff), not after them with the list showing between; a space lands on the list
  const done = (id: string, space = false) => { setHandoff(!space); close(); onOpen(id, space); };
  const render = (v: View, back: () => void) => {
    const nav: FrameNav = { back };
    if (v === "group" || v === "space") return <MembersPage draft={draft} setDraft={setDraft} nav={nav} onNext={() => setView(`${v}-2`)} />;
    if (v === "group-2" || v === "space-2") return <DetailsPage draft={draft} setDraft={setDraft} nav={nav} onEditMembers={back} onDone={(id) => done(id, draft.kind === "space")} />;
    if (v === "join") return <JoinChat nav={nav} onDone={done} />;
    return <NewDM nav={nav} start={start} go={setView} onDone={done} />;
  };
  return (
    <FrameStack closing={closing} className={handoff ? "st handoff" : "st"} onOutside={close}>
      {chain.map((v, i) => (
        <FramePage key={v} top={i === chain.length - 1} first={i === 0} onBack={i === 0 ? close : () => setView(PARENT[v] ?? "new")}>
          {(back) => render(v, back)}
        </FramePage>
      ))}
    </FrameStack>
  );
}

/** A private chat with someone, made only after their profile is found: a user who isn't there is told so (no empty room nobody can join),
 *  one who can't be checked is asked about. `ask`: what to ask even when they're found. Null = no chat made. */
export async function startDM(userId: string, ask?: string): Promise<string | null> {
  const existing = findDM(userId);
  if (existing) return existing;
  let q = ask;
  try { await client.getProfileInfo(userId); } catch (e) {
    if (profileGap(e) === "missing") { alertDialog(t("dm.missing", { id: userId })); return null; }
    q = t("dm.unchecked", { id: userId, server: userId.slice(userId.indexOf(":") + 1) });
  }
  if (q && !(await confirmDialog(q, { ok: t("dm.anyway") }))) return null;
  return openDM(userId);
}

function NewDM({ nav, start, go, onDone }: { nav: FrameNav; start: (k: ChatDraft["kind"]) => void; go: (v: View) => void; onDone: (roomId: string, space?: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const { list, empty } = usePeople(q, []);
  const pick = (p: Person) => {
    if (busy) return;
    setBusy(true);
    startDM(p.userId).then((id) => (id ? onDone(id) : setBusy(false)), (e) => { alertDialog(errText(e)); setBusy(false); });
  };
  const action = (icon: IconName, c: string, label: string, onClick: () => void) => (
    <button className="ti-row st-main" onClick={onClick}><i className="nc-icon" style={{ "--c": c } as CSSProperties}><Icon name={icon} size={19} /></i><span><b>{label}</b></span></button>
  );
  return (
    <>
      <Bar nav={nav} title={t("new.dm")} centred />
      <Scroll>
        <fieldset className="st-sub nc-lock" disabled={busy}>
          {busy && <p className="ti-note">{t("new.creatingChat")}</p>}
          <SearchPill value={q} onChange={setQ} placeholder={t("new.userPlaceholder")} autoFocus />
          {!q.trim() && (
            <div className="ti-card">
              {action("group", "#2f8cf5", t("new.group"), () => start("group"))}
              {action("space", "#f5902f", t("new.space"), () => start("space"))}
              {action("link", "#14a3a3", t("new.join"), () => go("join"))}
              {action("camera", "#8e61e8", t("scan.title"), () => openScanner(onDone))}
            </div>
          )}
          <PeopleCard q={q} list={list} empty={empty} onPick={pick} />
        </fieldset>
        <div className="ti-gap" />
      </Scroll>
    </>
  );
}

// ---------- new group / space ----------

export function MembersPage({ draft, setDraft, nav, onNext }: { draft: ChatDraft; setDraft: (d: ChatDraft) => void; nav: FrameNav; onNext: () => void }) {
  return (
    <>
      <Bar nav={nav} title={draft.kind === "space" ? t("new.space") : t("new.group")} centred />
      <Scroll>
        <div className="st-sub"><MemberStep picked={draft.picked} setPicked={(picked) => setDraft({ ...draft, picked })} placeholder={t("new.addWho")} /></div>
        <div className="nc-fab-gap" />
      </Scroll>
      <button className="fab" onClick={onNext} aria-label={t("common.next")} title={t("common.next")}><Icon name="arrowr" size={26} /></button>
    </>
  );
}

export function DetailsPage({ draft, setDraft, nav, onEditMembers, onDone }: { draft: ChatDraft; setDraft: (d: ChatDraft) => void; nav: FrameNav; onEditMembers: () => void; onDone: (roomId: string) => void }) {
  const { kind, name, topic, isPublic, alias, encrypted, parent, spaceJoin } = draft;
  const up = (p: Partial<ChatDraft>) => setDraft({ ...draft, ...p });
  const spaces = addableSpaces();
  // the room gets the server's default version, which must know the "restricted" join rule
  const caps = usePromise(useMemo(() => client.getCapabilities().catch(() => undefined), []));
  const canRestrict = !!parent && !isPublic && supportsRestricted(caps?.["m.room_versions"]?.default);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const preview = useObjectUrl(draft.avatar);
  const form = useId();
  const err = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (error) err.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [error]); // it sits below the members

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const id = await createChat({
        kind, name: name.trim(), topic: topic.trim(), avatar: draft.avatar, invite: draft.picked.map((p) => p.userId),
        encrypted, alias: isPublic ? alias.trim() : undefined, restrictTo: canRestrict && spaceJoin ? parent : undefined,
      });
      // the room exists now: a failure here mustn't look like the whole thing failed, or a retry makes a duplicate
      if (parent) await addToSpace(parent, id).catch(() => toast(t("new.notAddedToSpace")));
      onDone(id);
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  }

  return (
    <>
      <Bar nav={nav} title={kind === "space" ? t("new.space") : t("new.group")} centred />
      <Scroll>
        <form id={form} className="st-sub" onSubmit={submit}>
          <div className="ti-card">
            <div className="ti-row nc-name">
              <label className="avatar-pick" title={t("new.pickPhoto")}>
                <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void editAvatar(f).then((a) => a && up({ avatar: a })); }} />
                {preview ? <img src={preview} alt="" /> : <Icon name="camera" size={26} />}
              </label>
              <input className="nc-in" value={name} onChange={(e) => up({ name: e.target.value })} placeholder={kind === "space" ? t("new.spaceName") : t("new.groupName")} aria-label={t("new.name")} required autoFocus />
            </div>
          </div>
          <div className="ti-card"><div className="ti-row"><input className="nc-in" value={topic} onChange={(e) => up({ topic: e.target.value })} placeholder={t("new.topic")} aria-label={t("new.topic")} /></div></div>

          <Card hint={t("new.publicHint")}>
            <SwitchRow title={t("new.public")} checked={isPublic} onChange={(on) => up({ isPublic: on, encrypted: !on, alias: on && !alias ? aliasLocalpart(name) : alias })} />
            {isPublic && (
              <div className="ti-row nc-alias">
                <div className="alias-input" dir="ltr">
                  <span>#</span>
                  <input value={alias} onChange={(e) => up({ alias: e.target.value.replace(/[\s:#]/g, "") })} placeholder="address" aria-label="address" required />
                  <span>:{client.getDomain()}</span>
                </div>
              </div>
            )}
          </Card>
          {kind === "group" && <Card hint={t("new.e2eeHint")}><SwitchRow title={t("new.e2ee")} checked={encrypted} onChange={(on) => up({ encrypted: on })} /></Card>}
          {spaces.length > 0 && (
            <Card hint={parent ? t("new.inSpaceHint") : undefined}>
              <SelectRow title={t("new.inSpace")} value={parent} options={[["", t("common.none")], ...spaces.map((s): [string, string] => [s.roomId, s.name])]} onChange={(v) => up({ parent: v })} />
            </Card>
          )}
          {canRestrict && <Card hint={t("new.spaceMembersJoinHint")}><SwitchRow title={t("new.spaceMembersJoin")} checked={spaceJoin} onChange={(on) => up({ spaceJoin: on })} /></Card>}

          {draft.picked.length > 0 && (
            <>
              <h3 className="st-h">{t("new.membersN", { count: draft.picked.length })}</h3>
              <div className="ti-card">{draft.picked.map((p) => <PersonRow key={p.userId} p={p} onClick={onEditMembers} />)}</div>
            </>
          )}
          {error && <p ref={err} className="ti-note error">{error}</p>}
        </form>
        <div className="nc-fab-gap" />
      </Scroll>
      <button className="fab" type="submit" form={form} disabled={busy} aria-label={kind === "space" ? t("new.createSpace") : t("new.createGroup")} title={kind === "space" ? t("new.createSpace") : t("new.createGroup")}>
        {busy ? <span className="spinner" /> : <Icon name="check" size={26} />}
      </button>
    </>
  );
}

function useObjectUrl(file: File | null) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file) { setUrl(undefined); return; }
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url;
}

// ---------- join by address / directory ----------

/** Joins; a room that refuses (knock-only or invite-only) gets an offer to ask to be let in. Null = not joined, already told. */
export async function joinOrKnock(idOrAlias: string, via?: string[]): Promise<Room | null> {
  try {
    return await client.joinRoom(idOrAlias, { viaServers: via });
  } catch (e) {
    if ((e as { errcode?: string })?.errcode !== "M_FORBIDDEN") alertDialog(errText(e));
    else if (await confirmDialog(t("new.knockQ"))) {
      try {
        await client.knockRoom(idOrAlias, { viaServers: via });
        alertDialog(t("new.knockSent"));
      } catch (e2) { alertDialog((e2 as { errcode?: string }).errcode === "M_FORBIDDEN" ? t("new.noKnock") : errText(e2)); }
    }
    return null;
  }
}

function JoinChat({ nav, onDone }: { nav: FrameNav; onDone: (roomId: string, space: boolean) => void }) {
  const [q, setQ] = useState("");
  const [rooms, setRooms] = useState<IPublicRoomsChunkRoom[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      const term = q.trim();
      client.publicRooms({ limit: 30, filter: term && !/^[#!]/.test(term) ? { generic_search_term: term } : undefined })
        .then((r) => live && setRooms(r.chunk), () => live && setRooms([]));
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  const join = (idOrAlias: string, space = false) => {
    setBusy(true);
    joinOrKnock(idOrAlias).then((r) => (r ? onDone(r.roomId, space || r.isSpaceRoom()) : setBusy(false)));
  };
  const joined = (id: string) => client.getRoom(id)?.getMyMembership() === "join";
  const address = /^[#!]\S+:\S+$/.test(q.trim());

  return (
    <>
      <Bar nav={nav} title={t("new.join")} centred />
      <Scroll>
        <form className="st-sub" onSubmit={(e) => { e.preventDefault(); if (address) join(q.trim()); }}>
          <SearchPill value={q} onChange={setQ} placeholder={t("new.roomPlaceholder")} autoFocus />
          {address && <button type="button" className="primary" disabled={busy} onClick={() => join(q.trim())}>{t("new.joinAddr")} <bdi dir="ltr">{q.trim()}</bdi></button>}
          {!address && rooms?.length === 0 && <p className="ti-note">{t("new.noPublic")}</p>}
          {!address && !!rooms?.length && (
            <div className="ti-card">
              {rooms.map((r) => (
                <button key={r.room_id} type="button" className="ti-row st-acc" disabled={busy} onClick={() => (joined(r.room_id) ? onDone(r.room_id, r.room_type === "m.space") : join(r.room_id, r.room_type === "m.space"))}>
                  <Avatar mxc={r.avatar_url} name={r.name ?? r.canonical_alias ?? r.room_id} id={r.room_id} size={42} />
                  <span>
                    <b>{r.name ?? r.canonical_alias ?? r.room_id}</b>
                    <small>{r.canonical_alias && <bdi dir="ltr">{r.canonical_alias}</bdi>} · {t("room.members", { count: r.num_joined_members })}</small>
                  </span>
                  <em>{joined(r.room_id) ? t("common.open") : t("invite.join")}</em>
                </button>
              ))}
            </div>
          )}
        </form>
        <div className="ti-gap" />
      </Scroll>
    </>
  );
}
