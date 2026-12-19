import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/room.js';
import { OnlineMatch } from '../client/match.js';
import { rodsOf, TEAM_RODS } from '../shared/sim.js';

// Plays against bots through a fake connection with a fixed one-way delay.
test('prediction keeps own rods instant and correct over a 120 ms round trip', () => {
  const delay = 7; // ticks each way, about 117 ms
  const wires = { up: [], down: [] };
  let now = 0;
  const me = {};
  const room = new Room('ABCDE', 2, (conn, m) => {
    if (m.t === 'snap') wires.down.push({ at: now + delay, m: structuredClone(m) });
  });
  room.join(me, 'Me');
  room.start(me);
  const match = new OnlineMatch(0, (m) => wires.up.push({ at: now + delay, m }));
  let slide = 0;
  let worst = 0;
  let nudges = 0;
  let checks = 0;
  let swappedAt = 0;
  let roles = '0,0';
  for (; now < 60 * 40; now++) {
    while (wires.up[0]?.at <= now) {
      const { m } = wires.up.shift();
      room.input(me, m.q, m.s, m.r);
    }
    room.tick();
    while (wires.down[0]?.at <= now) {
      const { m } = wires.down.shift();
      const before = match.live ? structuredClone(match.state) : null;
      match.snapshot(m.s, m.ack);
      if (match.state.swapped.join() !== roles || before?.swapped.join() !== roles) {
        roles = match.state.swapped.join();
        swappedAt = now;
      }
      // Just after a swap the rods we take over were last moved by someone
      // else, so one correction there is expected.
      if (before && now > swappedAt + 60) {
        for (const i of rodsOf(match.state, 0)) {
          const off = Math.abs(before.rods[i].z - match.state.rods[i].z);
          // The keeper leans by the ball, which others touch unseen for a
          // moment, so it may be nudged now and then. Nothing else may.
          if (i === TEAM_RODS[0][0]) nudges += off > 0.05;
          else worst = Math.max(worst, off);
        }
        checks++;
      }
    }
    slide = Math.sin(now / 12);
    match.tick({ slide, turn: 0 }, []);
    const f = match.frame(0.5, 1 / 60);
    assert.ok(Number.isFinite(f.ball.x) && Number.isFinite(f.rods[0].z));
  }
  assert.ok(checks > 500);
  assert.ok(worst < 0.05, `own rod was corrected by ${worst}`);
  assert.ok(nudges < checks * 0.02, `keeper nudged ${nudges} times in ${checks}`);
  assert.ok(match.pending.length < delay * 2 + 6, `pending ${match.pending.length}`);
});
