// Audio as the speech engine takes it (speech.ts): 16 kHz mono, 16-bit samples. A voice message is decoded to this in
// the page (ui/VoiceText.tsx) and handed over in pieces, each as base64: a Capacitor call carries only JSON.

export const RATE = 16000;

/** The channels' average, one channel. */
export function mono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const n = Math.min(...channels.map((c) => c.length)), out = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) out[i] += c[i];
  for (let i = 0; i < n; i++) out[i] /= channels.length;
  return out;
}

/** -1..1 to 16-bit, clipped. */
export function toInt16(x: Float32Array): Int16Array {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = Math.max(-1, Math.min(1, x[i]));
    out[i] = Math.round(v < 0 ? v * 32768 : v * 32767);
  }
  return out;
}

/** 16-bit samples, little-endian, as base64 (what SpeechPlugin.java's feed() reads). */
export function pcmToBase64(x: Int16Array): string {
  const b = new Uint8Array(x.length * 2), v = new DataView(b.buffer);
  for (let i = 0; i < x.length; i++) v.setInt16(i * 2, x[i], true);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** pcmToBase64's samples back, as -1..1 (what the web engine's recognizer takes). */
export function base64ToFloat32(s: string): Float32Array {
  const bin = atob(s), n = bin.length >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 32768;
  }
  return out;
}

/** Whether there's sound at all: some 30 ms stretch louder than -50 dBFS. A silent recording gets "no speech heard"
 *  without starting the engine. */
export function hasSound(x: Int16Array): boolean {
  const hop = 480, thr = 32768 * 10 ** (-50 / 20);
  for (let f = 0; f + hop <= x.length; f += hop) {
    let e = 0;
    for (let i = f; i < f + hop; i++) e += x[i] * x[i];
    if (Math.sqrt(e / hop) > thr) return true;
  }
  return false;
}
