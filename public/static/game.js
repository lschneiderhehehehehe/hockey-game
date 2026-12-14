import * as THREE from 'three';
// Resolved through the import map in the page <head> (see src/renderer.tsx)
import { buildArena, roundedHalf } from './arena.js?v=13';
import * as audio from './audio.js?v=13';
import { deps, buildSkater, poseSkater, buildGoalie, poseGoalie, buildFPRig, poseFPRig, poseFPFists } from './players.js?v=13';

/* ======================================================================
   First-person hockey
   Part 1: Practice rink (skating cones, stickhandling, passing, shooting)
   Part 2: Game vs ST. BONAVENTURE (3 periods)
   ====================================================================== */

/* ---------------- Constants ---------------- */
// Full-size sheet with rounded corners: 76 m x 34 m (an NHL rink is 61 x 26).
// goalX is the goal line, 4 m out from the end boards so skaters can go behind the net.
// The goals are bigger than regulation (3.0 m x 1.5 m instead of 1.83 m x 1.22 m) so scoring is easier.
const RINK = { hx: 38, hz: 17, r: 9, goalX: 34, mouth: 1.5, blueX: 13 };
const GOAL_H = 1.5;
const NET_DEPTH = 1.3;
const BOARD_PAD_PUCK = 0.25;
const BOARD_PAD_SKATER = 0.5;
const NET_CLEAR = 0.9;          // how close a skater may get to the net frame
const EYE_HEIGHT = 1.6;
const ICE_FRICTION = 0.45;   // puck slide decay (higher = stops sooner)
// Skating physics: thrust pushes along the heading, glide keeps forward speed
// with little friction, and grip bleeds off sideways speed (so turns carve).
const SKATE = {
  thrust: 7.5,      // forward push from a stride
  sprintMul: 1.35,  // Shift multiplier on thrust and top speed
  brake: 14,        // hard stop when holding S while moving forward
  sideThrust: 9,    // A / D push sideways
  maxFwd: 10,
  maxBack: 3,
  maxSide: 4.5,
  glide: 0.25,      // coasting friction (lower = longer glides)
  grip: 5.5,        // sideways grip while skating normally
  strafeGrip: 2.5,  // sideways grip while pushing A / D (slidier)
  slideGrip: 1.8,   // sideways grip while hockey-stopping
  turnRate: 4.5,    // AI turning speed, radians per second
};
// Opponents and teammates controlled by the computer skate faster than the human
const AI_SKATE = { maxFwd: 13, thrust: 10, turnRate: 6, speedMul: 1.4 };
// Puck physics: gravity pulls lifted shots down, bounces lose energy on the ice
const PUCK = { gravity: 9.8, bounce: 0.4, airDrag: 0.05 };
const GOALIE_X = RINK.goalX - 1.3;
const PERIOD_LENGTH = 120;
const PERIOD_COUNT = 3;
const PRACTICE_START = { x: -14, z: 0 };
const PARTNER_SPOT = { x: 16, z: -5 };
const CONES = [[-21, -9], [-21, 9], [-9, 9], [-9, -9], [4, -9], [4, 9]];
const TEAMS = {
  home: { name: 'CARDINALS', jersey: 0xc8102e, sleeve: 0xc8102e, stripe: 0xffffff, trim: 0xffffff, pants: 0xe5e7eb, attack: 1 },
  away: { name: 'ST. BONAVENTURE', jersey: 0xf2b705, sleeve: 0x0b6e3a, stripe: 0x0b6e3a, trim: 0x0b6e3a, pants: 0x0b5d34, attack: -1 },
};
deps.TEAMS = TEAMS;
deps.cardinalTexture = cardinalTexture;
// Formation spots: [forward offset toward attacking net, z]
const SPOTS = { C: [-0.6, 0], W1: [4.5, 8], W2: [4.5, -8], D1: [-11, 6], D2: [-11, -6] };

/* ---------------- Helpers ---------------- */
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const dirOf = (h) => ({ x: Math.cos(h), z: Math.sin(h) });
// Convert a heading (radians, world x/z plane) into a Three.js yaw.
// Three.js models and cameras face -Z by default.
const faceRot = (h) => -h - Math.PI / 2;
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const $ = (id) => document.getElementById(id);
const formatClock = (t) => {
  const s = Math.max(0, Math.ceil(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/* ---------------- Realism helpers: spatial sound, ice spray, impacts ---------------- */
let camShake = 0;
function at(x, z) {
  // volume falls off with distance from the camera, pan follows its left/right side
  const dx = x - camera.position.x;
  const dz = z - camera.position.z;
  const d = Math.hypot(dx, dz) || 1;
  const yaw = camera.rotation.y;
  const pan = (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / d;
  return { vol: clamp(1.25 - d / 48, 0.1, 1), pan: pan * clamp(d / 6, 0, 0.85) };
}

const SPRAY_N = 260;
const spray = { pos: null, vel: null, life: null, i: 0, pts: null };
function buildSpray() {
  spray.pos = new Float32Array(SPRAY_N * 3);
  spray.vel = new Float32Array(SPRAY_N * 3);
  spray.life = new Float32Array(SPRAY_N);
  for (let i = 0; i < SPRAY_N; i++) spray.pos[i * 3 + 1] = -50;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(spray.pos, 3));
  spray.pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xf2f8ff, size: 0.07, transparent: true, opacity: 0.85, depthWrite: false }));
  spray.pts.frustumCulled = false;
  scene.add(spray.pts);
}
// Throw up a puff of shaved ice: (x,z) origin, (dx,dz) unit direction the spray flies
function emitSpray(x, z, dx, dz, n, speed) {
  if (!spray.pts) return;
  for (let k = 0; k < n; k++) {
    const i = spray.i;
    spray.i = (spray.i + 1) % SPRAY_N;
    const sp = speed * (0.4 + Math.random() * 0.9);
    const a = (Math.random() - 0.5) * 1.1;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    spray.pos[i * 3] = x + (Math.random() - 0.5) * 0.3;
    spray.pos[i * 3 + 1] = 0.03 + Math.random() * 0.08;
    spray.pos[i * 3 + 2] = z + (Math.random() - 0.5) * 0.3;
    spray.vel[i * 3] = (dx * c - dz * sn) * sp;
    spray.vel[i * 3 + 1] = 0.8 + Math.random() * 2.2;
    spray.vel[i * 3 + 2] = (dx * sn + dz * c) * sp;
    spray.life[i] = 0.35 + Math.random() * 0.45;
  }
}
function updateSpray(dt) {
  if (!spray.pts) return;
  for (let i = 0; i < SPRAY_N; i++) {
    if (spray.life[i] <= 0) { spray.pos[i * 3 + 1] = -50; continue; }
    spray.life[i] -= dt;
    spray.vel[i * 3 + 1] -= 9.8 * dt;
    spray.pos[i * 3] += spray.vel[i * 3] * dt;
    spray.pos[i * 3 + 1] = Math.max(0.01, spray.pos[i * 3 + 1] + spray.vel[i * 3 + 1] * dt);
    spray.pos[i * 3 + 2] += spray.vel[i * 3 + 2] * dt;
    spray.vel[i * 3] *= 0.97;
    spray.vel[i * 3 + 2] *= 0.97;
  }
  spray.pts.geometry.attributes.position.needsUpdate = true;
}

/* ---------------- State ---------------- */
let renderer, scene, camera, fpRig, fpView;
let fpSkates = [];      // skates seen when you look down at the ice
let frameDt = 0;
let pitch = 0;
let me = null;          // human-controlled skater
let partner = null;     // practice passing partner
const skaters = [];     // every skater, including the human
const goalies = [];
const cones = [];
const puck = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, carrier: null, passer: null, mesh: null };
const keys = { w: false, a: false, s: false, d: false, shift: false, q: false };
let charging = false;
let charge = 0;
let running = false;
let paused = true;
let modalOpen = false;
let bannerT = 0;
let last = performance.now();

const game = {
  mode: 'none',          // 'practice' | 'game'
  phase: 'idle',         // 'play' | 'faceoff' | 'goal' | 'intermission' | 'over'
  phaseT: 0,
  period: 1,
  clock: PERIOD_LENGTH,
  score: { home: 0, away: 0 },
  coneIdx: 0,
  stickT: 0,
  passes: 0,
  goals: 0,
  practiceDone: false,
};

/* ---------------- Cardinal logo (canvas texture) ---------------- */
let cardinalTex = null;
function cardinalTexture() {
  if (cardinalTex) return cardinalTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  // White crest with black ring
  g.beginPath(); g.arc(128, 128, 122, 0, Math.PI * 2);
  g.fillStyle = '#ffffff'; g.fill();
  g.lineWidth = 10; g.strokeStyle = '#111111'; g.stroke();
  // Branch
  g.strokeStyle = '#6b4f2a'; g.lineWidth = 9; g.lineCap = 'round';
  g.beginPath(); g.moveTo(40, 196); g.quadraticCurveTo(128, 178, 216, 186); g.stroke();
  // Tail
  g.fillStyle = '#9b0c22';
  g.beginPath(); g.moveTo(92, 160); g.lineTo(52, 196); g.lineTo(66, 204); g.lineTo(108, 178); g.closePath(); g.fill();
  // Body and wing
  g.fillStyle = '#c8102e';
  g.beginPath(); g.ellipse(124, 146, 56, 42, -0.35, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#9b0c22';
  g.beginPath(); g.ellipse(112, 150, 36, 22, -0.45, 0, Math.PI * 2); g.fill();
  // Head and crest
  g.fillStyle = '#c8102e';
  g.beginPath(); g.arc(152, 96, 34, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.moveTo(138, 72); g.lineTo(126, 36); g.lineTo(168, 64); g.closePath(); g.fill();
  // Black mask, beak, eye
  g.fillStyle = '#111111';
  g.beginPath(); g.ellipse(170, 96, 16, 14, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#f5a524';
  g.beginPath(); g.moveTo(180, 88); g.lineTo(206, 100); g.lineTo(180, 108); g.closePath(); g.fill();
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(160, 88, 4, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#111111'; g.beginPath(); g.arc(161, 88, 2, 0, Math.PI * 2); g.fill();
  cardinalTex = new THREE.CanvasTexture(c);
  cardinalTex.colorSpace = THREE.SRGBColorSpace;
  return cardinalTex;
}

/* ---------------- Materials & meshes ---------------- */
const M = (color, extra = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.05, ...extra });
const mk = (geo, mat) => {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
};
function addBox(w, h, d, color, x, y, z) {
  const m = mk(new THREE.BoxGeometry(w, h, d), M(color));
  m.position.set(x, y, z);
  scene.add(m);
  return m;
}
function flat(geo, color, x, z) {
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, 0.012, z);
  scene.add(m);
  return m;
}
const stripe = (w, d, color, x, z) => flat(new THREE.PlaneGeometry(w, d), color, x, z);
const ring = (r, color, x, z, thick) =>
  flat(new THREE.RingGeometry(r - thick, r, 48), color, x, z);
const dot = (r, color, x, z) => flat(new THREE.CircleGeometry(r, 24), color, x, z);

/* ---------------- Scene setup ---------------- */
function initThree() {
  const root = $('game-root');
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  root.prepend(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b1322);
  scene.fog = new THREE.Fog(0x0b1322, 70, 150);

  camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 300);
  camera.rotation.order = 'YXZ';
  scene.add(camera);

  scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x222833, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 0.8);
  sun.position.set(-12, 30, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 25, bottom: -25, near: 1, far: 90 });
  scene.add(sun);
  for (const x of [-15, 0, 15]) {
    const l = new THREE.PointLight(0xfff4e0, 0.6, 70);
    l.position.set(x, 14, 0);
    scene.add(l);
  }

  // First-person arms and stick: they live in the scene at eye height (turned with the body,
  // not with the head pitch) so the blade stays on the ice when you look around.
  fpRig = buildFPRig(TEAMS.home.sleeve);
  scene.add(fpRig.group);
  buildSpray();
  fpView = new THREE.Group();
  camera.add(fpView);

  // Skates: visible when you look down at the ice (camera is 1.6 above the ice)
  for (const sx of [-0.14, 0.14]) {
    const sk = new THREE.Group();
    const boot = mk(new THREE.BoxGeometry(0.2, 0.22, 0.32), M(0x1f2937));
    boot.position.set(0, -1.45, 0);
    const blade = mk(new THREE.BoxGeometry(0.03, 0.04, 0.4), M(0xcbd5e1, { metalness: 0.7, roughness: 0.3 }));
    blade.position.set(0, -1.58, 0);
    sk.add(boot, blade);
    sk.position.set(sx, 0, -0.55);
    fpView.add(sk);
    fpSkates.push(sk);
  }
}

let arena = null;

function buildRink() {
  arena = buildArena(scene, RINK, { aniso: renderer.capabilities.getMaxAnisotropy() });

  // Lines and markings (all flat decals just above the ice)
  const { hx, hz, r, goalX, blueX } = RINK;
  const RED = 0xc8102e;
  const BLUE = 0x1d4ed8;
  const goalLineHalf = roundedHalf(goalX, hx, hz, r);
  stripe(0.4, hz * 2, RED, 0, 0);                 // center red line
  stripe(0.3, hz * 2, BLUE, -blueX, 0);
  stripe(0.3, hz * 2, BLUE, blueX, 0);
  stripe(0.14, goalLineHalf * 2, RED, -goalX, 0);
  stripe(0.14, goalLineHalf * 2, RED, goalX, 0);
  ring(5.5, BLUE, 0, 0, 0.12);
  dot(0.3, BLUE, 0, 0);
  // Cardinal logo at center ice
  const centerLogo = new THREE.Mesh(
    new THREE.PlaneGeometry(4.6, 4.6),
    new THREE.MeshBasicMaterial({ map: cardinalTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })
  );
  centerLogo.rotation.x = -Math.PI / 2;
  centerLogo.position.set(0, 0.016, 0);
  scene.add(centerLogo);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      // end-zone faceoff circles and hash marks
      const fx = sx * (goalX - 9);
      const fz = sz * 8.5;
      ring(5.5, RED, fx, fz, 0.1);
      dot(0.6, RED, fx, fz);
      for (const hz2 of [-1, 1]) {
        stripe(0.1, 0.6, RED, fx - 1.0, fz + hz2 * 5.5);
        stripe(0.1, 0.6, RED, fx + 1.0, fz + hz2 * 5.5);
      }
      // neutral-zone faceoff dots
      dot(0.35, RED, sx * (blueX - 3), sz * 8.5);
    }
    // goal crease: blue half-disc in front of each net
    const crease = new THREE.Mesh(
      new THREE.CircleGeometry(1.9, 28, sx > 0 ? Math.PI / 2 : -Math.PI / 2, Math.PI),
      new THREE.MeshBasicMaterial({ color: 0x7fb6ff, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
    );
    // CircleGeometry lies in the XY plane; after the flip, +Y becomes -Z, so rotate to face -/+ x
    crease.rotation.x = -Math.PI / 2;
    crease.position.set(sx * goalX, 0.014, 0);
    crease.rotation.z = 0;
    scene.add(crease);
  }

  buildGoal(1);
  buildGoal(-1);
}

function buildGoal(sx) {
  const x = sx * RINK.goalX;
  const red = M(0xc8102e, { metalness: 0.3 });
  for (const z of [-RINK.mouth, RINK.mouth]) {
    const post = mk(new THREE.CylinderGeometry(0.04, 0.04, GOAL_H, 10), red);
    post.position.set(x, GOAL_H / 2, z);
    scene.add(post);
    // base rail running back along the ice
    const rail = mk(new THREE.BoxGeometry(NET_DEPTH, 0.05, 0.05), red);
    rail.position.set(x + sx * NET_DEPTH / 2, 0.03, z);
    scene.add(rail);
  }
  const bar = mk(new THREE.CylinderGeometry(0.04, 0.04, RINK.mouth * 2, 10), red);
  bar.rotation.x = Math.PI / 2;
  bar.position.set(x, GOAL_H, 0);
  scene.add(bar);
  const back = mk(new THREE.BoxGeometry(0.05, 0.05, RINK.mouth * 2), red);
  back.position.set(x + sx * NET_DEPTH, 0.03, 0);
  scene.add(back);
  const net = new THREE.Mesh(
    new THREE.BoxGeometry(NET_DEPTH, GOAL_H, RINK.mouth * 2, 6, 6, 16),
    new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.5 })
  );
  net.position.set(x + sx * NET_DEPTH / 2, GOAL_H / 2, 0);
  scene.add(net);
}

function buildCones() {
  for (const [x, z] of CONES) {
    const group = new THREE.Group();
    const mat = M(0xff7a1a);
    const cone = mk(new THREE.ConeGeometry(0.18, 0.5, 12), mat);
    cone.position.y = 0.25;
    const base = mk(new THREE.BoxGeometry(0.42, 0.04, 0.42), M(0x111111));
    base.position.y = 0.02;
    group.add(cone, base);
    group.position.set(x, 0, z);
    scene.add(group);
    cones.push({ group, mat });
  }
}

function updateConeColors() {
  cones.forEach((c, i) => {
    const color = i < game.coneIdx ? 0x22c55e : i === game.coneIdx ? 0xfacc15 : 0xff7a1a;
    c.mat.color.setHex(color);
  });
}

// Goalie: leg pads that fan out flat in the butterfly, a stick on the ice in front,
// and a catching glove and blocker. Only the upper body drops on butterfly.
function buildPuck() {
  puck.mesh = mk(new THREE.CylinderGeometry(0.2, 0.2, 0.05, 20), M(0x0a0a0a, { roughness: 0.3 }));
  puck.mesh.visible = false;
  scene.add(puck.mesh);
}

/* ---------------- Entities ---------------- */
// Skating numbers for a skater: the human uses SKATE, computer players use AI_SKATE
function skillOf(human) {
  const k = human ? SKATE : AI_SKATE;
  return {
    maxFwd: k.maxFwd,
    thrust: k.thrust,
    turnRate: k.turnRate,
    speedMul: human ? 1 : AI_SKATE.speedMul,
  };
}
function makeEntity(team, role, opts = {}) {
  const s = {
    team,
    role,
    human: !!opts.human,
    isGoalie: !!opts.goalie,
    practicePartner: !!opts.partner,
    x: 0, z: 0, vx: 0, vz: 0, h: 0,
    cool: 0,          // seconds before this skater can take the puck again
    pokeCd: 0,
    carryT: 0,
    decideT: 2,
    stride: 0,
    saveP: opts.saveP ?? 0.5,
    drop: 0,          // goalie butterfly amount, 0 = standing, 1 = full butterfly
    freeze: 0,        // goalie: seconds left of the reaction delay after a shot
    trackZ: 0,        // goalie: lagging estimate of where the puck is
    swing: null,      // stick swing in progress (shot / pass / poke)
    pose: 'skate',
    extra: null,      // cutscene pose overrides
    hug: null,
    fs: null,         // fight state (see Fights)
    box: null,        // penalty box state
    grudge: null,
    lift: 0,
    ...skillOf(!!opts.human),
    mesh: opts.goalie ? buildGoalie(team) : buildSkater(team),
  };
  s.mesh.rotation.order = 'YXZ';
  s.mesh.visible = !s.human; // the human sees through their own eyes
  scene.add(s.mesh);
  placeAtSpot(s);
  return s;
}

function spotOf(s) {
  const att = TEAMS[s.team].attack;
  const h = att > 0 ? 0 : Math.PI;
  if (s.practicePartner) return { x: PARTNER_SPOT.x, z: PARTNER_SPOT.z, h };
  if (s.isGoalie) return { x: -att * GOALIE_X, z: 0, h };
  const [fx, fz] = SPOTS[s.role];
  return { x: att * fx, z: fz, h };
}

function placeAtSpot(s) {
  const p = spotOf(s);
  s.x = p.x;
  s.z = p.z;
  s.h = p.h;
  s.vx = 0;
  s.vz = 0;
  s.carryT = 0;
  s.cool = 0;
  s.swing = null;
  s.freeze = 0;
  s.trackZ = 0;
}

const benchers = [];

function buildRoster(mode) {
  resetFights();
  for (const s of [...skaters, ...goalies]) scene.remove(s.mesh);
  for (const b of benchers) scene.remove(b.mesh);
  skaters.length = 0;
  goalies.length = 0;
  benchers.length = 0;

  me = makeEntity('home', 'C', { human: true });
  skaters.push(me);

  if (mode === 'practice') {
    partner = makeEntity('home', 'W1', { partner: true });
    skaters.push(partner);
    goalies.push(makeEntity('away', 'G', { goalie: true, saveP: 0.3 }));
  } else {
    partner = null;
    for (const r of ['W1', 'W2', 'D1', 'D2']) skaters.push(makeEntity('home', r));
    for (const r of ['C', 'W1', 'W2', 'D1', 'D2']) skaters.push(makeEntity('away', r));
    goalies.push(makeEntity('home', 'G', { goalie: true }));
    goalies.push(makeEntity('away', 'G', { goalie: true }));
    buildBenchPlayers();
  }
  for (const c of cones) c.group.visible = mode === 'practice';
  if (crowd.bodies) crowd.bodies.visible = crowd.heads.visible = mode === 'game';
}

// Teammates waiting their turn on each team's bench (sitting, cheering after home goals)
function buildBenchPlayers() {
  const L = arena.layout.benches;
  for (const team of ['home', 'away']) {
    const bn = L[team];
    bn.offsets.forEach((off, i) => {
      const mesh = buildSkater(team);
      scene.add(mesh);
      benchers.push({ mesh, team, i, x: bn.cx + off, z: bn.seatZ + 0.05, y0: bn.y, dirty: true, cheering: false });
    });
  }
}

function updateBenchers(t) {
  for (const b of benchers) {
    const cheering = (b.team === 'home' && crowd.cheer > 0) || game.phase === 'fight';
    if (!cheering && !b.dirty && !b.cheering) continue;
    b.cheering = cheering;
    b.dirty = false;
    const w = Math.sin(t * 7 + b.i * 1.3);
    const bodyY = cheering
      ? poseSkater(b.mesh, { mode: 'stand', lift: 1.3 + 0.25 * w, raiseY: 0.45, yaw: 0.1, reach: 0.1 })
      : poseSkater(b.mesh, { mode: 'sit', lift: 1.15, raiseY: -0.42, yaw: 0.15 });
    b.mesh.position.set(b.x, b.y0 + bodyY + (cheering ? Math.abs(w) * 0.06 : 0), cheering ? b.z - 0.55 : b.z);
  }
}

function faceoff() {
  for (const s of skaters) if (!s.box) placeAtSpot(s);
  for (const g of goalies) placeAtSpot(g);
  puck.carrier = null;
  puck.passer = null;
  puck.x = 0;
  puck.y = 0;
  puck.z = 0;
  puck.vx = 0;
  puck.vy = 0;
  puck.vz = 0;
  game.phase = 'faceoff';
  game.phaseT = 1.2;
  showBanner('FACEOFF', 1.0);
  audio.sfx.whistle();
}

/* ---------------- Movement ---------------- */
// Signed distance to the rounded-rectangle boards (negative = inside the rink)
// plus the outward normal at the nearest wall.
function rinkEdge(x, z) {
  const bx = RINK.hx - RINK.r;
  const bz = RINK.hz - RINK.r;
  const sx = x < 0 ? -1 : 1;
  const sz = z < 0 ? -1 : 1;
  const qx = Math.abs(x) - bx;
  const qz = Math.abs(z) - bz;
  if (qx > 0 && qz > 0) {
    const l = Math.hypot(qx, qz) || 1;
    return { d: l - RINK.r, nx: (sx * qx) / l, nz: (sz * qz) / l };
  }
  if (qx > qz) return { d: qx - RINK.r, nx: sx, nz: 0 };
  return { d: qz - RINK.r, nx: 0, nz: sz };
}

// Pull a point back inside the boards (keeping `pad` metres clear). Returns the
// wall normal if it had to move, otherwise null.
function constrainToRink(o, pad) {
  const e = rinkEdge(o.x, o.z);
  if (e.d <= -pad) return null;
  const over = e.d + pad;
  o.x -= e.nx * over;
  o.z -= e.nz * over;
  return e;
}

// The net is a solid box behind each goal line. Push a point out of it (plus a
// margin) and return the normal pointing away from the net.
function pushOutOfNet(o, margin) {
  for (const s of [-1, 1]) {
    const ax = o.x * s;
    const x0 = RINK.goalX - 0.3 - margin;
    const x1 = RINK.goalX + NET_DEPTH + margin;
    const zz = RINK.mouth + 0.15 + margin;
    if (ax > x0 && ax < x1 && Math.abs(o.z) < zz) {
      const pxl = ax - x0;
      const pxr = x1 - ax;
      const pz = zz - Math.abs(o.z);
      if (pxl <= pxr && pxl <= pz) { o.x -= s * pxl; return { nx: -s, nz: 0 }; }
      if (pxr <= pz) { o.x += s * pxr; return { nx: s, nz: 0 }; }
      const sz = o.z < 0 ? -1 : 1;
      o.z += sz * pz;
      return { nx: 0, nz: sz };
    }
  }
  return null;
}

// Remove the part of a velocity that points into a surface
function slideAlong(o, nx, nz) {
  const vn = o.vx * nx + o.vz * nz;
  if (vn < 0 && nx !== 0 || vn < 0 && nz !== 0) {
    // normal here points away from the surface, so vn < 0 means moving into it
    o.vx -= vn * nx;
    o.vz -= vn * nz;
  }
}

function moveBody(s, dt) {
  s.x += s.vx * dt;
  s.z += s.vz * dt;
  const wall = constrainToRink(s, BOARD_PAD_SKATER);
  if (wall) {
    // wall normal points outward; velocity into the wall has vn > 0
    const vn = s.vx * wall.nx + s.vz * wall.nz;
    if (vn > 0) { s.vx -= vn * wall.nx; s.vz -= vn * wall.nz; }
  }
  const net = pushOutOfNet(s, NET_CLEAR);
  if (net) slideAlong(s, net.nx, net.nz);
}

// Shared skating physics for every skater (human, AI, partner).
// fwdAcc pushes along the heading, sideAcc pushes sideways.
function skatePhysics(s, dt, fwdAcc, sideAcc, o = {}) {
  const f = dirOf(s.h);
  const r = { x: -f.z, z: f.x };
  const grip = o.grip ?? SKATE.grip;
  const maxFwd = o.maxFwd ?? SKATE.maxFwd;
  s.vx += (f.x * fwdAcc + r.x * sideAcc) * dt;
  s.vz += (f.z * fwdAcc + r.z * sideAcc) * dt;
  let vf = s.vx * f.x + s.vz * f.z;
  let vs = s.vx * r.x + s.vz * r.z;
  vf *= Math.exp(-SKATE.glide * dt);
  vs *= Math.exp(-grip * dt);
  vf = clamp(vf, -SKATE.maxBack, maxFwd);
  vs = clamp(vs, -SKATE.maxSide, SKATE.maxSide);
  s.vf = vf;
  s.vs = vs;
  s.vx = f.x * vf + r.x * vs;
  s.vz = f.z * vf + r.z * vs;
  moveBody(s, dt);
}

// Human: W/S along the heading, A/D sideways, mouse turns the body
function updateHuman(s, dt) {
  const f = dirOf(s.h);
  const vf = s.vx * f.x + s.vz * f.z;
  const sprint = keys.shift ? SKATE.sprintMul : 1;
  let fwd = 0;
  if (keys.w) fwd = SKATE.thrust * sprint;
  const braking = keys.s && vf > 1;
  if (keys.s) fwd = braking ? -SKATE.brake : -SKATE.thrust * 0.4;
  const side = (keys.d ? 1 : 0) - (keys.a ? 1 : 0);
  let grip = SKATE.grip;
  if (braking) grip = SKATE.slideGrip;
  else if (side !== 0) grip = SKATE.strafeGrip;
  skatePhysics(s, dt, fwd, side * SKATE.sideThrust, { grip, maxFwd: SKATE.maxFwd * sprint });
  // hockey stop: shaved ice flies out to the side
  if (braking && vf > 4 && Math.random() < 0.7) {
    const sd = Math.random() < 0.5 ? 1 : -1;
    emitSpray(s.x, s.z, -f.z * sd, f.x * sd, 2, 2 + vf * 0.25);
  }
  s.braking = braking && vf > 3 ? 1 : 0;
}

// Steering for AI skaters and the practice partner: turn toward the target at a
// limited rate, then push forward with the same physics the human uses.
function steer(s, tx, tz, speed, dt) {
  const dx = tx - s.x;
  const dz = tz - s.z;
  const d = Math.hypot(dx, dz);
  const want = Math.atan2(dz, dx);
  const diff = d > 0.4 ? wrapAngle(want - s.h) : 0;
  s.h += clamp(diff, -s.turnRate * dt, s.turnRate * dt);
  const remaining = d > 0.4 ? wrapAngle(want - s.h) : 0;
  const facing = Math.max(0, Math.cos(remaining));
  const f = dirOf(s.h);
  const vf = s.vx * f.x + s.vz * f.z;
  // Computer skaters use speedMul so they keep up with (and beat) the human
  const target = Math.min(speed * s.speedMul, d * 2) * facing;
  const fwd = clamp((target - vf) * 4, -SKATE.brake * 0.6, s.thrust);
  skatePhysics(s, dt, fwd, 0, { maxFwd: s.maxFwd });
}

function updateGoalie(g, dt) {
  const att = TEAMS[g.team].attack;
  g.x = -att * GOALIE_X;
  g.h = att > 0 ? 0 : Math.PI;
  // The goalie is a step behind: he follows where the puck was a moment ago, moves
  // sideways slowly, and freezes for a beat right after a shot is taken.
  g.trackZ += (puck.z - g.trackZ) * Math.min(1, 2.2 * dt);
  const limit = RINK.mouth - 0.5;
  const tz = clamp(g.trackZ * 0.5, -limit, limit);
  if (g.freeze > 0) g.freeze -= dt;
  else g.z += clamp(tz - g.z, -3.2 * dt, 3.2 * dt);
  // Butterfly: drop to the ice as the puck nears the crease
  const gap = Math.abs(puck.x - g.x);
  const want = gap < 12 ? clamp((12 - gap) / 6, 0, 1) : 0;
  g.drop = (g.drop || 0) + clamp(want - (g.drop || 0), -3.5 * dt, 3.5 * dt);
}

function updatePartner(s, dt) {
  if (puck.carrier === s) {
    s.carryT += dt;
    if (s.carryT > 0.9) passTo(s, me.x, me.z);
    steer(s, PARTNER_SPOT.x, PARTNER_SPOT.z, 0, dt);
    return;
  }
  if (!puck.carrier && dist(s, puck) < 5) {
    steer(s, puck.x, puck.z, 7, dt);
    return;
  }
  steer(s, PARTNER_SPOT.x, PARTNER_SPOT.z, 4, dt);
}

function nearestOf(list, x, z) {
  let best = null;
  let bd = Infinity;
  for (const s of list) {
    const d = Math.hypot(s.x - x, s.z - z);
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}

function nearestEnemyDist(m) {
  let best = Infinity;
  for (const o of [...skaters, ...goalies]) {
    if (o.team !== m.team && !o.box) best = Math.min(best, dist(o, m));
  }
  return best;
}

function nearestEnemy(s) {
  let best = { o: null, d: Infinity };
  for (const o of [...skaters, ...goalies]) {
    if (o.team === s.team || o.box) continue;
    const d = dist(o, s);
    if (d < best.d) best = { o, d };
  }
  return best;
}

function updateAI(s, dt) {
  const att = TEAMS[s.team].attack;

  if (puck.carrier === s) {
    s.carryT += dt;
    const foe = nearestEnemy(s);
    const pressured = foe.d < 3.2;
    // Under pressure, get rid of the puck instead of holding it
    if (pressured) s.decideT = Math.min(s.decideT, s.carryT);
    if (s.carryT >= s.decideT && !s.swing) {
      if (!tryShoot(s) && !tryPass(s)) s.decideT = s.carryT + (pressured ? 0.15 : 0.5);
    }
    if (puck.carrier === s) {
      // Shield the puck: skate away from the nearest defender toward the attacking net
      let tx = s.x + att * 6;
      let tz = s.z * 0.7;
      if (foe.o && foe.d < 6) {
        tx = s.x + (s.x - foe.o.x) * 1.2 + att * 3;
        tz = s.z + (s.z - foe.o.z) * 1.2;
      }
      steer(s, tx, tz, 9, dt);
    }
    return;
  }

  // The human is not AI-controlled, so AI teammates pick the chaser among themselves
  const mates = skaters.filter((m) => m.team === s.team && !m.human && !m.box);
  if (!puck.carrier && nearestOf(mates, puck.x, puck.z) === s) {
    steer(s, puck.x + puck.vx * 0.3, puck.z + puck.vz * 0.3, 8.5, dt);
    return;
  }
  if (puck.carrier && puck.carrier.team !== s.team) {
    const c = puck.carrier;
    if (nearestOf(mates, c.x, c.z) === s && dist(s, c) < 16) {
      steer(s, c.x, c.z, 8, dt);
      return;
    }
  }

  const [fx, fz] = SPOTS[s.role];
  const pushX = s.role.startsWith('D') ? 0.12 : 0.25;
  steer(s, att * fx + puck.x * pushX, fz + puck.z * 0.35, 6.5, dt);
}

// Two skaters collide: a hard closing speed between rivals is a check. The faster skater
// keeps some momentum, the other one is knocked back and stumbles; the puck can come loose.
function bodyCheck(a, b, ux, uz) {
  if (game.phase !== 'play' || a.fs || b.fs) return;
  const rel = (a.vx - b.vx) * ux + (a.vz - b.vz) * uz; // > 0: closing
  if (rel < 3.5 || a.hitCd > 0 || b.hitCd > 0) return;
  const rivals = a.team !== b.team;
  a.hitCd = b.hitCd = 0.5;
  const str = clamp((rel - 3) / 10, 0.1, 1);
  const sa = Math.hypot(a.vx, a.vz);
  const sb = Math.hypot(b.vx, b.vz);
  const [hitter, victim] = sa >= sb ? [a, b] : [b, a];
  const sign = hitter === a ? 1 : -1;
  victim.vx += ux * sign * rel * 0.55;
  victim.vz += uz * sign * rel * 0.55;
  hitter.vx *= 0.55;
  hitter.vz *= 0.55;
  if (rivals && rel > 7 && puck.carrier === victim && Math.random() < 0.6) {
    const v = victim;
    puck.carrier = null;
    puck.passer = null;
    puck.vx = v.vx * 0.8 + ux * sign * 3;
    puck.vz = v.vz * 0.8 + uz * sign * 3;
    v.cool = 0.7;
  }
  audio.sfx.hit(str, at((a.x + b.x) / 2, (a.z + b.z) / 2));
  emitSpray((a.x + b.x) / 2, (a.z + b.z) / 2, ux * sign, uz * sign, Math.round(4 + 10 * str), 2 + 3 * str);
  if (a.human || b.human) camShake = Math.max(camShake, 0.25 + 0.75 * str);
  if (str > 0.55 && rivals) crowd.cheer = Math.max(crowd.cheer, 1.2);
}

function separate() {
  for (let i = 0; i < skaters.length; i++) {
    for (let j = i + 1; j < skaters.length; j++) {
      const a = skaters[i];
      const b = skaters[j];
      if (a.box || b.box) continue;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const d = Math.hypot(dx, dz);
      if (d > 0 && d < 0.9) {
        const push = (0.9 - d) / 2;
        const ux = dx / d;
        const uz = dz / d;
        a.x -= ux * push; a.z -= uz * push;
        b.x += ux * push; b.z += uz * push;
        bodyCheck(a, b, ux, uz);
      }
    }
  }
}

/* ---------------- Puck handling ---------------- */
function releasePuck(s, vx, vz, vy = 0) {
  puck.carrier = null;
  puck.passer = s;
  puck.vx = vx;
  puck.vz = vz;
  puck.vy = vy;
  puck.y = vy > 0 ? 0.25 : 0; // a lifted shot starts off the ice (stick height)
  s.cool = 0.5;
  {
    const sp = Math.hypot(vx, vz);
    const q = at(puck.x, puck.z);
    if (sp > 19) audio.sfx.shot(clamp((sp - 12) / 22, 0, 1), q);
    else audio.sfx.pass(q);
    emitSpray(puck.x, puck.z, vx / (sp || 1), vz / (sp || 1), sp > 19 ? 5 : 2, 1.5);
  }
  // Goalie reaction delay: a hard shot toward his net freezes him for a moment
  if (Math.hypot(vx, vz) > 9) {
    for (const g of goalies) {
      if (Math.sign(vx) === Math.sign(g.x) && Math.abs(puck.x - g.x) > 5) g.freeze = rand(0.3, 0.5);
    }
  }
}

function passTo(s, tx, tz) {
  // The pass leaves the stick when the swing connects, not instantly
  startSwing(s, 'pass', () => {
    if (puck.carrier !== s) return;
    const dx = tx - puck.x;
    const dz = tz - puck.z;
    const d = Math.hypot(dx, dz) || 1;
    const v = clamp(d * ICE_FRICTION * 1.3, 6, 22);
    releasePuck(s, (dx / d) * v, (dz / d) * v);
  });
}

// Harder shots drift further off target. lift > 0 sends the puck up in an arc.
function shootAt(s, dx, dz, power, lift = 0) {
  const spread = rand(-1, 1) * (0.02 + 0.1 * power);
  const c = Math.cos(spread);
  const sn = Math.sin(spread);
  const ux = dx * c - dz * sn;
  const uz = dx * sn + dz * c;
  const v = 12 + 22 * power;
  releasePuck(s, ux * v, uz * v, lift * 3.5);
}

function givePuck(s) {
  if (game.mode === 'practice' && s === partner && puck.passer === me) game.passes++;
  puck.carrier = s;
  puck.passer = null;
  s.carryT = 0;
  s.decideT = rand(1.0, 2.4);
}

function transfer(s) {
  givePuck(s);
}

function checkPickup() {
  if (puck.carrier) return;
  if (Math.hypot(puck.vx, puck.vz) > 18) return;
  if (puck.y > 0.4) return; // too high to pick up off the ice
  let best = null;
  let bd = 1.4;
  for (const s of skaters) {
    if (s.cool > 0 || s.box || s.fs) continue;
    const d = dist(s, puck);
    if (d < bd) { bd = d; best = s; }
  }
  if (best) givePuck(best);
}

function checkSteal(dt) {
  const c = puck.carrier;
  if (!c) return;
  for (const s of skaters) {
    if (s.team === c.team || s.human || s.box) continue;
    // Computer carriers hang on to the puck better than the human does
    if (dist(s, c) < 1.2 && Math.random() < (c.human ? 0.35 : 0.22) * dt) {
      transfer(s);
      return;
    }
  }
}

function pokeCheck() {
  if (!playable() || me.pokeCd > 0 || me.swing || me.fs || me.box) return;
  me.pokeCd = 0.9;
  // The stick sweeps out along the ice; the check lands when it reaches the puck carrier
  startSwing(me, 'poke', () => {
    const c = puck.carrier;
    if (!c || c.team === me.team) return;
    if (dist(me, c) < 2.4 && Math.random() < 0.55) {
      transfer(me);
      c.grudge = { who: me, t: 8 };
    }
  });
}

function tryShoot(s) {
  const att = TEAMS[s.team].attack;
  const gx = att * RINK.goalX;
  if (Math.hypot(gx - s.x, s.z) > 24) return false;
  if (Math.random() < 0.35 && s.carryT < 3.5) return false;
  const tz = rand(-0.9, 0.9);
  const dx = gx - s.x;
  const dz = tz - s.z;
  const d = Math.hypot(dx, dz) || 1;
  const power = rand(0.6, 1);
  const lift = d > 14 && Math.random() < 0.4 ? 1 : 0;
  const ux = dx / d;
  const uz = dz / d;
  startSwing(s, 'shot', () => {
    if (puck.carrier === s) shootAt(s, ux, uz, power, lift);
  }, power);
  return true;
}

function tryPass(s) {
  const att = TEAMS[s.team].attack;
  let best = null;
  let bestScore = -Infinity;
  for (const m of skaters) {
    if (m === s || m.team !== s.team || m.box) continue;
    const d = dist(m, s);
    if (d < 4 || d > 32) continue;
    const open = Math.min(nearestEnemyDist(m), 7);
    const score = (m.x - s.x) * att * 0.6 + open - d * 0.08 + rand(0, 2);
    if (score > bestScore) { bestScore = score; best = m; }
  }
  if (!best) return false;
  if (bestScore < 0 && s.carryT < 2.5) return false;
  passTo(s, best.x + best.vx * 0.4, best.z + best.vz * 0.4);
  return true;
}

function humanPass() {
  if (!playable() || puck.carrier !== me) return;
  const f = dirOf(me.h);
  let best = null;
  let bestScore = Infinity;
  for (const m of skaters) {
    if (m === me || m.team !== me.team || m.box) continue;
    const dx = m.x - me.x;
    const dz = m.z - me.z;
    const d = Math.hypot(dx, dz);
    if (d < 3 || d > 32) continue;
    const ang = Math.acos(clamp((dx * f.x + dz * f.z) / d, -1, 1));
    if (ang > 0.7) continue; // within ~40 degrees of where you're looking
    const score = ang * 2 + d * 0.03;
    if (score < bestScore) { bestScore = score; best = m; }
  }
  if (best) passTo(me, best.x + best.vx * 0.5, best.z + best.vz * 0.5);
  else passTo(me, me.x + f.x * 12, me.z + f.z * 12);
}

function updatePuck(dt) {
  if (puck.carrier) {
    const c = puck.carrier;
    const f = dirOf(c.h);
    // The puck sits on the blade, so it follows the stickhandling wobble
    const yw = c.dribYaw || 0;
    const lx = 0.27 * Math.cos(yw) - 1.15 * Math.sin(yw);     // to the skater's right
    const fw = 0.27 * Math.sin(yw) + 1.15 * Math.cos(yw);     // straight ahead
    puck.x = c.x + f.x * fw - f.z * lx;
    puck.z = c.z + f.z * fw + f.x * lx;
    constrainToRink(puck, BOARD_PAD_PUCK);
    pushOutOfNet(puck, 0);
    puck.vx = c.vx;
    puck.vz = c.vz;
    puck.y = 0;
    puck.vy = 0;
    return;
  }
  if (game.phase === 'goal') return; // puck rests in the net until the next faceoff

  // Vertical motion: lifted shots arc up, fall with gravity, and bounce on the ice
  if (puck.y > 0 || puck.vy > 0) {
    puck.vy -= PUCK.gravity * dt;
    puck.y += puck.vy * dt;
    if (puck.y <= 0) {
      puck.y = 0;
      puck.vy = puck.vy < -1.5 ? -puck.vy * PUCK.bounce : 0;
    }
  }

  // Ice slides far; the puck loses less speed in the air
  const k = Math.exp(-(puck.y > 0.05 ? PUCK.airDrag : ICE_FRICTION) * dt);
  puck.vx *= k;
  puck.vz *= k;
  const px0 = puck.x;
  const pz0 = puck.z;
  puck.x += puck.vx * dt;
  puck.z += puck.vz * dt;

  // A goal only counts when the puck crosses the goal line from the front,
  // between the posts and under the crossbar. Flying over the net is no goal.
  for (const sx of [-1, 1]) {
    const gl = sx * RINK.goalX;
    const crossed = sx > 0 ? px0 <= gl && puck.x > gl : px0 >= gl && puck.x < gl;
    if (!crossed) continue;
    const t = (gl - px0) / (puck.x - px0);
    const zc = pz0 + (puck.z - pz0) * t;
    if (Math.abs(zc) < RINK.mouth && puck.y < GOAL_H - 0.1) {
      onGoal(sx > 0 ? 'home' : 'away');
      return;
    }
  }

  // The net frame is solid from the back and sides
  if (puck.y < GOAL_H) {
    const hit = pushOutOfNet(puck, 0);
    if (hit) {
      const vn = puck.vx * hit.nx + puck.vz * hit.nz;
      if (vn < 0) {
        puck.vx -= 1.3 * vn * hit.nx; puck.vz -= 1.3 * vn * hit.nz;
        audio.sfx.net(-vn, at(puck.x, puck.z));
      }
    }
  }

  // Boards, including the rounded corners: bounce with some energy loss
  const wall = constrainToRink(puck, BOARD_PAD_PUCK);
  if (wall) {
    const vn = puck.vx * wall.nx + puck.vz * wall.nz;
    if (vn > 0) {
      puck.vx -= 1.55 * vn * wall.nx;
      puck.vz -= 1.55 * vn * wall.nz;
      if (vn > 2.5) {
        audio.sfx.board(vn, at(puck.x, puck.z));
        emitSpray(puck.x, puck.z, -wall.nx, -wall.nz, 3, 1.2);
      }
    }
  }

  // Goalie saves: roll once per approach
  for (const g of goalies) {
    if (g.cool > 0 || Math.sign(puck.vx) !== Math.sign(g.x)) continue;
    if (Math.abs(puck.x - g.x) < 1.6 && Math.abs(puck.z - g.z) < 1.0 && puck.y < GOAL_H) {
      g.cool = 0.6;
      if (Math.random() < g.saveP) {
        audio.sfx.save(at(g.x, g.z));
        const side = -Math.sign(g.x); // away from the goalie
        puck.x = g.x + side * 0.8;
        puck.vx = side * rand(6, 12);
        puck.vz = rand(-6, 6);
        puck.passer = null;
        return;
      }
    }
  }
}

/* ---------------- Stick swings ---------------- */
// A swing is a short animation of the stick (and shoulders). The puck leaves the
// blade at the moment the blade passes through it, not when the button is pressed.
const REST = { yaw: 0, lift: 0, reach: 0, raiseY: 0, twist: 0, lean: 0 };
const smooth = (t) => t * t * (3 - 2 * t);
const SWEEP_END = { shot: 0.45, pass: 0.25 };
const backYaw = (wind) => -(1.0 + 0.9 * wind);

function startSwing(s, kind, onHit, wind = 1, windT = null) {
  if (s.swing) return false;
  const sw = { kind, t: 0, onHit, hit: false, wind };
  if (kind === 'poke') {
    sw.windT = 0;
    sw.hitT = 0.14;
    sw.dur = 0.5;
  } else {
    sw.windT = windT ?? (kind === 'shot' ? (s.human ? 0 : 0.28) : 0.06);
    sw.yb = kind === 'shot' ? backYaw(wind) : -0.6;
    sw.yE = SWEEP_END[kind];
    sw.liftB = kind === 'shot' ? 0.15 + 0.5 * wind : 0.05;
    sw.S = kind === 'shot' ? 0.2 : 0.15;
    // the blade crosses the puck (yaw 0) at this fraction of the sweep
    const f = Math.pow(-sw.yb / (sw.yE - sw.yb), 1 / 1.5);
    sw.hitT = sw.windT + sw.S * f;
    sw.dur = sw.windT + sw.S + 0.2;
  }
  s.swing = sw;
  return true;
}

function swingPose(sw) {
  const t = sw.t;
  if (sw.kind === 'poke') {
    const k = Math.sin(Math.PI * clamp((t / sw.dur) * 1.2, 0, 1));
    return { yaw: -0.12 * k, lift: -0.04, reach: 0.45 * k, raiseY: 0, twist: 0.25 * k, lean: 0.3 * k };
  }
  if (t < sw.windT) {
    const u = smooth(t / sw.windT);
    return { yaw: sw.yb * u, lift: sw.liftB * u, reach: 0, raiseY: 0.05 * u, twist: sw.yb * u * 0.5, lean: 0 };
  }
  const v = clamp((t - sw.windT) / sw.S, 0, 1);
  if (v < 1) {
    const yaw = sw.yb + (sw.yE - sw.yb) * Math.pow(v, 1.5);
    return { yaw, lift: sw.liftB * (1 - v) * (1 - v), reach: 0, raiseY: 0.05 * (1 - v), twist: yaw * 0.5, lean: 0.12 * v };
  }
  const u = smooth(clamp((t - sw.windT - sw.S) / Math.max(0.05, sw.dur - sw.windT - sw.S), 0, 1));
  const yaw = sw.yE * (1 - u);
  const lift = sw.kind === 'shot' ? 0.5 * sw.wind * Math.sin(Math.PI * u) : 0;
  return { yaw, lift, reach: 0, raiseY: 0, twist: yaw * 0.5, lean: 0.12 * (1 - u) };
}

function updateSticks(dt) {
  for (const s of skaters) {
    const carrying = puck.carrier === s;
    s.dribT = (s.dribT || 0) + dt * 5;
    s.dribYaw = carrying ? 0.15 * Math.sin(s.dribT) : 0;
    let k = REST;
    if (s.swing) {
      const sw = s.swing;
      sw.t += dt;
      if (!sw.hit && sw.t >= sw.hitT) {
        sw.hit = true;
        if (sw.onHit) sw.onHit();
      }
      if (sw.t >= sw.dur) s.swing = null;
      else k = swingPose(sw);
    } else if (s.human && charging && carrying) {
      // holding the shot: the stick draws back the longer you charge
      const w = clamp(charge, 0.2, 1);
      const u = smooth(Math.min(1, charge * 4));
      k = { yaw: backYaw(w) * u, lift: (0.15 + 0.5 * w) * u, reach: 0, raiseY: 0.05 * u, twist: backYaw(w) * u * 0.5, lean: 0 };
    } else if (carrying) {
      k = { yaw: s.dribYaw, lift: 0, reach: 0, raiseY: 0, twist: s.dribYaw * 0.4, lean: 0 };
    }
    s.sk = k;
  }
}

/* ---------------- Cutscenes ---------------- */
// Scripted scenes run instead of the simulation: the team intro from the tunnels,
// and the Cardinals' goal celebration. ENTER / SPACE / click skips them.
let cut = null;
const cutCam = { x: 0, y: 2, z: 0, tx: 0, ty: 1, tz: 0, fov: 60 };
const mixn = (a, b, t) => a + (b - a) * t;
const HUG_L = new THREE.Vector3(-0.3, 1.3, -0.55);
const HUG_R = new THREE.Vector3(0.3, 1.3, -0.55);

function setCine(on) {
  document.body.classList.toggle('cutscene', on);
  $('cine').classList.toggle('hidden', !on);
}
function setFade(a) { $('fade').style.opacity = String(a); }
function showTitle(main, sub, color) {
  const el = $('cine-title');
  el.innerHTML = `<span class="ct-sub">${sub}</span><span class="ct-main" style="color:${color}">${main}</span>`;
  el.classList.add('show');
}
function hideTitle() { $('cine-title').classList.remove('show'); }

// Kinematic skating for scripted movement (ignores the boards, so skaters can use the tunnels)
function kinMove(s, tx, tz, vmax, dt, o = {}) {
  const dx = tx - s.x;
  const dz = tz - s.z;
  const d = Math.hypot(dx, dz);
  if (!o.through && d < 0.15) { s.vx = 0; s.vz = 0; return true; }
  const want = Math.atan2(dz, dx);
  s.h += clamp(wrapAngle(want - s.h), -(o.turn ?? 5) * dt, (o.turn ?? 5) * dt);
  const facing = Math.max(0, Math.cos(wrapAngle(want - s.h)));
  const target = (o.through ? vmax : Math.min(vmax, d * 2.5 + 0.8)) * facing;
  const cur = Math.hypot(s.vx, s.vz);
  const sp = cur + clamp(target - cur, -14 * dt, 7 * dt);
  s.vx = Math.cos(s.h) * sp;
  s.vz = Math.sin(s.h) * sp;
  s.x += s.vx * dt;
  s.z += s.vz * dt;
  return false;
}

const ROLE_ORDER = ['G', 'D1', 'D2', 'W1', 'W2', 'C'];

function startIntro() {
  const T = arena.layout.tunnels;
  const actors = [];
  for (const team of ['home', 'away']) {
    const tun = T[team];
    const group = [...goalies, ...skaters]
      .filter((e) => e.team === team)
      .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
    group.forEach((e, i) => {
      const sp = spotOf(e);
      e.x = tun.x;
      e.z = -19.2 - 1.05 * i;
      e.h = Math.PI / 2;
      e.vx = 0;
      e.vz = 0;
      e.swing = null;
      e.extra = null;
      e.sk = REST;
      e.mesh.visible = true;
      const wps = e.isGoalie
        ? [[tun.x, -12], [sp.x, sp.z]]
        : [[tun.x, -12], [tun.x * 0.35, -6.5], [sp.x, sp.z]];
      actors.push({ e, delay: (team === 'home' ? 0.5 : 5.4) + i * 0.6, wps, wi: 0, done: false, spot: sp });
    });
  }
  puck.carrier = null;
  puck.passer = null;
  puck.x = 0; puck.y = 0; puck.z = 0;
  puck.vx = 0; puck.vy = 0; puck.vz = 0;
  game.phase = 'intro';
  cut = { type: 'intro', t: 0, dur: 15, actors, skippable: true, titles: 0 };
  setCine(true);
  setFade(1);
  requestAnimationFrame(() => setFade(0));
}

function updateIntro(dt) {
  const t = cut.t;
  for (const a of cut.actors) {
    const e = a.e;
    if (t < a.delay) { e.vx = 0; e.vz = 0; continue; }
    if (a.done) {
      e.vx = 0; e.vz = 0;
      e.h += clamp(wrapAngle(a.spot.h - e.h), -4 * dt, 4 * dt);
      continue;
    }
    const last = a.wi === a.wps.length - 1;
    const [tx, tz] = a.wps[a.wi];
    if (!last && Math.hypot(tx - e.x, tz - e.z) < 1.6) { a.wi++; continue; }
    const arrived = kinMove(e, tx, tz, e.isGoalie ? 7 : 9.5, dt, { through: !last });
    if (last && arrived) a.done = true;
  }
  // titles
  const T = arena.layout.tunnels;
  if (cut.titles === 0 && t > 0.3) { showTitle('CARDINALS', 'HOME TEAM', '#ff4b5e'); cut.titles = 1; }
  if (cut.titles === 1 && t > 4.6) { hideTitle(); cut.titles = 2; }
  if (cut.titles === 2 && t > 5.6) { showTitle('ST. BONAVENTURE', 'VISITORS', '#f2b705'); cut.titles = 3; }
  if (cut.titles === 3 && t > 10.0) { hideTitle(); cut.titles = 4; }
  if (cut.titles === 4 && t > 10.8) { showTitle('GAME ON', 'FIRST PERIOD', '#ffffff'); cut.titles = 5; }
  if (cut.titles === 5 && t > 14.0) { hideTitle(); cut.titles = 6; }
  // cameras
  if (t < 5.2) {
    const u = t / 5.2;
    Object.assign(cutCam, { x: T.home.x + mixn(7, 3, u), y: 1.6, z: mixn(-3, 4, u), tx: T.home.x, ty: 1.5, tz: -15.5, fov: 58 });
  } else if (t < 10.4) {
    const u = (t - 5.2) / 5.2;
    Object.assign(cutCam, { x: T.away.x + mixn(-7, -3, u), y: 1.6, z: mixn(-3, 4, u), tx: T.away.x, ty: 1.5, tz: -15.5, fov: 58 });
  } else {
    const u = smooth(clamp((t - 10.4) / 4.6, 0, 1));
    Object.assign(cutCam, { x: mixn(-22, -10, u), y: mixn(5.2, 3.6, u), z: mixn(25, 21, u), tx: 0, ty: 1.2, tz: -2, fov: 62 });
  }
  setFade(t > cut.dur - 0.5 || t < 0.0 ? 1 : 0);
}

function startCelebration(scorer) {
  const mates = skaters.filter((s) => s.team === 'home' && s !== scorer && !s.box);
  // the huddle forms where the goal was scored, kept clear of the boards and the net
  const spot = { x: scorer.x, z: scorer.z };
  constrainToRink(spot, 4.5);
  spot.x = clamp(spot.x, -(RINK.goalX - 5), RINK.goalX - 5);
  const R = 1.05;
  mates.sort((a, b) => Math.atan2(a.z - spot.z, a.x - spot.x) - Math.atan2(b.z - spot.z, b.x - spot.x));
  const base = mates.length ? Math.atan2(mates[0].z - spot.z, mates[0].x - spot.x) : 0;
  const slots = mates.map((m, i) => {
    const a = base + (i * Math.PI * 2) / mates.length;
    return { x: spot.x + Math.cos(a) * R, z: spot.z + Math.sin(a) * R, arrived: false };
  });
  for (const e of [...skaters, ...goalies]) { if (e.box) continue; e.sk = REST; e.extra = null; e.swing = null; e.hop = 0; }
  for (const e of skaters) if (e.team !== 'home') { e.vx = 0; e.vz = 0; }
  puck.carrier = null;
  cut = { type: 'celebrate', t: 0, dur: 6.0, skippable: true, scorer, mates, slots, spot, camA: 0 };
  cut.camA0 = Math.atan2(-spot.z, -spot.x) + 0.5;
  setCine(true);
  crowd.cheer = cut.dur;
}

function updateCelebration(dt) {
  const c = cut;
  const t = c.t;
  const sc = c.scorer;
  const hugT = 1.5;
  kinMove(sc, c.spot.x, c.spot.z, 6, dt);
  sc.extra = { mode: 'skate', yaw: 0.05, lift: 1.45, reach: 0, raiseY: 0.55, twist: 0, leanAdd: -0.05 };
  if (t > hugT) {
    sc.vx = 0; sc.vz = 0;
    sc.h += 1.0 * dt;
    sc.hop = Math.abs(Math.sin(t * 7)) * 0.13;
  }
  c.mates.forEach((m, i) => {
    const slot = c.slots[i];
    if (t < 0.2 + i * 0.12) {
      m.extra = { lift: 1.2, raiseY: 0.35, yaw: 0, reach: 0, twist: 0 };
      return;
    }
    if (!slot.arrived) slot.arrived = kinMove(m, slot.x, slot.z, 11, dt, { turn: 7 });
    if (!slot.arrived) {
      m.extra = { lift: 1.25, raiseY: 0.4, yaw: 0, reach: 0, twist: 0 };
    } else {
      m.vx = 0; m.vz = 0;
      const want = Math.atan2(c.spot.z - m.z, c.spot.x - m.x);
      m.h += clamp(wrapAngle(want - m.h), -6 * dt, 6 * dt);
      m.hop = t > hugT ? Math.abs(Math.sin(t * 7 + i * 0.9)) * 0.1 : 0;
      m.extra = { mode: 'stand', hideStick: true, leanAdd: 0.28, handL: HUG_L, handR: HUG_R, yaw: 0, lift: 0, reach: 0, raiseY: 0, twist: 0 };
    }
  });
  // camera swings around the huddle and tightens in
  const k = smooth(clamp(t / 1.6, 0, 1));
  const a = c.camA0 + 0.5 * t;
  const rad = mixn(8.5, 4.4, k);
  const cp = { x: c.spot.x + Math.cos(a) * rad, z: c.spot.z + Math.sin(a) * rad };
  constrainToRink(cp, 1.2);
  Object.assign(cutCam, { x: cp.x, y: mixn(1.9, 1.7, k), z: cp.z, tx: c.spot.x, ty: 1.3, tz: c.spot.z, fov: mixn(66, 56, k) });
  setFade(t > c.dur - 0.45 ? 1 : 0);
}

function updateCutscene(dt) {
  cut.t += dt;
  if (cut.type === 'intro') updateIntro(dt);
  else updateCelebration(dt);
  if (cut.t >= cut.dur) endCutscene();
}

function endCutscene() {
  const c = cut;
  cut = null;
  setCine(false);
  hideTitle();
  for (const e of [...skaters, ...goalies]) { if (e.box) continue; e.extra = null; e.hop = 0; e.sk = REST; }
  if (me) me.mesh.visible = false;
  camera.fov = 75;
  camera.updateProjectionMatrix();
  if (c.type === 'intro') {
    faceoff();
    showBanner('vs ST. BONAVENTURE', 2.5);
  } else {
    afterGoal();
  }
  setFade(0);
}

function skipCutscene() {
  if (cut && cut.skippable) endCutscene();
}


/* ---------------- Fights ---------------- */
// G drops the gloves with the nearest opponent (or the computer players pick a fight after
// a hard check). Play stops, sticks and gloves come off, and the two trade punches until one
// is knocked out or the linesmen step in. Both fighters then serve a major in their penalty box.
const FIGHT = { reach: 1.85, gap: 1.3, dropT: 0.9, maxT: 30, punchDur: 0.36, hitT: 0.18, boxTime: 15 };
const ROLE_NAME = { C: 'center', W1: 'winger', W2: 'winger', D1: 'defenseman', D2: 'defenseman' };
const FP_L = new THREE.Vector3();
const FP_R = new THREE.Vector3();
const WIN_R = new THREE.Vector3(0.3, 2.1, -0.1);
const DOWN_L = new THREE.Vector3(-0.5, 0.95, 0.05);
const DOWN_R = new THREE.Vector3(0.5, 0.95, 0.05);
const BOX_SIT = { mode: 'sit', lift: 1.15, raiseY: -0.42, yaw: 0.15 };
let fight = null;
let blocking = false;
const nm = (s) => (s.human ? 'You' : `${s.team === 'home' ? 'Cardinals' : 'Bonnies'} ${ROLE_NAME[s.role] || 'skater'}`);

function resetFights() {
  if (fight) for (const p of fight.props) scene.remove(p);
  fight = null;
  blocking = false;
  $('fight-hud').classList.add('hidden');
  $('penalty-tag').classList.add('hidden');
  setFade(0);
}

function dropStick(s) {
  const g = new THREE.Group();
  const shaft = mk(new THREE.BoxGeometry(0.035, 0.035, 1.5), M(0x15181d));
  const blade = mk(new THREE.BoxGeometry(0.04, 0.1, 0.34), M(0x0f1115));
  blade.position.set(0, 0.03, 0.7);
  g.add(shaft, blade);
  const a = s.h + (Math.random() < 0.5 ? 1 : -1) * (1.2 + Math.random() * 0.8);
  g.position.set(s.x + Math.cos(a) * 0.9, 0.03, s.z + Math.sin(a) * 0.9);
  g.rotation.y = Math.random() * Math.PI;
  scene.add(g);
  return g;
}

function startFight(a, b) {
  if (fight || !a || !b || a.box || b.box || a.fs || b.fs || a.isGoalie || b.isGoalie) return false;
  for (const [s, o] of [[a, b], [b, a]]) {
    s.fs = {
      foe: o, hp: 100, cd: 0.6, pt: -1, hand: 0, hit: false, block: false, blockT: 0, reacted: false,
      stag: 0, fall: 0, win: 0, thinkT: rand(0.5, 0.9), strafe: Math.random() < 0.5 ? 1 : -1, strafeT: rand(0.6, 1.4),
      bob: rand(0, 6), hl: new THREE.Vector3(), hr: new THREE.Vector3(),
    };
    s.swing = null;
    s.carryT = 0;
    s.vx = 0;
    s.vz = 0;
    s.extra = { mode: 'stand', hideStick: true, bare: true, yaw: 0, lift: 0, reach: 0, raiseY: 0, twist: 0, leanAdd: 0, handL: s.fs.hl, handR: s.fs.hr };
  }
  puck.carrier = null;
  puck.vx = 0; puck.vz = 0; puck.vy = 0; puck.y = 0;
  charging = false;
  charge = 0;
  game.phase = 'fight';
  audio.sfx.whistle();
  audio.sfx.bell();
  audio.sfx.roar(0.8, 3);
  fight = { a, b, t: 0, stage: 'drop', stageT: 0, winner: null, loser: null, noKO: false, props: [dropStick(a), dropStick(b)] };
  const home = a.team === 'home' ? a : b;
  const away = home === a ? b : a;
  $('fh-left-name').textContent = nm(home).toUpperCase();
  $('fh-right-name').textContent = nm(away).toUpperCase();
  $('fight-hud').classList.remove('hidden');
  showBanner(`FIGHT!  ${nm(a)} vs ${nm(b)}`, 2.4);
  return true;
}

function humanFight() {
  if (!playable()) return;
  if (game.mode !== 'game') { showBanner('Start a game to fight', 1.2); return; }
  if (game.phase !== 'play' || fight || me.box) return;
  let best = null;
  let bd = 7;
  for (const o of skaters) {
    if (o.team === me.team || o.box || o.isGoalie) continue;
    const d = dist(o, me);
    if (d < bd) { bd = d; best = o; }
  }
  if (best) startFight(me, best);
  else showBanner('Nobody close enough to fight', 1.1);
}

function humanPunch() {
  if (me && me.fs && fight) startPunch(me);
}

function startPunch(s) {
  const fs = s.fs;
  if (!fight || fight.stage !== 'brawl' || fs.pt >= 0 || fs.cd > 0 || fs.stag > 0 || fs.block || fs.fall > 0.05) return;
  fs.pt = 0;
  fs.hit = false;
  fs.hand ^= 1;
  fs.cd = 0.36;
}

function landPunch(s, o) {
  const d = dist(s, o);
  const toFoe = Math.atan2(o.z - s.z, o.x - s.x);
  if (d > FIGHT.reach || Math.abs(wrapAngle(toFoe - s.h)) > 0.9) return; // whiffed
  const ofs = o.fs;
  if (ofs.fall > 0.05) return;
  const blocked = ofs.block || ofs.blockT > 0;
  let dmg = s.human ? rand(6, 9.5) : rand(6, 10);
  if (blocked) dmg *= 0.2;
  ofs.hp = Math.max(0, ofs.hp - dmg);
  audio.sfx.punch(blocked ? 0.4 : 1, at(o.x, o.z));
  if (o.human && !blocked) camShake = Math.max(camShake, 0.5);
  ofs.stag = blocked ? 0.1 : 0.34;
  const ux = (o.x - s.x) / (d || 1);
  const uz = (o.z - s.z) / (d || 1);
  o.x += ux * (blocked ? 0.06 : 0.28);
  o.z += uz * (blocked ? 0.06 : 0.28);
  if (o.human && !blocked) {
    const el = $('hit-flash');
    el.classList.remove('on');
    void el.offsetWidth;
    el.classList.add('on');
  }
}

function moveToward(s, tx, tz, speed, dt) {
  const dx = tx - s.x;
  const dz = tz - s.z;
  const d = Math.hypot(dx, dz);
  if (d < 1e-4) return;
  const st = Math.min(d, speed * dt);
  s.x += (dx / d) * st;
  s.z += (dz / d) * st;
}

function poseFighter(s, f) {
  const fs = s.fs;
  const e = s.extra;
  const hl = fs.hl;
  const hr = fs.hr;
  let lean = 0.12;
  let twist = 0;
  const bob = Math.sin(f.t * 7 + fs.bob) * 0.02;
  hl.set(-0.17, 1.5 + bob, -0.42);
  hr.set(0.17, 1.5 - bob, -0.42);
  if (fs.block) { hl.set(-0.11, 1.58, -0.37); hr.set(0.11, 1.58, -0.37); lean = 0.22; }
  if (fs.pt >= 0) {
    const u = Math.min(1, fs.pt / FIGHT.punchDur);
    const k = Math.sin(Math.PI * u);
    const sg = fs.hand ? 1 : -1;
    (fs.hand ? hr : hl).set(sg * (0.17 - 0.12 * k), 1.5 - 0.06 * k, -0.42 - 0.4 * k);
    twist = sg * 0.6 * k;
    lean += 0.1 * k;
  }
  if (fs.stag > 0) {
    const k = fs.stag / 0.34;
    lean -= 0.3 * k;
    twist += Math.sin(f.t * 40) * 0.1 * k;
    hl.y -= 0.18 * k;
    hr.y -= 0.18 * k;
  }
  if (fs.win > 0) hr.lerp(WIN_R, fs.win);
  if (fs.fall > 0.05) { hl.lerp(DOWN_L, fs.fall); hr.lerp(DOWN_R, fs.fall); }
  e.leanAdd = lean;
  e.twist = twist;
}

// Where the first-person fists go (relative to your eyes)
function fpFistTargets(fs, L, R) {
  L.set(-0.3, -0.36, -0.72);
  R.set(0.3, -0.36, -0.72);
  if (fs.block) { L.set(-0.17, -0.08, -0.7); R.set(0.17, -0.08, -0.7); }
  if (fs.pt >= 0) {
    const k = Math.sin(Math.PI * Math.min(1, fs.pt / FIGHT.punchDur));
    const sg = fs.hand ? 1 : -1;
    (fs.hand ? R : L).set(sg * (0.3 - 0.26 * k), -0.36 + 0.16 * k, -0.72 - 0.42 * k);
  }
  if (fs.stag > 0) { L.y -= 0.12; R.y -= 0.12; }
  if (fs.fall > 0.05) { L.y -= 0.4 * fs.fall; R.y -= 0.4 * fs.fall; }
  if (fs.win > 0) { R.y += 0.5 * fs.win; R.z += 0.1 * fs.win; }
}

function fighterStep(s, o, dt, f) {
  const fs = s.fs;
  fs.cd -= dt;
  fs.stag = Math.max(0, fs.stag - dt);
  fs.blockT = Math.max(0, fs.blockT - dt);
  const down = fs.fall > 0.05;
  const want = Math.atan2(o.z - s.z, o.x - s.x);
  const diff = wrapAngle(want - s.h);
  if (!s.human) s.h += clamp(diff, -9 * dt, 9 * dt);
  else if (!down && f.stage !== 'ko') s.h += clamp(diff, -3.2 * dt, 3.2 * dt); // soft aim assist

  if (f.stage === 'brawl' && !down) {
    const d = dist(s, o);
    const ux = (o.x - s.x) / (d || 1);
    const uz = (o.z - s.z) / (d || 1);
    if (s.human) {
      const fw = dirOf(s.h);
      const mv = (keys.w ? 1 : 0) - (keys.s ? 1 : 0);
      const sd = (keys.d ? 1 : 0) - (keys.a ? 1 : 0);
      s.x += (fw.x * mv - fw.z * sd) * 2.2 * dt;
      s.z += (fw.z * mv + fw.x * sd) * 2.2 * dt;
    } else if (fs.stag <= 0) {
      fs.strafeT -= dt;
      if (fs.strafeT <= 0) { fs.strafeT = rand(0.7, 1.6); fs.strafe = Math.random() < 0.5 ? 1 : -1; }
      let adv = 0;
      if (d > 1.55) adv = 2.4;
      else if (d < 1.05) adv = -1.4;
      s.x += (ux * adv - uz * fs.strafe * 0.7) * dt;
      s.z += (uz * adv + ux * fs.strafe * 0.7) * dt;
    }
    // keep the pair within arm's length of each other
    const d2 = dist(s, o);
    if (d2 > 3) { s.x = o.x + (s.x - o.x) * (3 / d2); s.z = o.z + (s.z - o.z) * (3 / d2); }
    if (!s.human) {
      // react to an incoming punch, otherwise pick moments to throw one
      const op = o.fs.pt;
      if (op >= 0 && op < 0.1) {
        if (!fs.reacted) { fs.reacted = true; if (Math.random() < 0.3) fs.blockT = 0.5; }
      } else if (op < 0) fs.reacted = false;
      fs.thinkT -= dt;
      if (fs.thinkT <= 0 && fs.blockT <= 0) {
        fs.thinkT = rand(0.45, 0.8);
        if (d < FIGHT.reach - 0.1) startPunch(s);
      }
    }
  }
  fs.block = s.human ? (blocking || keys.shift) && fs.pt < 0 && !down : fs.blockT > 0;

  if (fs.pt >= 0) {
    fs.pt += dt;
    if (!fs.hit && fs.pt >= FIGHT.hitT) { fs.hit = true; landPunch(s, o); }
    if (fs.pt >= FIGHT.punchDur) fs.pt = -1;
  }
  constrainToRink(s, 1.2);
  const net = pushOutOfNet(s, NET_CLEAR);
  if (net) slideAlong(s, net.nx, net.nz);
}

function beginKO(f, timeout) {
  f.stage = 'ko';
  f.stageT = 0;
  const { a, b } = f;
  a.fs.pt = b.fs.pt = -1;
  a.fs.block = b.fs.block = false;
  a.fs.blockT = b.fs.blockT = 0;
  if (timeout) {
    f.noKO = true;
    f.winner = a.fs.hp >= b.fs.hp ? a : b;
    f.loser = f.winner === a ? b : a;
    showBanner('The linesmen break it up', 2.0);
  } else {
    f.loser = a.fs.hp <= 0 ? a : b;
    f.winner = f.loser === a ? b : a;
    const W = f.winner;
    showBanner(f.loser.human ? 'KNOCKED OUT!' : `KO!  ${W.human ? 'You win' : nm(W) + ' wins'}`, 2.4);
    if (f.loser.human) setFade(0.65);
  }
  crowd.cheer = 4;
}

function updateFight(dt) {
  const f = fight;
  f.t += dt;
  f.stageT += dt;
  const { a, b } = f;
  crowd.cheer = Math.max(crowd.cheer, 1);
  const cx = (a.x + b.x) / 2;
  const cz = (a.z + b.z) / 2;
  // everyone else stops and watches
  for (const s of skaters) {
    if (s.fs || s.box || s.human) continue;
    s.vx = 0;
    s.vz = 0;
    s.h += clamp(wrapAngle(Math.atan2(cz - s.z, cx - s.x) - s.h), -4 * dt, 4 * dt);
  }
  if (f.stage === 'drop') {
    // step in, drop the gloves and sticks
    const d = dist(a, b) || 1;
    const ux = (b.x - a.x) / d;
    const uz = (b.z - a.z) / d;
    moveToward(a, cx - ux * FIGHT.gap / 2, cz - uz * FIGHT.gap / 2, 3.5, dt);
    moveToward(b, cx + ux * FIGHT.gap / 2, cz + uz * FIGHT.gap / 2, 3.5, dt);
    if (f.stageT > FIGHT.dropT) { f.stage = 'brawl'; f.stageT = 0; showBanner('FIGHT!', 0.8); }
  }
  fighterStep(a, b, dt, f);
  fighterStep(b, a, dt, f);

  if (f.stage === 'brawl') {
    if (a.fs.hp <= 0 || b.fs.hp <= 0) beginKO(f, false);
    else if (f.t > FIGHT.maxT) beginKO(f, true);
  } else if (f.stage === 'ko') {
    const L = f.loser;
    const W = f.winner;
    if (!f.noKO) {
      L.fs.fall = clamp(f.stageT > 2.0 ? L.fs.fall - 2 * dt : L.fs.fall + 4 * dt, 0, 1);
      W.fs.win = Math.min(1, W.fs.win + 3 * dt);
    }
    if (f.stageT > (f.noKO ? 1.4 : 2.7)) { endFight(); return; }
  }
  poseFighter(a, f);
  poseFighter(b, f);
  const home = a.team === 'home' ? a : b;
  const away = home === a ? b : a;
  $('fh-left-fill').style.width = `${Math.max(0, home.fs.hp)}%`;
  $('fh-right-fill').style.width = `${Math.max(0, away.fs.hp)}%`;
}

function endFight() {
  const { a, b, props } = fight;
  for (const p of props) scene.remove(p);
  $('fight-hud').classList.add('hidden');
  setFade(0);
  for (const s of [a, b]) {
    s.fs = null;
    s.extra = null;
    s.hop = 0;
    s.sk = REST;
    sendToBox(s, FIGHT.boxTime);
  }
  fight = null;
  game.fightCd = 12;
  faceoff();
  showBanner('Fighting majors', 2.4);
}

// Computer players pick fights after a hard poke check, and now and then when two rivals tangle
function updateFightTriggers(dt) {
  game.fightCd = Math.max(0, (game.fightCd || 0) - dt);
  for (const s of skaters) {
    if (s.grudge) { s.grudge.t -= dt; if (s.grudge.t <= 0) s.grudge = null; }
  }
  if (fight || game.mode !== 'game' || game.phase !== 'play' || game.fightCd > 0) return;
  if (Math.hypot(puck.vx, puck.vz) > 9) return;
  for (const a of skaters) {
    if (a.team !== 'home' || a.box) continue;
    for (const b of skaters) {
      if (b.team !== 'away' || b.box) continue;
      if (dist(a, b) > 2.3) continue;
      const grudge = (a.grudge && a.grudge.who === b) || (b.grudge && b.grudge.who === a);
      const rate = grudge ? 0.4 : a.human || b.human ? 0.004 : 0.012;
      if (Math.random() < rate * dt) { startFight(a, b); return; }
    }
  }
}

/* ---- Penalty box ---- */
function sendToBox(s, secs) {
  const L = arena.layout.penalty.find((p) => (s.team === 'home') === p.x < 0);
  const count = skaters.filter((o) => o.box && o.team === s.team).length;
  s.box = { t: secs, bx: L.x, slot: L.x + [0, -1.2, 1.2][count % 3], seatZ: L.seatZ, stage: 'in1', sitK: 0 };
  s.swing = null;
  s.vx = 0;
  s.vz = 0;
  if (puck.carrier === s) puck.carrier = null;
}

function updateBox(s, dt) {
  const b = s.box;
  const hz = arena.layout.rinkZ;
  const go = (tx, tz, v, tol) => {
    if (Math.hypot(tx - s.x, tz - s.z) < tol) return true;
    kinMove(s, tx, tz, v, dt, { turn: 7 });
    return false;
  };
  if (b.stage === 'in1') {
    if (go(b.bx, -(hz - 2), 6, 0.5)) b.stage = 'in2';
  } else if (b.stage === 'in2') {
    if (go(b.bx, -(hz + 0.9), 4, 0.4)) b.stage = 'in3';
  } else if (b.stage === 'in3') {
    if (go(b.slot, b.seatZ, 2.5, 0.2)) {
      b.stage = 'sit';
      s.h = Math.PI / 2;
    }
  } else if (b.stage === 'sit') {
    s.vx = 0;
    s.vz = 0;
    s.x = b.slot;
    s.z = b.seatZ;
    if (game.phase === 'play') b.t -= dt;
    if (b.t <= 0) { b.stage = 'out1'; s.extra = null; s.hop = 0; }
  } else if (b.stage === 'out1') {
    if (go(b.bx, -(hz + 0.9), 3, 0.4)) b.stage = 'out2';
  } else if (b.stage === 'out2') {
    if (go(b.bx, -(hz - 2.6), 5, 0.5)) {
      s.box = null;
      s.extra = null;
      s.hop = 0;
      s.cool = 0;
      if (s.human) showBanner('Back on the ice', 1.2);
      return;
    }
  }
  b.sitK += ((b.stage === 'in3' || b.stage === 'sit' ? 1 : 0) - b.sitK) * Math.min(1, 6 * dt);
  if (b.stage === 'sit') {
    s.extra = BOX_SIT;
    s.hop = 0.16;
  }
}

/* ---------------- Game flow ---------------- */
function onGoal(team) {
  if (game.phase === 'goal' || game.phase === 'over') return;
  if (game.mode === 'practice' && team !== 'home') {
    // Puck slid into your own net during practice: no goal, just restart with you
    showBanner('Own net, no goal', 1.2);
    puck.x = me.x;
    puck.z = me.z;
    givePuck(me);
    return;
  }
  puck.carrier = null;
  puck.vx = 0;
  puck.vy = 0;
  puck.y = 0;
  puck.vz = 0;
  game.phase = 'goal';
  audio.sfx.horn();
  audio.sfx.roar(team === 'home' ? 1 : 0.6, 3.5);
  if (game.mode === 'practice') {
    game.goals++;
    game.phaseT = 1.2;
    showBanner('GOAL!', 1.2);
  } else {
    game.score[team]++;
    crowd.cheer = 3.5;
    game.phaseT = 2.4;
    showBanner(`GOAL! ${TEAMS[team].name}`, 2.2);
    if (team === 'home') {
      // Cardinals goal: cut to the team celebration
      const shooter = puck.passer && puck.passer.team === 'home' && !puck.passer.isGoalie ? puck.passer : null;
      const homeSk = skaters.filter((x) => x.team === 'home' && !x.box);
      startCelebration(shooter || nearestOf(homeSk, RINK.goalX, 0) || me);
      game.phaseT = 999;
      showBanner('GOAL! CARDINALS', 3.0);
    }
  }
}

function afterGoal() {
  if (game.mode === 'practice') {
    puck.x = me.x;
    puck.z = me.z;
    givePuck(me);
    game.phase = 'play';
  } else {
    faceoff();
  }
}

function endPeriod() {
  puck.carrier = null;
  puck.vx = 0;
  puck.vz = 0;
  if (game.period < PERIOD_COUNT) {
    game.phase = 'intermission';
    openModal(
      `End of Period ${game.period}`,
      `${TEAMS.home.name} ${game.score.home} - ${game.score.away} ${TEAMS.away.name}`,
      [{
        label: `Start Period ${game.period + 1}`,
        fn: () => {
          game.period++;
          game.clock = PERIOD_LENGTH;
          faceoff();
        },
      }]
    );
  } else {
    game.phase = 'over';
    const h = game.score.home;
    const a = game.score.away;
    const result = h > a ? 'You win!' : h < a ? 'St. Bonaventure wins.' : 'Tie game.';
    openModal(
      'Final',
      `${TEAMS.home.name} ${h} - ${a} ${TEAMS.away.name}. ${result}`,
      [
        { label: 'Play Again', fn: startGame },
        { label: 'Back to Practice', fn: startPractice },
      ]
    );
  }
}

function updatePhases(dt) {
  if (game.phase === 'goal') {
    game.phaseT -= dt;
    if (game.phaseT <= 0) afterGoal();
  } else if (game.phase === 'faceoff') {
    game.phaseT -= dt;
    if (game.phaseT <= 0) game.phase = 'play';
  } else if (game.phase === 'play' && game.mode === 'game') {
    game.clock -= dt;
    if (game.clock <= 0) {
      game.clock = 0;
      endPeriod();
    }
  }
}

function allDrillsDone() {
  return game.coneIdx >= CONES.length && game.stickT >= 10 &&
    game.passes >= 3 && game.goals >= 3;
}

function updatePractice(dt) {
  if (puck.carrier === me && Math.hypot(me.vx, me.vz) > 1.5 && game.stickT < 10) {
    game.stickT = Math.min(10, game.stickT + dt);
  }
  if (game.coneIdx < CONES.length) {
    const [cx, cz] = CONES[game.coneIdx];
    if (Math.hypot(me.x - cx, me.z - cz) < 2.2) {
      game.coneIdx++;
      updateConeColors();
    }
  }
  if (!game.practiceDone && allDrillsDone()) {
    game.practiceDone = true;
    openModal(
      'Practice complete!',
      'Skating, stickhandling, passing and shooting: all done. Ready for game day against St. Bonaventure?',
      [
        { label: 'Play St. Bonaventure', fn: startGame },
        { label: 'Keep practicing', fn: () => {} },
      ]
    );
  }
}

/* ---------------- Session control ---------------- */
function beginSession(label) {
  running = true;
  paused = false;
  modalOpen = false;
  pitch = 0;
  charging = false;
  charge = 0;
  puck.mesh.visible = true;
  $('hud').classList.remove('hidden');
  $('crosshair').classList.remove('hidden');
  $('hud-mode').textContent = label;
}

function startPractice() {
  hideOverlay();
  game.mode = 'practice';
  game.phase = 'play';
  game.coneIdx = 0;
  game.stickT = 0;
  game.passes = 0;
  game.goals = 0;
  game.practiceDone = false;
  buildRoster('practice');
  me.x = PRACTICE_START.x;
  me.z = PRACTICE_START.z;
  me.h = 0;
  puck.passer = null;
  givePuck(me);
  updateConeColors();
  beginSession('PRACTICE');
  showBanner('Practice: finish all 4 drills', 2.5);
  requestLock();
}

function startGame() {
  hideOverlay();
  game.mode = 'game';
  game.period = 1;
  game.clock = PERIOD_LENGTH;
  game.score = { home: 0, away: 0 };
  game.fightCd = 20;
  buildRoster('game');
  beginSession('GAME');
  startIntro();
  requestLock();
}

/* ---------------- UI ---------------- */
function showOverlay(title, html, label, onClick) {
  $('overlay-title').textContent = title;
  $('overlay-text').innerHTML = html;
  const btn = $('overlay-btn');
  btn.textContent = label;
  btn.onclick = onClick;
  // The title screen also offers a shortcut straight to the game
  $('overlay-skip-btn').classList.toggle('hidden', title !== 'Hockey: First Person');
  $('overlay-skip-btn').onclick = startGame;
  $('overlay').classList.remove('hidden');
}

function hideOverlay() {
  $('overlay').classList.add('hidden');
}

function showPause() {
  paused = true;
  showOverlay('Paused', '<p>Click resume to get back on the ice.</p>', 'Resume', requestLock);
}

function openModal(title, text, actions) {
  modalOpen = true;
  paused = true;
  $('modal-title').textContent = title;
  $('modal-text').textContent = text;
  const box = $('modal-actions');
  box.innerHTML = '';
  actions.forEach((a, i) => {
    const b = document.createElement('button');
    b.className = 'btn' + (i > 0 ? ' btn-alt' : '');
    b.textContent = a.label;
    b.onclick = () => {
      closeModal();
      a.fn();
    };
    box.appendChild(b);
  });
  $('modal').classList.remove('hidden');
  if (document.pointerLockElement) document.exitPointerLock();
}

function closeModal() {
  modalOpen = false;
  paused = false;
  $('modal').classList.add('hidden');
  requestLock();
}

function showBanner(text, seconds) {
  const el = $('banner');
  el.textContent = text;
  el.classList.remove('hidden');
  bannerT = seconds;
}

function renderChecklist() {
  const items = [
    ['Skate through the cones in order', `${game.coneIdx}/${CONES.length}`, game.coneIdx >= CONES.length],
    ['Stickhandle: keep the puck moving 10 sec', `${Math.floor(game.stickT)}/10 s`, game.stickT >= 10],
    ['Pass to your partner 3 times (E)', `${game.passes}/3`, game.passes >= 3],
    ['Score 3 goals on the practice net', `${game.goals}/3`, game.goals >= 3],
  ];
  const footer = game.practiceDone
    ? '<li class="title">Press ENTER to play St. Bonaventure</li>'
    : '';
  $('hud-checklist').innerHTML =
    '<li class="title">PRACTICE DRILLS</li>' +
    items.map(([t, v, done]) =>
      `<li class="${done ? 'done' : ''}">${t} <b>${v}</b></li>`).join('') + footer;
}

function renderHUD() {
  const pt = $('penalty-tag');
  const boxed = me && me.box && me.box.stage !== 'out1' ? me.box : null;
  pt.classList.toggle('hidden', !boxed);
  if (boxed) pt.textContent = `PENALTY BOX \u00b7 FIGHTING MAJOR \u00b7 ${formatClock(boxed.t)}`;
  const isGame = game.mode === 'game';
  $('hud-game').classList.toggle('hidden', !isGame);
  $('hud-checklist').classList.toggle('hidden', isGame);
  if (isGame) {
    $('hud-home-score').textContent = game.score.home;
    $('hud-away-score').textContent = game.score.away;
    $('hud-clock').textContent = formatClock(game.clock);
    $('hud-period').textContent = `P${game.period}`;
    if (arena) {
      arena.scoreboard.set({
        home: game.score.home, away: game.score.away,
        clock: formatClock(game.clock), period: `P${game.period}`, label: 'PERIOD',
      });
    }
  } else {
    if (arena) arena.scoreboard.set({ home: 0, away: 0, clock: '--:--', period: 'PR', label: 'PRACTICE' });
    renderChecklist();
  }
}

function updateCharge(dt) {
  const show = charging && puck.carrier === me;
  if (show) charge = Math.min(1, charge + 0.9 * dt);
  else charge = 0;
  $('charge').classList.toggle('hidden', !show);
  $('charge-fill').style.width = `${Math.round(charge * 100)}%`;
}

/* ---------------- Input ---------------- */
function playable() {
  return running && !paused && !modalOpen && !cut && document.pointerLockElement === renderer.domElement;
}

function requestLock() {
  if (!renderer) return;
  const p = renderer.domElement.requestPointerLock();
  if (p && p.catch) p.catch(() => {});
}

function startCharge() {
  if (playable() && !me.fs && !me.box) charging = true;
}

function releaseCharge() {
  if (!charging) return;
  charging = false;
  const wind = Math.max(0.2, Math.min(1, charge));
  const power = Math.max(0.12, charge);
  charge = 0;
  if (!playable() || me.swing || me.fs || me.box) return;
  if (puck.carrier === me) {
    const lift = keys.q ? 1 : 0;
    startSwing(me, 'shot', () => {
      if (puck.carrier !== me) return;
      const f = dirOf(me.h);
      shootAt(me, f.x, f.z, power, lift);
    }, wind);
  } else {
    startSwing(me, 'shot', null, wind); // swing at nothing
  }
}

function bindInput() {
  document.addEventListener('keydown', (e) => {
    audio.unlock();
    if (e.code === 'KeyM' && !e.repeat) { const m = audio.toggleMute(); showBanner(m ? 'Sound off' : 'Sound on', 0.9); }
    if (e.code === 'Space') e.preventDefault();
    if (cut && !e.repeat && (e.code === 'Enter' || e.code === 'Space')) { skipCutscene(); return; }
    switch (e.code) {
      case 'KeyW': keys.w = true; break;
      case 'KeyA': keys.a = true; break;
      case 'KeyS': keys.s = true; break;
      case 'KeyD': keys.d = true; break;
      case 'ShiftLeft':
      case 'ShiftRight': keys.shift = true; break;
      case 'Space': if (!e.repeat) { if (me && me.fs) humanPunch(); else startCharge(); } break;
      case 'KeyE': if (!e.repeat) humanPass(); break;
      case 'KeyF': if (!e.repeat) pokeCheck(); break;
      case 'KeyG': if (!e.repeat) humanFight(); break;
      case 'KeyQ': keys.q = true; break;
      case 'Enter':
        if (!e.repeat && game.mode === 'practice' && game.practiceDone && playable()) startGame();
        break;
    }
  });
  document.addEventListener('keyup', (e) => {
    switch (e.code) {
      case 'KeyW': keys.w = false; break;
      case 'KeyA': keys.a = false; break;
      case 'KeyS': keys.s = false; break;
      case 'KeyD': keys.d = false; break;
      case 'ShiftLeft':
      case 'ShiftRight': keys.shift = false; break;
      case 'KeyQ': keys.q = false; break;
      case 'Space': releaseCharge(); break;
    }
  });
  document.addEventListener('mousedown', (e) => {
    audio.unlock();
    if (cut) {
      if (document.pointerLockElement) skipCutscene();
      else requestLock();
      return;
    }
    if (!document.pointerLockElement && running && !modalOpen) {
      requestLock();
      return;
    }
    if (e.button === 0) { if (me && me.fs) humanPunch(); else startCharge(); }
    if (e.button === 2) { blocking = true; if (playable() && !(me && me.fs)) humanPass(); }
  });
  document.addEventListener('mouseup', (e) => {
    if (e.button === 2) blocking = false;
    if (e.button === 0) releaseCharge();
  });
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('mousemove', (e) => {
    if (!playable()) return;
    me.h += e.movementX * 0.0022;
    pitch = clamp(pitch - e.movementY * 0.0022, -1.3, 1.3);
  });
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === renderer.domElement;
    if (locked) {
      paused = false;
      hideOverlay();
    } else if (running && !modalOpen) {
      showPause();
    }
  });
}

/* ---------------- Main loop ---------------- */
// Skating animation: stride length grows with speed (see poseSkater). The stick, arms
// and shoulders follow the swing state computed in updateSticks.
function animateSkater(s) {
  const sp = Math.hypot(s.vx, s.vz);
  const speedFrac = clamp(sp / 12, 0, 1);
  const moving = clamp((sp - 0.5) / 4, 0, 1);
  s.phase = (s.phase || 0) + frameDt * (3 + 3 * speedFrac) * moving;
  s.amp = moving * (0.12 + 0.4 * speedFrac);
  const k = s.sk || REST;
  const bodyY = poseSkater(s.mesh, {
    phase: s.phase, speedFrac, moving, mode: 'skate',
    yaw: k.yaw, lift: k.lift, reach: k.reach, raiseY: k.raiseY, twist: k.twist, leanAdd: k.lean,
    ...(s.extra || {}),
  });
  s.mesh.position.set(s.x, bodyY + (s.hop || 0), s.z);
  // Lean into lateral motion (carving)
  s.mesh.rotation.set(0, faceRot(s.h), clamp(-(s.vs || 0) * 0.03, -0.3, 0.3));
  if (s.fs && s.fs.fall > 0) {
    s.mesh.rotation.x = s.fs.fall * 1.5;
    s.mesh.position.y += s.fs.fall * 0.2;
  }
}

// Goalie pose: in the butterfly the pads fold out to the sides and the body drops between them
function animateGoalie(g) {
  poseGoalie(g.mesh, g.drop || 0);
  g.mesh.position.set(g.x, 0, g.z);
  g.mesh.rotation.set(0, faceRot(g.h), 0);
}

function syncMeshes() {
  for (const s of skaters) animateSkater(s);
  for (const g of goalies) animateGoalie(g);
  puck.mesh.position.set(puck.x, puck.y + 0.025, puck.z);
  if (me) me.mesh.visible = !!cut; // you see through your own eyes, except in cutscenes
  if (cut) {
    fpRig.group.visible = false;
    fpView.visible = false;
    camera.position.set(cutCam.x, cutCam.y, cutCam.z);
    camera.lookAt(cutCam.tx, cutCam.ty, cutCam.tz);
    if (camera.fov !== cutCam.fov) {
      camera.fov = cutCam.fov;
      camera.updateProjectionMatrix();
    }
    return;
  }
  const fs = me.fs;
  const boxed = !!me.box;
  fpRig.group.visible = !boxed;
  fpView.visible = !boxed;
  const sp = Math.hypot(me.vx, me.vz);
  const phase = me.phase || 0;
  const bob = Math.abs(Math.sin(phase * 2)) * 0.03 * clamp(sp / 12, 0, 1);
  let eye = EYE_HEIGHT;
  if (boxed) eye = mixn(EYE_HEIGHT, 1.2, me.box.sitK);
  if (fs) eye = mixn(EYE_HEIGHT, 0.45, fs.fall);
  const camPitch = pitch + (fs ? fs.fall * 1.1 : 0);
  camera.position.set(me.x, eye + bob, me.z);
  camera.rotation.set(camPitch, faceRot(me.h), clamp((me.vs || 0) * 0.006, -0.06, 0.06));
  if (camShake > 0.01) {
    camera.rotation.z += (Math.random() - 0.5) * 0.1 * camShake;
    camera.rotation.x += (Math.random() - 0.5) * 0.07 * camShake;
    camera.position.y += (Math.random() - 0.5) * 0.05 * camShake;
  }
  if (fs && fs.stag > 0) {
    // getting hit rattles the view
    const k = fs.stag / 0.34;
    camera.rotation.z += (Math.random() - 0.5) * 0.14 * k;
    camera.rotation.x += (Math.random() - 0.5) * 0.08 * k;
    camera.position.x += (Math.random() - 0.5) * 0.08 * k;
  }
  // Your arms and stick hang from your shoulders and turn with your body (not your head)
  const k = me.sk || REST;
  fpRig.group.position.set(me.x, eye + bob, me.z);
  fpRig.group.rotation.set(0, faceRot(me.h), 0);
  if (fs) {
    fpFistTargets(fs, FP_L, FP_R);
    poseFPFists(fpRig, FP_L, FP_R);
  } else {
    poseFPRig(fpRig, k.yaw, k.lift, k.reach, k.raiseY, k.twist);
  }
  // First-person skates step forward and back with each stride
  const swing = Math.sin(phase) * (me.amp || 0) * 0.8;
  fpSkates[0].position.z = -0.55 - swing;
  fpSkates[1].position.z = -0.55 + swing;
}

function simulate(dt) {
  for (const s of skaters) {
    s.cool = Math.max(0, s.cool - dt);
    s.pokeCd = Math.max(0, s.pokeCd - dt);
    s.hitCd = Math.max(0, (s.hitCd || 0) - dt);
  }
  for (const g of goalies) g.cool = Math.max(0, g.cool - dt);

  updatePhases(dt);
  const frozen = game.phase !== 'play';

  for (const s of skaters) {
    if (s.box) { updateBox(s, dt); continue; }
    if (s.fs) continue; // fighters are driven by updateFight
    if (frozen) {
      if (s.human && game.phase === 'fight') { updateHuman(s, dt); continue; }
      s.vx = 0;
      s.vz = 0;
      continue;
    }
    if (s.human) updateHuman(s, dt);
    else if (game.mode === 'practice') updatePartner(s, dt);
    else updateAI(s, dt);
  }
  if (fight) updateFight(dt);
  updateFightTriggers(dt);
  for (const g of goalies) updateGoalie(g, dt);
  separate();
  updateSticks(dt);

  if (!frozen) checkPickup();
  updatePuck(dt);
  if (!frozen) checkSteal(dt);
  if (game.mode === 'practice' && game.phase === 'play') updatePractice(dt);

  updateCharge(dt);
  renderHUD();
}

function loop(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (bannerT > 0) {
    bannerT -= dt;
    if (bannerT <= 0) $('banner').classList.add('hidden');
  }
  if (running && !paused) {
    if (cut) updateCutscene(dt);
    else simulate(dt);
  }
  frameDt = dt;
  camShake = Math.max(0, camShake - dt * 2.6);
  updateSpray(dt);
  audio.update(dt, {
    active: running && !paused && !modalOpen,
    speed: me ? Math.hypot(me.vx, me.vz) * (me.box || (me.fs && 1) ? 0 : 1) : 0,
    brake: me && me.braking ? 1 : 0,
    crowd: clamp((crowd.cheer > 0 ? 1 : 0) + (game.mode === 'game' ? 0.25 : 0) + (puck.carrier && Math.abs(puck.x) > 22 ? 0.25 : 0), 0, 1),
  });
  syncMeshes();
  if (debugCam) {
    camera.position.set(debugCam.x, debugCam.y, debugCam.z);
    camera.rotation.set(debugCam.pitch, debugCam.yaw, 0);
  }
  updateCrowd(now / 1000, dt);
  updateBenchers(now / 1000);
  if (arena) arena.update(now / 1000);
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}

function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

/* ---------------- Crowd (visible in game mode only) ---------------- */
const crowd = { bodies: null, heads: null, people: [], cheer: 0 };
const CROWD_SHIRTS = [0xc8102e, 0xc8102e, 0xf2b705, 0xf2b705, 0x0b6e3a, 0x0b6e3a, 0xffffff, 0x1e3a8a, 0x334155, 0xf97316, 0x111827];
const CROWD_SKIN = [0xf1c7a0, 0xe0ac69, 0xc68642, 0x8d5524, 0x5c3b1e];
const _m = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);

function buildCrowd() {
  // Fans sit in the arena's seats and face the ice (most seats are filled;
  // the upper bowl is a little emptier, like a real weeknight game)
  const spots = [];
  for (const st of arena.seats) {
    if (Math.random() < (st.upper ? 0.62 : 0.88)) {
      spots.push({
        x: st.x - st.nx * 0.02,
        y: st.y,
        z: st.z - st.nz * 0.02,
        ry: st.ry,
      });
    }
  }
  const bodies = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.42, 0.62, 0.28),
    new THREE.MeshStandardMaterial({ roughness: 0.8 }),
    spots.length
  );
  const heads = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.12, 10, 8),
    new THREE.MeshStandardMaterial({ roughness: 0.7 }),
    spots.length
  );
  const col = new THREE.Color();
  spots.forEach((p, i) => {
    p.phase = Math.random() * Math.PI * 2;
    p.q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.ry);
    bodies.setColorAt(i, col.setHex(pick(CROWD_SHIRTS)));
    heads.setColorAt(i, col.setHex(pick(CROWD_SKIN)));
  });
  bodies.visible = false;
  heads.visible = false;
  scene.add(bodies, heads);
  Object.assign(crowd, { bodies, heads, people: spots });
  updateCrowd(0, 0);
}

let crowdIdleDone = false;
function updateCrowd(t, dt) {
  const { bodies, heads, people } = crowd;
  if (!bodies || !bodies.visible) return;
  crowd.cheer = Math.max(0, crowd.cheer - dt);
  const cheering = crowd.cheer > 0;
  // Idle fans are static: rewrite their matrices once, not every frame
  if (!cheering && crowdIdleDone) return;
  crowdIdleDone = !cheering;
  const amp = cheering ? 0.16 : 0.0;
  const rate = cheering ? 10 : 0;
  people.forEach((p, i) => {
    const bob = Math.abs(Math.sin(t * rate + p.phase)) * amp;
    _pos.set(p.x, p.y + 0.55 + bob, p.z);
    bodies.setMatrixAt(i, _m.compose(_pos, p.q, _scale));
    _pos.y = p.y + 1.02 + bob;
    heads.setMatrixAt(i, _m.compose(_pos, p.q, _scale));
  });
  bodies.instanceMatrix.needsUpdate = true;
  heads.instanceMatrix.needsUpdate = true;
}

/* ---------------- Boot ---------------- */
const INTRO_HTML = `
  <p>Learn the basics on the practice rink, then take the ice against St. Bonaventure.</p>
  <ul class="controls">
    <li><b>W A S D</b> skate</li>
    <li><b>Mouse</b> look and turn</li>
    <li><b>Hold Space / Left Click</b> charge a shot, release to fire</li>
    <li><b>E</b> pass &nbsp; <b>Right Click</b> pass &nbsp; <b>F</b> poke check</li>
    <li><b>Hold Q</b> while you release a shot to lift it</li>
    <li><b>G</b> drop the gloves and fight a nearby opponent</li>
    <li>In a fight: <b>Left Click / Space</b> punch &nbsp; <b>Hold Right Click / Shift</b> block</li>
    <li><b>Shift</b> sprint &nbsp; <b>M</b> mute &nbsp; <b>Esc</b> pause</li>
  </ul>`;

function init() {
  initThree();
  buildRink();
  buildCrowd();
  buildCones();
  buildPuck();
  buildRoster('practice');
  try { arena.bakeReflection(renderer); } catch (err) { console.warn('ice reflection skipped', err); }
  bindInput();
  window.addEventListener('resize', onResize);
  showOverlay('Hockey: First Person', INTRO_HTML, 'Start Practice', startPractice);
  requestAnimationFrame(loop);
}

// Exposed for automated browser tests (start a game without playing practice)
let debugCam = null;
window.hockey = {
  startGame,
  startPractice,
  // free camera for screenshots: hockey.cam(x, y, z, yawDeg, pitchDeg) or hockey.cam(null)
  cam: (x, y, z, yaw = 0, pitch = 0) => {
    debugCam = x === null ? null : { x, y, z, yaw: (yaw * Math.PI) / 180, pitch: (pitch * Math.PI) / 180 };
  },
  skip: skipCutscene,
  // helpers for automated tests
  test: {
    state: () => ({
      cut: cut ? cut.type : null,
      t: cut ? +cut.t.toFixed(2) : 0,
      phase: game.phase,
      score: { ...game.score },
      carrier: puck.carrier ? puck.carrier.team + ':' + puck.carrier.role : null,
      me: { x: +me.x.toFixed(2), z: +me.z.toFixed(2) },
    }),
    scoreHome: () => {
      const shooter = skaters.find((x) => x.team === 'home' && !x.human);
      puck.passer = shooter;
      puck.x = RINK.goalX - 0.2; puck.z = 0; puck.y = 0;
      puck.carrier = null;
      onGoal('home');
    },
    shoot: (power = 1) => {
      if (puck.carrier !== me) givePuck(me);
      const f = dirOf(me.h);
      shootAt(me, f.x, f.z, power, 0);
    },
    teleport: (x, z, h) => { me.x = x; me.z = z; if (h !== undefined) me.h = h; },
    goalie: (i, d) => { goalies[i].drop = d; },
    swing: (kind) => { if (kind === 'shot') startSwing(me, 'shot', null, 1, 0); else startSwing(me, kind, null); },
    seek: (t) => { if (cut) cut.t = t; },
    audio: () => audio.info(),
    shake: () => +camShake.toFixed(2),
    sim: (sec) => { const n = Math.round(sec * 30); for (let i = 0; i < n; i++) simulate(1 / 30); },
    fight: (foeIdx = 0) => {
      const foes = skaters.filter((x) => x.team === 'away' && !x.box);
      const foe = foes[foeIdx] || foes[0];
      me.x = foe.x - 2.5; me.z = foe.z; me.h = 0;
      return startFight(me, foe);
    },
    fightState: () => (fight ? { stage: fight.stage, t: +fight.t.toFixed(2), a: Math.round(fight.a.fs ? fight.a.fs.hp : -1), b: Math.round(fight.b.fs ? fight.b.fs.hp : -1) } : null),
    punch: () => humanPunch(),
    setHp: (who, v) => { const f = who === 'me' ? me.fs : me.fs && me.fs.foe.fs; if (f) f.hp = v; },
    boxState: () => skaters.filter((x) => x.box).map((x) => ({ team: x.team, human: x.human, stage: x.box.stage, t: +x.box.t.toFixed(1), x: +x.x.toFixed(1), z: +x.z.toFixed(1) })),
    foeFight: () => {
      const a = skaters.find((x) => x.team === 'home' && !x.human && !x.box);
      const b = skaters.find((x) => x.team === 'away' && !x.box);
      return startFight(a, b);
    },
    ff: (sec) => { const n = Math.round(sec * 30); for (let i = 0; i < n && cut; i++) updateCutscene(1 / 30); },
    collide: () => {
      const a = skaters.find((x) => x.team === 'home' && !x.human && !x.box);
      const b = skaters.find((x) => x.team === 'away' && !x.box);
      a.x = -3; a.z = 0; a.vx = 9; a.vz = 0;
      b.x = 3; b.z = 0; b.vx = -9; b.vz = 0;
      a.hitCd = b.hitCd = 0; a.fs = b.fs = null;
      game.phase = 'play';
      return [a, b].map((x) => ({ x: +x.x.toFixed(1), vx: +x.vx.toFixed(1) }));
    },
    cdState: () => skaters.filter((x) => x.hitCd > 0).length,
    frozen: () => goalies.map((g) => +g.freeze.toFixed(2)),
  },
};

init();
