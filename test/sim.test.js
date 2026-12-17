import test from 'node:test';
import assert from 'node:assert/strict';
import * as sim from '../shared/sim.js';
import { createBot } from '../shared/bot.js';

function playMatch(size, seed, levels, maxSeconds = 1800) {
  const s = sim.createState(size, seed);
  const bots = [];
  for (const seat of sim.seatsFor(size)) bots[seat] = createBot(seat, levels[sim.teamOf(seat)]);
  while (s.phase !== 'over' && s.tick < 60 * maxSeconds) {
    sim.step(s, bots.map((b) => b && b(s)));
    const { x, z, vx, vz } = s.ball;
    assert.ok([x, z, vx, vz].every(Number.isFinite));
    assert.ok(Math.abs(z) <= sim.HALF_W && Math.abs(x) < sim.HALF_L + 1, `ball escaped ${x},${z}`);
  }
  return s;
}

test('1v1 and 2v2 bot matches finish with the ball on the table', () => {
  for (const size of [1, 2]) {
    const secs = [];
    for (let i = 1; i <= 8; i++) {
      const s = playMatch(size, i, ['medium', 'medium']);
      assert.equal(s.phase, 'over');
      assert.equal(Math.max(...s.score), sim.WIN_SCORE);
      secs.push(Math.round(s.tick / 60));
    }
    console.log(`${size}v${size} seconds`, secs.join(' '));
  }
});

test('stronger bots win more', () => {
  for (const [strong, weak] of [['medium', 'easy'], ['hard', 'medium']]) {
    let wins = 0;
    for (let i = 0; i < 30; i++) {
      const s = playMatch(1, i, i % 2 ? [strong, weak] : [weak, strong]);
      if (s.score[i % 2 ? 0 : 1] === sim.WIN_SCORE) wins++;
    }
    console.log(`${strong} beats ${weak}: ${wins}/30`);
    assert.ok(wins >= 20);
  }
});

/** Team `t`'s midfield with the ball `ahead` of it, driven by a list of turns. */
function drive(t, ahead, turns, { vx = 0, slide = () => 0 } = {}) {
  const s = sim.createState(1, 1);
  s.phase = 'play';
  const index = sim.TEAM_RODS[t][2];
  const dir = sim.DIR[t];
  Object.assign(s.ball, { x: sim.RODS[index].x + dir * ahead, z: 0, vx: dir * vx, vz: 0 });
  let top = 0;
  turns.forEach((turn, i) => {
    const inputs = [];
    inputs[t * 2] = { slide: slide(i), turn };
    sim.step(s, inputs);
    top = Math.max(top, dir * s.ball.vx);
  });
  return { s, top, rod: s.rods[index], rodX: sim.RODS[index].x, dir };
}
const times = (n, v) => Array(n).fill(v);

test('shot power follows the speed of the flick', () => {
  for (const t of [0, 1]) {
    const back = [...times(10, -0.1), ...times(4, 0)];
    const push = drive(t, 0.4, [...back, ...times(25, 0.08)]).top;
    const flick = drive(t, 0.4, [...back, ...times(5, 0.45), ...times(10, 0)]).top;
    assert.ok(push > 2 && push < 9, `push ${push}`);
    assert.ok(flick > 18, `flick ${flick}`);
  }
});

test('a tilted foot traps the ball and drags it sideways', () => {
  // Foot drawn back over a ball that sits behind the rod, then pressed down.
  const s = sim.createState(1, 1);
  s.phase = 'play';
  const i = 3;
  Object.assign(s.rods[i], { a: -1.1, aim: -1.1, idle: 0 });
  Object.assign(s.ball, { x: sim.RODS[i].x - 0.62, z: 0, vx: 0.5, vz: 0 });
  s.active[0] = i;
  for (let k = 0; k < 20; k++) sim.step(s, [{ slide: 0, turn: 0.03 }]);
  const z0 = s.ball.z;
  for (let k = 0; k < 40; k++) sim.step(s, [{ slide: Math.min(0.6, k * 0.03), turn: 0 }]);
  assert.ok(s.rods[i].a < -0.6, `rod stopped by the ball, angle ${s.rods[i].a}`);
  assert.ok(s.ball.z - z0 > 0.25, `ball dragged ${s.ball.z - z0}`);
  assert.ok(Math.abs(s.ball.x - (sim.RODS[i].x - 0.62)) < 0.25);
});

test('spinning more than one full turn jams the rod', () => {
  const { s } = drive(0, 3, times(200, 0.3).map((v, i) => (i < 200 ? v : 0)));
  // Ball is at x=2.25 so the attack rod is the one in hand.
  assert.ok(Math.abs(s.rods[5].w) < 1, `still spinning at ${s.rods[5].w}`);
});

test('only the scoring team swaps places, in 2v2 only', () => {
  for (const size of [1, 2]) {
    const s = sim.createState(size, 3);
    s.phase = 'play';
    Object.assign(s.ball, { x: 5.9, z: 0, vx: 40, vz: 0 });
    for (let i = 0; i < 120; i++) sim.step(s, []);
    assert.deepEqual(s.score, [1, 0]);
    assert.deepEqual(s.swapped, size === 2 ? [1, 0] : [0, 0]);
    if (size === 2) {
      assert.equal(sim.roleOf(s, 0), 'attack');
      assert.equal(sim.roleOf(s, 1), 'defence');
      assert.equal(sim.roleOf(s, 2), 'defence');
      assert.deepEqual(sim.rodsOf(s, 1), [0, 1]);
    }
  }
});

test('state survives the wire and replays the same', () => {
  const a = sim.createState(2, 5);
  const bots = [0, 1, 2, 3].map((seat) => createBot(seat, 'hard'));
  for (let i = 0; i < 500; i++) sim.step(a, bots.map((b) => b(a)));
  const b = sim.unpackState(JSON.parse(JSON.stringify(sim.packState(a))));
  for (let i = 0; i < 10; i++) {
    const inputs = bots.map((bot) => bot(a));
    sim.step(a, inputs);
    sim.step(b, inputs);
  }
  assert.ok(Math.hypot(a.ball.x - b.ball.x, a.ball.z - b.ball.z) < 0.05);
});

test('holding the ball at one rod too long brings a new serve', () => {
  const s = sim.createState(1, 1);
  s.phase = 'play';
  for (let i = 0; i < 60 * 12.5 && s.phase === 'play'; i++) {
    Object.assign(s.ball, { x: 1.4, z: Math.sin(i / 30), vx: 0, vz: 0 });
    sim.step(s, []);
  }
  assert.equal(s.phase, 'serve');
  assert.deepEqual(s.score, [0, 0]);
});

test('cleanInput rejects junk', () => {
  assert.deepEqual(sim.cleanInput(NaN, 'x'), { slide: 0, turn: 0 });
  assert.deepEqual(sim.cleanInput(99, -99), { slide: 1, turn: -1.5 });
});
