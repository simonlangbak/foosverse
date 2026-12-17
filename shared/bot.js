import { RODS, LEG, DIR, HALF_W, BALL_R, rodsOf, isLifted, teamOf } from './sim.js';

// Measured over many bot matches: reacting sooner and moving faster win games.
// Hitting harder doesn't, so all levels flick about equally hard.
export const LEVELS = {
  easy: { delay: 16, speed: 0.03, error: 0.2, rest: 40, flick: [0.22, 0.45], aim: 0.1, patience: 5 },
  medium: { delay: 9, speed: 0.055, error: 0.09, rest: 22, flick: [0.25, 0.5], aim: 0.1, patience: 15 },
  hard: { delay: 3, speed: 0.1, error: 0.04, rest: 14, flick: [0.25, 0.5], aim: 0.1, patience: 15 },
};

const BACK = -1.15;
const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Is there no opposing foot straight ahead of the ball? */
function laneOpen(s, dir, ball) {
  return RODS.every((rod, i) =>
    DIR[rod.team] === dir || dir * (rod.x - ball.x) < 0.2
    || rod.men.every((o) => Math.abs(o + s.rods[i].z - ball.z) > 0.4));
}

/**
 * A bot plays through the same inputs a person has: slide and turn. It sees
 * the ball late, moves at a limited speed and misjudges by a drifting error.
 */
export function createBot(seat, level = 'medium') {
  const cfg = LEVELS[level];
  const dir = DIR[teamOf(seat)];
  const seen = [];
  let slide = 0;
  let error = 0;
  let aim = 0;
  let think = 0;
  let rest = 0;
  let plan = null; // remaining moves of a shot: [{ to|wait, speed }]
  let planRod = -1;
  let waited = 0;

  return function bot(s) {
    if (!plan) slide = s.slides[seat];
    seen.push({ x: s.ball.x, z: s.ball.z, vx: s.ball.vx, vz: s.ball.vz });
    if (seen.length > cfg.delay) seen.shift();
    const ball = seen[0];
    if (think-- <= 0) {
      think = 20 + Math.random() * 30;
      error = (Math.random() * 2 - 1) * cfg.error;
      aim = (Math.random() * 2 - 1) * cfg.aim;
    }

    const rods = rodsOf(s, seat);
    const index = rods.includes(s.active[seat]) ? s.active[seat] : rods[0];
    const rod = RODS[index];
    const r = s.rods[index];

    // Where will the ball cross this rod? Extrapolate and fold off the walls.
    const gap = rod.x - ball.x;
    let eta = cfg.delay / 60;
    if (gap * ball.vx > 0) eta = Math.min(Math.abs(gap / ball.vx), 0.8);
    let z = ball.z + ball.vz * eta;
    const wall = HALF_W - BALL_R;
    if (Math.abs(z) > wall) z = Math.sign(z) * (2 * wall - Math.abs(z));

    // Cover it with whichever man gets there soonest.
    let target = slide;
    let best = Infinity;
    for (const offset of rod.men) {
      const n = (z + error + aim - offset) / rod.range;
      const cost = Math.abs(n - slide) + Math.max(0, Math.abs(n) - 1) * 10;
      if (cost < best) {
        best = cost;
        target = clamp(n, -1, 1);
      }
    }
    slide += clamp(target - slide, -cfg.speed, cfg.speed);

    if (plan && (planRod !== index || isLifted(s, index))) plan = null;
    // Judge reach by where the ball should be now, not where it was last seen.
    const ahead = dir * (ball.x + (ball.vx * cfg.delay) / 60 - rod.x);
    const underFoot = ahead < LEG * Math.sin(r.a) + 0.2;
    const lined = rod.men.some((o) => Math.abs(o + r.z - ball.z) < 0.28);
    const calm = Math.abs(ball.vx) < 7;
    // Standing feet down again would drag a ball under them backwards, so
    // carry on straight into another shot.
    if (underFoot && r.a > 0.4) rest = 0;
    if (!plan && rest > 0) rest--;
    else if (!plan && s.phase === 'play' && lined && calm && Math.abs(ahead) < 0.95 && !isLifted(s, index)
      && (waited++ >= cfg.patience || laneOpen(s, dir, ball))) {
      waited = 0;
      const [lo, hi] = cfg.flick;
      const shot = [{ wait: 3 }, { to: 1.2, speed: lo + Math.random() * (hi - lo) }];
      // With the ball under or behind the feet, go over the top rather than
      // back through it, which would knock it towards our own goal.
      plan = underFoot && r.a > -0.5
        ? [{ over: true, speed: 0.4 }, { wait: 8 }, ...shot]
        : [{ to: BACK, speed: 0.25 }, ...shot];
      planRod = index;
    }

    let turn = 0;
    if (plan) {
      const move = plan[0];
      if (move.wait !== undefined) {
        if (move.wait-- <= 0) plan.shift();
      } else {
        if (move.left === undefined) {
          move.left = (move.over ? BACK + TAU : move.to) - r.aim;
          if (move.over && move.left > TAU) move.left -= TAU;
        }
        turn = clamp(move.left, -move.speed, move.speed);
        move.left -= turn;
        if (Math.abs(move.left) < 0.01) plan.shift();
      }
      if (!plan.length) {
        plan = null;
        rest = cfg.rest * (0.6 + Math.random());
      }
    } else if (!isLifted(s, index) && Math.abs(r.a) > 0.05 && Math.abs(r.a) < 1.5 && !(underFoot && ahead > -0.3 && r.a > 0)) {
      turn = clamp(-r.aim, -0.15, 0.15); // stand the men back up
    }
    return { slide: Math.round(slide * 1e3) / 1e3, turn: Math.round(turn * 1e4) / 1e4 };
  };
}
