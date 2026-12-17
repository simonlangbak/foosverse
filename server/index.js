import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { TICK_RATE } from '../shared/sim.js';
import { Room, makeCode } from './room.js';

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const MAX_ROOMS = 200;
const MAX_MESSAGES_PER_SECOND = 150;
const MAX_VOICE_PER_SECOND = 70; // 50 expected: one packet every 20 ms
const MAX_WRONG_CODES = 12;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml',
};

async function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
  let name;
  try {
    name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    return res.writeHead(400).end();
  }
  if (name === '/healthz') return res.writeHead(200).end('ok');
  const file = path.join(DIST, name === '/' ? 'index.html' : name);
  if (!file.startsWith(DIST + path.sep)) return res.writeHead(404).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': name.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}

export async function startServer({ port = 3100, dev = false } = {}) {
  const rooms = new Map();
  const server = http.createServer();
  if (dev) {
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true, hmr: { server } }, appType: 'spa' });
    server.on('request', vite.middlewares);
  } else server.on('request', serveStatic);

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://x').pathname === '/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
    } else if (!dev) socket.destroy();
  });

  const send = (ws, message) => {
    if (ws.readyState !== ws.OPEN) return;
    if (Buffer.isBuffer(message)) {
      // Late voice is useless, so drop it rather than queue it.
      if (ws.bufferedAmount < 16_000) ws.send(message);
      return;
    }
    // Skip snapshots for a client that can't keep up; the next one replaces it.
    if (message.t === 'snap' && ws.bufferedAmount > 32_000) return;
    ws.send(JSON.stringify(message));
  };
  const fail = (ws, text) => send(ws, { t: 'error', text });
  const cleanName = (v) => (typeof v === 'string' ? v.replace(/\p{C}/gu, '').trim().slice(0, 16) : '') || 'Player';

  const handlers = {
    create(ws, m) {
      if (rooms.size >= MAX_ROOMS) return fail(ws, 'The server is full. Try again in a few minutes.');
      let code;
      do code = makeCode(); while (rooms.has(code));
      ws.room?.leave(ws);
      ws.room = new Room(code, m.size === 2 ? 2 : 1, send);
      rooms.set(code, ws.room);
      ws.room.join(ws, cleanName(m.name));
    },
    join(ws, m) {
      const room = rooms.get(String(m.code).toUpperCase());
      if (!room) {
        fail(ws, 'No game with that code. Check it with whoever shared it.');
        if (++ws.wrongCodes > MAX_WRONG_CODES) ws.close(4003, 'too many wrong codes');
        return;
      }
      if (ws.room === room) return;
      const joined = room.join(ws, cleanName(m.name), typeof m.token === 'string' ? m.token : undefined);
      if (!joined) return fail(ws, 'That game is full.');
      if (joined.replaced) {
        joined.replaced.room = null;
        joined.replaced.close(4001, 'opened in another tab');
      }
      ws.room?.leave(ws);
      ws.room = room;
      if (room.state) room.snapshot();
    },
    sit: (ws, m) => ws.room?.sit(ws, m.seat),
    level: (ws, m) => ws.room?.setLevel(ws, m.level),
    start: (ws) => ws.room?.start(ws),
    lobby: (ws) => ws.room?.toLobby(ws),
    in: (ws, m) => ws.room?.input(ws, m.q, m.s, m.r),
    voice: (ws, m) => ws.room?.setVoice(ws, m.on, m.muted),
    leave(ws) {
      ws.room?.leave(ws);
      ws.room = null;
    },
  };

  wss.on('connection', (ws) => {
    Object.assign(ws, { room: null, alive: true, wrongCodes: 0, budget: MAX_MESSAGES_PER_SECOND, voiceBudget: MAX_VOICE_PER_SECOND });
    ws._socket.setNoDelay(true);
    ws.on('pong', () => (ws.alive = true));
    ws.on('error', () => {});
    ws.on('close', () => ws.room?.drop(ws));
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (--ws.voiceBudget >= 0 && data.length) ws.room?.relayVoice(ws, data);
        return;
      }
      if (--ws.budget < 0) return;
      let m;
      try {
        m = JSON.parse(data);
      } catch {
        return;
      }
      if (m && Object.hasOwn(handlers, m.t)) handlers[m.t](ws, m);
    });
  });

  let due = performance.now();
  const loop = setInterval(() => {
    const now = performance.now();
    if (now - due > 250) due = now - 250; // don't fast-forward after a stall
    while (due <= now) {
      due += 1000 / TICK_RATE;
      for (const room of rooms.values()) room.tick();
    }
  }, 4);
  let seconds = 0;
  const upkeep = setInterval(() => {
    seconds++;
    for (const ws of wss.clients) {
      ws.budget = MAX_MESSAGES_PER_SECOND;
      ws.voiceBudget = MAX_VOICE_PER_SECOND;
      if (seconds % 5) continue;
      if (!ws.alive) ws.terminate();
      ws.alive = false;
      ws.ping();
    }
    for (const [code, room] of rooms) if (room.expired()) rooms.delete(code);
  }, 1000);

  await new Promise((resolve) => server.listen(port, resolve));
  const close = () => {
    clearInterval(loop);
    clearInterval(upkeep);
    for (const ws of wss.clients) ws.terminate();
    server.close();
  };
  return { port: server.address().port, rooms, close };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dev = process.argv.includes('--dev');
  const app = await startServer({ port: Number(process.env.PORT) || 3100, dev });
  console.log(`Foosverse ${dev ? 'dev ' : ''}server on http://localhost:${app.port}`);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      app.close();
      process.exit(0);
    });
  }
}
