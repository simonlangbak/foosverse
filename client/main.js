import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-500.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import '@fontsource/barlow-condensed/latin-800.css';
import './style.css';
import { TICK_RATE, DIR, RODS, teamOf, roleOf } from '../shared/sim.js';
import { createScene } from './scene.js';
import { createInput } from './input.js';
import { createAudio } from './audio.js';
import { LocalMatch, OnlineMatch } from './match.js';
import { createVoice } from './voice.js';

const $ = (id) => document.getElementById(id);
const TEAM_NAMES = ['Red', 'White'];
const stored = (key, fallback) => localStorage.getItem(`foosverse.${key}`) ?? fallback;
const store = (key, value) => localStorage.setItem(`foosverse.${key}`, value);

const scene = createScene($('table'));
const audio = createAudio();
const input = createInput($('table'), () => refresh());

let match = null;
let room = null; // latest lobby info from the server, null when not online
let mode = 'menu'; // 'menu' | 'practice' | 'online'
let practiceLevel = 'medium';
let shown = { score: '0,0', role: null, phase: null };
let noticeTimer = 0;

/* ---------- connection ---------- */

let ws = null;
let retryUntil = 0;

const voice = createVoice({
  sendAudio(bytes) {
    // Late voice is useless, so skip packets while the connection is backed up.
    if (ws?.readyState === WebSocket.OPEN && room && ws.bufferedAmount < 8000) ws.send(bytes);
  },
  onChange() {
    tellVoice();
    drawVoice();
  },
});
const tellVoice = () => room && send({ t: 'voice', on: voice.joined, muted: voice.muted });

function send(message) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

/** Connect and make `hello` the first message. */
function connect(hello) {
  if (ws) {
    ws.onclose = null;
    ws.close();
  }
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => send(hello);
  ws.onmessage = (e) => (typeof e.data === 'string' ? receive(JSON.parse(e.data)) : voice.receive(e.data));
  ws.onclose = (e) => {
    if (e.code === 4001) return goHome('This game was opened in another tab.');
    if (!room) return goHome('Can’t reach the server. Check your connection and try again.');
    if (!retryUntil) retryUntil = Date.now() + 28_000;
    if (Date.now() > retryUntil) return goHome('The connection was lost.');
    $('net').textContent = 'Connection lost. Reconnecting…';
    $('net').hidden = false;
    setTimeout(() => room && connect(rejoin()), 1200);
  };
}

const myName = () => $('name').value.trim() || 'Player';
const rejoin = () => ({ t: 'join', code: room.code, token: room.token, name: myName() });

function receive(m) {
  if (m.t === 'snap') {
    if (match instanceof OnlineMatch) match.snapshot(m.s, m.ack);
    return;
  }
  if (m.t === 'error') return goHome(m.text);
  if (m.t !== 'room') return;

  const before = room;
  room = m;
  mode = 'online';
  if (!before) history.replaceState(null, '', `?code=${m.code}`);
  sessionStorage.setItem('foosverse.seat', JSON.stringify({ code: m.code, token: m.token }));
  const starting = m.status === 'playing' ? before?.status !== 'playing' || retryUntil
    : m.status === 'over' && !(match instanceof OnlineMatch);
  if (starting) beginMatch(new OnlineMatch(m.you, send));
  if (m.status === 'lobby' && before?.status !== 'lobby') attract();
  if (retryUntil && voice.joined) tellVoice(); // back after a dropped connection
  retryUntil = 0;
  voice.keep(m.seats.filter((s) => s.voice).map((s) => s.id));
  $('net').hidden = true;
  if (before && m.status !== 'lobby') {
    for (const s of m.seats) {
      const was = before.seats.find((o) => o.seat === s.seat);
      if (s.seat === m.you || !was) continue;
      if (was.name && !was.away && (s.away || !s.name)) flash(`${was.name} left`, 'A bot is playing for them');
      else if (s.name && !s.away && (!was.name || was.away)) flash(`${s.name} joined`);
    }
  }
  refresh();
}

/* ---------- game flow ---------- */

function attract() {
  scene.setScore([0, 0]);
  match = new LocalMatch({ seat: null, level: 'medium' });
  scene.setView(mode === 'online' ? { side: 1, elevation: 40, azimuth: 24, zoom: 1.6, shift: [0, 0] }
    : { side: 1, elevation: 32, azimuth: -30, zoom: innerWidth > 900 ? 1 : 0.8, shift: [innerWidth > 900 ? 0.24 : 0, 0] });
  if (input.locked) input.unlock();
}

function beginMatch(next) {
  match = next;
  scene.setScore([0, 0]);
  input.reset();
  shown = { score: '0,0', role: null, phase: null };
  scene.setView({ side: DIR[teamOf(match.seat)], elevation: 66, azimuth: 0, zoom: 1, shift: [0, 0] });
  hideNotice();
}

function practise(level) {
  practiceLevel = level;
  mode = 'practice';
  beginMatch(new LocalMatch({ seat: 0, level }));
  audio.wake();
  input.lock();
  refresh();
}

function goHome(error = '') {
  if (ws) {
    ws.onclose = null;
    ws.close();
    ws = null;
  }
  voice.leave();
  room = null;
  retryUntil = 0;
  mode = 'menu';
  sessionStorage.removeItem('foosverse.seat');
  history.replaceState(null, '', location.pathname);
  $('error').textContent = error;
  $('net').hidden = true;
  hideNotice();
  attract();
  refresh();
}

function flash(title, text = '', seconds = 1.8) {
  $('notice').children[0].textContent = title;
  $('notice').children[1].textContent = text;
  $('notice').hidden = false;
  noticeTimer = seconds;
}
function hideNotice() {
  $('notice').hidden = true;
  noticeTimer = 0;
}

/* ---------- screens ---------- */

const isOver = () => (mode === 'online' ? room.status === 'over' : match.state.phase === 'over');

function refresh() {
  const playing = mode === 'practice' || (mode === 'online' && room.status !== 'lobby');
  const over = playing && isOver();
  if (over && input.locked) input.unlock();
  $('menu').hidden = mode !== 'menu';
  $('version').hidden = input.locked;
  $('lobby').hidden = !(mode === 'online' && room.status === 'lobby');
  $('hud').hidden = !playing;
  $('pause').hidden = !playing || over || input.locked;
  $('over').hidden = !over;
  if (!$('pause').hidden) hideNotice();
  if (playing) drawHud();
  if (!$('lobby').hidden) drawLobby();
  drawVoice();
  if (over) {
    const mine = teamOf(match.seat);
    const score = match.score;
    $('over-title').textContent = score[mine] > score[1 - mine] ? 'You win' : 'You lose';
    $('over-score').textContent = `${score[mine]} to ${score[1 - mine]}`;
    const host = mode !== 'online' || room.host;
    $('again').hidden = !host;
    $('to-lobby').hidden = mode !== 'online' || !host;
    $('over-wait').textContent = host ? '' : `Waiting for ${hostName()} to start the next game`;
  }
}

const hostName = () => room.seats.find((s) => s.host)?.name ?? 'the host';

function teamPlayers(team) {
  if (mode === 'practice') {
    return [{ id: 0, name: team === 0 ? myName() : `${practiceLevel[0].toUpperCase()}${practiceLevel.slice(1)} bot` }];
  }
  return room.seats.filter((s) => teamOf(s.seat) === team).map((s) => (s.name && !s.away ? s : { id: 0, name: 'Bot' }));
}

/** Tag an element as a player, so it shows when they talk or are muted. */
function tagPlayer(el, player) {
  if (!player.id) return;
  el.dataset.player = player.id;
  el.classList.toggle('muted', !!player.voice && !!player.muted);
}

/** The voice controls live in whichever panel is open. */
function drawVoice() {
  const online = mode === 'online';
  const locked = input.locked;
  $('mic').hidden = !(online && locked && voice.joined);
  $('mic').textContent = voice.muted ? 'Muted. Press M to talk' : 'Mic on. Press M to mute';
  $('voice').hidden = !online;
  if (!online) return;
  if (!$('lobby').hidden) $('seats').after($('voice'));
  else if (!$('over').hidden) $('over').append($('voice'));
  else $('pause').append($('voice'));

  $('voice-join').textContent = voice.joining ? 'Starting…' : voice.joined ? 'Leave voice' : 'Join voice';
  $('voice-join').disabled = !!voice.blocked || voice.joining;
  $('voice-mute').hidden = !voice.joined;
  $('voice-mute').textContent = voice.muted ? 'Unmute (M)' : 'Mute (M)';
  const others = room.seats.filter((s) => s.voice && s.seat !== room.you);
  if (voice.blocked) $('voice-note').textContent = voice.blocked;
  else if (voice.joined) $('voice-note').textContent = others.length ? '' : 'Nobody else is in voice yet';
  else if (others.length) $('voice-note').textContent = `${others.map((s) => s.name).join(', ')} in voice`;
  else if (!voice.joining) $('voice-note').textContent ||= 'Talk with everyone in this game';

  // Rebuild the sliders only when people change, so a drag isn't interrupted.
  const list = voice.joined ? others : [];
  const key = list.map((s) => `${s.id}:${s.name}`).join();
  if ($('volumes').dataset.key === key) return;
  $('volumes').dataset.key = key;
  $('volumes').replaceChildren(...list.map((s) => {
    const label = document.createElement('label');
    const slider = document.createElement('input');
    Object.assign(slider, { type: 'range', min: 0, max: 2, step: 0.05, value: voice.volume(s.id) });
    slider.oninput = () => voice.setVolume(s.id, Number(slider.value));
    label.append(`${s.name}’s volume`, slider);
    return label;
  }));
}

function markTalking() {
  if (mode !== 'online') return;
  const me = room.seats.find((s) => s.seat === room.you)?.id;
  for (const el of document.querySelectorAll('[data-player]')) {
    const id = Number(el.dataset.player);
    el.classList.toggle('talking', id === me ? voice.talking : voice.isTalking(id));
  }
  $('mic').classList.toggle('talking', voice.talking);
}
setInterval(markTalking, 100);

/** Your own team is always on the left, matching your view of the table. */
function drawHud() {
  const mine = teamOf(match.seat);
  [mine, 1 - mine].forEach((team, i) => {
    const el = $('hud').children[i];
    el.style.setProperty('--t', `var(--t${team})`);
    el.querySelector('.num').textContent = match.score[team];
    el.querySelector('.who').replaceChildren(...teamPlayers(team).map((p) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = p.name;
      li.append(document.createElement('i'), name);
      tagPlayer(li, p);
      return li;
    }));
  });
}

function drawLobby() {
  $('lobby-code').textContent = room.code;
  $('level').value = room.level;
  $('level-wrap').hidden = !room.host || room.seats.every((s) => s.name);
  $('start').hidden = !room.host;
  $('wait').textContent = room.host ? '' : `Waiting for ${hostName()} to start`;
  $('seats').replaceChildren(...[0, 1].map((team) => {
    const box = document.createElement('div');
    box.style.setProperty('--t', `var(--t${team})`);
    const title = document.createElement('h2');
    title.append(document.createElement('i'), TEAM_NAMES[team]);
    box.append(title);
    for (const s of room.seats.filter((x) => teamOf(x.seat) === team)) {
      const el = document.createElement(s.name ? 'div' : 'button');
      const note = document.createElement('small');
      const role = room.size === 2 ? ['Defence', 'Attack'][s.seat & 1] : '';
      el.className = `seat${s.seat === room.you ? ' you' : ''}`;
      el.append(s.name ?? 'Sit here', note);
      tagPlayer(el, s);
      note.textContent = s.away ? 'Reconnecting' : s.name ? role : `${role ? `${role}, ` : ''}bot if empty`;
      if (!s.name) el.onclick = () => send({ t: 'sit', seat: s.seat });
      box.append(el);
    }
    return box;
  }));
}

/** Compare what's on screen with the match and announce what changed. */
function announce() {
  if (match.seat == null) return;
  const online = match instanceof OnlineMatch;
  if (online && !match.live) return;
  const team = teamOf(match.seat);
  const score = match.score.join();
  if (score !== shown.score) {
    const was = shown.score.split(',').map(Number);
    shown.score = score;
    scene.setScore(match.score);
    drawHud();
    if (match.score[0] + match.score[1] > was[0] + was[1]) {
      const scorer = match.score[0] > was[0] ? 0 : 1;
      audio.play('goal');
      if (Math.max(...match.score) < 10) flash(scorer === team ? 'Goal!' : `${TEAM_NAMES[scorer]} scores`, '', 1.4);
    }
  }
  const role = roleOf(online ? { size: match.state.size, swapped: match.swapped } : match.state, match.seat);
  if (role !== shown.role && input.locked) {
    const first = shown.role === null;
    shown.role = role;
    const text = role === 'defence' ? 'Goalkeeper and defenders, marked in blue' : 'Midfield and forwards, marked in blue';
    if (role !== 'all') flash(first ? `You’re in ${role}` : `You’re now in ${role}`, text, 2.2);
  }
  const phase = online ? match.phase : match.state.phase;
  if (phase !== shown.phase) {
    if (phase === 'serve' && shown.phase === 'play') flash('New ball', 'It was held at one rod for 12 seconds');
    shown.phase = phase;
    if (phase === 'over') refresh();
  }
}

/* ---------- controls ---------- */

$('name').value = stored('name', '');
$('name').oninput = () => store('name', $('name').value);
$('name-form').onsubmit = (e) => e.preventDefault();
for (const [id, fallback, apply] of [
  ['sens', 1, (v) => (input.sensitivity = v)],
  ['vol', 0.7, (v) => audio.setVolume(v)],
]) {
  const el = $(id);
  el.value = stored(id, fallback);
  apply(Number(el.value));
  el.oninput = () => {
    apply(Number(el.value));
    store(id, el.value);
  };
}
for (const b of document.querySelectorAll('[data-create]')) {
  b.onclick = () => connect({ t: 'create', size: Number(b.dataset.create), name: myName() });
}
for (const b of document.querySelectorAll('[data-practice]')) b.onclick = () => practise(b.dataset.practice);
for (const b of document.querySelectorAll('[data-leave]')) {
  b.onclick = () => {
    send({ t: 'leave' });
    goHome();
  };
}
$('join').onsubmit = (e) => {
  e.preventDefault();
  const code = $('code').value.trim().toUpperCase();
  if (code.length !== 5) return void ($('error').textContent = 'A game code has five letters.');
  connect({ t: 'join', code, name: myName() });
};
$('start').onclick = () => {
  send({ t: 'start' });
  input.lock(); // has to happen inside the click
};
$('level').onchange = () => send({ t: 'level', level: $('level').value });
$('again').onclick = () => {
  if (mode !== 'online') return practise(practiceLevel);
  send({ t: 'start' });
  input.lock();
};
$('to-lobby').onclick = () => send({ t: 'lobby' });
$('resume').onclick = () => {
  audio.wake();
  input.lock();
};
$('voice-join').onclick = async () => {
  if (voice.joined) return voice.leave();
  $('voice-note').textContent = '';
  const problem = await voice.join();
  if (problem) $('voice-note').textContent = problem;
};
$('voice-mute').onclick = () => voice.toggleMute();
addEventListener('keydown', (e) => {
  const typing = e.target.matches?.('input:not([type=range]), select');
  if (e.code === 'KeyM' && !e.repeat && !typing && !e.ctrlKey && !e.metaKey) voice.toggleMute();
});
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    $('copy').textContent = 'Copied';
  } catch {
    $('copy').textContent = 'Copy it from the address bar';
  }
  setTimeout(() => ($('copy').textContent = 'Copy link'), 2000);
};
addEventListener('pointerdown', () => audio.wake(), { once: true });

/* ---------- loop ---------- */

const STEP = 1 / TICK_RATE;
let last = performance.now();
let owed = 0;
function loop(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  // Practice stops while the mouse is free; online games carry on.
  const running = mode !== 'practice' || input.locked || match.state.phase === 'over';
  owed = running ? owed + dt : 0;
  while (owed >= STEP) {
    owed -= STEP;
    const events = [];
    const { seat, state } = match;
    match.tick(seat == null ? null : input.take(DIR[teamOf(seat)], RODS[state.active[seat]].range), events);
    if (match.seat != null) for (const e of events) if (e.type !== 'goal') audio.play(e.type, e.power);
    if (match.seat == null && match.state.phase === 'over') attract();
  }
  announce();
  if (noticeTimer > 0 && (noticeTimer -= dt) <= 0) hideNotice();
  scene.draw(match.frame(owed / STEP, dt), Math.max(dt, 0.001));
  requestAnimationFrame(loop);
}

attract();
refresh();
const linked = new URLSearchParams(location.search).get('code')?.toUpperCase();
const seat = JSON.parse(sessionStorage.getItem('foosverse.seat') ?? 'null');
if (seat && seat.code === linked) connect({ t: 'join', ...seat, name: myName() });
else if (linked) {
  $('code').value = linked.slice(0, 5);
  $(stored('name', '') ? 'code' : 'name').focus();
}
requestAnimationFrame(loop);

if (import.meta.env.DEV) window.foosverse = { get match() { return match; }, get room() { return room; } };
