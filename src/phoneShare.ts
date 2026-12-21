import type { Room as LkRoom, TrackPublishOptions, LocalTrackPublication } from "livekit-client";
const native = () => import("./native.ts"); // lazy: the tests load this file without the app

/** "avc1.PPCCLL" from the first SPS NAL (type 7) in an Annex B buffer: profile, constraint flags, level. */
export function codecOf(sps: Uint8Array): string {
  for (let i = 0; i + 4 < sps.length; i++) {
    if (sps[i] === 0 && sps[i + 1] === 0 && (sps[i + 2] === 1 || (sps[i + 2] === 0 && sps[i + 3] === 1))) {
      const n = i + (sps[i + 2] === 1 ? 3 : 4);
      if ((sps[n] & 0x1f) === 7 && n + 3 < sps.length) return "avc1" + "." + [1, 2, 3].map((k) => sps[n + k].toString(16).padStart(2, "0")).join("");
    }
  }
  throw new Error("no SPS");
}

/** Native's frame: 1 byte key flag, 8 bytes big-endian timestamp (µs), then Annex B (a key frame leads with SPS/PPS). */
export function parseChunk(buf: ArrayBuffer): { key: boolean; ts: number; data: Uint8Array } {
  const v = new DataView(buf);
  return { key: v.getUint8(0) === 1, ts: Number(v.getBigUint64(1)), data: new Uint8Array(buf, 9) };
}

export const phoneShareSupported = async () =>
  typeof VideoDecoder !== "undefined" && "MediaStreamTrackGenerator" in globalThis && await (await native()).nativeScreenShareSupported();

type Gen = MediaStreamTrack & { writable: WritableStream<VideoFrame> };
let gen: Gen | undefined, decoder: VideoDecoder | undefined, codec: string | undefined, synced = false;
let pub: { lk: LkRoom; track: MediaStreamTrack; p?: LocalTrackPublication } | undefined;
let offStop: (() => void) | undefined, onEnd: (() => void) | undefined;

export const phoneSharing = () => !!gen;

const share = () => (window as unknown as { panbehShare: { postMessage(m: string): void; onmessage: ((e: { data: ArrayBuffer }) => void) | null } }).panbehShare;

function configure(c: string) {
  decoder?.close();
  const writer = gen!.writable.getWriter();
  decoder = new VideoDecoder({
    output: (f) => { void writer.write(f).catch(() => {}).finally(() => f.close()); },
    error: () => { synced = false; codec = undefined; }, // wait for the next key frame, which configures a fresh decoder
  });
  decoder.configure({ codec: c, optimizeForLatency: true });
  codec = c;
}

function onFrame(e: { data: ArrayBuffer }) {
  if (!gen || !(e.data instanceof ArrayBuffer)) return;
  const { key, ts, data } = parseChunk(e.data);
  if (key) {
    const c = codecOf(data);
    if (c !== codec || decoder?.state !== "configured") configure(c);
    synced = true;
  } else if (!synced || decoder?.state !== "configured") return;
  decoder!.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: ts, data }));
}

async function publish(lk: LkRoom, opts: TrackPublishOptions) {
  const track = gen!.clone(); // the room stops what it publishes when it disconnects; the capture goes on for the next room
  pub = { lk, track };
  pub.p = await lk.localParticipant.publishTrack(track, opts);
}

/** Android's consent, then the phone's screen decoded and published as the call's screen share. Already sharing: publishes it to `lk` (a rejoin).
 *  opts: LiveKit publish options (source ScreenShare, no simulcast, the quality preset). onEnd: it stopped on its own (the user, the system, an error). */
export async function startPhoneShare(lk: LkRoom, opts: TrackPublishOptions, ended: () => void): Promise<void> {
  onEnd = ended;
  if (!gen) {
    gen = new (globalThis as unknown as { MediaStreamTrackGenerator: new (i: { kind: "video" }) => Gen }).MediaStreamTrackGenerator({ kind: "video" });
    synced = false; codec = undefined;
    const s = share();
    s.onmessage = onFrame;
    s.postMessage("hello"); // native gets its way back to the page from the first message
    const n = await native();
    offStop = n.onScreenShareStopped(() => { const f = onEnd; stopPhoneShare(); f?.(); });
    try { await n.nativeScreenShare(true); } catch (e) { stopPhoneShare(); throw e; }
  }
  if (gen) await publish(lk, opts); // (stopped while the consent was up: nothing to publish)
}

/** Idempotent. Not for a rejoin: that republishes from the still-running capture. */
export function stopPhoneShare() {
  if (!gen) return;
  const { track, lk } = pub ?? {};
  pub = undefined;
  if (track) { lk?.localParticipant.unpublishTrack(track, true)?.catch(() => {}); track.stop(); }
  decoder?.close(); decoder = undefined;
  gen.stop(); gen = undefined;
  offStop?.(); offStop = undefined;
  try { share().onmessage = null; } catch { /* page without the listener */ }
  void native().then((n) => n.nativeScreenShare(false)).catch(() => {});
}
