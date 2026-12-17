import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RODS, DIR, HALF_L, HALF_W, GOAL_HALF, BALL_R, ROD_Y, LEG, FOOT_R, FOOT_HZ, WIN_SCORE } from '../shared/sim.js';

const theme = {
  room: '#120c08', floor: ['#4a2c19', '#3a2113'],
  cabinet: ['#5b3219', '#3f200f'], rail: ['#7a4725', '#5a3018'],
  field: ['#1f5a3a', '#1b5034'], line: '#e9e2c8',
  teams: ['#b3261e', '#ece3cc'], shorts: ['#f1e9d6', '#23304f'], grip: '#15110e',
};
const MINE = '#1fb6ff'; // everything the player controls; nothing else is blue
const WALL = 0.42;
const WALL_TOP = 1.28;
const FLOOR_Y = -6.2;

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Wood grain, optionally cut into floorboards. */
function wood([a, b], planks = 0) {
  return canvasTexture(1024, 1024, (g, w, h) => {
    g.fillStyle = a;
    g.fillRect(0, 0, w, h);
    g.strokeStyle = b;
    for (let i = 0; i < 260; i++) {
      const y = Math.random() * h;
      const amp = 2 + Math.random() * 7;
      const phase = Math.random() * 6;
      g.globalAlpha = 0.08 + Math.random() * 0.3;
      g.lineWidth = 0.6 + Math.random() * 2.6;
      g.beginPath();
      for (let x = 0; x <= w; x += 32) g.lineTo(x, y + Math.sin(x / 210 + phase) * amp);
      g.stroke();
    }
    for (let i = 0; i < planks; i++) {
      const y = (i * h) / planks;
      g.globalAlpha = Math.random() * 0.28;
      g.fillStyle = Math.random() < 0.5 ? '#000' : a;
      g.fillRect(0, y, w, h / planks);
      g.globalAlpha = 0.75;
      g.fillStyle = '#000';
      g.fillRect(0, y, w, 3);
      g.fillRect(Math.random() * w, y, 3, h / planks);
    }
  });
}

function fieldTexture() {
  return canvasTexture(2400, 1360, (g, w, h) => {
    const s = w / (HALF_L * 2);
    for (let i = 0; i < 12; i++) {
      g.fillStyle = theme.field[i % 2];
      g.fillRect((i * w) / 12, 0, w / 12 + 1, h);
    }
    g.strokeStyle = theme.line;
    g.fillStyle = theme.line;
    g.lineWidth = 9;
    const m = 0.16 * s;
    g.strokeRect(m, m, w - 2 * m, h - 2 * m);
    g.beginPath();
    g.moveTo(w / 2, m);
    g.lineTo(w / 2, h - m);
    g.stroke();
    g.beginPath();
    g.arc(w / 2, h / 2, 1.05 * s, 0, 7);
    g.stroke();
    g.beginPath();
    g.arc(w / 2, h / 2, 0.11 * s, 0, 7);
    g.fill();
    for (const side of [0, 1]) {
      g.save();
      if (side) {
        g.translate(w, h);
        g.rotate(Math.PI);
      }
      g.strokeRect(m, h / 2 - 2 * s, 1.9 * s, 4 * s);
      g.strokeRect(m, h / 2 - 1.25 * s, 0.8 * s, 2.5 * s);
      g.beginPath();
      g.arc(m + 1.35 * s, h / 2, 0.9 * s, -0.91, 0.91);
      g.stroke();
      g.restore();
    }
  });
}

function ballTexture() {
  return canvasTexture(256, 128, (g, w, h) => {
    g.fillStyle = '#ffe11a';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#d98e00'; // spots make the roll visible
    for (const [x, y] of [[32, 64], [96, 64], [160, 64], [224, 64], [64, 14], [192, 114]]) {
      g.beginPath();
      g.arc(x, y, 11, 0, 7);
      g.fill();
    }
  });
}

function glowTexture() {
  return canvasTexture(128, 128, (g) => {
    const fade = g.createRadialGradient(64, 64, 8, 64, 64, 64);
    fade.addColorStop(0, 'rgb(255 255 255 / 1)');
    fade.addColorStop(1, 'rgb(255 255 255 / 0)');
    g.fillStyle = fade;
    g.fillRect(0, 0, 128, 128);
  });
}

function laneTexture() {
  return canvasTexture(128, 8, (g, w, h) => {
    const fade = g.createLinearGradient(0, 0, w, 0);
    for (const [at, alpha] of [[0, 0], [0.12, 0.9], [0.2, 0.45], [0.8, 0.45], [0.88, 0.9], [1, 0]]) {
      fade.addColorStop(at, `rgb(255 255 255 / ${alpha})`);
    }
    g.fillStyle = fade;
    g.fillRect(0, 0, w, h);
  });
}

function tint(geometry, color) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).map((_, i) => c.toArray()[i % 3]), 3));
  g.deleteAttribute('uv');
  return g;
}

/** One moulded player, centred on the rod, feet pointing down, facing +x. */
function manGeometry(kit, shorts) {
  const skin = '#d9a37a';
  const hair = '#2b1a12';
  const parts = [];
  const add = (g, color, x, y, z, rotX = 0) => {
    if (rotX) g.rotateX(rotX);
    g.translate(x, y, z);
    parts.push(tint(g, color));
  };
  add(new RoundedBoxGeometry(0.3, 0.56, 0.46, 4, 0.12), kit, 0, 0.1, 0);
  add(new THREE.CapsuleGeometry(0.085, 0.34, 4, 12), kit, 0.01, 0.06, 0.26, 0.1);
  add(new THREE.CapsuleGeometry(0.085, 0.34, 4, 12), kit, 0.01, 0.06, -0.26, -0.1);
  add(new THREE.CylinderGeometry(0.075, 0.09, 0.14, 12), skin, 0, 0.42, 0);
  add(new THREE.SphereGeometry(0.165, 24, 18), skin, 0.01, 0.57, 0);
  const cap = new THREE.SphereGeometry(0.182, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.5);
  cap.rotateZ(0.4);
  add(cap, hair, -0.015, 0.585, 0);
  add(new RoundedBoxGeometry(0.27, 0.26, 0.4, 3, 0.07), shorts, 0, -0.24, 0);
  add(new RoundedBoxGeometry(0.17, 0.4, 0.27, 3, 0.06), skin, 0, -0.48, 0);
  add(new RoundedBoxGeometry(FOOT_R * 2, 0.3, FOOT_HZ * 2, 4, 0.06), '#16130f', 0, -(LEG + FOOT_R - 0.15), 0);
  return mergeGeometries(parts);
}

export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  let resolution = Math.min(devicePixelRatio, 2);
  renderer.setPixelRatio(resolution);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.15;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(theme.room);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.36;
  const camera = new THREE.PerspectiveCamera(32, 1, 0.5, 120);

  scene.add(new THREE.HemisphereLight('#ffffff', theme.floor[0], 0.5));
  const light = new THREE.SpotLight('#ffe0b0', 900, 0, 0.72, 0.75, 2);
  light.position.set(0, 13, 0);
  light.castShadow = true;
  light.shadow.mapSize.set(2048, 2048);
  light.shadow.bias = -0.0004;
  light.shadow.normalBias = 0.02;
  light.shadow.radius = 5;
  Object.assign(light.shadow.camera, { near: 4, far: 24 });
  scene.add(light, light.target);

  const mesh = (geometry, material, x = 0, y = 0, z = 0, parent = scene) => {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const box = (w, h, d, mat, x, y, z, r = 0.05) => mesh(new RoundedBoxGeometry(w, h, d, 3, r), mat, x, y, z);

  /* room */
  const floorMap = wood(theme.floor, 8);
  floorMap.wrapS = floorMap.wrapT = THREE.RepeatWrapping;
  floorMap.repeat.set(6, 6);
  const floorMat = new THREE.MeshStandardMaterial({ map: floorMap, roughness: 0.55 });
  const floor = mesh(new THREE.PlaneGeometry(90, 90), floorMat, 0, FLOOR_Y, 0);
  floor.rotation.x = -Math.PI / 2;
  floor.castShadow = false;

  /* cabinet */
  const cabinet = new THREE.MeshPhysicalMaterial({ map: wood(theme.cabinet), roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.25 });
  const rail = new THREE.MeshPhysicalMaterial({ map: wood(theme.rail), roughness: 0.6, clearcoat: 0.25, clearcoatRoughness: 0.5 });
  const chrome = new THREE.MeshStandardMaterial({ color: '#d6dade', metalness: 1, roughness: 0.2 });
  const rubber = new THREE.MeshStandardMaterial({ color: '#141414', roughness: 0.85 });
  const dark = new THREE.MeshStandardMaterial({ color: '#050505', roughness: 1 });
  const outerL = HALF_L + 0.75;
  const field = mesh(
    new THREE.PlaneGeometry(HALF_L * 2, HALF_W * 2),
    new THREE.MeshPhysicalMaterial({ map: fieldTexture(), roughness: 0.5, clearcoat: 0.25, clearcoatRoughness: 0.4 }),
  );
  field.rotation.x = -Math.PI / 2;
  field.castShadow = false;
  box(outerL * 2 - 0.1, 1.5, HALF_W * 2 + WALL * 2 - 0.1, cabinet, 0, -0.8, 0, 0.08);
  for (const side of [-1, 1]) {
    box(outerL * 2, WALL_TOP, WALL, cabinet, 0, WALL_TOP / 2 - 0.02, side * (HALF_W + WALL / 2), 0.04);
    box(outerL * 2 + 0.1, 0.1, WALL + 0.1, rail, 0, WALL_TOP, side * (HALF_W + WALL / 2), 0.045);
    const endX = side * (HALF_L + 0.375);
    const endW = HALF_W - GOAL_HALF;
    for (const z of [-1, 1]) box(0.75, WALL_TOP, endW, cabinet, endX, WALL_TOP / 2 - 0.02, z * (GOAL_HALF + endW / 2), 0.02);
    box(0.75, WALL_TOP - 0.62, GOAL_HALF * 2, cabinet, endX, (WALL_TOP + 0.62) / 2 - 0.02, 0, 0.02);
    box(0.85, 0.1, HALF_W * 2 + WALL * 2, rail, endX, WALL_TOP, 0, 0.045);
    mesh(new THREE.BoxGeometry(0.7, 0.04, GOAL_HALF * 2), dark, side * (HALF_L + 0.36), 0, 0);
    const frame = new THREE.CylinderGeometry(0.045, 0.045, 0.64, 12);
    for (const z of [-1, 1]) mesh(frame, chrome, side * HALF_L, 0.32, z * GOAL_HALF);
    const bar = mesh(new THREE.CylinderGeometry(0.045, 0.045, GOAL_HALF * 2 + 0.09, 12), chrome, side * HALF_L, 0.64, 0);
    bar.rotation.x = Math.PI / 2;
    for (const z of [-1, 1]) {
      box(0.8, -FLOOR_Y - 1, 0.8, cabinet, side * (outerL - 0.75), (FLOOR_Y - 1) / 2, z * (HALF_W - 0.2), 0.08);
    }
  }

  /* score beads, one row over each goal */
  const beadGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.17, 20).rotateX(Math.PI / 2);
  const beads = [0, 1].map((team) => {
    const x = -DIR[team] * (HALF_L + 0.375);
    const wire = mesh(new THREE.CylinderGeometry(0.025, 0.025, 4.6, 8), chrome, x, WALL_TOP + 0.24, 0);
    wire.rotation.x = Math.PI / 2;
    for (const z of [-2.3, 2.3]) box(0.12, 0.34, 0.12, chrome, x, WALL_TOP + 0.16, z, 0.02);
    const mat = new THREE.MeshPhysicalMaterial({ color: theme.teams[team], roughness: 0.3, clearcoat: 0.8 });
    return Array.from({ length: WIN_SCORE }, () => mesh(beadGeo, mat, x, WALL_TOP + 0.24, 0));
  });
  function setScore(score) {
    beads.forEach((row, team) => {
      row.forEach((b, i) => {
        const scored = i < score[team];
        // Scored beads slide across to the far end of the wire.
        b.userData.z = (scored ? -2.12 + i * 0.185 : 2.12 - (WIN_SCORE - 1 - i) * 0.185) * DIR[team];
      });
    });
  }
  setScore([0, 0]);

  /* rods and men */
  const manGeo = [0, 1].map((t) => manGeometry(theme.teams[t], theme.shorts[t]));
  const manMat = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.38, clearcoat: 0.55, clearcoatRoughness: 0.25 });
  const bushing = new THREE.CylinderGeometry(0.2, 0.2, WALL + 0.16, 24).rotateX(Math.PI / 2);
  const stop = new THREE.CylinderGeometry(0.13, 0.13, 0.16, 20).rotateX(Math.PI / 2);
  const collar = new THREE.CylinderGeometry(0.1, 0.1, 0.62, 16).rotateX(Math.PI / 2);
  const rods = RODS.map((def) => {
    const group = new THREE.Group();
    group.position.set(def.x, ROD_Y, 0);
    scene.add(group);
    const half = HALF_W + WALL + def.range + 0.12;
    const shaftMat = chrome.clone();
    mesh(new THREE.CylinderGeometry(0.065, 0.065, half * 2, 16).rotateX(Math.PI / 2), shaftMat, 0, 0, 0, group);
    for (const z of def.men) {
      const man = mesh(manGeo[def.team], manMat, 0, 0, z, group);
      man.rotation.y = def.team ? Math.PI : 0;
      mesh(collar, shaftMat, 0, 0, z, group);
    }
    const reach = HALF_W - def.range - 0.1;
    for (const z of [-reach, reach]) mesh(stop, rubber, 0, 0, z, group);
    const side = DIR[def.team];
    const gripMat = new THREE.MeshStandardMaterial({ color: theme.grip, roughness: 0.6 });
    const profile = [[0, 0], [0.13, 0], [0.17, 0.08], [0.15, 0.4], [0.19, 0.72], [0.18, 0.98], [0.11, 1.06], [0, 1.06]];
    const grip = new THREE.LatheGeometry(profile.map((p) => new THREE.Vector2(...p)), 20).rotateX(Math.PI / 2 * side);
    mesh(grip, gripMat, 0, 0, side * (half - 0.06), group);
    for (const z of [-1, 1]) mesh(bushing, rubber, def.x, ROD_Y, z * (HALF_W + WALL / 2));
    // A plate on the rim in front of the rod's owner, lit when the rod is yours.
    const plateMat = new THREE.MeshStandardMaterial({ color: MINE, roughness: 0.5 });
    const plate = mesh(new RoundedBoxGeometry(0.8, 0.06, 0.3, 3, 0.03), plateMat, def.x, WALL_TOP + 0.06, side * (HALF_W + WALL / 2));
    return { group, gripMat, shaftMat, plate, plateMat };
  });
  // Lit strip on the field under the rod in hand; flares when control moves.
  const lane = new THREE.Mesh(
    new THREE.PlaneGeometry(1.05, HALF_W * 2).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: laneTexture(), color: '#5fd0ff', transparent: true, depthWrite: false }),
  );
  lane.position.y = 0.006;
  scene.add(lane);
  let laneRod = -1;
  let flare = 0;

  /* ball: saturated and slightly self-lit so it stands out from both teams */
  const ball = mesh(
    new THREE.SphereGeometry(BALL_R, 32, 24),
    new THREE.MeshPhysicalMaterial({ map: ballTexture(), emissive: '#ffd500', emissiveIntensity: 0.55, roughness: 0.35, clearcoat: 0.4 }),
    0, BALL_R, 0,
  );
  // Drawn only where something covers the ball, so it can be followed under players.
  const ghost = new THREE.Mesh(
    new THREE.SphereGeometry(BALL_R * 1.04, 24, 16),
    new THREE.MeshBasicMaterial({ color: '#ffe600', transparent: true, opacity: 0.6, depthFunc: THREE.GreaterDepth, depthWrite: false }),
  );
  ghost.renderOrder = 5;
  scene.add(ghost);
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.5, 1.5).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: glowTexture(), color: '#fff07a', transparent: true, opacity: 0.6, depthWrite: false }),
  );
  scene.add(glow);
  const TRAIL = 16;
  const trail = new THREE.InstancedMesh(
    new THREE.CircleGeometry(BALL_R, 20).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#ffe95c', transparent: true, opacity: 0.2, depthWrite: false }),
    TRAIL,
  );
  trail.frustumCulled = false;
  scene.add(trail);
  const trailAt = Array.from({ length: TRAIL }, () => ({ x: 0, z: 0, size: 0 }));
  const place = new THREE.Matrix4();

  /* camera */
  const corners = [];
  for (const x of [-6.75, 6.75]) for (const z of [-3.8, 3.8]) corners.push([x, 1.3, z]);
  let view = { side: 1, elevation: 67, azimuth: 0, zoom: 1, shift: [0, 0] };
  function layout() {
    const w = canvas.clientWidth || innerWidth;
    const h = canvas.clientHeight || innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const el = THREE.MathUtils.degToRad(view.elevation);
    const az = THREE.MathUtils.degToRad(view.azimuth);
    const direction = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    direction.x *= view.side;
    direction.z *= view.side;
    const p = new THREE.Vector3();
    for (let d = 10; d < 60; d += 0.25) {
      camera.position.copy(direction).multiplyScalar(d);
      camera.lookAt(0, 0.3, 0.1 * view.side);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      const fits = corners.every(([x, y, z]) => {
        p.set(x, y, z * view.side).project(camera);
        return Math.abs(p.x) < 0.97 && Math.abs(p.y) < 0.93;
      });
      if (fits) break;
    }
    camera.position.multiplyScalar(1 / view.zoom);
    camera.setViewOffset(w, h, -view.shift[0] * w, -view.shift[1] * h, w, h);
  }
  function setView(v) {
    view = { ...view, ...v };
    layout();
  }
  layout();
  addEventListener('resize', layout);

  const axis = new THREE.Vector3();
  const spin = new THREE.Quaternion();
  const last = { x: 0, z: 0 };
  let dropY = BALL_R;
  let pace = 1 / 60;
  let settled = 0;

  /** frame: { ball: {x, z}, rods: [{z, a}], mine: rod indices, active: index, ready } */
  function draw(frame, dt = 0.016) {
    // On a slow graphics card, trade sharpness for a steady frame rate.
    pace += (Math.min(dt, 0.1) - pace) * 0.03;
    if (pace > 1 / 45 && resolution > 0.6 && ++settled > 60) {
      settled = 0;
      resolution *= 0.8;
      renderer.setPixelRatio(resolution);
    }
    frame.rods.forEach((r, i) => {
      rods[i].group.position.z = r.z;
      rods[i].group.rotation.z = DIR[RODS[i].team] * r.a;
      const own = frame.mine?.includes(i);
      const live = i === frame.active && frame.ready;
      const { gripMat, shaftMat, plate, plateMat } = rods[i];
      gripMat.color.set(own ? MINE : theme.grip);
      shaftMat.color.set(live ? MINE : '#d6dade');
      shaftMat.metalness = live ? 0.2 : 1;
      shaftMat.emissive.set(live ? '#0a86d8' : '#000');
      plate.visible = !!own;
      plateMat.color.set(live ? MINE : '#0c3d58');
      plateMat.emissive.set(live ? '#0a86d8' : '#000');
    });
    const liveRod = frame.ready ? frame.active : -1;
    if (liveRod !== laneRod) {
      laneRod = liveRod;
      flare = 1;
    }
    flare = Math.max(0, flare - dt * 3.5);
    lane.visible = laneRod >= 0;
    if (lane.visible) lane.position.x = RODS[laneRod].x;
    lane.material.opacity = 0.5 + flare * 0.5;
    const { x, z } = frame.ball;
    const dx = x - last.x;
    const dz = z - last.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1e-5 && dist < 1.5) {
      axis.set(dz / dist, 0, -dx / dist);
      ball.quaternion.premultiply(spin.setFromAxisAngle(axis, dist / BALL_R));
    }
    last.x = x;
    last.z = z;
    dropY = Math.abs(x) > HALF_L + 0.1 ? dropY - dt * 6 : BALL_R;
    ball.position.set(x, dropY, z);
    ghost.position.copy(ball.position);
    glow.position.set(x, 0.012, z);
    glow.visible = dropY === BALL_R;
    trailAt.unshift({ ...trailAt.pop(), x, z, size: Math.min(1, Math.max(0, dist / dt - 7) / 14) });
    if (dist > 1.5) for (const t of trailAt) t.size = 0;
    trailAt.forEach((t, i) => {
      const k = t.size * (1 - i / TRAIL);
      trail.setMatrixAt(i, place.makeScale(k, 1, k).setPosition(t.x, 0.015 + i * 0.001, t.z));
    });
    trail.instanceMatrix.needsUpdate = true;
    for (const row of beads) for (const b of row) b.position.z += (b.userData.z - b.position.z) * Math.min(1, dt * 9);
    renderer.render(scene, camera);
  }

  return { draw, setScore, setView };
}
