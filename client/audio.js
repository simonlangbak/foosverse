// Small synthesised table sounds; no audio files to load.
export function createAudio() {
  let ctx;
  let out;
  let noise;
  let volume = 0.7;

  function wake() {
    if (!ctx) {
      ctx = new AudioContext();
      out = ctx.createGain();
      out.gain.value = volume;
      out.connect(ctx.destination);
      noise = ctx.createBuffer(1, ctx.sampleRate * 0.3, ctx.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    ctx.resume();
  }
  const envelope = (level, length, delay) => {
    const g = ctx.createGain();
    const t = ctx.currentTime + delay;
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    g.connect(out);
    return g;
  };
  function knock(freq, length, level, delay = 0) {
    const o = ctx.createOscillator();
    const t = ctx.currentTime + delay;
    o.type = 'triangle';
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(freq * 0.5, t + length);
    o.connect(envelope(level, length, delay));
    o.start(t);
    o.stop(t + length);
  }
  function click(freq, length, level, delay = 0) {
    const s = ctx.createBufferSource();
    const f = ctx.createBiquadFilter();
    s.buffer = noise;
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = 1.4;
    s.connect(f).connect(envelope(level, length, delay));
    s.start(ctx.currentTime + delay);
    s.stop(ctx.currentTime + delay + length);
  }
  const sounds = {
    kick: (p) => { click(2400, 0.05, 0.3 + p); knock(420 + p * 200, 0.07, 0.3 + p * 0.5); },
    block: (p) => { click(1700, 0.04, 0.15 + p * 0.7); knock(300, 0.05, 0.15 + p * 0.4); },
    wall: (p) => { click(900, 0.06, 0.15 + p); knock(170, 0.09, 0.2 + p * 0.6); },
    serve: () => knock(500, 0.06, 0.25),
    goal: () => {
      knock(120, 0.25, 0.9);
      click(500, 0.2, 0.6);
      for (let i = 1; i < 5; i++) knock(210 - i * 15, 0.06, 0.4 / i, 0.12 + i * 0.09);
    },
  };
  return {
    wake,
    setVolume(v) {
      volume = v;
      if (out) out.gain.value = v;
    },
    play(type, power = 0.5) {
      if (ctx?.state === 'running') sounds[type]?.(power);
    },
  };
}
