// Foosball simulation shared by the browser (practice, prediction) and the
// server (authoritative). No DOM, no Node APIs.
//
// Axes: x runs goal to goal, z along the rods, y up. One unit is ~10 cm.
// Team 0 defends -x and attacks +x; team 1 is the mirror image.
// Rod angles are team-relative: 0 hangs straight down, positive swings the
// feet towards the opponent.

export const TICK_RATE = 60;
const SUBSTEPS = 8;
const TICK = 1 / TICK_RATE;
const DT = TICK / SUBSTEPS;

export const HALF_L = 6;
export const HALF_W = 3.4;
export const GOAL_HALF = 1.05;
export const BALL_R = 0.2;
export const ROD_Y = 1;
export const WIN_SCORE = 10;

// A leg is a capsule from the rod to the toe, FOOT_HZ wide either side.
export const LEG = 0.8;
export const FOOT_R = 0.1;
export const FOOT_HZ = 0.16;
const CONTACT = BALL_R + FOOT_R;
const TRAP_SLACK = 0.025; // a resting foot keeps its grip across this gap

const MAX_BALL_SPEED = 55;
const ROLL_FRICTION = 2.5;
const SLIDE_SPEED = 18;
const SLIDE_ACCEL = 320;
const TURN_SPEED = 42;
const TURN_ACCEL = 1100;
const LIFT_SPEED = 13;
const SETTLE_SPEED = 5; // gentle, so it doesn't knock the ball back
const LIFT = 1.4;
const CLEAR = 0.95; // beyond this angle the feet pass over the ball
const DRIFT = 0.03; // turning slower than this (per tick) is just a hand sliding
const GRAB = 0.08; // turning at least this fast takes over from an automatic drop
const MAX_LAG = 2; // how far a rod may trail the hand, in radians
const MAX_TURN = 1.5; // hand rotation accepted per tick
const COVER = 0.35; // how far the keeper may leave the hand to cover a gap
const COVER_SPEED = 1; // slow enough that a quick move before a shot beats it
const UNCOVER_SPEED = 2; // how fast the hand gets the keeper back
// The keeper looks at the ball this often and acts on the look before. That is
// its reaction time, and lets a browser predict it despite network delay.
const COVER_TICKS = 12;
const TAU = Math.PI * 2;
const HOLD_SECONDS = 12; // possession limit: how long the ball may stay at one rod

const men = (n, gap) => Array.from({ length: n }, (_, i) => (i - (n - 1) / 2) * gap);

/** Static layout, left to right. `range` is how far the rod slides from centre. */
export const RODS = [
  { team: 0, x: -5.25, men: men(1, 0), range: 1.3 },
  { team: 0, x: -3.75, men: men(2, 2.4), range: 1.95 },
  { team: 1, x: -2.25, men: men(3, 1.9), range: 1.25 },
  { team: 0, x: -0.75, men: men(5, 1.2), range: 0.75 },
  { team: 1, x: 0.75, men: men(5, 1.2), range: 0.75 },
  { team: 0, x: 2.25, men: men(3, 1.9), range: 1.25 },
  { team: 1, x: 3.75, men: men(2, 2.4), range: 1.95 },
  { team: 1, x: 5.25, men: men(1, 0), range: 1.3 },
];
/** Rod indices per team, own goal first. */
export const TEAM_RODS = [
  [0, 1, 3, 5],
  [7, 6, 4, 2],
];
export const DIR = [1, -1];

/* Seats 0 and 1 belong to team 0, seats 2 and 3 to team 1. 1v1 uses 0 and 2. */
export const seatsFor = (size) => (size === 2 ? [0, 1, 2, 3] : [0, 2]);
export const teamOf = (seat) => seat >> 1;

/** 'all' in 1v1, otherwise 'defence' or 'attack'. */
export function roleOf(s, seat) {
  if (s.size === 1) return 'all';
  return ((seat & 1) ^ s.swapped[teamOf(seat)]) === 0 ? 'defence' : 'attack';
}

/** Rods a seat holds right now, own goal first. */
export function rodsOf(s, seat) {
  const rods = TEAM_RODS[teamOf(seat)];
  const role = roleOf(s, seat);
  return role === 'all' ? rods : role === 'defence' ? rods.slice(0, 2) : rods.slice(2);
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const toward = (v, target, by) => v + clamp(target - v, -by, by);

function random(s) {
  s.rng = (s.rng + 0x6d2b79f5) | 0;
  let t = Math.imul(s.rng ^ (s.rng >>> 15), 1 | s.rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** size: players per team. phase: 'serve' | 'play' | 'goal' | 'over'. */
export function createState(size = 1, seed = 1) {
  const s = {
    tick: 0,
    size,
    phase: 'serve',
    timer: 2,
    score: [0, 0],
    swapped: [0, 0],
    serveTo: 0,
    held: 0,
    heldAt: 0,
    rng: seed | 0,
    ball: { x: 0, z: 0, vx: 0, vz: 0 },
    // a: angle, w: angular velocity, aim: where the hand wants the angle,
    // idle: seconds since the hand last turned, spin: rotation in one go,
    // drop: 1 while a lifted rod comes down by itself to receive the ball.
    rods: RODS.map(() => ({ z: 0, vz: 0, a: 0, w: 0, aim: 0, idle: 1, spin: 0, drop: 0 })),
    active: [0, 0, 7, 7],
    slides: [0, 0, 0, 0],
    // Per team: how far the keeper stands from where the hand put it, the spot
    // it is leaning to, and the one it goes for next. Null is none.
    cover: [0, 0],
    coverTo: [null, null],
    coverNext: [null, null],
  };
  s.serveTo = random(s) < 0.5 ? 0 : 1;
  return s;
}

/** Make untrusted input safe. */
export function cleanInput(slide, turn) {
  return {
    slide: Number.isFinite(slide) ? clamp(slide, -1, 1) : 0,
    turn: Number.isFinite(turn) ? clamp(turn, -MAX_TURN, MAX_TURN) : 0,
  };
}

/**
 * Advance one tick. inputs[seat] = { slide: -1..1 in world z, turn: radians the
 * hand rotated this tick }. A missing input means the hand kept still.
 * Pass `events` to collect { type, power, x, z } for sound.
 */
export function step(s, inputs, events) {
  s.tick++;
  if (s.phase !== 'play' && s.phase !== 'over') {
    s.timer -= TICK;
    if (s.timer <= 0) {
      if (s.phase === 'serve') release(s, events);
      else {
        // Scoring team's players trade places before the next ball.
        if (s.size === 2) s.swapped[1 - s.serveTo] ^= 1;
        startServe(s);
      }
    }
  }
  for (const seat of seatsFor(s.size)) {
    applyHand(s, seat, inputs[seat]);
    coverGoal(s, seat);
  }
  for (let i = 0; i < SUBSTEPS; i++) {
    moveRods(s);
    if (s.phase !== 'play') continue;
    moveBall(s, events);
    if (s.phase !== 'play') continue;
    for (let r = 0; r < RODS.length; r++) collideRod(s, r, events);
    confine(s, events);
  }
  if (s.phase === 'play') {
    s.held += TICK;
    if (Math.abs(s.ball.x - s.heldAt) > 0.75) {
      s.held = 0;
      s.heldAt = s.ball.x;
    }
    if (s.held > HOLD_SECONDS) startServe(s);
  }
  return s;
}

function startServe(s) {
  s.phase = 'serve';
  s.timer = 2;
  s.held = 0;
  s.heldAt = 0;
  Object.assign(s.ball, { x: 0, z: 0, vx: 0, vz: 0 });
}

function release(s, events) {
  s.phase = 'play';
  s.timer = 0;
  s.ball.vx = -DIR[s.serveTo] * (2.6 + random(s) * 0.5);
  s.ball.vz = (random(s) * 2 - 1) * 1.6;
  events?.push({ type: 'serve', power: 0.3, x: 0, z: 0 });
}

/**
 * Rods the ball hasn't reached yet, seen from their own goal, are held up so a
 * team never blocks its own shots.
 */
export function isLifted(s, i) {
  const dir = DIR[RODS[i].team];
  const ahead = dir * (s.ball.x - RODS[i].x);
  return ahead < (dir * s.ball.vx > 8 ? -0.3 : -0.8);
}

/** Can the feet of rod `i` touch the ball at some angle? */
const inReach = (s, i) => Math.abs(s.ball.x - RODS[i].x) < LEG + CONTACT;

/**
 * Where the keeper should stand to close the widest part of the goal that the
 * defenders leave open to a straight shot. Null when they leave nothing.
 */
export function openGap(s, team) {
  const [keeper, defence] = TEAM_RODS[team];
  const b = s.ball;
  const mouth = GOAL_HALF - BALL_R;
  const goalX = -DIR[team] * HALF_L;
  // How far along the way to the goal line the shot passes a rod.
  const at = (i) => (RODS[i].x - b.x) / (goalX - b.x);
  const past = at(defence);
  const shadow = FOOT_HZ + CONTACT;
  const gaps = [[-mouth, mouth]];
  if (past > 0.02) {
    for (const man of RODS[defence].men) {
      const z = man + s.rods[defence].z;
      const from = b.z + (z - shadow - b.z) / past;
      const to = b.z + (z + shadow - b.z) / past;
      for (let g = gaps.length - 1; g >= 0; g--) {
        const [lo, hi] = gaps[g];
        if (to <= lo || from >= hi) continue;
        gaps.splice(g, 1);
        if (from > lo) gaps.push([lo, from]);
        if (to < hi) gaps.push([to, hi]);
      }
    }
  }
  let best = null;
  for (const g of gaps) if (!best || g[1] - g[0] > best[1] - best[0]) best = g;
  return best && b.z + ((best[0] + best[1]) / 2 - b.z) * at(keeper);
}

/**
 * One hand holds both back rods. While it plays the defence, the keeper leans
 * towards the gap, as a second hand would.
 */
function coverGoal(s, seat) {
  const team = teamOf(seat);
  const [keeper, defence] = TEAM_RODS[team];
  if (!rodsOf(s, seat).includes(keeper)) return;
  if (s.tick % COVER_TICKS === 0) {
    s.coverTo[team] = s.coverNext[team];
    s.coverNext[team] = s.phase === 'play' && s.active[seat] === defence ? openGap(s, team) : null;
  }
  const to = s.active[seat] === keeper ? null : s.coverTo[team];
  const want = to === null ? 0 : clamp(to - s.slides[seat] * RODS[keeper].range, -COVER, COVER);
  const speed = s.active[seat] === keeper ? UNCOVER_SPEED : COVER_SPEED;
  s.cover[team] = toward(s.cover[team], want, speed * TICK);
}

function applyHand(s, seat, input) {
  if (input) s.slides[seat] = input.slide;
  const rods = rodsOf(s, seat);
  let active = rods[0];
  for (const i of rods) if (!isLifted(s, i)) active = i;
  const changed = s.active[seat] !== active;
  s.active[seat] = active;
  const turn = input ? input.turn : 0;

  for (const i of rods) {
    const r = s.rods[i];
    if (i !== active || isLifted(s, i)) {
      r.aim = r.a;
      r.idle = 1;
      r.spin = 0;
      r.drop = isLifted(s, i) ? 1 : 0;
      continue;
    }
    if (changed) r.aim = r.a;
    // A lifted rod lowers itself for the ball. Only a deliberate turn stops it.
    if (r.drop && (Math.abs(turn) >= GRAB || Math.abs(r.a) < 0.05)) r.drop = 0;
    if (r.drop) continue;
    if (Math.abs(turn) > 0.002) {
      // More than one full turn in one go is an illegal spin: the rod jams
      // until the hand stops or reverses.
      r.spin = r.spin * turn < 0 ? turn : r.spin + turn;
      if (Math.abs(r.spin) <= TAU) r.aim = clamp(r.aim + turn, r.a - MAX_LAG, r.a + MAX_LAG);
      r.idle = Math.abs(turn) > DRIFT || inReach(s, i) ? 0 : Math.min(1, r.idle + TICK);
    } else {
      r.idle = Math.min(1, r.idle + TICK);
      if (r.idle > 0.1) r.spin = 0;
    }
  }
}

function moveRods(s) {
  for (const seat of seatsFor(s.size)) {
    for (const i of rodsOf(s, seat)) {
      const r = s.rods[i];
      const lean = i === TEAM_RODS[teamOf(seat)][0] ? s.cover[teamOf(seat)] : 0;
      const goal = clamp(s.slides[seat] * RODS[i].range + lean, -RODS[i].range, RODS[i].range);
      const wantV = clamp((goal - r.z) * 28, -SLIDE_SPEED, SLIDE_SPEED);
      r.vz = toward(r.vz, wantV, SLIDE_ACCEL * DT);
      r.z = clamp(r.z + r.vz * DT, -RODS[i].range, RODS[i].range);

      const lifted = isLifted(s, i);
      const held = i === s.active[seat] && !lifted;
      // Feet left up in the air swing back down once the ball is gone, as a
      // weighted rod does. With the ball in reach they stay exactly where the
      // hand put them, so traps and wind-ups hold.
      const drop = held && r.drop;
      const settle = !held || drop || (r.idle > 0.3 && Math.cos(r.a) < 0.62 && !inReach(s, i));
      if (settle) r.aim = lifted ? LIFT : 0;
      // A drop is quick while the feet are above the ball, then gentle.
      const max = !held || (drop && Math.abs(r.a) > CLEAR) ? LIFT_SPEED : settle ? SETTLE_SPEED : TURN_SPEED;
      const wantW = clamp((r.aim - r.a) * 40, -max, max);
      r.w = toward(r.w, wantW, TURN_ACCEL * DT);
      r.a += r.w * DT;
      if (r.a > Math.PI) {
        r.a -= TAU;
        r.aim -= TAU;
      } else if (r.a < -Math.PI) {
        r.a += TAU;
        r.aim += TAU;
      }
    }
  }
}

function moveBall(s, events) {
  const b = s.ball;
  // Edges of the playfield ramp up so the ball rolls back within reach.
  if (Math.abs(b.z) > 3) b.vz -= Math.sign(b.z) * 4 * DT;
  if (Math.abs(b.x) > 4.5 && Math.abs(b.z) > 1.45) {
    b.vz -= Math.sign(b.z) * 4.5 * DT;
    if (Math.abs(b.x) > 5.5) b.vx -= Math.sign(b.x) * 3 * DT;
  }
  const speed = Math.hypot(b.vx, b.vz);
  if (speed > 0) {
    const next = clamp(speed - (ROLL_FRICTION + speed * 0.12) * DT, 0, MAX_BALL_SPEED);
    b.vx *= next / speed;
    b.vz *= next / speed;
  }
  b.x += b.vx * DT;
  b.z += b.vz * DT;

  if (Math.abs(b.x) > HALF_L + BALL_R) {
    const scorer = b.x > 0 ? 0 : 1;
    s.score[scorer]++;
    s.serveTo = 1 - scorer;
    s.phase = s.score[scorer] >= WIN_SCORE ? 'over' : 'goal';
    s.timer = 1.6;
    events?.push({ type: 'goal', team: scorer, power: speed / MAX_BALL_SPEED, x: b.x, z: b.z });
  }
}

function confine(s, events) {
  const b = s.ball;
  const wall = (axis, vel, limit, keep) => {
    if (Math.abs(b[axis]) <= limit) return;
    const side = Math.sign(b[axis]);
    b[axis] = side * limit;
    const hit = b[vel] * side;
    if (hit <= 0) return;
    if (hit > 1.2) events?.push({ type: 'wall', power: hit / MAX_BALL_SPEED, x: b.x, z: b.z });
    b[vel] *= -keep;
  };
  const mouth = GOAL_HALF - BALL_R * 0.4;
  const atLine = Math.abs(b.x) > HALF_L - BALL_R;
  if (atLine && (Math.abs(b.z) < mouth || Math.abs(b.x) > HALF_L)) wall('z', 'vz', mouth, 0.4);
  else wall('x', 'vx', HALF_L - BALL_R, 0.65);
  wall('z', 'vz', HALF_W - BALL_R, 0.7);
}

function collideRod(s, i, events) {
  const def = RODS[i];
  const b = s.ball;
  const offX = b.x - def.x;
  if (Math.abs(offX) > LEG + CONTACT) return;
  const r = s.rods[i];
  const dir = DIR[def.team];
  const sin = dir * Math.sin(r.a);
  const cos = Math.cos(r.a);
  if (ROD_Y - LEG * cos - BALL_R >= CONTACT + TRAP_SLACK) return; // toe clears the ball

  // Closest point of the leg to the ball centre, in the plane of the swing.
  const along = clamp(offX * sin + (ROD_Y - BALL_R) * cos, 0, LEG);
  const dx = offX - sin * along;
  const dy = ROD_Y - cos * along - BALL_R;

  for (const offset of def.men) {
    const dz = b.z - offset - r.z;
    const cz = Math.sign(dz) * Math.max(Math.abs(dz) - FOOT_HZ, 0);
    const flat = Math.hypot(dx, cz);
    const onTop = dy > CONTACT * 0.8;
    const distance = Math.hypot(flat, dy);
    const trapping = onTop && Math.abs(r.w) < 9;
    if (distance >= CONTACT + (trapping ? TRAP_SLACK : 0)) continue;

    // A foot coming down to receive gives way instead of knocking the ball back.
    const footVx = r.drop ? 0 : dir * cos * along * r.w;
    const footVz = r.vz;

    // Foot on top of the ball, pressing it into the table: a trap. The ball
    // sticks to the foot and the rod can't turn any further down.
    if (trapping) {
      const grip = Math.min(1, 50 * DT);
      b.vx += (0 - b.vx) * grip;
      b.vz += (footVz - b.vz) * grip;
      if (distance < CONTACT && r.a * r.w < 0) {
        r.a -= r.w * DT;
        r.w = 0;
        r.aim = r.a;
      }
      return;
    }

    let nx = dx;
    let nz = cz;
    if (flat < 1e-4 || onTop) {
      // A fast swing over the top scrapes the ball along with it.
      nx = Math.sign(footVx || dx) || 1;
      nz = 0;
    } else {
      nx /= flat;
      nz /= flat;
    }
    const reach = Math.sqrt(Math.max(0, CONTACT * CONTACT - dy * dy));
    if (nz === 0) b.x = def.x + sin * along + nx * reach;
    else {
      b.x += nx * (reach - flat);
      b.z += nz * (reach - flat);
    }
    // Feet are slightly rounded, so off-centre contact angles the shot.
    if (cz === 0) {
      nz = (dz / FOOT_HZ) * 0.2;
      const len = Math.hypot(nx, nz);
      nx /= len;
      nz /= len;
    }
    const into = (b.vx - footVx) * nx + (b.vz - footVz) * nz;
    if (into >= 0) return;
    // Hard hits bounce, gentle ones are cushioned so the ball can be caught.
    const bounce = 1 + clamp(-into / 40, 0.05, 0.4);
    b.vx -= bounce * into * nx;
    b.vz -= bounce * into * nz;
    if (cz === 0) b.vz += (footVz - b.vz) * 0.1; // friction across the face
    if (into < -1) {
      events?.push({
        type: Math.abs(r.w) > 6 ? 'kick' : 'block',
        power: Math.min(1, -into / MAX_BALL_SPEED),
        x: b.x,
        z: b.z,
      });
    }
    return;
  }
}

/* ---- wire format ---- */

const round = (v) => Math.round(v * 1e4) / 1e4;

export function packState(s) {
  const { x, z, vx, vz } = s.ball;
  return [
    s.tick, s.size, s.phase, round(s.timer), s.score, s.swapped, s.serveTo, round(s.held), s.rng,
    [x, z, vx, vz].map(round),
    s.rods.map((r) => [r.z, r.vz, r.a, r.w, r.aim, r.idle, r.spin, r.drop].map(round)),
    s.active, s.slides, round(s.heldAt), s.cover.map(round), s.coverTo, s.coverNext,
  ];
}

export function unpackState(p) {
  const [x, z, vx, vz] = p[9];
  return {
    tick: p[0], size: p[1], phase: p[2], timer: p[3], score: [...p[4]], swapped: [...p[5]],
    serveTo: p[6], held: p[7], rng: p[8],
    ball: { x, z, vx, vz },
    rods: p[10].map((r) => ({ z: r[0], vz: r[1], a: r[2], w: r[3], aim: r[4], idle: r[5], spin: r[6], drop: r[7] })),
    active: [...p[11]],
    slides: [...p[12]],
    heldAt: p[13],
    cover: [...p[14]],
    coverTo: [...p[15]],
    coverNext: [...p[16]],
  };
}
