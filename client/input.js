// Everything that can move a rod ends up as { slide, turn } per tick. A gamepad
// would be one more source feeding `slide` and `turn` here.
const SLIDE_PER_PX = 0.0045; // table units, so every rod moves equally far
const SLIDE_PER_KEY = 0.056; // the same, per tick
const TURN_PER_PX = 0.0075;
const LEAK = 0.3; // sideways share of a slide that counts as drift...
const MAX_LEAK = 6; // ...up to this many pixels per tick, so flicks pass through
const KEYS = {
  KeyW: ['slide', -1], ArrowUp: ['slide', -1], KeyS: ['slide', 1], ArrowDown: ['slide', 1],
  KeyA: ['turn', -1], ArrowLeft: ['turn', -1], KeyD: ['turn', 1], ArrowRight: ['turn', 1],
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * One tick of mouse movement as { slide, turn }. A hand sliding a rod never
 * moves perfectly straight, so a little sideways drift is taken off the turn.
 * `range` is how far the rod in hand can slide from its centre.
 */
export function readMouse(px, py, range) {
  const drift = Math.min(Math.abs(py) * LEAK, MAX_LEAK);
  return {
    slide: (py * SLIDE_PER_PX) / range,
    turn: Math.sign(px) * Math.max(0, Math.abs(px) - drift) * TURN_PER_PX,
  };
}

export function createInput(canvas, onLockChange) {
  const held = new Set();
  let slide = 0; // as seen on screen: positive is towards the player
  let px = 0; // mouse movement since the last tick
  let py = 0;
  const input = {
    sensitivity: 1,
    get locked() {
      return document.pointerLockElement === canvas;
    },
    async lock() {
      try {
        // Raw mouse movement: flick speed shouldn't depend on OS acceleration.
        await canvas.requestPointerLock({ unadjustedMovement: true });
      } catch {
        try {
          await canvas.requestPointerLock();
        } catch { /* the pause panel stays up, so the player can click again */ }
      }
    },
    unlock: () => document.exitPointerLock(),
    reset() {
      slide = px = py = 0;
    },
    /**
     * One tick of input; `side` is 1 for red's side of the table, -1 for
     * white's, `range` the slide range of the rod in hand.
     */
    take(side, range) {
      const mouse = readMouse(px, py, range);
      px = py = 0;
      slide += mouse.slide;
      let turn = mouse.turn;
      for (const code of held) {
        const [axis, sign] = KEYS[code];
        if (axis === 'slide') slide += (sign * SLIDE_PER_KEY) / range;
        else turn += sign * 0.24;
      }
      slide = clamp(slide, -1, 1);
      const out = {
        slide: Math.round(slide * side * 1e3) / 1e3,
        turn: Math.round(clamp(turn, -1.5, 1.5) * 1e4) / 1e4,
      };
      return out;
    },
  };
  document.addEventListener('mousemove', (e) => {
    if (!input.locked) return;
    py += clamp(e.movementY, -300, 300) * input.sensitivity;
    px += clamp(e.movementX, -300, 300) * input.sensitivity;
  });
  document.addEventListener('keydown', (e) => {
    if (!input.locked || !KEYS[e.code]) return;
    e.preventDefault();
    held.add(e.code);
  });
  document.addEventListener('keyup', (e) => held.delete(e.code));
  document.addEventListener('pointerlockchange', () => {
    held.clear();
    px = py = 0;
    onLockChange(input.locked);
  });
  return input;
}
