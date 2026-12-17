import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startServer } from '../server/index.js';

const app = await startServer({ port: 0 });
test.after(() => app.close());

async function client() {
  const ws = new WebSocket(`ws://localhost:${app.port}/ws`);
  const log = [];
  ws.on('message', (d, binary) => log.push(binary ? { t: 'audio', d } : JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));
  return {
    ws, log,
    send: (m) => ws.send(JSON.stringify(m)),
    async until(check) {
      for (let i = 0; i < 300; i++) {
        const hit = log.findLast(check);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`timed out; last: ${JSON.stringify(log.at(-1))}`);
    },
  };
}
const room = (f) => (m) => m.t === 'room' && f(m);

test('create, join by code, play, drop out, come back', async () => {
  const a = await client();
  a.send({ t: 'create', name: 'Ann', size: 2 });
  const { code } = await a.until(room(() => true));
  assert.match(code, /^[A-Z]{5}$/);

  const b = await client();
  b.send({ t: 'join', code: code.toLowerCase(), name: 'Bo' });
  const bo = await b.until(room((m) => m.you >= 0));
  assert.equal(bo.you, 2, 'second player goes on the other team');
  assert.equal(bo.host, false);

  b.send({ t: 'start' });
  b.send({ t: 'sit', seat: 1 });
  await a.until(room((m) => m.seats[1].name === 'Bo'));
  assert.equal(app.rooms.get(code).status, 'lobby', 'only the host can start');

  a.send({ t: 'start' });
  await b.until((m) => m.t === 'snap');
  for (let q = 1; q <= 30; q++) {
    a.send({ t: 'in', q, s: 0.8, r: 0.01 });
    await new Promise((r) => setTimeout(r, 16));
  }
  const snap = await a.until((m) => m.t === 'snap' && m.ack >= 28);
  assert.ok(snap.s[10][0][0] > 0.5, 'goalie rod followed the hand');

  b.ws.close();
  await a.until(room((m) => m.seats[1].away));
  const before = app.rooms.get(code).state.tick;
  const again = await client();
  again.send({ t: 'join', code, name: 'Bo', token: bo.token });
  assert.equal((await again.until(room(() => true))).you, 1, 'gets the same seat back');
  assert.ok(app.rooms.get(code).state.tick >= before);

  a.send({ t: 'leave' });
  await again.until(room((m) => m.host && m.seats[0].name === null));
  a.ws.close();
  again.ws.close();
});

test('a full game, a wrong code and junk are refused politely', async () => {
  const a = await client();
  a.send({ t: 'create', name: '<b>x</b>\u0000 and a very long name', size: 1 });
  const { code, seats } = await a.until(room(() => true));
  assert.equal(seats[0].name.length, 16);
  const b = await client();
  b.send({ t: 'join', code });
  await b.until(room(() => true));
  const c = await client();
  c.send({ t: 'join', code });
  await c.until((m) => m.t === 'error' && /full/.test(m.text));
  c.send({ t: 'join', code: 'ZZZZ' });
  await c.until((m) => m.t === 'error' && /No game/.test(m.text));
  c.ws.send('nonsense');
  c.send({ t: 'constructor' });
  c.send(null);
  a.send({ t: 'start' });
  a.send({ t: 'in', q: 1, s: 'x', r: null });
  a.send({ t: 'in', q: 'x' });
  await a.until((m) => m.t === 'snap' && m.ack === 1);
  for (const x of [a, b, c]) x.ws.close();
});

test('voice reaches only others who joined it, and never while muted', async () => {
  const [a, b, c] = [await client(), await client(), await client()];
  a.send({ t: 'create', name: 'A', size: 2 });
  const { code, seats } = await a.until(room(() => true));
  for (const x of [b, c]) {
    x.send({ t: 'join', code, name: 'x' });
    await x.until(room(() => true));
  }
  const audio = (x) => x.log.filter((m) => m.t === 'audio');
  a.ws.send(Buffer.from([9, 9])); // not in voice yet
  a.send({ t: 'voice', on: true });
  b.send({ t: 'voice', on: true });
  await a.until(room((m) => m.seats.filter((s) => s.voice).length === 2));
  a.ws.send(Buffer.from([1, 2, 3]));
  const heard = await b.until((m) => m.t === 'audio');
  assert.deepEqual([...heard.d], [seats[0].id, 1, 2, 3]);
  a.send({ t: 'voice', on: true, muted: true });
  a.ws.send(Buffer.from([4]));
  await b.until(room((m) => m.seats[0].muted));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(audio(b).length, 1);
  assert.equal(audio(a).length, 0, 'no echo to the speaker');
  assert.equal(audio(c).length, 0, 'not in voice, hears nothing');
  for (const x of [a, b, c]) x.ws.close();
});

test('static files stay inside dist', async () => {
  const res = await fetch(`http://localhost:${app.port}/..%2fpackage.json`);
  assert.equal(res.status, 404);
  assert.equal((await fetch(`http://localhost:${app.port}/healthz`)).status, 200);
});
