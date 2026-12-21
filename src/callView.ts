// Call decisions that need neither the SDK nor LiveKit: inputs are plain strings and numbers.

export type EndReason = "declined" | "busy" | "noAnswer" | "lost" | "ended";

/** How long the "ended" screen stays, and how long we wait for someone whose connection dropped. */
export const ENDED_MS = 2000, PEER_WAIT_MS = 30_000;

/** A legacy call's hang-up code (m.call.hangup `reason`), or a reject. */
export function legacyEnd(code: string | undefined, rejected: boolean, wasConnected: boolean): EndReason {
  if (rejected) return "declined";
  if (code === "user_busy") return "busy";
  if (code === "invite_timeout") return "noAnswer";
  if (code === "ice_failed" || code === "ice_timeout" || code === "keep_alive_timeout" || (!wasConnected && code === "unknown_error")) return "lost";
  return "ended";
}

/** Someone meant us to be out: rejoining would fight them. */
const FINAL = ["CLIENT_INITIATED", "DUPLICATE_IDENTITY", "PARTICIPANT_REMOVED", "ROOM_DELETED", "ROOM_CLOSED"];

/** `reason`: a LiveKit DisconnectReason name. */
export const canRejoin = (reason: string | undefined) => !reason || !FINAL.includes(reason);

/** The other side of a 1:1: still here, maybe coming back, or gone. `leftReason`: how they left LiveKit, when it said. */
export function peerGone(p: { inLivekit: boolean; leftReason?: string; hasMembership: boolean; waiting: boolean }): "stay" | "wait" | "end" {
  if (p.inLivekit) return "stay";
  if (p.leftReason === "CLIENT_INITIATED") return "end";
  // the server drops the membership of someone offline within seconds (delayed leave), so while waiting that means nothing
  return p.hasMembership || p.waiting || p.leftReason ? "wait" : "end";
}

const LEVELS: Record<string, 0 | 1 | 3 | 4> = { excellent: 4, good: 3, poor: 1, lost: 0 };

/** A LiveKit ConnectionQuality as signal bars; undefined = not known yet. */
export const signalLevel = (quality: string | undefined) => LEVELS[quality ?? ""];

export const worseSignal = (a?: number, b?: number) => a === undefined ? b : b === undefined ? a : Math.min(a, b);

/** Talking while muted: true once `holdMs` of talk passed (pauses under 500 ms allowed), then quiet for `everyMs`. */
export function talkGate({ level = 0.04, holdMs = 1000, everyMs = 30_000 } = {}) {
  let since: number | undefined, last = 0, told: number | undefined;
  return (rms: number, now: number) => {
    if (rms < level) {
      if (now - last >= 500) since = undefined;
      return false;
    }
    since ??= now;
    last = now;
    if (now - since < holdMs || (told !== undefined && now - told < everyMs)) return false;
    told = now;
    return true;
  };
}

export type RowKey = "speaker" | "share" | "video" | "mute" | "hand" | "emoji" | "end";

/** The bottom row, in reading order. Phones have the speaker, computers that can share have share. */
export function bottomRow(o: { native: boolean; group: boolean; legacy: boolean; canShare: boolean }): RowKey[] {
  return [o.native && "speaker", o.canShare && "share", "video", "mute", o.group && !o.legacy && "hand", !o.legacy && "emoji", "end"].filter(Boolean) as RowKey[];
}

export type Seat = { key: string; joined: number; local: boolean }; // joined: membership createdTs(), or LiveKit joinedAt if no membership yet

const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** You first, then by join time; ties by key so the order never flickers. */
export function tileOrder(seats: Seat[]): string[] {
  return [...seats].sort((a, b) => Number(b.local) - Number(a.local) || a.joined - b.joined || byKey(a.key, b.key)).map((s) => s.key);
}

/** Fixed-size pages: a join only ever adds to the last page. */
export function pages(order: string[], perPage: number): string[][] {
  return Array.from({ length: Math.ceil(order.length / perPage) }, (_, i) => order.slice(i * perPage, (i + 1) * perPage));
}

export const PER_PAGE = { phone: 6, computer: 9 };

/** Phones: one tile, two stacked, then a grid. Computers: one, then a grid. */
export function videoLayout(n: number, phone: boolean): "one" | "stack" | "grid" {
  if (n <= 1) return "one";
  if (phone && n === 2) return "stack";
  return "grid";
}

/** Voice tiles: two columns up to four people, three after. */
export const voiceCols = (n: number): 2 | 3 => (n <= 4 ? 2 : 3);

/** The tile on the big stage: a pinned tile if it is still here, else the newest screen share that is not ours. */
export function spotlight(o: { pin?: string; shares: { key: string; since: number; local: boolean }[]; present: string[] }): string | undefined {
  if (o.pin !== undefined) return o.present.includes(o.pin) ? o.pin : undefined;
  let best: { key: string; since: number } | undefined;
  for (const s of o.shares) if (!s.local && o.present.includes(s.key) && (!best || s.since > best.since)) best = s;
  return best?.key;
}

/** The thumbnails beside the big tile. The speaker is always among them: if not in the first `slots`, takes the last one. */
export function stripOf(order: string[], big: string, speaking: string | undefined, slots: number): string[] {
  const others = order.filter((k) => k !== big);
  const out = others.slice(0, slots);
  // ponytail: a speaker who is not in the first slots replaces the last one; no smarter ranking
  if (speaking !== undefined && speaking !== big && !out.includes(speaking) && others.includes(speaking) && out.length) out[out.length - 1] = speaking;
  return out;
}

/** A speaker on another page: the page to jump to, so the talker is one tap away. */
export function offPageSpeaker(pageList: string[][], current: number, speaking: string[]): { key: string; page: number } | undefined {
  for (const key of speaking) {
    const page = pageList.findIndex((p) => p.includes(key));
    if (page !== -1 && page !== current) return { key, page };
  }
  return undefined;
}

/** Raised hands, by when they went up. */
export function handOrder(hands: { key: string; ts: number }[]): string[] {
  return [...hands].sort((a, b) => a.ts - b.ts).map((h) => h.key);
}

export type PersonRow = { key: string; name: string; hand?: number; speaking: boolean };

const collator = new Intl.Collator();

/** Hands first by when they went up, then who is speaking, then name. */
export function peopleOrder(rows: PersonRow[]): string[] {
  return [...rows]
    .sort((a, b) => Number(a.hand === undefined) - Number(b.hand === undefined) || (a.hand ?? 0) - (b.hand ?? 0) || Number(b.speaking) - Number(a.speaking) || collator.compare(a.name, b.name))
    .map((r) => r.key);
}

export type NoteEv = { kind: "join" | "leave"; name: string };
export type NoteOut = { kind: "join" | "leave"; name: string } | { kind: "join" | "leave"; count: number };

/** Join/leave notices for a batch: up to two names per kind, more becomes one count. */
export function batchNotes(evs: NoteEv[]): NoteOut[] {
  const out: NoteOut[] = [];
  for (const kind of ["join", "leave"] as const) {
    const names = evs.filter((e) => e.kind === kind).map((e) => e.name);
    if (names.length === 0) continue;
    if (names.length <= 2) out.push(...names.map((name) => ({ kind, name })));
    else out.push({ kind, count: names.length });
  }
  return out;
}
