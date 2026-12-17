import { createState, step, unpackState, rodsOf, seatsFor, isLifted } from '../shared/sim.js';
import { createBot } from '../shared/bot.js';

const TAU = Math.PI * 2;
const pose = (s) => ({ ball: { x: s.ball.x, z: s.ball.z }, rods: s.rods.map((r) => ({ z: r.z, a: r.a })) });
const nearTurn = (d) => d - TAU * Math.round(d / TAU);

/** Shared drawing logic: blends between ticks so any refresh rate looks smooth. */
class Match {
  constructor(state, seat) {
    this.state = state;
    this.seat = seat;
    this.prev = pose(state);
    this.drift = null; // visual leftover of server corrections, fades out
  }

  frame(alpha, dt) {
    const s = this.state;
    const p = this.prev;
    const fade = Math.exp(-14 * dt);
    const d = this.drift;
    if (d) {
      d.x *= fade;
      d.z *= fade;
      for (const r of d.rods) {
        r.z *= fade;
        r.a *= fade;
      }
    }
    const jump = Math.hypot(s.ball.x - p.ball.x, s.ball.z - p.ball.z) > 2;
    const mix = (a, b) => (jump ? b : a + (b - a) * alpha);
    return {
      ball: { x: mix(p.ball.x, s.ball.x) + (d?.x ?? 0), z: mix(p.ball.z, s.ball.z) + (d?.z ?? 0) },
      rods: s.rods.map((r, i) => ({
        z: p.rods[i].z + (r.z - p.rods[i].z) * alpha + (d?.rods[i].z ?? 0),
        a: p.rods[i].a + nearTurn(r.a - p.rods[i].a) * alpha + (d?.rods[i].a ?? 0),
      })),
      mine: this.seat == null ? [] : rodsOf(s, this.seat),
      active: this.seat == null ? -1 : s.active[this.seat],
      // Lifted means the ball isn't there yet: yours, but nothing to control.
      ready: this.seat != null && !isLifted(s, s.active[this.seat]),
    };
  }
}

/** Runs entirely in this browser. seat null = bots only (menu background). */
export class LocalMatch extends Match {
  constructor({ seat = 0, size = 1, level = 'medium' }) {
    super(createState(size, (Math.random() * 2 ** 31) | 0), seat);
    this.bots = [];
    for (const i of seatsFor(size)) if (i !== seat) this.bots[i] = createBot(i, level);
  }

  get score() {
    return this.state.score;
  }

  tick(input, events) {
    this.prev = pose(this.state);
    const inputs = this.bots.map((b) => b?.(this.state));
    if (this.seat != null) inputs[this.seat] = input;
    step(this.state, inputs, events);
  }
}

/**
 * Online play. The server decides; we run the same simulation ahead of it with
 * our own inputs so the rods answer instantly, then rebase on each snapshot.
 */
export class OnlineMatch extends Match {
  constructor(seat, send) {
    super(createState(1), seat);
    this.send = send;
    this.seq = 0;
    this.pending = [];
    this.live = false;
    this.score = [0, 0];
    this.phase = 'serve';
  }

  tick(input, events) {
    if (!this.live) return;
    // Lost contact for over a second: wait rather than invent a game.
    if (this.pending.length > 70) return;
    this.prev = pose(this.state);
    this.seq++;
    this.pending.push({ seq: this.seq, input });
    this.send({ t: 'in', q: this.seq, s: input.slide, r: input.turn });
    this.advance(input, events);
  }

  advance(input, events) {
    const inputs = [];
    inputs[this.seat] = input;
    step(this.state, inputs, events);
  }

  snapshot(packed, ack) {
    const old = this.state;
    this.state = unpackState(packed);
    this.score = [...this.state.score];
    this.phase = this.state.phase;
    this.swapped = [...this.state.swapped];
    this.pending = this.pending.filter((p) => p.seq > ack);
    for (const p of this.pending) this.advance(p.input);
    const now = this.state;
    if (!this.live) {
      this.live = true;
      this.prev = pose(now);
      return;
    }
    // Keep what is on screen continuous and let the difference fade away.
    const d = (this.drift ??= { x: 0, z: 0, rods: now.rods.map(() => ({ z: 0, a: 0 })) });
    const dx = old.ball.x - now.ball.x;
    const dz = old.ball.z - now.ball.z;
    if (Math.hypot(d.x + dx, d.z + dz) > 2.5) d.x = d.z = 0;
    else {
      d.x += dx;
      d.z += dz;
      this.prev.ball.x -= dx;
      this.prev.ball.z -= dz;
    }
    now.rods.forEach((r, i) => {
      const ez = old.rods[i].z - r.z;
      const ea = nearTurn(old.rods[i].a - r.a);
      d.rods[i].z += ez;
      d.rods[i].a += ea;
      this.prev.rods[i].z -= ez;
      this.prev.rods[i].a -= ea;
    });
  }
}

