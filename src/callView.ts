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
