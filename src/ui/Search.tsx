import { t } from "../i18n.ts";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { EventTimeline, EventType, KnownMembership, MatrixEvent, type Room } from "matrix-js-sdk";
import { client, isCached, isEncrypted, mediaUrl, searchOlder, searchServer } from "../matrix.ts";
import { isMessage, usePromise } from "../hooks.ts";
import { backfill, backfillDone, indexOn, searchIndex } from "../searchIndex.ts";
import { cachedVoiceText, searchVoiceTexts } from "../voiceTextStore.ts";
import { hashtagsOf, listTime, matchRange, matchRanges, mediaKind, normalize, soleHashtag, stamp, type MediaKind } from "../logic.ts";
import { Avatar, bdi, isGroupChat, previewText, RoomAvatar, senderMember, senderName } from "./common.tsx";
import { Icon, type IconName } from "../icons.tsx";
import { Ticks } from "./Message.tsx";

/** A search result waiting for its room to open; `requestJump` also pings an already-open Room. */
export const pendingJump = { current: null as { roomId: string; eventId: string } | null };
export function requestJump(roomId: string, eventId: string) {
  pendingJump.current = { roomId, eventId };
  window.dispatchEvent(new Event("panbeh-jump"));
}

const MIN = 2;
const byNewest = (a: MatrixEvent, b: MatrixEvent) => b.getTs() - a.getTs();
/** Deduped by event id, newest first. */
const merge = (evs: MatrixEvent[]) => {
  const seen = new Set<string>();
  return evs.filter((e) => !seen.has(e.getId()!) && seen.add(e.getId()!)).sort(byNewest);
};

/** Loaded messages containing the term (main timeline and loaded threads), newest first. */
export function scanLoaded(room: Room, term: string): MatrixEvent[] {
  const t = normalize(term.trim());
  const evs = [...room.getLiveTimeline().getEvents(), ...room.getThreads().flatMap((th) => th.liveTimeline.getEvents())];
  return merge(evs.filter((e) => isMessage(e) && normalize(previewText(e)).includes(t)));
}

/** Voice messages whose text (voiceTextStore.ts) contains the term, newest first: the loaded message where there is one. */
async function voiceHits(term: string, roomId?: string): Promise<MatrixEvent[]> {
  const found = await searchVoiceTexts(term, roomId).catch(() => []);
  return found.flatMap((v) => {
    const loaded = client.getRoom(v.roomId)?.findEventById(v.id);
    if (loaded) return loaded.isRedacted() ? [] : [loaded];
    return [new MatrixEvent({
      event_id: v.id, room_id: v.roomId, sender: v.sender, origin_server_ts: v.ts, type: EventType.RoomMessage,
      content: { msgtype: "m.audio", body: "", "org.matrix.msc3245.voice": {}, ...(v.root && { "m.relates_to": { rel_type: "m.thread", event_id: v.root } }) }, // so it opens in its thread
    })];
  });
}

/** A result's line: a voice message's saved text in place of "Voice message". */
const resultText = (ev: MatrixEvent) => {
  const said = ev.getContent().msgtype === "m.audio" && cachedVoiceText(ev.getId()!)?.text;
  return said ? "🎤 " + said : previewText(ev);
};

function ResultRow({ ev, term, tag, onClick }: { ev: MatrixEvent; term: string; tag?: boolean; onClick: () => void }) {
  const text = resultText(ev);
  const hit = matchRange(text, term.trim());
  const name = senderName(ev);
  return (
    <button className="user-row result-row" onClick={onClick}>
      <Avatar mxc={senderMember(ev)?.getMxcAvatarUrl()} name={name} id={ev.getSender()!} size={42} />
      <span>
        <b>{name}{tag && <span className="result-thread">🧵 {t("search.inThread")}</span>}</b>
        <small dir="auto">
          {!hit ? text : <>{text.slice(0, hit[0])}<mark>{text.slice(...hit)}</mark>{text.slice(hit[1])}</>}
        </small>
      </span>
      <small>{stamp(ev.getTs())}</small>
    </button>
  );
}

const KIND_ICON: Record<MediaKind, IconName> = { media: "image", file: "file", audio: "mic", link: "link" };

/** A thumbnail already on the device (session or media cache), else null: nothing is downloaded, and encrypted media is never decrypted for it. */
function useCachedThumb(ev: MatrixEvent) {
  const [p, setP] = useState<Promise<string> | null>(null);
  useEffect(() => {
    const c = ev.getContent(), tn = c.info?.thumbnail_url;
    if (!["m.image", "m.video"].includes(c.msgtype ?? "")) return;
    const tries: [Parameters<typeof isCached>[0], { w: number; h: number }][] = [];
    if (tn) tries.push([{ url: tn }, { w: 320, h: 320 }]);
    if (c.msgtype === "m.image" && !c.file) tries.push([c, { w: 320, h: 320 }], [c, { w: 640, h: 640 }]);
    let live = true;
    (async () => { for (const [x, th] of tries) if (await isCached(x, th)) { if (live) setP(mediaUrl(x, th)); return; } })().catch(() => {});
    return () => { live = false; };
  }, [ev]);
  return usePromise(p);
}

/** A global result as a chat list row: the chat's avatar and name, ticks and time, "Sender: " (groups) + the text with every hit accented.
 *  Media: a 36 px thumbnail when one is cached, else its type icon. */
function MessageRow({ ev, term, onClick }: { ev: MatrixEvent; term: string; onClick: () => void }) {
  const room = client.getRoom(ev.getRoomId())!;
  const text = previewText(ev), ranges = matchRanges(text, term.trim());
  const kind = mediaKind(ev.getType(), ev.getContent()), thumb = useCachedThumb(ev);
  const mine = ev.getSender() === client.getUserId();
  let at = 0;
  return (
    <button className="room-item" onClick={onClick}>
      <span className="avatar-wrap"><RoomAvatar room={room} size={52} /></span>
      <div className="room-item-body">
        <div className="room-item-top">
          <span className="room-name">{room.name}</span>
          <span className="room-time">{mine && <Ticks ev={ev} room={room} />}{listTime(ev.getTs())}</span>
        </div>
        <div className="room-item-bottom">
          <span className="room-preview">
            {isGroupChat(room) && (mine ? t("common.you") : bdi(senderName(ev).split(" ")[0])) + ": "}
            {ranges.map(([a, b], i) => { const x = <span key={i}>{text.slice(at, a)}<b className="hit">{text.slice(a, b)}</b></span>; at = b; return x; })}{text.slice(at)}
          </span>
          {thumb ? <img className="result-thumb" src={thumb} alt="" /> : kind && <Icon name={KIND_ICON[kind]} size={16} />}
        </div>
      </div>
    </button>
  );
}

/** Server results, or none if the server couldn't search (flagged through `failed`). */
const serverOr = (p: Promise<MatrixEvent[]>, failed: () => void) => p.catch(() => { failed(); return []; });

/** Debounced term (>= MIN chars) -> results, and whether the server search failed; `run` is re-evaluated whenever `deps` change.
 *  keep: the previous results stay until the new ones land (below MIN they clear either way). */
function useResults<X>(term: string, run: (t: string, failed: () => void) => Promise<{ evs: MatrixEvent[] } & X> | ({ evs: MatrixEvent[] } & X), deps: unknown[] = [], keep = false) {
  const [res, setRes] = useState<({ evs: MatrixEvent[]; failed: boolean; term: string } & X) | null>(null);
  useEffect(() => {
    const t = term.trim();
    if (t.length < MIN) { setRes(null); return; }
    let live = true, failed = false;
    if (!keep) setRes(null);
    const tag = soleHashtag(t); // every source matches substrings: "#tag" would find "#tagging" too
    const h = setTimeout(async () => {
      const r = await run(tag ? t.slice(1) : t, () => { failed = true; }); // servers' full-text search may choke on "#"
      const evs = tag ? r.evs.filter((e) => hashtagsOf(previewText(e)).some((x) => normalize(x) === tag)) : r.evs;
      if (live) setRes({ ...r, evs, failed, term });
    }, 300);
    return () => { live = false; clearTimeout(h); };
  }, [term, ...deps]);
  return res;
}

export type ChatSearch = {
  ready: boolean; shown: string; /* the term the matches belong to */ matches: MatrixEvent[] | null; total: number | null; more: boolean; paging: boolean;
  older: () => Promise<void>; failed: boolean; note: "indexed" | "loadedOnly" | null;
};

/** What the chat's timeline needs to mark the matches: the term to highlight, the current match's bubble (a thread reply's root),
 *  and, for a thread reply, the strip under that root. */
export type SearchMark = { term: string; currentId: string | null; threadHit: { rootId: string; reply: MatrixEvent; nth: number; of: number } | null; open: (replyId: string) => void };
export const SearchCtx = createContext<SearchMark | null>(null);

/** One search for a chat: sources by chat kind, thread replies included; the previous matches stay until the new term's land. */
export function useChatSearch(room: Room, term: string): ChatSearch {
  const enc = isEncrypted(room);
  const indexed = enc && indexOn(); // search the local index, and "older" indexes further back instead of loading the timeline
  const [more, setMore] = useState(() => indexed || !!room.getLiveTimeline().getPaginationToken(EventTimeline.BACKWARDS)); // encrypted chats only
  useEffect(() => { if (indexed) backfillDone(room.roomId).then((d) => setMore(!d), () => {}); }, [room, indexed]);
  const [paging, setPaging] = useState(false);
  const [round, setRound] = useState(0); // bumped after paging: rescan
  const srv = useRef<{ k: string; t: string; failed: boolean; events: MatrixEvent[]; next: string | null; total: number | null } | null>(null); // server pages so far, for the current term
  const req = useRef(0);
  const [olderFailed, setOlderFailed] = useState(false);
  useEffect(() => setOlderFailed(false), [term, room]); // a failed older page belongs to the term it failed for
  const found = useResults<{ next: string | null; total: number | null }>(term, async (t, failed) => {
    const [r, voice] = await Promise.all([find(t, failed), voiceHits(t, room.roomId)]);
    return voice.length ? { ...r, evs: merge([...r.evs, ...voice]) } : r; // voice messages' saved text: whichever way the chat is searched
  }, [round], true);
  async function find(t: string, failed: () => void) {
    // while older history is still unsearched, a hit found locally further back (a loaded thread's reply) would come
    // before the ones in between: it waits until paging reaches it
    const floor = (evs: MatrixEvent[], ts: number | undefined) => ts === undefined ? evs : evs.filter((e) => e.getTs() >= ts);
    if (indexed) return { evs: await searchIndex(t, room.roomId).then((ix) => merge([...scanLoaded(room, t), ...ix]) /* the loaded copy first: the index's knows less */, () => scanLoaded(room, t)), next: null, total: null };
    if (enc) {
      const live = room.getLiveTimeline();
      return { evs: floor(scanLoaded(room, t), live.getPaginationToken(EventTimeline.BACKWARDS) ? live.getEvents()[0]?.getTs() : undefined), next: null, total: null };
    }
    const k = room.roomId + "\n" + t;
    let s = srv.current?.k === k ? srv.current : null;
    if (!s) {
      const my = ++req.current;
      // offline: what the device has indexed
      s = await searchServer(t, room.roomId).then((r) => ({ k, t, failed: false, events: r.events, next: r.next, total: r.count }),
        async () => ({ k, t, failed: true, events: indexOn() ? await searchIndex(t, room.roomId).catch(() => []) : [], next: null, total: null }));
      if (req.current === my && !s.failed) srv.current = s; // a slower, older request must not overwrite a newer term's cache
    }
    if (s.failed) failed();
    // the server doesn't fold ي/ك or ZWNJ; the local scan catches loaded messages it misses
    const oldest = s.next && s.events.length ? Math.min(...s.events.map((e) => e.getTs())) : undefined;
    return { evs: merge([...s.events, ...floor(scanLoaded(room, t), oldest)]), next: s.next, total: s.total };
  }
  const older = async () => {
    setPaging(true);
    setOlderFailed(false);
    const s = srv.current;
    if (!enc && s?.next) {
      const p = await searchServer(s.t, room.roomId, s.next).catch(() => null);
      if (!p) setOlderFailed(true);
      else if (srv.current === s) srv.current = { ...s, events: [...s.events, ...p.events], next: p.next };
    } else setMore(await (indexed ? backfill(room) : searchOlder(room)).catch(() => true));
    setPaging(false);
    setRound((r) => r + 1);
  };
  const ready = term.trim().length >= MIN;
  return {
    ready, shown: ready ? found?.term ?? "" : "", matches: ready ? found?.evs ?? null : null, total: found?.total ?? null,
    more: enc ? more : !!found?.next, paging, older, failed: !!found?.failed || olderFailed,
    note: enc ? (indexed ? "indexed" : "loadedOnly") : null,
  };
}

const ServerFailed = () => <p className="muted">{t("search.serverFailed")}</p>;

/** The results as a list in place of the chat: this chat's matches, thread replies tagged. */
export function SearchList({ s, onPick }: { s: ChatSearch; onPick: (i: number) => void }) {
  const term = useContext(SearchCtx)?.term ?? "";
  const res = s.matches;
  return (
    <div className="search-list scroll">
      <div className="search-list-in">
        {s.note && <p className="muted">{s.note === "indexed" ? t("search.indexed") : t("search.loadedOnly")}</p>}
        {s.ready && !res && <p className="muted">{t("search.searching")}</p>}
        {s.failed && <ServerFailed />}
        {res?.length === 0 && <p className="muted">{t("search.none")}</p>}
        {res?.map((ev, i) => <ResultRow key={ev.getId()} ev={ev} term={term} tag={!!ev.threadRootId && ev.threadRootId !== ev.getId()} onClick={() => onPick(i)} />)}
        {s.ready && s.more && <button className="primary" disabled={s.paging} onClick={() => void s.older()}>{s.paging ? t("search.searching") : t("search.older")}</button>}
      </div>
    </div>
  );
}

const PAGE = 50;
/** Sidebar: messages matching across all joined chats. */
// ponytail: without the search index, global search only scans what's loaded in encrypted rooms; per-chat search can page back.
export function MessageResults({ term, onPick }: { term: string; onPick: (roomId: string, eventId: string) => void }) {
  const found = useResults<unknown>(term, async (t, failed) => {
    const joined = client.getRooms().filter((r) => r.getMyMembership() === KnownMembership.Join);
    const server = (await serverOr(searchServer(t).then((r) => r.events), failed)).filter((e) => joined.some((r) => r.roomId === e.getRoomId()));
    const local = joined.filter((r) => !r.isSpaceRoom() && isEncrypted(r)).flatMap((r) => scanLoaded(r, t));
    if (indexOn()) local.push(...(await searchIndex(t, undefined, Infinity).catch(() => [])).filter((e) => joined.some((r) => r.roomId === e.getRoomId())));
    local.push(...(await voiceHits(t)).filter((e) => joined.some((r) => r.roomId === e.getRoomId())));
    return { evs: merge([...server, ...local]) }; // every match: many encrypted messages may be indexed locally
  });
  // a common term can match thousands: rows go on screen a page at a time, the next as the list nears its end
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [found]);
  const end = useRef<IntersectionObserver | null>(null);
  const sentinel = (el: HTMLElement | null) => {
    end.current?.disconnect();
    if (el) (end.current = new IntersectionObserver((e) => { if (e[0].isIntersecting) setShown((n) => n + PAGE); }, { rootMargin: "600px" })).observe(el);
  };
  if (term.trim().length < MIN) return null;
  const res = found?.evs;
  return (
    <div className="msg-results">
      <h3 className="band">{t("search.messages")}</h3>
      {!res && <p className="muted">{t("search.searching")}</p>}
      {found?.failed && <ServerFailed />}
      {res?.length === 0 && <p className="muted">{t("search.none")}</p>}
      {res?.slice(0, shown).map((ev) => <MessageRow key={ev.getId()} ev={ev} term={term} onClick={() => onPick(ev.getRoomId()!, ev.getId()!)} />)}
      {res && res.length > shown && <div key={shown} ref={sentinel} />}
    </div>
  );
}
