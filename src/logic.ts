// Pure helpers — no SDK imports so `node --test` can run them directly.
import { LOCALE, t } from "./i18n.ts";

/** album: "t:<id>" for Panbeh's tagged albums, "h" for media that may group by the heuristic (uncaptioned, close in time). */
export type Msg = { id: string; sender: string; ts: number; kind: "msg" | "notice"; album?: string };
export type Row =
  | { type: "day"; key: string; label: string }
  | { type: "notice"; key: string; id: string }
  | { type: "unread"; key: "unread" }
  | { type: "msg"; key: string; id: string; first: boolean; last: boolean }
  /** photos/videos shown as one grid; id is the last one's */
  | { type: "album"; key: string; id: string; ids: string[]; first: boolean; last: boolean };

// formatters built once: toLocale*String builds a new one per call
const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, o);
const NUM = new Intl.NumberFormat(LOCALE), TIME = fmt({ hour: LOCALE === "fa-IR" ? "2-digit" : "numeric", minute: "2-digit" }), YEAR = fmt({ year: "numeric" }),
  DAY_MONTH = fmt({ month: "long", day: "numeric" }), DAY_MONTH_YEAR = fmt({ month: "long", day: "numeric", year: "numeric" }),
  WEEKDAY = fmt({ weekday: "short" }), SHORT_DATE = fmt({ day: "numeric", month: "short" });
export const num = (n: number) => NUM.format(n);

const GROUP_GAP = 5 * 60_000;
const day = (ts: number) => new Date(ts).toDateString();
const groups = (a: Msg | undefined, b: Msg | undefined) =>
  !!a && !!b && a.kind === "msg" && b.kind === "msg" &&
  a.sender === b.sender && b.ts - a.ts < GROUP_GAP && day(a.ts) === day(b.ts);

const ALBUM_MAX = 10, ALBUM_GAP = 10_000;
/** `m` joins the album `prev` ends: same sender and day, and the same tag, or both untagged and seconds apart. */
const joinsAlbum = (prev: Msg, m: Msg, size: number) =>
  !!prev.album && prev.album === m.album && size < ALBUM_MAX && prev.sender === m.sender && day(prev.ts) === day(m.ts)
  && (prev.album !== "h" || m.ts - prev.ts <= ALBUM_GAP);

/** Inclusive [start, end] of the album holding msgs[i], grouped exactly as `buildRows` does (ALBUM_MAX chunks from the run's start).
 *  ponytail: ignores buildRows' unread-divider split; the viewer doesn't know it. */
export function albumSpan(msgs: Msg[], i: number): [number, number] {
  let s = i;
  while (s > 0 && joinsAlbum(msgs[s - 1], msgs[s], 1)) s--;
  for (;;) {
    let e = s;
    while (e < msgs.length - 1 && joinsAlbum(msgs[e], msgs[e + 1], e - s + 1)) e++;
    if (e >= i) return [s, e];
    s = e + 1;
  }
}

/** Swipe-down-to-close: only unzoomed, downward and mostly vertical, past 15% of the height. */
export const shouldDismiss = (dy: number, dx: number, scale: number, h: number) =>
  scale === 1 && dy > 0 && Math.abs(dy) > Math.abs(dx) && dy > h * 0.15;

/** Timeline rows: day separators + messages flagged as first/last of a same-sender burst, consecutive album members
 *  as one row, plus an "unread" divider after `unreadAfter` (a Msg id) when anything follows it (it splits albums too). */
export function buildRows(msgs: Msg[], now = Date.now(), unreadAfter?: string): Row[] {
  const units: { m: Msg; ids: string[] }[] = []; // an album counts as its last message
  for (const m of msgs) {
    const u = units.at(-1);
    if (u && u.m.id !== unreadAfter && joinsAlbum(u.m, m, u.ids.length)) { u.m = m; u.ids.push(m.id); }
    else units.push({ m, ids: [m.id] });
  }
  const rows: Row[] = [];
  // Keys must be unique: React duplicates or drops rows that share one (a phone showed a column of one day's pill).
  // Server order isn't time order: a server with a skewed clock (or a bridge, an import) goes back a day, and the same
  // event can turn up twice. A repeat gets a suffix; the first keeps its plain key, so the usual rows stay put.
  const used = new Map<string, number>();
  const push = (r: Row) => {
    const n = used.get(r.key) ?? 0;
    used.set(r.key, n + 1);
    rows.push(n ? { ...r, key: `${r.key}~${n}` } as Row : r);
  };
  let prevDay = "";
  units.forEach(({ m, ids }, i) => {
    if (day(m.ts) !== prevDay) {
      prevDay = day(m.ts);
      push({ type: "day", key: "day-" + prevDay, label: dayLabel(m.ts, now) });
    }
    const prev = units[i - 1]?.m, next = units[i + 1]?.m;
    // the divider splits a burst
    const first = !groups(prev, m) || prev?.id === unreadAfter, last = !groups(m, next) || m.id === unreadAfter;
    if (m.kind === "notice") push({ type: "notice", key: m.id, id: m.id });
    else if (ids.length > 1) push({ type: "album", key: ids[0], id: m.id, ids, first, last });
    else push({ type: "msg", key: m.id, id: m.id, first, last });
    if (m.id === unreadAfter && i < units.length - 1) push({ type: "unread", key: "unread" });
  });
  return rows;
}

export function dayLabel(ts: number, now = Date.now()) {
  const d = new Date(ts), n = new Date(now);
  const diff = Math.round((new Date(n.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (diff === 0) return t("day.today");
  if (diff === 1) return t("day.yesterday");
  // Jalali years roll over at Nowruz, not Jan 1, so compare them in that calendar
  return (YEAR.format(d) === YEAR.format(n) ? DAY_MONTH : DAY_MONTH_YEAR).format(d);
}

/** Chat-list timestamp: 14:05 today, "Mon" this week, "12 Mar" otherwise. */
export function listTime(ts: number, now = Date.now()) {
  if (!(ts > 0)) return "";
  const d = new Date(ts);
  if (day(ts) === day(now)) return TIME.format(d);
  if (now - ts < 6 * 86_400_000) return WEEKDAY.format(d);
  return SHORT_DATE.format(d);
}

export const clock = (ts: number) => TIME.format(ts);

export type RoomInfo = {
  id: string; isDM: boolean; unread: number; spaces: string[];
  marked?: boolean; archived?: boolean; muted?: boolean; // marked = "mark as unread"
};
export type Folder = { id: string; label: string };

export const BASE_FOLDERS: Folder[] = [
  { id: "all", label: t("folder.all") },
  { id: "unread", label: t("folder.unread") },
  { id: "dms", label: t("folder.dms") },
  { id: "groups", label: t("folder.groups") },
];

/** Folders in the user's saved order. "all" always leads; folders the order doesn't know (a newly joined space)
 *  follow in their default order, and ids that no longer exist are ignored. */
export function applyFolderOrder(folders: Folder[], order: string[]): Folder[] {
  const rank = new Map(order.map((id, i) => [id, i] as const));
  const rest = folders.filter((f) => f.id !== "all");
  const known = rest.filter((f) => rank.has(f.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  return [...folders.filter((f) => f.id === "all"), ...known, ...rest.filter((f) => !rank.has(f.id))];
}

/** `ids` with the one at `from` moved to `to`. The first (the "all" tab) neither moves nor gets displaced. */
export function moveFolder(ids: string[], from: number, to: number): string[] {
  if (from < 1 || to < 1 || from >= ids.length || to >= ids.length || from === to) return ids;
  const next = ids.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** `ids` with `subset[from]` moved to `subset[to]`'s place, the rest staying where they are: a bar that shows only some of the
 *  folders (the spaces sidebar: its spaces; the tabs beside it: the built-in folders) reorders those within the one saved order.
 *  `subset` is in `ids`' order. "all" neither moves nor gets displaced. */
export function moveWithin(ids: string[], subset: string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= subset.length || to >= subset.length || subset[from] === "all" || subset[to] === "all") return ids;
  const next = subset.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  const inSubset = new Set(subset);
  let k = 0;
  return ids.map((id) => (inSubset.has(id) ? next[k++] : id));
}

/** The spaces sidebar: a chat shows when it is in the space picked there ("home": every chat) and in the folder tab picked. */
export const inSpaceFolder = (r: RoomInfo, space: string, folder: string) => (space === "home" || folder === "archive" || r.spaces.includes(space)) && inFolder(r, folder);

/** Archived chats live in the "archive" pseudo-folder and nowhere else. */
export function inFolder(r: RoomInfo, folder: string) {
  if ((folder === "archive") !== inArchive(r)) return false;
  switch (folder) {
    case "all": case "archive": return true;
    case "unread": return isUnread(r);
    case "dms": return r.isDM;
    case "groups": return !r.isDM;
    default: return r.spaces.includes(folder); // space id
  }
}

/** All rooms reachable from a space, following sub-spaces (cycle-safe). */
export function spaceRooms(spaceId: string, children: (id: string) => string[]): Set<string> {
  const seen = new Set<string>();
  const walk = (id: string) => children(id).forEach((c) => { if (!seen.has(c)) { seen.add(c); walk(c); } });
  walk(spaceId);
  return seen;
}

/** Which spaces a DM belongs to, the way Element does it: a DM is in every space whose people (members of the space
 *  or of its subspaces) include the person on the other end, besides the spaces it's a child of. */
export function dmSpaces(peer: string | undefined, spaces: { id: string; people: Set<string> }[], own: string[]): string[] {
  if (!peer) return own;
  const out = [...own];
  for (const s of spaces) if (!out.includes(s.id) && s.people.has(peer)) out.push(s.id);
  return out;
}

export function normalizeServer(input: string) {
  const s = input.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(s) ? s : "https://" + s;
}

/** Full Matrix user ID, e.g. "@alice:example.org" (worth a direct profile lookup). */
export const isUserId = (s: string) => /^@[^\s:]+:[^\s:]+(:\d+)?$/.test(s.trim());

/** The Matrix ID to look up directly for a search term: a full ID as typed, a bare username on my server, or null. */
export function userCandidate(term: string, myServer: string): string | null {
  const t = term.trim();
  if (isUserId(t)) return t;
  const local = t.replace(/^@/, "").toLowerCase();
  return /^[a-z0-9._=\-/+]+$/.test(local) ? `@${local}:${myServer}` : null;
}

/** A failed profile lookup: the server says there's no such user ("missing"), or it can't say (down, federation, lookups limited). */
export const profileGap = (e: unknown): "missing" | "unknown" =>
  (e as { errcode?: string })?.errcode === "M_NOT_FOUND" || (e as { httpStatus?: number })?.httpStatus === 404 ? "missing" : "unknown";

/** The SDK's RoomNameState, structurally (count includes us). */
type NameState = { name: string } | { names: string[]; count: number; subtype?: "Inviting" } | { oldName?: string };

/** Room names for the SDK's roomNameGenerator; null keeps an actual name. `inviter` names an invite with no members known. */
export function roomName(s: NameState, inviter?: string): string | null {
  if ("name" in s) return null;
  if ("names" in s && s.names.length) {
    const [a, b] = s.names, others = s.count - 1;
    const names = s.names.length === 1 && others <= 1 ? a
      : s.names.length === 2 && others <= 2 ? t("roomName.two", { a, b })
      : t("roomName.more", { a, count: others - 1 });
    return s.subtype === "Inviting" ? t("roomName.inviting", { names }) : names;
  }
  const old = "oldName" in s && s.oldName;
  return inviter ?? (old ? t("roomName.emptyWas", { old }) : t("roomName.empty"));
}

/** Suggested #address localpart from a room name; Latin letters/digits only (Farsi names give ""). */
export const aliasLocalpart = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Search-term folding: case, Arabic/Persian ي ك, and ZWNJ don't matter. */
export const normalize = (s: string) => s.toLowerCase().replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/\u200c/g, "");

/** `text` folded by normalize(), plus the index in `text` of each char of the result (normalizing drops ZWNJs, which shifts indices). */
function foldWithMap(text: string) {
  let norm = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const n = normalize(text[i]);
    norm += n;
    for (let k = 0; k < n.length; k++) at.push(i);
  }
  return { norm, at };
}

/** Where `term` matches `text` (both normalized), as [start, end) in the original text. */
export function matchRange(text: string, term: string): [number, number] | null {
  return matchRanges(text, term, 1)[0] ?? null;
}

/** Every non-overlapping match of `term` in `text`, as [start, end) in the original text. */
export function matchRanges(text: string, term: string, limit = Infinity): [number, number][] {
  const t = normalize(term);
  if (!t) return [];
  const { norm, at } = foldWithMap(text);
  const out: [number, number][] = [];
  for (let i = norm.indexOf(t); i >= 0 && out.length < limit; i = norm.indexOf(t, i + t.length)) out.push([at[i], at[i + t.length - 1] + 1]);
  return out;
}

/** Next index when stepping through matches; 0 = newest. Stays put at either end, -1 when there are none. */
export function stepMatch(i: number, n: number, dir: "older" | "newer"): number {
  if (n === 0) return -1;
  const j = dir === "older" ? i + 1 : i - 1;
  return j < 0 || j >= n ? i : j;
}

/** `id` first, no duplicates, at most `max`. */
export const pushRecent = (list: string[], id: string, max = 20) => [id, ...list.filter((x) => x !== id)].slice(0, max);

/** Ids by count, highest first; ties keep insertion order. */
export const topByCount = (counts: Record<string, number>, max = 8) =>
  Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, max);

export const stamp = (ts: number, now = Date.now()) => t("time.dayClock", { day: dayLabel(ts, now), time: clock(ts) });

/** Last-seen text from m.presence; null when the server told us nothing. */
export function lastSeen(online: boolean, activeTs: number | undefined, now = Date.now()) {
  if (online) return t("seen.online");
  if (!activeTs || activeTs <= 0) return null;
  const min = Math.floor((now - activeTs) / 60_000);
  if (min < 1) return t("seen.justNow");
  if (min < 60) return t("seen.minutes", { count: min });
  return t("seen.at", { day: day(activeTs) === day(now) ? t("day.today") : dayLabel(activeTs, now), time: clock(activeTs) });
}

/** "۱:۰۵" from milliseconds. */
export function fmtDuration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${num(Math.floor(s / 60))}:${num(s % 60).padStart(2, num(0))}`;
}

/** Message text size (Settings): px of a phone bubble's text; the rest of a bubble scales with it. */
export const TEXT_SIZE = { min: 12, max: 22, base: 14 };
/** --text-scale: the chosen size (a stored value may be anything) times the phone's font scale. */
export function textScale(size: unknown, sys: unknown = 1) {
  const n = Math.round(parseFloat(String(size))), f = parseFloat(String(sys));
  return (Number.isFinite(n) ? Math.min(TEXT_SIZE.max, Math.max(TEXT_SIZE.min, n)) : TEXT_SIZE.base) / TEXT_SIZE.base * (f > 0 && f < 5 ? f : 1);
}

/** `n` bars (peak of each slice), scaled 0..1024 like MSC1767 waveforms. Also rescales a received waveform for display. */
export function downsample(xs: number[], n = 40) {
  if (!xs.length) return [];
  const max = Math.max(...xs) || 1;
  return Array.from({ length: n }, (_, i) => {
    const a = Math.floor((i * xs.length) / n);
    const part = xs.slice(a, Math.max(a + 1, Math.floor(((i + 1) * xs.length) / n)));
    return Math.round((Math.max(...part) / max) * 1024);
  });
}

/** geo:lat,lon[,alt][;u=accuracy] → numbers; null if malformed. */
export function parseGeoUri(uri: unknown) {
  const m = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,-?[\d.]+)?(?:;.*?\bu=(\d+(?:\.\d+)?))?/i.exec(typeof uri === "string" ? uri : "");
  return m ? { lat: +m[1], lon: +m[2], acc: m[3] ? +m[3] : undefined } : null;
}

export const neshanUrl = (lat: number, lon: number) => `https://neshan.org/maps/@${lat},${lon},16z`;

export type Vote = { sender: string; ts: number; answers: unknown };

export const POLL_MAX = 20;
// Poll form rows: typing in the last row grows a fresh empty one (up to POLL_MAX).
export function pollRows(rows: string[], i: number, value: string): string[] {
  const next = rows.slice();
  next[i] = value;
  if (i === next.length - 1 && value && next.length < POLL_MAX) next.push("");
  return next;
}
// Clearing a middle row removes it; the last row and the 2-row minimum stay.
export function dropEmptyRow(rows: string[], i: number): string[] {
  if (rows[i] !== "" || i === rows.length - 1 || rows.length <= 2) return rows;
  return rows.filter((_, k) => k !== i);
}
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = list.slice();
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
}
/** Moves visible[from] to `to` among the visible codes; they fill only the key slots the visible codes held. Other keys stay put. */
export function reorderImages(images: Record<string, PackImage>, visible: string[], from: number, to: number): Record<string, PackImage> {
  const moved = moveItem(visible, from, to), vis = new Set(visible), out: Record<string, PackImage> = {};
  let k = 0;
  for (const key of Object.keys(images)) {
    if (vis.has(key)) { const code = moved[k++]; out[code] = images[code]; }
    else out[key] = images[key];
  }
  return out;
}
/** Packs in the saved key order; unknown keys ignored; the rest follow in their incoming order. */
export function orderPacks<T extends { key: string }>(packs: T[], order: string[]): T[] {
  const rank = (k: string) => order.indexOf(k);
  return [
    ...packs.filter((p) => rank(p.key) >= 0).sort((a, b) => rank(a.key) - rank(b.key)),
    ...packs.filter((p) => rank(p.key) < 0),
  ];
}
// null = the picker was never touched, so "any number of options" is allowed.
export function pollMaxPicks(options: number, picked: number | null): number {
  return picked === null ? options : Math.min(Math.max(2, picked), Math.max(2, options));
}

/** Poll results from response events: each voter's latest vote counts. Per MSC3381 a vote with an unknown
 *  or no answer is spoiled (and still replaces that voter's earlier vote); answers past `max` are dropped. */
export function tallyPoll(votes: Vote[], answerIds: string[], max: number) {
  const latest = new Map<string, Vote>();
  for (const v of votes) if (!((latest.get(v.sender)?.ts ?? -Infinity) > v.ts)) latest.set(v.sender, v);
  const voters = new Map<string, string[]>(answerIds.map((id) => [id, []]));
  const picks = new Map<string, string[]>();
  for (const [sender, v] of latest) {
    const a = [...new Set(Array.isArray(v.answers) ? v.answers.slice(0, Math.max(1, max)) : [])];
    if (!a.length || a.some((id) => !voters.has(id))) continue;
    picks.set(sender, a);
    a.forEach((id) => voters.get(id)!.push(sender));
  }
  return { voters, picks };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `:code:` for any of `codes`, the code captured (longest first, so `:cat2:` isn't read as `:cat:`); null for none. */
export function emoteRe(codes: Iterable<string>): RegExp | null {
  const c = [...codes].sort((a, b) => b.length - a.length).map(escRe);
  return c.length ? new RegExp(`:(${c.join("|")}):`, "g") : null;
}

/** "@Name" mentions in the composer's text, shown there as pills (tokens are "@" + name). Longest first, so "@Ali Reza"
 *  isn't cut short by "@Ali"; a letter or digit right after ("@Alireza") is no mention of "Ali", a closing _ or __ (italic,
 *  underline) is fine. Its one group is the token. */
export function mentionRe(tokens: Iterable<string>): RegExp | null {
  const c = [...new Set(tokens)].filter((t) => t.length > 1).sort((a, b) => b.length - a.length).map(escRe);
  return c.length ? new RegExp(`(${c.join("|")})(?![\\p{L}\\p{N}\\p{M}\u200c]|_(?!_?(?![\\p{L}\\p{N}_])))`, "gu") : null;
}

// code in a message: ``` fences are taken out first, then `spans`
const FENCE = /\n?```(?:([\w+-]*)\n)?([\s\S]*?)\n?```\n?/g, CODE = /`([^`\n]+)`/g;

/** Where the mentions (pills) of `re` sit in `text`: [start, end) pairs, in order. None inside `code`, as on send. */
export function mentionRanges(text: string, re: RegExp | null): [number, number][] {
  return re ? [...text.replace(FENCE, (c) => "\n".repeat(c.length)).replace(CODE, (c) => "\0".repeat(c.length)).matchAll(re)].map((m) => [m.index!, m.index! + m[0].length]) : [];
}

/** The composer's ⌫: a selection goes whole, else the mention pill (of `pills`, where they sit), the custom emoji (":code:" of
 *  `codes`) or the one character (grapheme, so 👨‍👩‍👧 and 🇮🇷 go in one press) before the caret `a`. Returns the text and the new caret. */
export function deleteBack(text: string, a: number, b: number, codes: Iterable<string>, pills: [number, number][] = []): [string, number] {
  if (a !== b) return [text.slice(0, a) + text.slice(b), a];
  const pill = pills.find(([, end]) => end === a);
  if (pill) return [text.slice(0, pill[0]) + text.slice(a), pill[0]];
  const before = text.slice(0, a), re = emoteRe(codes);
  const n = (re && before.match(new RegExp(`(?:${re.source})$`))?.[0].length) || ([...new Intl.Segmenter().segment(before)].at(-1)?.segment.length ?? 0);
  return [text.slice(0, a - n) + text.slice(a), a - n];
}

/** Markdown subset + "@Name" mentions as matrix.to links + ":code:" custom emoji (code → mxc).
 *  Everything that must not be re-parsed (code, links, mentions, emoji) is stashed behind \0N\0 placeholders until the end.
 *  null when nothing got formatted, so plain messages send no formatted_body. */
export function formatMessage(text: string, mentions: { name: string; id: string }[], emotes: ReadonlyMap<string, string> = new Map()): { html: string; ids: string[] } | null {
  const stash: string[] = [];
  const hold = (html: string) => `\0${stash.push(html) - 1}\0`;
  let t = text.replaceAll("\0", "");
  t = t.replace(FENCE, (_, lang, c) => `\n${hold(`<pre><code${lang ? ` class="language-${lang}"` : ""}>${esc(c)}</code></pre>`)}\n`); // a line of its own, out of any quote or list
  t = t.replace(CODE, (_, c) => hold(`<code>${esc(c)}</code>`));

  const byName = new Map(mentions.map((m) => ["@" + m.name, m.id]));
  const used = new Set<string>();
  const who = mentionRe(byName.keys());
  if (who) {
    t = t.replace(who, (m) => {
      const id = byName.get(m)!;
      used.add(id);
      return hold(`<a href="https://matrix.to/#/${esc(id)}">${esc(m.slice(1))}</a>`);
    });
  }
  const re = emoteRe(emotes.keys());
  if (re) {
    t = t.replace(re,(m, code) => hold(`<img data-mx-emoticon src="${esc(emotes.get(code)!)}" alt="${esc(m)}" title="${esc(m)}" height="32">`));
  }

  t = esc(t);
  t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => hold(`<a href="${url}">${label}</a>`));
  // block lines: "> " quotes, "# " headings (up to ###), "- "/"* " and "1. " lists; runs of quotes or list items group
  const parts: { html: string; tag: string; attr?: string }[] = [];
  for (const line of t.split("\n")) {
    let m: RegExpExecArray | null, tag = "", html = line, attr;
    if ((m = /^\0(\d+)\0$/.exec(line)) && stash[+m[1]].startsWith("<pre>")) tag = "pre"; // already its own block
    else if (line.startsWith("&#62; ")) { tag = "blockquote"; html = line.slice(6); }
    else if ((m = /^(#{1,3}) +(.+)/.exec(line))) { tag = "h" + m[1].length; html = m[2]; }
    else if ((m = /^[-*] +(.+)/.exec(line))) { tag = "ul"; html = `<li>${m[1]}</li>`; }
    else if ((m = /^([0-9\u06f0-\u06f9]{1,9})\. +(.+)/.exec(line))) {
      tag = "ol"; html = `<li>${m[2]}</li>`;
      const n = Number(m[1].replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0)));
      if (n !== 1) attr = ` start="${n}"`;
    }
    const last = parts[parts.length - 1];
    if (tag && last?.tag === tag && !tag.startsWith("h")) last.html += (tag === "blockquote" ? "<br>" : "") + html;
    else parts.push({ html, tag, attr });
  }
  let h = parts.map((p, i) => (p.tag && p.tag !== "pre" ? `<${p.tag}${p.attr ?? ""}>${p.html}</${p.tag}>` : p.html) + (i < parts.length - 1 && !p.tag && !parts[i + 1].tag ? "\n" : "")).join("");
  const wrap = (re: RegExp, open: string, close: string) => (h = h.replace(re, `${open}$1${close}`));
  wrap(/\*\*([^\s*](?:[^*\n]*?[^\s*])?)\*\*/g, "<strong>", "</strong>");
  wrap(/(?<![\p{L}\p{N}_])__([^\s_](?:[^_\n]*?[^\s_])?)__(?![\p{L}\p{N}_])/gu, "<u>", "</u>");
  wrap(/~~([^\s~](?:[^~\n]*?[^\s~])?)~~/g, "<del>", "</del>");
  wrap(/\|\|([^\s|](?:[^|\n]*?[^\s|])?)\|\|/g, "<span data-mx-spoiler>", "</span>");
  // opening marker not after a word char, closing not before one: snake_case and 2*3*4 stay literal
  h = h.replace(/(?<![\p{L}\p{N}_*])([*_])(?=\S)((?:(?!\1)[^\n])*?\S)\1(?![\p{L}\p{N}_*])/gu, "<em>$2</em>");
  h = h.replace(/\n/g, "<br>"); // before restoring, so <pre> keeps its newlines
  while (h.includes("\0")) h = h.replace(/\0(\d+)\0/g, (_, n) => stash[+n]);
  const clean = esc(text.replaceAll("\0", "")).replace(/\n/g, "<br>");
  return used.size || h !== clean ? { html: h, ids: [...used] } : null;
}

/** Formatting from the composer's bar: wraps the selection [a, b) in `mark`, or unwraps it when it's already marked
 *  (in a run of "*", odd = italic, two or more = bold). The selection drops its edge spaces first; multi-line code
 *  gets a ``` fence. The result keeps the same text selected. */
export function toggleWrap(text: string, a: number, b: number, mark: string) {
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  if (a === b) return null;
  const sel = text.slice(a, b);
  let o = mark, c = mark, on: boolean;
  if (mark === "`" && sel.includes("\n")) { o = "```\n"; c = "\n```"; on = text.slice(a - o.length, a) === o && text.startsWith(c, b); }
  else {
    let l = 0, r = 0;
    while (text[a - 1 - l] === mark[0]) l++;
    while (text[b + r] === mark[0]) r++;
    const n = Math.min(l, r);
    on = mark === "*" ? n % 2 === 1 : n >= mark.length;
  }
  return on
    ? { text: text.slice(0, a - o.length) + sel + text.slice(b + c.length), a: a - o.length, b: b - o.length }
    : { text: text.slice(0, a) + o + sel + c + text.slice(b), a: a + o.length, b: b + o.length };
}

/** "> " (`prefix`) added to every line the selection touches, or taken off when they all have it; the lines end up selected. */
export function prefixLines(text: string, a: number, b: number, prefix: string) {
  const s = text.lastIndexOf("\n", a - 1) + 1, e = text.indexOf("\n", Math.max(a, b - 1)), end = e < 0 ? text.length : e;
  const lines = text.slice(s, end).split("\n"), on = lines.every((l) => l.startsWith(prefix));
  const out = lines.map((l) => (on ? l.slice(prefix.length) : prefix + l)).join("\n");
  return { text: text.slice(0, s) + out + text.slice(end), a: s, b: s + out.length };
}

// ---------- custom emoji & stickers (MSC2545 image packs) ----------
export type Usage = "emoticon" | "sticker";
/** Whether a custom emoji takes the text color (so a black one turns white on a dark background): "auto" = when its pixels
 *  are dark and colorless. Set on an image or a whole pack under TINT, our own key (other clients ignore it). */
export type Tint = "auto" | "always" | "never";
export const TINT = "app.panbeh.tint";
export type PackImage = { url: string; body?: string; info?: Record<string, unknown>; usage?: Usage[]; [TINT]?: Tint };
/** Our own explicit image order (shortcodes): some servers sort JSON keys, so key order alone can't hold it. */
export const ORDER = "app.panbeh.order";
export type PackContent = { pack?: { display_name?: string; avatar_url?: string; usage?: Usage[]; [TINT]?: Tint; [ORDER]?: string[] }; images?: Record<string, PackImage> };
/** The image's own setting, else its pack's, else "auto". */
export const tintOf = (p: PackContent, i: PackImage): Tint => i[TINT] ?? p.pack?.[TINT] ?? "auto";
/** "auto"'s test on RGBA pixels (not premultiplied): ≥95% of what's visible is gray, and it's dark on average,
 *  so a black glyph with gray shading counts and anything colored or light doesn't. */
export function isDarkMono(px: ArrayLike<number>) {
  let n = 0, gray = 0, lum = 0;
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3] / 255, r = px[i], g = px[i + 1], b = px[i + 2];
    if (a < 0.1) continue;
    n += a;
    if (Math.max(r, g, b) - Math.min(r, g, b) < 40) gray += a;
    lum += (a * (0.2126 * r + 0.7152 * g + 0.0722 * b)) / 255;
  }
  return n > 0 && gray / n >= 0.95 && lum / n < 0.4;
}
/** All of a pack's images: the ORDER list first (stale codes ignored), the unlisted after in key order. */
export function orderedImages(p: PackContent): [string, PackImage][] {
  const all = Object.entries(p.images ?? {}), list = p.pack?.[ORDER];
  if (!Array.isArray(list)) return all;
  const rank = new Map(list.map((k, i) => [k, i] as const));
  return [...all.filter(([k]) => rank.has(k)).sort((a, b) => rank.get(a[0])! - rank.get(b[0])!), ...all.filter(([k]) => !rank.has(k))];
}
/** Sets the ORDER list, and the key order of `images` to match (for servers that keep it). */
export function withOrder(c: PackContent, codes: string[]): PackContent {
  const images = c.images ?? {}, keys = codes.filter((k) => Object.hasOwn(images, k));
  return { ...c, pack: { ...c.pack, [ORDER]: codes }, images: Object.fromEntries([...keys, ...Object.keys(images).filter((k) => !keys.includes(k))].map((k) => [k, images[k]])) };
}
/** reorderImages on the pack's real order; writes the full order (all usages) so the other usage's slots stay put. */
export function reorderPack(c: PackContent, visible: string[], from: number, to: number): PackContent {
  const moved = moveItem(visible, from, to), vis = new Set(visible);
  let k = 0;
  return withOrder(c, orderedImages(c).map(([key]) => (vis.has(key) ? moved[k++] : key)));
}
/** The pack with its `visible` images in the order `want` (codes no longer in the pack skipped, new ones kept at the end); other images keep their slots. */
export function orderAs(c: PackContent, want: string[], visible: string[]): PackContent {
  const vis = new Set(visible), seq = [...want.filter((k) => vis.has(k)), ...visible.filter((k) => !want.includes(k))];
  let j = 0;
  return withOrder(c, orderedImages(c).map(([key]) => (vis.has(key) ? seq[j++] : key)));
}
/** A pack's images usable as `use`: by the image's usage, else the pack's, else both (absent or empty = both, per MSC2545). */
export const packImages = (p: PackContent, use: Usage): [string, PackImage][] =>
  orderedImages(p).filter(([, i]) => {
    if (typeof i?.url !== "string" || !i.url.startsWith("mxc://")) return false;
    const u = i.usage?.length ? i.usage : p.pack?.usage?.length ? p.pack.usage : null;
    return !u || u.includes(use);
  });
// shortcode characters: Latin or Persian/Arabic letters, digits, _ - and the Persian half-space (ZWNJ)
const CODE_CHAR = /(?=\p{L})[\p{sc=Latin}\p{sc=Arabic}]|\p{Nd}|[_\u200c-]/u;
/** A shortcode as typed: characters outside CODE_CHAR dropped (`sep` ""), or runs of them made one `sep`. */
export function cleanCode(s: string, sep = "") {
  const out = [...s].map((c) => (CODE_CHAR.test(c) ? c : sep)).join("");
  return (sep ? out.replace(new RegExp(`${escRe(sep)}{2,}`, "g"), sep) : out).slice(0, 32);
}
/** A shortcode from a file name: no extension, other characters as _. */
export const codeFrom = (name: string) => cleanCode(name.replace(/\.[^.]*$/, ""), "_").replace(/^_+|_+$/g, "") || "emoji";
/** How many images a pack may hold (Telegram's numbers). */
export const PACK_CAP: Record<Usage, number> = { emoticon: 200, sticker: 120 };
/** Stickers may be at most 2:1 either way, emoji 1:1: the size after padding the short side to fit. */
export function padToRatio(w: number, h: number, max = 2) {
  return w > h * max ? { w, h: Math.ceil(w / max) } : h > w * max ? { w: Math.ceil(h / max), h } : { w, h };
}
/** A single photo / video's box in the chat (Telegram's): scaled down into max × 1.3·max, kept at least minW × 100.
 *  No size info: 4:3 until the picture tells. `fill`: clamping changed the shape, so the picture sits whole on a blurred copy. */
export function mediaBox(w: number | undefined, h: number | undefined, minW = 150, max = 420) {
  const iw = w || max, ih = h || max * 0.75, maxH = max * 1.3;
  const s = Math.min(1, max / iw, maxH / ih);
  const bw = Math.round(Math.min(max, Math.max(minW, iw * s))), bh = Math.round(Math.min(maxH, Math.max(100, ih * s)));
  return { w: bw, h: bh, fill: Math.abs((bw * ih) / (bh * iw) - 1) > 0.03 };
}
/** `code`, or code_2, code_3… when the pack already has it. */
export function freeCode(code: string, taken: Record<string, unknown>) {
  let c = code, n = 1;
  while (Object.hasOwn(taken, c)) c = `${code}_${++n}`;
  return c;
}
/** Per row: "empty" after cleanCode, "exists" in `taken`, "dup" if an earlier row has the same code, else null. */
export function codeErrors(codes: string[], taken: Record<string, unknown>): ("empty" | "exists" | "dup" | null)[] {
  const seen = new Set<string>();
  return codes.map((raw) => {
    const c = cleanCode(raw);
    if (!c) return "empty";
    if (Object.hasOwn(taken, c)) return "exists";
    if (seen.has(c)) return "dup";
    seen.add(c);
    return null;
  });
}
/** Index of the center nearest `p` (squared distance); -1 if there are none. */
export function nearestSlot(centers: { x: number; y: number }[], p: { x: number; y: number }): number {
  let best = -1, bd = Infinity;
  centers.forEach((c, i) => {
    const d = (c.x - p.x) ** 2 + (c.y - p.y) ** 2;
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

const TLDS = "com|org|net|edu|gov|int|io|ir|co|me|app|dev|info|biz|ai|tv|xyz|ly|gl|us|uk|de|fr|ru|tech|online|site|chat|link|page";
/** What counts as a web link in plain text: http(s)://…, www.…, or a bare domain with a well-known TLD (not in emails). */
export const LINK_SRC =
  "(?:https?:\\/\\/|www\\.)[^\\s<]+[^\\s<.,;:!?)\"'`]" +
  "|(?<![\\w@.\\/-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:" + TLDS + ")(?![\\w@-])(?::\\d+)?(?:\\/[^\\s<]*[^\\s<.,;:!?)\"'`])?";
/** A #hashtag (needs the u flag): letters/digits/_ with at least one letter, ZWNJ only inside; not a#b, url/#frag, &#38;#1; or a #room:alias. */
export const HASHTAG_SRC =
  "(?<![\\p{L}\\p{N}\\p{M}_#&/])#(?=[\\p{N}_]*\\p{L})(?:[\\p{L}\\p{N}\\p{M}_]|\\u200c(?=[\\p{L}\\p{N}\\p{M}_]))+(?![\\p{L}\\p{N}\\p{M}_]|:[\\p{L}\\p{N}])";
/** A Matrix ID in text (needs the iu flags): @user:server, #alias:server or !room:server. The server is a dotted name, localhost,
 *  an IPv4 or [IPv6], with an optional port. Not inside a word or address (ali@x.org), not its trailing punctuation,
 *  and a "#tag:word" is still a hashtag. */
export const MXID_SRC =
  "(?<![\\p{L}\\p{N}\\p{M}_@#!&.\\/:=+-])[@#!][a-z0-9._=\\/+-]+:(?:\\[[0-9a-f:.]+\\]|(?:[a-z0-9-]+\\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?|localhost)(?::\\d{1,5})?(?![\\p{L}\\p{N}\\p{M}_@-]|\\.[\\p{L}\\p{N}])";
/** The hashtags in text, without the "#", as written. */
export const hashtagsOf = (text: string) => [...text.matchAll(new RegExp(HASHTAG_SRC, "gu"))].map((m) => m[0].slice(1));
/** The tag when `term` is exactly one hashtag ("#tag"), normalized; else null. */
export const soleHashtag = (term: string) => {
  const t = term.trim(), tags = hashtagsOf(t);
  return tags.length === 1 && t === "#" + tags[0] ? normalize(tags[0]) : null;
};
/** href for a link found by LINK_SRC: scheme-less ones get https://. */
export const linkHref = (u: string) => (/^(?:https?:|matrix:)/i.test(u) ? u : "https://" + u);
/** Distinct web links in text (same pattern as the bubble's linkify), as hrefs. */
export const extractLinks = (text: string) => [...new Set((noMxids(text).match(new RegExp(LINK_SRC, "gi")) ?? []).map(linkHref))];
/** Text with its user IDs blanked: the server in @ali:example.org is not a link; nor a user ID a direction. */
export const noMxids = (text: string) => text.replace(new RegExp(MXID_SRC, "giu"), " ");
/** Links in a message's own text, not in the quoted reply fallback. */
export const contentLinks = (c: Record<string, unknown>) => extractLinks(String(c.body ?? "").replace(/^(> .*\n)+\n?/, ""));

export type MediaKind = "media" | "file" | "link" | "audio";
/** Shared-media tab for an event; null = not listed (stickers, polls, plain text…). */
export function mediaKind(type: string, c: Record<string, unknown>): MediaKind | null {
  if (type !== "m.room.message") return null;
  switch (c.msgtype) {
    case "m.image": case "m.video": return "media";
    case "m.file": return "file";
    case "m.audio": return "audio";
    case "m.text": case "m.notice": case "m.emote": return contentLinks(c).length ? "link" : null;
  }
  return null;
}
export const isUnread = (r: RoomInfo) => r.unread > 0 || !!r.marked;

/** How many of a thread's `replies` (oldest first) after the newest read one `count`; null if none is read and some
 *  aren't loaded (`complete` false): the read point is further back than we can see. */
export function unreadSince<T>(replies: T[], read: (e: T) => boolean, count: (e: T) => boolean, complete: boolean): number | null {
  let n = 0;
  for (let i = replies.length - 1; i >= 0; i--) {
    if (read(replies[i])) return n;
    if (count(replies[i])) n++;
  }
  return complete ? n : null;
}

/** An unmuted archived chat with new messages shows in the main list until it's read again. */
export const inArchive = (r: RoomInfo) => !!r.archived && !(r.unread > 0 && !r.muted);

/** Chat list order: invites, then pinned, then newest. */
export const byListOrder = (a: { invite: boolean; pinned?: boolean; ts: number }, b: typeof a) =>
  +b.invite - +a.invite || +!!b.pinned - +!!a.pinned || b.ts - a.ts;
/** Whether a chat's saved row (listSnapshot.ts) stands in for its last message: while that same message decrypts again
 *  on open (it may turn out a reaction; the list mustn't jump), or while none is loaded at all, until it's found. */
export const keepSaved = (savedId: string | undefined, live: { id: string; pending: boolean } | undefined) =>
  !!savedId && (!live || (live.pending && live.id === savedId));
/** A looping, silent video (mautrix's flags, also set by the Telegram bridge) or an animated gif image. */
export const isGif = (c: { msgtype?: string; info?: Record<string, unknown> }) =>
  !!c.info?.["fi.mau.gif"] || (c.msgtype === "m.image" && c.info?.mimetype === "image/gif");

export type Gif = { msgtype: string; body: string; info?: Record<string, unknown>; url?: string; file?: { url: string } };
const gifKey = (g: Gif) => g.url ?? g.file?.url;
// ponytail: capped at 100, account data tops out around 64KB
/** Saved gifs with `g` first: re-saving moves it up instead of duplicating. */
export const withGif = (list: Gif[], g: Gif) => [g, ...list.filter((x) => gifKey(x) !== gifKey(g))].slice(0, 100);
export const withoutGif = (list: Gif[], g: Gif) => list.filter((x) => gifKey(x) !== gifKey(g));
export const hasGif = (list: Gif[], g: Gif) => list.some((x) => gifKey(x) === gifKey(g));

// ---------- room admin ----------

/** "مدیر" / "ناظر" / "سطح ۲۵"; null for plain members. */
// Infinity = a room v12 creator, who outranks everyone
export const roleLabel = (level: number) => (level === Infinity ? t("role.owner") : level >= 100 ? t("role.admin") : level >= 50 ? t("role.mod") : level > 0 ? t("role.level", { level }) : null);

export type PowerLevels = {
  users?: Record<string, number>; users_default?: number; events?: Record<string, number>; events_default?: number; state_default?: number;
  invite?: number; kick?: number; ban?: number; redact?: number; notifications?: Record<string, number>;
};
const PL_DEFAULTS: Record<string, number> = { invite: 0, kick: 50, ban: 50, redact: 50, events_default: 0, state_default: 50 };

/** A power-level setting by key, with the spec's defaults: "kick", "notifications.room", "events.<state type>" (falls back
 *  to state_default). "events_default" means sending messages, so an m.room.message override wins over it. */
export function levelAt(pl: PowerLevels, key: string): number {
  if (key.startsWith("events.")) return pl.events?.[key.slice(7)] ?? pl.state_default ?? 50;
  if (key.startsWith("notifications.")) return pl.notifications?.[key.slice(14)] ?? 50;
  if (key === "events_default") return pl.events?.["m.room.message"] ?? pl.events_default ?? 0;
  return (pl as Record<string, number | undefined>)[key] ?? PL_DEFAULTS[key] ?? 50;
}

/** New m.room.power_levels content with one setting changed (keys as in levelAt). */
export function withLevel(pl: PowerLevels, key: string, level: number): PowerLevels {
  if (key.startsWith("events.")) return { ...pl, events: { ...pl.events, [key.slice(7)]: level } };
  if (key.startsWith("notifications.")) return { ...pl, notifications: { ...pl.notifications, [key.slice(14)]: level } };
  if (key === "events_default") {
    const { ["m.room.message"]: _, ...events } = pl.events ?? {};
    return { ...pl, events_default: level, events };
  }
  return { ...pl, [key]: level };
}

/** Select options for a level: the presets I may grant, plus the current value if it's a custom one. */
export function levelOptions(presets: [number, string][], mine: number, current: number): [number, string][] {
  const o = presets.filter(([l]) => l <= mine || l === current);
  if (!o.some(([l]) => l === current)) o.push([current, current === Infinity ? t("role.owner") : current > 0 ? t("role.level", { level: current }) : t("role.member")]);
  return o.sort((a, b) => a[0] - b[0]);
}

/** Room version features; unknown or non-numeric (experimental) versions count as unsupported. */
const versionAtLeast = (version: string | undefined, n: number) => /^\d+$/.test(version ?? "") && Number(version) >= n;
export const supportsKnock = (version: string | undefined) => versionAtLeast(version, 7);
export const supportsRestricted = (version: string | undefined) => versionAtLeast(version, 8);
export const supportsKnockRestricted = (version: string | undefined) => versionAtLeast(version, 10);

/** The server's default room version when the room should move to it: an older number, or a version the server marks
 *  unstable or doesn't know. Null when it's fine (or the server didn't say). */
export function upgradeTarget(version: string, rv?: { default: string; available: Record<string, string> }): string | null {
  if (!rv?.default || version === rv.default) return null;
  if (versionAtLeast(version, 0) && versionAtLeast(rv.default, 0)) return Number(version) < Number(rv.default) ? rv.default : null;
  return rv.available[version] !== "stable" ? rv.default : null;
}

export const JOIN_RULES: Record<string, string> = {
  public: t("join.public"), invite: t("join.invite"), knock: t("join.knock"),
  restricted: t("join.restricted"), knock_restricted: t("join.knockRestricted"),
};
export const HISTORY: Record<string, string> = { shared: t("history.shared"), invited: t("history.invited"), joined: t("history.joined"), world_readable: t("history.world") };

const ERRORS: Record<string, string> = {
  M_FORBIDDEN: t("err.forbidden"),
  M_ROOM_IN_USE: t("err.roomInUse"),
  M_EXCLUSIVE: t("err.exclusive"),
  M_UNSUPPORTED_ROOM_VERSION: t("err.roomVersion"),
  M_TOO_LARGE: t("err.tooLarge"),
  M_RESOURCE_LIMIT_EXCEEDED: t("err.resourceLimit"),
  M_NOT_FOUND: t("err.notFound"),
  M_UNKNOWN_TOKEN: t("err.unknownToken"),
  M_CANNOT_LEAVE_SERVER_NOTICE_ROOM: t("err.noticeRoom"),
  M_GUEST_ACCESS_FORBIDDEN: t("err.guest"),
  M_USER_IN_USE: t("err.userInUse"),
  M_INVALID_USERNAME: t("err.badUsername"),
  M_WEAK_PASSWORD: t("err.weakPassword"),
};

/** Our text for a Matrix error code; undefined = show the server's own message. */
export function errorText(errcode: string | undefined, data?: { retry_after_ms?: number }): string | undefined {
  if (errcode === "M_LIMIT_EXCEEDED") {
    const s = Math.ceil((data?.retry_after_ms ?? 0) / 1000);
    return s > 0 ? t("err.rateLimitIn", { count: s }) : t("err.rateLimit");
  }
  return errcode ? ERRORS[errcode] : undefined;
}

type Levels = { users?: Record<string, number>; users_default?: number };
/** Users whose power level differs between two m.room.power_levels contents (missing = users_default). */
export function levelChanges(prev: Levels, next: Levels) {
  const at = (c: Levels, id: string) => c.users?.[id] ?? c.users_default ?? 0;
  const ids = new Set([...Object.keys(prev.users ?? {}), ...Object.keys(next.users ?? {})]);
  return [...ids].filter((id) => at(prev, id) !== at(next, id)).map((id) => ({ id, from: at(prev, id), to: at(next, id) }));
}

/** Scale (w, h) so the longer side is at most `max`; never upscales. */
export function fitSize(w: number, h: number, max = 1280) {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

const RTL = "\\p{Script=Arabic}\\p{Script=Hebrew}\\p{Script=Syriac}\\p{Script=Thaana}\\p{Script=Nko}";
const RTL_WORD = new RegExp(`[${RTL}][${RTL}\\p{M}\\u200c]*`, "gu"), WORD = /\p{L}[\p{L}\p{M}\u200c]*/gu;
/** Direction of a message's text: its first letter's, as dir=auto has it, or right to left when it only starts with a Latin
 *  name ("iPhone جدید معرفی شد"): at least two words, and no fewer than the Latin ones. The same everywhere: WebViews disagree
 *  on text with no letters (numbers, emoji), and the time/ticks have to sit on the side the text leaves free. */
export function textDir(s: string): "rtl" | "ltr" {
  const own = noMxids(s).replace(new RegExp(LINK_SRC, "giu"), " "); // an ID or a link in the text is Latin whatever the sentence is
  const words = own.match(WORD) ?? [], rtl = own.match(RTL_WORD)?.length ?? 0;
  if (!rtl) return "ltr";
  return new RegExp(`^[${RTL}]`, "u").test(words[0] ?? "") || (rtl >= 2 && rtl >= words.length - rtl) ? "rtl" : "ltr";
}
/** Text for where its first letter would decide its direction (unicode-bidi: plaintext, a notification), led by a mark when that's not textDir's. */
export const led = (s: string) => (textDir(s) === "rtl" ? "\u200f" + s : s);
/** A message's lines, those that read the other way than the message marked: their full stop goes to their own end. */
export const linesOf = (s: string, dir: "rtl" | "ltr"): { text: string; dir?: "rtl" | "ltr" }[] =>
  !s.includes("\n") ? [{ text: s }] : s.split(/(?<=\n)/).map((text) => { const d = textDir(text); return d !== dir && /\p{L}/u.test(text) ? { text, dir: d } : { text }; });

type RingContent = { notification_type?: string; "m.mentions"?: { room?: boolean; user_ids?: string[] } };
/** An m.rtc.notification (MSC4075) that should ring `me` now: a "ring" (not a group "notification"), aimed at us or the room, before `until`. */
const aimedAt = (c: RingContent, me: string) => !!(c["m.mentions"]?.room || c["m.mentions"]?.user_ids?.includes(me));
export const isRing = (c: RingContent, until: number, me: string, now = Date.now()) =>
  c.notification_type === "ring" && aimedAt(c, me) && until > now; // NaN until = no
/** A group call that just started (a "notification", not a ring): worth a quiet notification. */
export const isGroupCallAlert = (c: RingContent, until: number, me: string, now = Date.now()) =>
  c.notification_type === "notification" && aimedAt(c, me) && until > now;

type Invite = { lifetime?: number; invitee?: string; offer?: { sdp?: string } };
/** A legacy 1:1 m.call.invite (old Element, FluffyChat, Nheko…) that should ring `me` now: unexpired and not aimed at someone else. */
export const isLegacyRing = (c: Invite, ts: number, me: string, now = Date.now()) =>
  ts + (c.lifetime ?? 0) > now && (!c.invitee || c.invitee === me);
export const isVideoOffer = (c: Invite) => /^m=video/m.test(c.offer?.sdp ?? "");

// ---------- how a call went (for its line in the timeline) ----------

export type CallEv = { id?: string; type: string; sender: string; ts: number; content: Record<string, any> };
/** ringing/ongoing: nothing to add yet. ended: answered, for `duration` ms. */
export type CallOutcome = { state: "ringing" | "ongoing" | "missed" | "declined" | "ended"; duration?: number };
const MEMBER = "org.matrix.msc3401.call.member";
const isEmpty = (c: object | undefined) => !c || !Object.keys(c).length;

/** A legacy m.call.invite, from the events after it in the room (oldest first). */
export function legacyOutcome(invite: CallEv, after: CallEv[], now = Date.now()): CallOutcome {
  const same = after.filter((e) => e.content?.call_id === invite.content.call_id);
  const answer = same.find((e) => e.type === "m.call.answer");
  const end = same.find((e) => e.type === "m.call.hangup" || e.type === "m.call.reject");
  if (answer) return end ? { state: "ended", duration: end.ts - answer.ts } : { state: "ongoing" };
  if (end?.type === "m.call.reject") return { state: "declined" };
  return end || invite.ts + (invite.content.lifetime ?? 0) <= now ? { state: "missed" } : { state: "ringing" };
}

/** A MatrixRTC ring (m.rtc.notification) ringing until `until`: answered once someone else's call membership shows up, over when one side leaves. */
export function rtcOutcome(ring: CallEv, until: number, after: CallEv[], now = Date.now()): CallOutcome {
  const members = after.filter((e) => e.type === MEMBER);
  const joined = members.find((e) => e.sender !== ring.sender && !isEmpty(e.content) && e.ts <= until);
  if (joined) {
    const left = members.find((e) => e.ts >= joined.ts && isEmpty(e.content)); // 1:1: whoever leaves first ends it
    return left ? { state: "ended", duration: left.ts - joined.ts } : { state: "ongoing" };
  }
  if (after.some((e) => e.type.endsWith("rtc.decline") && e.content?.["m.relates_to"]?.event_id === ring.id)) return { state: "declined" };
  const gaveUp = members.some((e) => e.sender === ring.sender && isEmpty(e.content));
  return gaveUp || until <= now ? { state: "missed" } : { state: "ringing" };
}

// ---------- call stats (the overlay on each feed) ----------

/** One feed's numbers; bytes/ts carry over to the next sample for the bitrate. loss in %, rtt in ms. */
export type Stats = { w?: number; h?: number; fps?: number; kbps?: number; loss?: number; rtt?: number; codec?: string; bytes: number; ts: number };

/**
 * A WebRTC stats report (its values) → one feed's numbers: received (in) or sent (out). Video wins over audio; simulcast layers add up.
 * prev: the last sample, for the bitrate.
 */
export function parseStats(entries: Iterable<Record<string, any>>, dir: "in" | "out", prev?: Stats): Stats {
  const all = [...entries], type = dir === "in" ? "inbound-rtp" : "outbound-rtp";
  const rtp = all.filter((e) => e.type === type);
  const kind = rtp.some((e) => e.kind === "video") ? "video" : "audio";
  const mine = rtp.filter((e) => e.kind === kind);
  const max = (k: string) => mine.reduce<number | undefined>((m, e) => typeof e[k] === "number" && e[k] > (m ?? -1) ? e[k] : m, undefined);
  const sum = (k: string) => mine.reduce((n, e) => n + (e[k] ?? 0), 0);
  const ts = mine[0]?.timestamp ?? Date.now(), bytes = sum(dir === "in" ? "bytesReceived" : "bytesSent");
  const s: Stats = { bytes, ts, w: max("frameWidth"), h: max("frameHeight"), fps: max("framesPerSecond") };
  if (prev && ts > prev.ts && bytes >= prev.bytes) s.kbps = Math.round((bytes - prev.bytes) * 8 / (ts - prev.ts));
  if (dir === "in") {
    const lost = sum("packetsLost"), got = sum("packetsReceived");
    if (lost + got > 0) s.loss = Math.round(1000 * lost / (lost + got)) / 10;
  } else {
    const remote = all.filter((e) => e.type === "remote-inbound-rtp" && e.kind === kind && typeof e.fractionLost === "number");
    if (remote.length) s.loss = Math.round(1000 * Math.max(...remote.map((e) => e.fractionLost))) / 10;
  }
  const pair = all.find((e) => e.type === "candidate-pair" && e.nominated && e.state === "succeeded" && typeof e.currentRoundTripTime === "number");
  if (pair) s.rtt = Math.round(pair.currentRoundTripTime * 1000);
  const codec = all.find((e) => e.type === "codec" && e.id === mine[0]?.codecId);
  if (codec?.mimeType) s.codec = String(codec.mimeType).split("/")[1];
  return s;
}

/** "1280×720 · 30fps · 1200kbps · 0.5% · 40ms · VP8" */
export const fmtStats = (s: Stats) => [s.w && s.h ? `${s.w}×${s.h}` : "", s.fps ? `${Math.round(s.fps)}fps` : "", s.kbps !== undefined ? `${s.kbps}kbps` : "",
  s.loss !== undefined ? `${s.loss}%` : "", s.rtt !== undefined ? `${s.rtt}ms` : "", s.codec ?? ""].filter(Boolean).join(" · ");

/** Endpoint name for the net log: /_matrix/client/v3/rooms/!x/send/… → rooms. */
export const endpointOf = (url: string) => new URL(url).pathname.split("/").slice(2).find((x) => !/^(client|media|v\d+|r0|unstable)$/.test(x)) ?? "?";

/** Oldest-first [key, size] entries: the keys to drop, oldest first, so the rest fit in `cap` bytes. */
export function toEvict(entries: [string, number][], cap: number): string[] {
  let total = entries.reduce((n, [, size]) => n + size, 0);
  const out: string[] = [];
  for (const [key, size] of entries) {
    if (total <= cap) break;
    out.push(key);
    total -= size;
  }
  return out;
}

/** The app lock's PIN check value: PBKDF2-SHA-256 over the PIN with a per-device salt, base64. Slow on purpose. */
export async function hashPin(pin: string, salt: string, iterations: number) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}

/** Wait before the next PIN try after `fails` wrong ones: none for the first 5, then 30s doubling, at most an hour. */
export const lockDelay = (fails: number) => (fails < 5 ? 0 : Math.min(3_600_000, 30_000 * 2 ** (fails - 5)));

/** One axis of a menu opened at `v`: after it, or before it when it would cross `max`; 8px from the edges. */
export const fitMenu = (v: number, size: number, max: number) => Math.max(8, Math.min(v + size > max - 8 ? v - size : v, max - size - 8));

// ---------- media auto-download ----------

export type DlKind = "photos" | "videos" | "files" | "gifs" | "voice";
export type DlWho = { dm: boolean; group: boolean };
/** maxMB: 0 = no limit. voice: voice messages and round videos. */
export type DlRules = { photos: DlWho; videos: DlWho & { maxMB: number }; files: DlWho & { maxMB: number }; gifs: DlWho; voice: DlWho };
export type AutoDl = { mobile: DlRules; wifi: DlRules };
const EVERYWHERE: DlWho = { dm: true, group: true };
export const AUTO_DL_DEFAULT: AutoDl = {
  wifi: { photos: EVERYWHERE, videos: { ...EVERYWHERE, maxMB: 50 }, files: { ...EVERYWHERE, maxMB: 50 }, gifs: EVERYWHERE, voice: EVERYWHERE },
  mobile: { photos: EVERYWHERE, videos: { ...EVERYWHERE, maxMB: 10 }, files: { ...EVERYWHERE, maxMB: 1 }, gifs: EVERYWHERE, voice: EVERYWHERE },
};

/** Stored rules over the defaults, per network and kind, so kinds added later get their defaults. */
export function mergeAutoDl(stored: unknown): AutoDl {
  const s = (stored ?? {}) as Partial<Record<keyof AutoDl, Partial<Record<DlKind, object>>>>;
  const net = (n: keyof AutoDl) => Object.fromEntries((Object.keys(AUTO_DL_DEFAULT[n]) as DlKind[])
    .map((k) => [k, { ...AUTO_DL_DEFAULT[n][k], ...s[n]?.[k] }])) as DlRules;
  return { mobile: net("mobile"), wifi: net("wifi") };
}

/** Whether media of `kind` (and `size` bytes, if known) downloads by itself in this kind of chat. */
export function shouldAutoDl(rules: DlRules, kind: DlKind, isDM: boolean, size?: number) {
  const r = rules[kind];
  if (!(isDM ? r.dm : r.group)) return false;
  return !("maxMB" in r) || !r.maxMB || !size || size <= r.maxMB * 1024 * 1024;
}

/** Size-limit slider stops in MB; 0 = no limit (last). */
export const DL_STEPS = [1, 5, 10, 50, 100, 0] as const;
/** Slider index for a stored limit: smallest step not below it; above 100 or 0 = no limit. */
export function dlStep(maxMB: number): number {
  if (!maxMB) return DL_STEPS.length - 1;
  const i = DL_STEPS.findIndex((s) => s !== 0 && s >= maxMB);
  return i < 0 ? DL_STEPS.length - 1 : i;
}
export const dlOn = (who: DlWho) => who.dm || who.group;

/** Immutable update of one kind's rule on one network. */
export function setDlKind(a: AutoDl, net: keyof AutoDl, kind: DlKind, patch: Partial<DlWho & { maxMB: number }>): AutoDl {
  return { ...a, [net]: { ...a[net], [kind]: { ...a[net][kind], ...patch } } };
}

export function devicePlatform(name: string | undefined): "android" | "ios" | "web" | "desktop" | "other" {
  const n = (name ?? "").toLowerCase();
  const has = (...w: string[]) => w.some((x) => n.includes(x));
  return has("android") ? "android" : has("web", "chrome", "firefox", "safari", "browser") ? "web" : has("ios", "iphone", "ipad") ? "ios" : has("desktop", "windows", "mac", "linux", "electron") ? "desktop" : "other";
}

/** [root, …, v] following `parent`; a view with no parent hangs off root. */
export function viewChain<V extends string>(v: V, parent: Partial<Record<V, V>>, root: V): V[] {
  const out: V[] = [];
  for (let c: V | undefined = v; c && c !== root && !out.includes(c); c = parent[c] ?? root) out.unshift(c);
  return [root, ...out];
}

// ---------- blurhash (MSC2448: info["xyz.amorgan.blurhash"]) ----------

const B83 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~";
const enc83 = (n: number, len: number) => { let s = ""; for (let i = len - 1; i >= 0; i--) s += B83[Math.floor(n / 83 ** i) % 83]; return s; };
const dec83 = (s: string) => [...s].reduce((n, c) => n * 83 + B83.indexOf(c), 0);
const toLinear = (v: number) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const toSrgb = (v: number) => { const x = Math.max(0, Math.min(1, v)); return Math.trunc((x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055) * 255 + 0.5); };
const signPow = (v: number, e: number) => Math.sign(v) * Math.abs(v) ** e;

/** RGBA pixels (keep them small, ~32px: the cost is pixels × components) → blurhash. */
export function blurhashEncode(px: Uint8ClampedArray, w: number, h: number, cx = 4, cy = 3) {
  const f: number[][] = [];
  for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
    const norm = i || j ? 2 : 1, rgb = [0, 0, 0];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const basis = norm * Math.cos((Math.PI * i * x) / w) * Math.cos((Math.PI * j * y) / h), o = 4 * (x + y * w);
      for (let k = 0; k < 3; k++) rgb[k] += basis * toLinear(px[o + k]);
    }
    f.push(rgb.map((v) => v / (w * h)));
  }
  const [dc, ...ac] = f;
  const q = ac.length ? Math.max(0, Math.min(82, Math.floor(Math.max(...ac.flat().map(Math.abs)) * 166 - 0.5))) : 0;
  const maxV = (q + 1) / 166;
  const quant = (v: number) => Math.max(0, Math.min(18, Math.floor(signPow(v / maxV, 0.5) * 9 + 9.5)));
  return enc83(cx - 1 + (cy - 1) * 9, 1) + enc83(q, 1) + enc83((toSrgb(dc[0]) << 16) + (toSrgb(dc[1]) << 8) + toSrgb(dc[2]), 4)
    + ac.map((c) => enc83(quant(c[0]) * 361 + quant(c[1]) * 19 + quant(c[2]), 2)).join("");
}

/** blurhash → w×h RGBA pixels; null if it isn't a valid hash (it comes from other people's events). */
export function blurhashDecode(hash: string, w: number, h: number): Uint8ClampedArray | null {
  if (typeof hash !== "string" || hash.length < 6 || [...hash].some((c) => !B83.includes(c))) return null;
  const n = dec83(hash[0]), cy = Math.floor(n / 9) + 1, cx = (n % 9) + 1;
  if (hash.length !== 4 + 2 * cx * cy) return null;
  const maxV = (dec83(hash[1]) + 1) / 166, dc = dec83(hash.slice(2, 6));
  const colors = [[dc >> 16, (dc >> 8) & 255, dc & 255].map(toLinear)];
  for (let i = 1; i < cx * cy; i++) {
    const v = dec83(hash.slice(4 + 2 * i, 6 + 2 * i));
    colors.push([Math.floor(v / 361), Math.floor(v / 19) % 19, v % 19].map((d) => signPow((d - 9) / 9, 2) * maxV));
  }
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const rgb = [0, 0, 0];
    for (let j = 0; j < cy; j++) for (let i = 0; i < cx; i++) {
      const basis = Math.cos((Math.PI * x * i) / w) * Math.cos((Math.PI * y * j) / h), c = colors[i + j * cx];
      for (let k = 0; k < 3; k++) rgb[k] += c[k] * basis;
    }
    const o = 4 * (x + y * w);
    px.set([...rgb.map(toSrgb), 255], o);
  }
  return px;
}

// ---------- scheduled messages ----------

/** The days a message can be scheduled for: today, tomorrow, then weekday and date (Jalali), as each day's local midnight. */
export function scheduleDays(now = Date.now(), n = 31) {
  const d = new Date(now);
  return Array.from({ length: n }, (_, i) => {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i).getTime();
    return { ts: day, label: i === 0 ? t("day.today") : i === 1 ? t("day.tomorrow") : t("day.weekdayDate", { weekday: WEEKDAY.format(day), date: DAY_MONTH.format(day) }) };
  });
}

/** A length of time in its biggest whole unit: "۳۰ روز", "۵ ساعت", "۱۰ دقیقه". */
export function fmtSpan(ms: number) {
  const [n, unit] = ms >= 86_400_000 ? [ms / 86_400_000, "span.days" as const] : ms >= 3_600_000 ? [ms / 3_600_000, "span.hours" as const] : [ms / 60_000, "span.minutes" as const];
  return t(unit, { count: Math.floor(n) });
}

/** When a scheduled message goes out, for its list row: "امروز ساعت ۲۱:۰۰", "۱۹ مهر ساعت ۰۹:۳۰". */
export const scheduleLabel = (ts: number, now = Date.now()) => t("time.dayAt", { day: dayLabel(ts, now), time: TIME.format(ts) });

/** The soonest a message can be scheduled: the start of the next whole minute after a minute from now. */
export const earliestPick = (now = Date.now()) => Math.floor((now + 60_000) / 60_000) * 60_000 + 60_000;
const dayStart = (ts: number) => new Date(new Date(ts).toDateString()).getTime();
/** Hours the wheel offers on a day (its local midnight): all 24, fewer on the earliest day, none before it. */
export function wheelHours(dayTs: number, now = Date.now()) {
  const e = earliestPick(now), d = dayStart(dayTs), ed = dayStart(e);
  const from = d < ed ? 24 : d === ed ? new Date(e).getHours() : 0;
  return Array.from({ length: 24 - from }, (_, i) => from + i);
}
/** Minutes the wheel offers in an hour of that day: all 60, but only from the earliest minute in the earliest hour. */
export function wheelMinutes(dayTs: number, hour: number, now = Date.now()) {
  const e = new Date(earliestPick(now));
  const from = dayStart(dayTs) === dayStart(e.getTime()) && hour === e.getHours() ? e.getMinutes() : 0;
  return Array.from({ length: 60 - from }, (_, i) => from + i);
}
export const clampPick = (ts: number, now = Date.now()) => Math.max(ts, earliestPick(now));
const dayWord = (ts: number, now: number) => {
  const diff = Math.round((dayStart(ts) - dayStart(now)) / 86_400_000);
  return diff === 0 ? t("day.today") : diff === 1 ? t("day.tomorrow") : (YEAR.format(ts) === YEAR.format(now) ? DAY_MONTH : DAY_MONTH_YEAR).format(ts);
};
/** "زمان‌بندی برای فردا": the chip over a day's scheduled messages. */
export const scheduleDayChip = (ts: number, now = Date.now()) => t("schedule.dayChip", { day: dayWord(ts, now) });
/** The delayed-event types listed as scheduled messages. */
export const isScheduledType = (type: string) => ["m.room.message", "m.room.encrypted", "m.sticker", "org.matrix.msc3381.poll.start"].includes(type);
/** Scheduled messages (sorted by sendAt) grouped by local day, each with its chip label. */
export function groupScheduled<T extends { sendAt: number }>(list: T[], now = Date.now()) {
  const out: { day: number; label: string; items: T[] }[] = [];
  for (const s of list) {
    const day = dayStart(s.sendAt);
    if (out[out.length - 1]?.day !== day) out.push({ day, label: scheduleDayChip(s.sendAt, now), items: [] });
    out[out.length - 1].items.push(s);
  }
  return out;
}

// ---------- synced drafts ----------
// In encrypted rooms a draft goes to account data sealed with AES-GCM, under a key HKDF-derived from the key-backup private key:
// every device of ours that holds the backup can read it, the server can't. The room id is bound in, so a draft can't be moved to another room.
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
export async function deriveDraftKey(backupKey: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", backupKey, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: new TextEncoder().encode("panbeh drafts") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function sealDraft(key: CryptoKey, roomId: string, obj: object): Promise<{ iv: string; ciphertext: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(roomId) }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return { iv: b64(iv), ciphertext: b64(new Uint8Array(ct)) };
}
/** Throws on a wrong key, a wrong room or tampering. */
export async function openDraft<T>(key: CryptoKey, roomId: string, c: { iv: string; ciphertext: string }): Promise<T> {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(c.iv), additionalData: new TextEncoder().encode(roomId) }, key, unb64(c.ciphertext));
  return JSON.parse(new TextDecoder().decode(pt));
}

/** One page of cached history (historyCache.ts) from `older`: what's kept before the page's start, newest first, one past
 *  the page if there is more. Then the next page starts at a cache token; at the cache's end, at the server's token
 *  where the cached run stops (none: the start of the chat). null: ask the server — the run's token is the one paged from,
 *  so its kept rows aren't really before it, and the SDK reads an end equal to the start as the start of the chat. */
export function cachedSlice<T extends { id: string }>(older: T[], n: number, back: string | null, prefix: string, from: string): { chunk: T[]; end?: string } | null {
  const chunk = older.slice(0, n);
  if (older.length > n) return { chunk, end: prefix + chunk.at(-1)!.id };
  if (back === from) return null;
  return back ? { chunk, end: back } : { chunk };
}

/** Up to 3 emoji and nothing else (spaces allowed): shown big, without a bubble. A stray U+FE0F after one is allowed:
 *  emojibase (our picker) writes 👍️ ⭐️ ✨️ and ~150 more that way, which isn't their RGI form. */
let EMOJI_ONLY: RegExp;
try { EMOJI_ONLY = new RegExp("^\\s*(?:\\p{RGI_Emoji}\\uFE0F?\\s*){1,3}$", "v"); }
catch { EMOJI_ONLY = /^(?:\p{Extended_Pictographic}\uFE0F?){1,3}$/u; } // an old WebView without the v flag
export const isEmojiOnly = (s: string) => EMOJI_ONLY.test(s);

/** The connection line for the headers (SyncState values, as strings to keep the SDK out). null: live. */
export type SyncStatus = "offline" | "connecting" | "updating" | null;
export function syncStatusOf(online: boolean, state: string | null | undefined): SyncStatus {
  if (!online) return "offline";
  if (state === "SYNCING" || state === "STOPPED") return null;
  if (state === "ERROR" || state === "RECONNECTING") return "connecting";
  return "updating"; // not started, PREPARED (from the cache), CATCHUP
}

/** A sender's file name made safe to save under: no folders (../), no characters Windows/Android refuse, no leading dot
 *  (hidden, or ".."), at most 200 characters. The native side checks again (SAST M-1). */
export const safeFileName = (name: string) =>
  name.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, "_").replace(/^[.\s]+/, "").slice(0, 200).trim() || "file";

/** The response as soon as its headers are in; its JSON body also goes to f, on the side. Not awaited: matrix-js-sdk's
 *  request timer runs until fetch resolves, so reading the body first put the download under it too. A catch-up /sync has
 *  0 + 80 s; a big one on a slow link didn't make it, and every retry asked for the same one (stuck on "Connecting…"). */
export const peekJson = <T>(res: Promise<Response>, f: (body: T) => void) => res.then((r) => {
  if (r.ok) r.clone().json().then(f).catch(() => {});
  return r;
});

/** A recovery key as typed or pasted on a phone. None of these can be in a key, and each made a right one fail: any
 *  spacing (line breaks, no-break spaces), the invisible marks Farsi apps put around Latin text (ZWNJ, direction marks),
 *  Persian or Arabic digits from a Farsi keyboard. */
export const cleanRecoveryKey = (s: string) =>
  s.replace(/[\s\p{Cf}]/gu, "").replace(/[۰-۹٠-٩]/g, (d) => String(d.charCodeAt(0) & 15));

/** Distinct senders, newest first (input is oldest to newest), at most `max`. */
export const recentSenders = (senders: string[], max = 3): string[] => [...new Set([...senders].reverse())].slice(0, max);

/** Threads with unread first, then each group by latest reply; returns a new array. */
export const sortThreads = <T extends { unread: number; last: number }>(xs: T[]): T[] =>
  [...xs].sort((a, b) => Number(b.unread > 0) - Number(a.unread > 0) || b.last - a.last);

/** Adds item to the picks, or removes it if already there; the rest keep their order (a pick's number is index + 1). */
export const togglePick = <T>(picks: T[], item: T, eq: (a: T, b: T) => boolean): T[] =>
  picks.some((p) => eq(p, item)) ? picks.filter((p) => !eq(p, item)) : [...picks, item];

/** What the phone's photo permission allows (src/gallery.ts re-exports this). */
export type GalleryState = "granted" | "partial" | "denied" | "blocked" | "unasked";

/** What the media sheet shows for a permission state: the grid, a card asking / explaining, a "manage" link for partial access. */
export const galleryView = (s: GalleryState): { grid: boolean; card: "none" | "ask" | "denied" | "blocked"; manage: boolean } => ({
  grid: s === "granted" || s === "partial",
  card: s === "unasked" ? "ask" : s === "denied" || s === "blocked" ? s : "none",
  manage: s === "partial",
});

/** A small popover on desktop (mouse, wider than the app's 700px breakpoint), else the bottom sheet. */
export const sheetSize = (vw: number, finePointer: boolean): "compact" | "sheet" => (finePointer && vw >= 701 ? "compact" : "sheet");

/** Pending uploads with consecutive equal album ids become one array (even a lone survivor of a cancel); the rest stay single. */
export function albumUploads<U extends { id: number | string; album?: { id: string } }>(us: U[]): (U | U[])[] {
  const out: (U | U[])[] = [];
  for (const u of us) {
    const last = out.at(-1);
    if (!u.album) out.push(u);
    else if (Array.isArray(last) && last[0].album!.id === u.album.id) last.push(u);
    else out.push([u]);
  }
  return out;
}

/** Ids of finished album uploads that may leave the pending list: every upload of their album is done (a cancelled one is already gone).
 *  Until then they stay, so the album is one bubble while it uploads. */
export function settledAlbums<U extends { id: number; album?: { id: string }; done?: boolean }>(us: U[]): number[] {
  const open = new Set(us.filter((u) => u.album && !u.done).map((u) => u.album!.id));
  return us.filter((u) => u.album && u.done && !open.has(u.album.id)).map((u) => u.id);
}

/** An album photo is cancelled: who takes over what it carried. The caption goes to the last and the reply to the first sibling that
 *  hasn't started (a started one has built its message). Nobody left: the caption goes out as text (with the reply). */
export function handOver<U extends { id: number; album?: { id: string }; done?: boolean; started?: boolean }>(
  gone: U, carries: { caption: boolean; reply: boolean }, us: U[],
): { caption?: number; reply?: number; asText?: boolean } {
  const free = us.filter((u) => u.id !== gone.id && u.album && u.album.id === gone.album?.id && !u.done && !u.started);
  if (carries.caption && !free.length) return { asText: true };
  return { ...(carries.caption && { caption: free.at(-1)!.id }), ...(carries.reply && free.length && { reply: free[0].id }) };
}

/** Whether the app shows dark: an explicit theme attribute wins, otherwise the system's preference. */
export const appDark = (attr: string | undefined, prefersDark: boolean) => attr === "dark" || (attr !== "light" && prefersDark);

export type StickerRef = { url: string; body: string; info?: Record<string, unknown> };
/** Saved/recent stickers with `s` first, deduped by url, cut to `cap`. */
export const withSticker = (list: StickerRef[], s: StickerRef, cap: number) => [s, ...list.filter((x) => x.url !== s.url)].slice(0, cap);
export const withoutSticker = (list: StickerRef[], url: string) => list.filter((x) => x.url !== url);
/** Drops skin-tone modifiers (U+1F3FB–1F3FF). */
export const stripTone = (u: string) => u.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "");
/** Greedy justified rows: fill `width` at `target` height, then scale the row to fit; the last row stays at `target`. Missing/0/NaN size = square. */
export function justifyRows(sizes: { w?: number; h?: number }[], width: number, target: number, gap: number) {
  const ar = sizes.map((s) => (s.w! > 0 && s.h! > 0 ? s.w! / s.h! : 1));
  const rows: { start: number; end: number; height: number }[] = [];
  let start = 0, sum = 0;
  ar.forEach((a, i) => {
    sum += a;
    const n = i + 1 - start;
    if (sum * target + gap * (n - 1) >= width) {
      rows.push({ start, end: i + 1, height: (width - gap * (n - 1)) / sum });
      start = i + 1; sum = 0;
    }
  });
  if (start < ar.length) rows.push({ start, end: ar.length, height: target });
  return rows;
}

/** Whether a chat turns incoming voice messages into text by itself: its own choice ("on", "off"), else Settings'. */
export const autoVoiceTextIn = (chat: "default" | "on" | "off", all: boolean) => chat === "on" || (chat === "default" && all);

/** PIN lengths the lock offers. */
export const PIN_LENGTHS = [4, 6] as const;
/** Pages of the lock setup flow. */
export type LockStep = "intro" | "create" | "repeat" | "options" | "verify";
/** The page the back arrow goes to; null where there is no back. */
export const lockStepBack = (s: LockStep, hadPin: boolean): LockStep | null => (s === "repeat" ? "create" : s === "create" ? (hadPin ? "options" : "intro") : null);
/** A pad key from a keyboard event: digit (Persian too), "⌫" or "ok"; null for anything else. */
export function pinKey(e: { key: string }): string | null {
  if (/^[0-9]$/.test(e.key)) return e.key;
  const p = "۰۱۲۳۴۵۶۷۸۹".indexOf(e.key);
  if (e.key.length === 1 && p >= 0) return String(p);
  return e.key === "Backspace" ? "⌫" : e.key === "Enter" ? "ok" : null;
}

type Linked<T> = { getNeighbouringTimeline(d: "b" | "f"): T | null };
/** The run of linked timelines `tl` belongs to, oldest first. A window opened around an old event (a pin, a reply)
 *  is its own timeline until paging forwards reaches the live one; the SDK links them then. Each one once: two windows
 *  paged into each other from both sides can end up linked in a circle, and walking that never ended. */
export function chainOf<T extends Linked<T>>(tl: T): T[] {
  const seen = new Set([tl]);
  let first = tl;
  for (let p; (p = first.getNeighbouringTimeline("b")) && !seen.has(p); first = p) seen.add(p);
  const out = new Set([first]);
  for (let at: T | null = first; (at = at.getNeighbouringTimeline("f")) && !out.has(at); ) out.add(at);
  return [...out];
}

/** Tabs of the "who reacted / who has seen" sheet and the open one. Seen is for my own messages; a lone emoji gets no tab ("all",
 *  the Reactions tab, shows the same people), and one tab is no tabs. Emoji tabs are "k:" + key: a reaction can be any text, "seen" too. */
export function whoTabs(keys: string[], mine: boolean, picked: string): { tabs: string[]; tab: string } {
  const all = keys.length ? [...(mine ? ["seen"] : []), "all", ...(keys.length > 1 ? keys.map((k) => "k:" + k) : [])] : [];
  const tabs = all.length > 1 ? all : [];
  return { tabs, tab: tabs.includes(picked) ? picked : mine && !keys.length ? "seen" : "all" };
}

/** The tab a held reaction pill opens the who-reacted sheet on: that emoji's own. */
export const heldTab = (key: string) => "k:" + key;

/** The one custom (mxc) emoji the who-reacted sheet is showing, if any: the open emoji tab's, or the message's only reaction
 *  on the All tab. The sheet offers to add it to my emoji, as right-clicking its pill used to. */
export function shownCustomKey(keys: string[], tab: string): string | null {
  const k = tab.startsWith("k:") ? tab.slice(2) : tab === "all" && keys.length === 1 ? keys[0] : null;
  return k?.startsWith("mxc://") && keys.includes(k) ? k : null;
}

/** Older history, a page at a time (`step`), until one brings something to show or the chat's start: a page of only hidden
 *  events moves nothing on screen, so nothing would ask for the next. A failed one is retried, ever more slowly. */
export async function pageUntil(step: () => Promise<"shown" | "hidden" | "start" | "failed">, wanted: () => boolean, sleep = (ms: number) => new Promise<unknown>((r) => setTimeout(r, ms))) {
  for (let wait = 1000; ;) {
    const got = await step();
    if (got === "shown" || got === "start") return;
    if (got === "failed") { await sleep(wait); wait = Math.min(wait * 2, 15_000); }
    else wait = 1000;
    if (!wanted()) return;
  }
}

/** The edit a message shows: the newest one by its own sender. */
export const latestEdit = <T extends { sender: string; ts: number }>(sender: string, edits: T[]) =>
  edits.filter((e) => e.sender === sender).sort((a, b) => b.ts - a.ts)[0];
