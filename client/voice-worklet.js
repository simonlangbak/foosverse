// Runs on the audio thread. Audio on the wire is always 48 kHz mono in 20 ms
// frames; both processors convert to and from the sound card's own rate.
/* global AudioWorkletProcessor, registerProcessor, sampleRate */
const RATE = 48000;
const FRAME = 960;

registerProcessor('capture', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Float32Array(FRAME);
    this.filled = 0;
    this.at = 0;
    this.last = 0;
  }

  process([[samples]]) {
    if (!samples) return true;
    for (; this.at < samples.length; this.at += sampleRate / RATE) {
      const i = Math.floor(this.at);
      const before = i > 0 ? samples[i - 1] : this.last;
      this.frame[this.filled++] = before + (samples[i] - before) * (this.at - i);
      if (this.filled === FRAME) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Float32Array(FRAME);
        this.filled = 0;
      }
    }
    this.at -= samples.length;
    this.last = samples[samples.length - 1];
    return true;
  }
});

registerProcessor('playback', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new Float32Array(RATE);
    this.write = 0;
    this.read = 0;
    this.playing = false;
    this.open = true;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') {
        this.open = false;
        return;
      }
      for (const v of data) this.ring[this.write++ % RATE] = v;
      // Too far behind after a network hiccup: skip ahead to stay live.
      if (this.write - this.read > RATE * 0.25) this.read = this.write - RATE * 0.08;
    };
  }

  process(_, [[out]]) {
    // Collect 60 ms before starting, to ride out uneven arrival.
    if (!this.playing && this.write - this.read >= RATE * 0.06) this.playing = true;
    for (let i = 0; i < out.length && this.playing; i++) {
      if (this.write - this.read < 2) {
        this.playing = false;
        this.read = this.write;
        break;
      }
      const at = Math.floor(this.read);
      const a = this.ring[at % RATE];
      out[i] = a + (this.ring[(at + 1) % RATE] - a) * (this.read - at);
      this.read += RATE / sampleRate;
    }
    return this.open;
  }
});
