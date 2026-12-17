import workletUrl from './voice-worklet.js?url&no-inline';

const RATE = 48000;
const SPEECH_LEVEL = 0.008;
const HANG_FRAMES = 20; // keep sending 400 ms after speech so words don't clip
const TALK_MS = 250;

/**
 * Voice chat relayed by the game server: microphone -> Opus -> WebSocket ->
 * everyone else in the room. Players never connect to each other directly.
 *   sendAudio(bytes)  ships one 20 ms packet
 *   onChange()        joined/muted changed
 */
export function createVoice({ sendAudio, onChange }) {
  let ctx = null;
  let stream = null;
  let encoder = null;
  let muted = false;
  let joining = false;
  let hang = 0;
  let previous = null; // frame before speech began, so the first sound isn't cut
  let sentAt = -Infinity;
  const speakers = new Map(); // player id -> { decoder, node, gain, heardAt }
  const volumes = new Map();

  function capture(frame) {
    if (!encoder || muted) return;
    let sum = 0;
    for (const v of frame) sum += v * v;
    const loud = Math.sqrt(sum / frame.length) > SPEECH_LEVEL;
    if (loud) {
      if (!hang && previous) encode(previous);
      hang = HANG_FRAMES;
      sentAt = performance.now();
    } else if (hang) hang--;
    if (hang) encode(frame);
    previous = frame;
  }

  let clock = 0;
  function encode(frame) {
    const data = new AudioData({
      format: 'f32-planar', sampleRate: RATE, numberOfFrames: frame.length, numberOfChannels: 1, timestamp: clock, data: frame,
    });
    clock += 20_000;
    encoder.encode(data);
    data.close();
  }

  function speaker(id) {
    let s = speakers.get(id);
    if (s) return s;
    const node = new AudioWorkletNode(ctx, 'playback', { numberOfInputs: 0, outputChannelCount: [1] });
    const gain = ctx.createGain();
    gain.gain.value = volumes.get(id) ?? 1;
    node.connect(gain).connect(ctx.destination);
    const decoder = new AudioDecoder({
      output(audio) {
        const samples = new Float32Array(audio.numberOfFrames);
        audio.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
        audio.close();
        node.port.postMessage(samples, [samples.buffer]);
      },
      error: () => forget(id), // the next packet starts a fresh decoder
    });
    decoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1 });
    s = { decoder, node, gain, heardAt: 0, clock: 0 };
    speakers.set(id, s);
    return s;
  }

  function forget(id) {
    const s = speakers.get(id);
    if (!s) return;
    speakers.delete(id);
    if (s.decoder.state !== 'closed') s.decoder.close();
    s.node.port.postMessage('stop');
    s.gain.disconnect();
  }

  const voice = {
    /** Why voice can't be used here, or an empty string. */
    get blocked() {
      if (!window.isSecureContext) return 'Voice needs an https:// address. Browsers block the microphone without it.';
      if (!window.AudioEncoder || !window.AudioDecoder) return 'This browser is too old for voice. Update it to join in.';
      return '';
    },
    get joined() {
      return !!encoder;
    },
    get joining() {
      return joining;
    },
    get muted() {
      return muted;
    },

    /** Resolves to an error message, or an empty string when it worked. */
    async join() {
      if (encoder || joining) return '';
      joining = true;
      onChange();
      let mic;
      let audio;
      try {
        mic = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        });
        audio = new AudioContext({ latencyHint: 'interactive' });
        await audio.audioWorklet.addModule(workletUrl);
        await audio.resume();
        if (!joining) throw new DOMException('left while joining', 'AbortError');
      } catch (e) {
        mic?.getTracks().forEach((t) => t.stop());
        audio?.close();
        joining = false;
        onChange();
        if (e.name === 'AbortError') return '';
        if (e.name === 'NotAllowedError') return 'The microphone is blocked. Allow it in your browser’s site settings, then try again.';
        if (e.name === 'NotFoundError') return 'No microphone found. Connect one and try again.';
        return 'Couldn’t start the microphone. Check that no other app is using it.';
      }
      ctx = audio;
      stream = mic;
      encoder = new AudioEncoder({
        output(chunk) {
          const bytes = new Uint8Array(chunk.byteLength);
          chunk.copyTo(bytes);
          sendAudio(bytes);
        },
        error: () => voice.leave(),
      });
      encoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: 32_000 });
      const node = new AudioWorkletNode(ctx, 'capture', { numberOfOutputs: 0 });
      node.port.onmessage = (e) => capture(e.data);
      ctx.createMediaStreamSource(stream).connect(node);
      stream.getTracks()[0].onended = () => voice.leave(); // unplugged
      muted = false;
      joining = false;
      onChange();
      return '';
    },

    leave() {
      joining = false;
      if (!encoder) return;
      for (const id of [...speakers.keys()]) forget(id);
      stream.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      if (encoder.state !== 'closed') encoder.close();
      ctx.close();
      encoder = ctx = stream = previous = null;
      hang = 0;
      onChange();
    },

    toggleMute() {
      if (!encoder) return;
      muted = !muted;
      stream.getTracks()[0].enabled = !muted;
      hang = 0;
      previous = null;
      onChange();
    },

    /** One relayed packet: first byte is who spoke, the rest is Opus. */
    receive(buffer) {
      if (!encoder || buffer.byteLength < 2) return;
      const s = speaker(new Uint8Array(buffer)[0]);
      s.heardAt = performance.now();
      s.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: s.clock, data: new Uint8Array(buffer, 1) }));
      s.clock += 20_000;
    },

    /** Drop players who left voice. */
    keep(ids) {
      for (const id of [...speakers.keys()]) if (!ids.includes(id)) forget(id);
    },
    isTalking: (id) => performance.now() - (speakers.get(id)?.heardAt ?? -Infinity) < TALK_MS,
    get talking() {
      return !!encoder && !muted && performance.now() - sentAt < TALK_MS;
    },
    volume: (id) => volumes.get(id) ?? 1,
    setVolume(id, v) {
      volumes.set(id, v);
      const s = speakers.get(id);
      if (s) s.gain.gain.value = v;
    },
  };
  return voice;
}
