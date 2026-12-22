import { talkGate } from "./callView.ts";

/** Calls onTalk when someone speaks into a muted microphone. Listens to a copy of the track: muting turns the sent one off. */
export function watchMutedTalk(track: MediaStreamTrack, onTalk: () => void) {
  const copy = track.clone(), ctx = new AudioContext(), a = ctx.createAnalyser(), data = new Float32Array(a.fftSize = 1024), gate = talkGate();
  copy.enabled = true;
  ctx.createMediaStreamSource(new MediaStream([copy])).connect(a);
  void ctx.resume();
  const timer = setInterval(() => {
    a.getFloatTimeDomainData(data);
    if (gate(Math.sqrt(data.reduce((s, v) => s + v * v, 0) / data.length), Date.now())) onTalk();
  }, 100);
  return () => { clearInterval(timer); copy.stop(); void ctx.close(); };
}
