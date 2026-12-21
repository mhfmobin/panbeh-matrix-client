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

/** Dev only (?fakeShare=1): Chrome pretends to be the phone and shares a moving canvas. Dead code in a production build. */
export const fakeShare = import.meta.env?.DEV && location.search.includes("fakeShare=1");
function fakeTrack(): Gen {
  const c = document.createElement("canvas");
  c.width = 360; c.height = 780;
  const g = c.getContext("2d")!;
  let n = 0;
  const id = setInterval(() => { if (!gen) return clearInterval(id); g.fillStyle = `hsl(${(n += 3) % 360} 60% 40%)`; g.fillRect(0, 0, 360, 780); }, 100);
  return c.captureStream(10).getVideoTracks()[0] as Gen;
}

export const phoneShareSupported = async () => fakeShare ||
  typeof VideoDecoder !== "undefined" && "MediaStreamTrackGenerator" in globalThis && await (await native()).nativeScreenShareSupported();

type Gen = MediaStreamTrack & { writable: WritableStream<VideoFrame> };
let gen: Gen | undefined, writer: WritableStreamDefaultWriter<VideoFrame> | undefined, decoder: VideoDecoder | undefined, codec: string | undefined, synced = false;
let pub: { lk: LkRoom; track: MediaStreamTrack } | undefined;
let offStop: (() => void) | undefined, onEnd: (() => void) | undefined;
let token = 0; // one per capture: a start or publish still in flight when it was stopped sees the number changed
const MAX_QUEUE = 10;

export const phoneSharing = () => !!gen;

const share = () => (window as unknown as { panbehShare: { postMessage(m: string): void; onmessage: ((e: { data: ArrayBuffer }) => void) | null } }).panbehShare;

function configure(c: string) {
  if (decoder && decoder.state !== "closed") decoder.close();
  decoder = new VideoDecoder({
    output: (f) => { if (!writer) return f.close(); void writer.write(f).catch(() => {}).finally(() => f.close()); },
    error: () => { synced = false; codec = undefined; }, // wait for the next key frame, which configures a fresh decoder
  });
  decoder.configure({ codec: c, optimizeForLatency: true });
  codec = c;
}

function onFrame(e: { data: ArrayBuffer }) {
  if (!gen || !(e.data instanceof ArrayBuffer)) return;
  try {
    const { key, ts, data } = parseChunk(e.data);
    if (key) {
      const c = codecOf(data);
      if (c !== codec || decoder?.state !== "configured") configure(c);
      synced = true;
    } else if (!synced || decoder?.state !== "configured") return;
    else if (decoder.decodeQueueSize > MAX_QUEUE) { synced = false; return; } // behind: later deltas lack their reference, so wait for the next key frame
    decoder!.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: ts, data }));
  } catch { synced = false; codec = undefined; }
}

async function publish(lk: LkRoom, opts: TrackPublishOptions) {
  const my = token;
  const track = gen!.clone(); // the room stops what it publishes when it disconnects; the capture goes on for the next room
  pub = { lk, track };
  try { await lk.localParticipant.publishTrack(track, opts); } catch (e) { if (pub?.track === track) pub = undefined; track.stop(); throw e; }
  if (token !== my || pub?.track !== track) { // stopped meanwhile
    lk.localParticipant.unpublishTrack(track, true).catch(() => {});
    track.stop();
  }
}

/** Android's consent, then the phone's screen decoded and published as the call's screen share.
 *  opts: LiveKit publish options (source ScreenShare, no simulcast, the quality preset). onEnd: it stopped on its own (the user, the system, an error). */
export async function startPhoneShare(lk: LkRoom, opts: TrackPublishOptions, onEnded: () => void): Promise<void> {
  if (gen) return;
  onEnd = onEnded;
  const my = ++token;
  if (fakeShare) { // the rig can fire what native's screenShareStopped does
    (window as unknown as Record<string, unknown>).__fakeShareStop = () => { const f = onEnd; stopPhoneShare(); f?.(); };
    gen = fakeTrack(); return publish(lk, opts);
  }
  gen = new (globalThis as unknown as { MediaStreamTrackGenerator: new (i: { kind: "video" }) => Gen }).MediaStreamTrackGenerator({ kind: "video" });
  writer = gen.writable.getWriter();
  synced = false; codec = undefined;
  const s = share();
  s.onmessage = onFrame;
  s.postMessage("hello"); // native gets its way back to the page from the first message
  const n = await native();
  if (token !== my) return;
  offStop = n.onScreenShareStopped(() => { const f = onEnd; stopPhoneShare(); f?.(); });
  try { await n.nativeScreenShare(true); } catch (e) { if (token === my) stopPhoneShare(); throw e; }
  if (token !== my) return void n.nativeScreenShare(false).catch(() => {}); // stopped while the consent was up: native ignored that, so stop it now
  await publish(lk, opts);
}

/** A rejoin: the capture is still running, so publish it to the new room. Never starts one. */
export async function republishPhoneShare(lk: LkRoom, opts: TrackPublishOptions): Promise<void> {
  if (gen) await publish(lk, opts);
}

/** Idempotent. Not for a rejoin: that republishes from the still-running capture. */
export function stopPhoneShare() {
  if (!gen) return;
  token++;
  const { track, lk } = pub ?? {};
  pub = undefined;
  if (track) { try { lk?.localParticipant.unpublishTrack(track, true).catch(() => {}); } catch { /* room gone */ } track.stop(); }
  if (decoder && decoder.state !== "closed") decoder.close();
  decoder = undefined;
  try { writer?.releaseLock(); } catch { /* older WebViews */ }
  writer = undefined;
  gen.stop(); gen = undefined;
  offStop?.(); offStop = undefined;
  try { share().onmessage = null; } catch { /* page without the listener */ }
  void native().then((n) => n.nativeScreenShare(false)).catch(() => {});
}
