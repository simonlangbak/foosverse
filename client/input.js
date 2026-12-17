// Everything that can move a rod ends up as { slide, turn } per tick. A gamepad
// would be one more source feeding `slide` and `turn` here.
const SLIDE_PER_PX = 0.0036;
const TURN_PER_PX = 0.0075;
const KEYS = {
  KeyW: ['slide', -1], ArrowUp: ['slide', -1], KeyS: ['slide', 1], ArrowDown: ['slide', 1],
  KeyA: ['turn', -1], ArrowLeft: ['turn', -1], KeyD: ['turn', 1], ArrowRight: ['turn', 1],
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function createInput(canvas, onLockChange) {
  const held = new Set();
  let slide = 0; // as seen on screen: positive is towards the player
  let turn = 0;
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
      slide = turn = 0;
    },
    /** One tick of input; `side` is 1 for red's side of the table, -1 for white's. */
    take(side) {
      for (const code of held) {
        const [axis, sign] = KEYS[code];
        if (axis === 'slide') slide += sign * 0.045;
        else turn += sign * 0.24;
      }
      slide = clamp(slide, -1, 1);
      const out = {
        slide: Math.round(slide * side * 1e3) / 1e3,
        turn: Math.round(clamp(turn, -1.5, 1.5) * 1e4) / 1e4,
      };
      turn = 0;
      return out;
    },
  };
  document.addEventListener('mousemove', (e) => {
    if (!input.locked) return;
    slide = clamp(slide + clamp(e.movementY, -300, 300) * SLIDE_PER_PX * input.sensitivity, -1, 1);
    turn += clamp(e.movementX, -300, 300) * TURN_PER_PX * input.sensitivity;
  });
  document.addEventListener('keydown', (e) => {
    if (!input.locked || !KEYS[e.code]) return;
    e.preventDefault();
    held.add(e.code);
  });
  document.addEventListener('keyup', (e) => held.delete(e.code));
  document.addEventListener('pointerlockchange', () => {
    held.clear();
    turn = 0;
    onLockChange(input.locked);
  });
  return input;
}
