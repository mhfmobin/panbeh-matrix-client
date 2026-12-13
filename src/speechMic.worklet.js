// Voice typing's microphone (speechWeb.ts): the audio resampled to 16 kHz mono, posted in 100 ms pieces (Float32Array).
// Down from the device's rate (44.1 or 48 kHz) by linear interpolation, after a 3-tap average against aliasing.
class SpeechMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000; // input samples per output sample
    this.t = 0; // the next output's position, in this block's samples (it can be just before it: -1..0)
    this.prev = 0; // the last block's last smoothed sample
    this.raw = 0; // and its last raw one
    this.out = new Float32Array(1600);
    this.n = 0;
  }
  process(inputs) {
    const c = inputs[0] && inputs[0][0];
    if (!c) return true;
    const len = c.length, s = new Float32Array(len), smooth = this.step >= 2;
    for (let j = 0; j < len; j++) {
      const a = j > 0 ? c[j - 1] : this.raw, b = c[j], d = j + 1 < len ? c[j + 1] : b;
      s[j] = smooth ? (a + b + d) / 3 : b;
    }
    let t = this.t;
    while (t < len - 1) {
      const k = Math.floor(t), f = t - k, a = k < 0 ? this.prev : s[k], b = s[k + 1];
      this.out[this.n++] = a + (b - a) * f;
      if (this.n === this.out.length) {
        this.port.postMessage(this.out, [this.out.buffer]);
        this.out = new Float32Array(1600);
        this.n = 0;
      }
      t += this.step;
    }
    this.t = t - len;
    this.prev = s[len - 1];
    this.raw = c[len - 1];
    return true;
  }
}
registerProcessor("speech-mic", SpeechMic);
