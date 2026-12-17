import { randomBytes, randomInt } from 'node:crypto';
import { createState, step, packState, cleanInput, seatsFor, teamOf } from '../shared/sim.js';
import { createBot, LEVELS } from '../shared/bot.js';

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
const HOLD_SEAT_MS = 30_000;
const EMPTY_ROOM_MS = 60_000;
const MAX_QUEUE = 4;

export const makeCode = () => Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join('');

/**
 * One game. Lives in memory only. `send(conn, message)` delivers to a client;
 * a seat is { id, name, token, conn, queue, ack, leftAt, voice, muted } while a
 * person owns it. `id` identifies a person to the others, whatever seat they take.
 */
export class Room {
  constructor(code, size, send) {
    this.code = code;
    this.size = size;
    this.send = send;
    this.status = 'lobby';
    this.level = 'medium';
    this.seats = [null, null, null, null];
    this.bots = [];
    this.host = null; // token
    this.state = null;
    this.emptySince = Date.now();
    this.lastId = 0;
  }

  get valid() {
    return seatsFor(this.size);
  }

  people() {
    return this.valid.map((i) => this.seats[i]).filter(Boolean);
  }

  seatOf(conn) {
    return this.seats.findIndex((p) => p?.conn === conn);
  }

  /** Returns the old connection if a returning player replaced it, or false if full. */
  join(conn, name, token) {
    const back = token && this.people().find((p) => p.token === token);
    if (back) {
      const old = back.conn;
      Object.assign(back, { conn, name, leftAt: 0, queue: [], ack: 0, voice: false, muted: false });
      this.changed();
      return old && old !== conn ? { replaced: old } : {};
    }
    // Even out the teams: the emptier side first.
    const count = (team) => this.valid.filter((i) => teamOf(i) === team && this.seats[i]).length;
    const open = this.valid.filter((i) => !this.seats[i]);
    open.sort((a, b) => count(teamOf(a)) - count(teamOf(b)) || a - b);
    if (!open.length) return false;
    do this.lastId = (this.lastId % 255) + 1; while (this.people().some((p) => p.id === this.lastId));
    const person = {
      id: this.lastId, name, token: randomBytes(16).toString('hex'), conn, queue: [], ack: 0, leftAt: 0, voice: false, muted: false,
    };
    this.seats[open[0]] = person;
    this.changed();
    return {};
  }

  /** Connection dropped: a bot covers the seat while we wait for them. */
  drop(conn) {
    const i = this.seatOf(conn);
    if (i < 0) return;
    Object.assign(this.seats[i], { conn: null, leftAt: Date.now(), queue: [], voice: false });
    this.changed();
  }

  leave(conn) {
    const i = this.seatOf(conn);
    if (i < 0) return;
    this.seats[i] = null;
    this.changed();
  }

  sit(conn, seat) {
    const i = this.seatOf(conn);
    if (this.status !== 'lobby' || i < 0 || !this.valid.includes(seat) || this.seats[seat]) return;
    this.seats[seat] = this.seats[i];
    this.seats[i] = null;
    this.changed();
  }

  isHost(conn) {
    return this.seats[this.seatOf(conn)]?.token === this.host;
  }

  setLevel(conn, level) {
    if (!this.isHost(conn) || !Object.hasOwn(LEVELS, level)) return;
    this.level = level;
    this.bots = [];
    this.changed();
  }

  start(conn) {
    if (!this.isHost(conn) || this.status === 'playing') return;
    this.state = createState(this.size, randomInt(2 ** 31 - 1));
    this.status = 'playing';
    this.bots = [];
    for (const p of this.people()) Object.assign(p, { queue: [], ack: 0 });
    this.changed();
    this.snapshot();
  }

  toLobby(conn) {
    if (!this.isHost(conn) || this.status !== 'over') return;
    this.status = 'lobby';
    this.state = null;
    this.changed();
  }

  input(conn, seq, slide, turn) {
    const p = this.seats[this.seatOf(conn)];
    if (!p || this.status !== 'playing' || !Number.isSafeInteger(seq)) return;
    p.queue.push({ seq, ...cleanInput(slide, turn) });
    // A burst after a stall: fold the oldest together so nobody builds up lag.
    while (p.queue.length > MAX_QUEUE) {
      const first = p.queue.shift();
      const next = p.queue[0];
      next.turn = cleanInput(0, next.turn + first.turn).turn;
    }
  }

  setVoice(conn, on, muted) {
    const p = this.seats[this.seatOf(conn)];
    if (!p) return;
    p.voice = !!on;
    p.muted = !!muted;
    this.changed();
  }

  /** Pass one voice packet on to everyone else in voice, tagged with who spoke. */
  relayVoice(conn, packet) {
    const from = this.seats[this.seatOf(conn)];
    if (!from?.voice || from.muted) return;
    const tagged = Buffer.concat([Buffer.of(from.id), packet]);
    for (const p of this.people()) if (p !== from && p.conn && p.voice) this.send(p.conn, tagged);
  }

  changed() {
    const here = this.people().filter((p) => p.conn);
    if (!here.length) this.emptySince ||= Date.now();
    else {
      this.emptySince = 0;
      if (!here.some((p) => p.token === this.host)) this.host = here[0].token;
    }
    const seats = this.valid.map((i) => {
      const p = this.seats[i];
      return {
        seat: i, id: p?.id ?? 0, name: p?.name ?? null, away: !!p && !p.conn, host: !!p && p.token === this.host,
        voice: !!p?.voice, muted: !!p?.muted,
      };
    });
    for (const p of here) {
      this.send(p.conn, {
        t: 'room', code: this.code, size: this.size, status: this.status, level: this.level,
        seats, you: this.seats.indexOf(p), host: p.token === this.host, token: p.token,
      });
    }
  }

  tick() {
    if (this.status !== 'playing') return;
    const inputs = [];
    for (const i of this.valid) {
      const p = this.seats[i];
      if (p?.conn) {
        this.bots[i] = null;
        const next = p.queue.shift();
        if (next) {
          p.ack = next.seq;
          inputs[i] = next;
        }
      } else {
        this.bots[i] ||= createBot(i, this.level);
        inputs[i] = this.bots[i](this.state);
      }
    }
    step(this.state, inputs);
    const over = this.state.phase === 'over';
    if (over || this.state.tick % 2 === 0) this.snapshot();
    if (over) {
      this.status = 'over';
      this.changed();
    }
  }

  snapshot() {
    const s = packState(this.state);
    for (const p of this.people()) if (p.conn) this.send(p.conn, { t: 'snap', s, ack: p.ack });
  }

  /** Housekeeping; returns true once the room should be thrown away. */
  expired(now = Date.now()) {
    let freed = false;
    this.seats.forEach((p, i) => {
      if (p && !p.conn && now - p.leftAt > HOLD_SEAT_MS) {
        this.seats[i] = null;
        freed = true;
      }
    });
    if (freed) this.changed();
    return !!this.emptySince && now - this.emptySince > EMPTY_ROOM_MS;
  }
}
