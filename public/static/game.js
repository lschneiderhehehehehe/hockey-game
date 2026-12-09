import * as THREE from 'three';
// Resolved through the import map in the page <head> (see src/renderer.tsx)
import { buildArena, roundedHalf } from './arena.js?v=10';

/* ======================================================================
   First-person hockey
   Part 1: Practice rink (skating cones, stickhandling, passing, shooting)
   Part 2: Game vs ST. BONAVENTURE (3 periods)
   ====================================================================== */

/* ---------------- Constants ---------------- */
// Full-size sheet with rounded corners: 76 m x 34 m (an NHL rink is 61 x 26).
// goalX is the goal line, 4 m out from the end boards so skaters can go behind the net.
const RINK = { hx: 38, hz: 17, r: 9, goalX: 34, mouth: 1.1, blueX: 13 };
const NET_DEPTH = 1.15;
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

/* ---------------- State ---------------- */
let renderer, scene, camera, fpStick;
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

  // Stick held in the first-person view
  fpStick = new THREE.Group();
  const shaft = mk(new THREE.BoxGeometry(0.04, 0.04, 1.3), M(0x6b4f2a));
  shaft.position.set(0, 0, -0.6);
  const blade = mk(new THREE.BoxGeometry(0.06, 0.25, 0.35), M(0x111111));
  blade.position.set(0, -0.12, -1.25);
  const glove = mk(new THREE.BoxGeometry(0.16, 0.16, 0.18), M(TEAMS.home.trim));
  glove.position.set(0, 0, -0.1);
  // Red jersey sleeve running back toward the shoulder, so your team color shows
  const sleeve = mk(new THREE.BoxGeometry(0.2, 0.2, 0.5), M(TEAMS.home.sleeve));
  sleeve.position.set(0, -0.02, 0.25);
  fpStick.add(shaft, blade, glove, sleeve);
  fpStick.position.set(0.28, -0.36, -0.45);
  fpStick.rotation.set(-0.2, -0.05, 0.1);
  camera.add(fpStick);

  // Skates: visible when you look down at the ice (camera is 1.6 above the ice)
  for (const sx of [-0.14, 0.14]) {
    const sk = new THREE.Group();
    const boot = mk(new THREE.BoxGeometry(0.2, 0.22, 0.32), M(0x1f2937));
    boot.position.set(0, -1.45, 0);
    const blade = mk(new THREE.BoxGeometry(0.03, 0.04, 0.4), M(0xcbd5e1, { metalness: 0.7, roughness: 0.3 }));
    blade.position.set(0, -1.58, 0);
    sk.add(boot, blade);
    sk.position.set(sx, 0, -0.55);
    camera.add(sk);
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
    const post = mk(new THREE.CylinderGeometry(0.035, 0.035, 1.2, 10), red);
    post.position.set(x, 0.6, z);
    scene.add(post);
  }
  const bar = mk(new THREE.CylinderGeometry(0.035, 0.035, RINK.mouth * 2, 10), red);
  bar.rotation.x = Math.PI / 2;
  bar.position.set(x, 1.2, 0);
  scene.add(bar);
  const net = new THREE.Mesh(
    new THREE.BoxGeometry(NET_DEPTH, 1.2, RINK.mouth * 2, 6, 4, 8),
    new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.45 })
  );
  net.position.set(x + sx * NET_DEPTH / 2, 0.6, 0);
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

function buildSkaterMesh(team, isGoalie) {
  const t = TEAMS[team];
  const jersey = M(t.jersey);
  const trim = M(t.trim);
  const pants = M(t.pants);
  const skin = M(0xf1c7a0);
  const dark = M(0x111827);
  const g = new THREE.Group();

  // Each leg pivots at the hip so strides swing forward and back. Skates are a
  // black boot with a steel blade underneath.
  const bootMat = M(0x1f2937);
  const steel = M(0xcbd5e1, { metalness: 0.7, roughness: 0.3 });
  const legs = [];
  for (const sx of [-0.13, 0.13]) {
    const hip = new THREE.Group();
    hip.position.set(sx, 0.86, 0);
    const legPants = mk(new THREE.BoxGeometry(0.2, 0.62, 0.24), pants);
    legPants.position.y = -0.31;
    const boot = mk(new THREE.BoxGeometry(0.22, 0.2, 0.3), bootMat);
    boot.position.y = -0.72;
    const blade = mk(new THREE.BoxGeometry(0.03, 0.04, 0.36), steel);
    blade.position.y = -0.84;
    hip.add(legPants, boot, blade);
    g.add(hip);
    legs.push(hip);
  }

  const torso = mk(new THREE.BoxGeometry(isGoalie ? 0.62 : 0.5, 0.62, 0.32), jersey);
  torso.position.y = 1.12;
  const belt = mk(new THREE.BoxGeometry(isGoalie ? 0.64 : 0.52, 0.07, 0.33), trim);
  belt.position.y = 0.86;
  g.add(torso, belt);
  // Chest stripe in the team's stripe color
  const band = mk(new THREE.BoxGeometry(isGoalie ? 0.64 : 0.5, 0.09, 0.02), M(t.stripe));
  band.position.set(0, 1.28, -0.165);
  g.add(band);
  if (team === 'home') {
    // Cardinal crest on the chest (front of the skater is -z)
    const crest = new THREE.Mesh(
      new THREE.PlaneGeometry(0.34, 0.34),
      new THREE.MeshStandardMaterial({ map: cardinalTexture(), transparent: true, alphaTest: 0.5, roughness: 0.5 })
    );
    crest.position.set(0, 1.13, -0.166);
    crest.rotation.y = Math.PI;
    g.add(crest);
  }

  for (const sx of [-0.34, 0.34]) {
    const arm = mk(new THREE.BoxGeometry(0.15, 0.6, 0.15), M(t.sleeve));
    arm.position.set(sx, 1.1, 0);
    g.add(arm);
  }

  const head = mk(new THREE.SphereGeometry(0.14, 16, 12), skin);
  head.position.y = 1.62;
  const helmet = mk(new THREE.SphereGeometry(0.165, 16, 12), jersey);
  helmet.position.y = 1.67;
  g.add(head, helmet);

  if (!isGoalie) {
    const shaft = mk(new THREE.BoxGeometry(0.035, 0.035, 1.3), dark);
    shaft.position.set(0.25, 0.5, -0.75);
    const blade = mk(new THREE.BoxGeometry(0.05, 0.22, 0.3), dark);
    blade.position.set(0.25, 0.12, -1.3);
    g.add(shaft, blade);
  }

  g.userData = { legs };
  return g;
}

// Goalie: leg pads that fan out flat in the butterfly, a stick on the ice in front,
// and a catching glove and blocker. Only the upper body drops on butterfly.
function buildGoalieMesh(team) {
  const t = TEAMS[team];
  const jersey = M(t.jersey);
  const trim = M(t.trim);
  const sleeve = M(t.sleeve);
  const pads = M(t.trim);
  const skin = M(0xf1c7a0);
  const wood = M(0x6b4f2a);
  const g = new THREE.Group();
  const root = new THREE.Group(); // upper body
  g.add(root);

  const legs = [];
  for (const sx of [-0.14, 0.14]) {
    const hip = new THREE.Group();
    hip.position.set(sx, 0.86, 0);
    const pad = mk(new THREE.BoxGeometry(0.26, 0.86, 0.46), pads);
    pad.position.y = -0.43;
    hip.add(pad);
    g.add(hip);
    legs.push(hip);
  }

  const torso = mk(new THREE.BoxGeometry(0.66, 0.62, 0.34), jersey);
  torso.position.y = 1.12;
  const belt = mk(new THREE.BoxGeometry(0.68, 0.07, 0.35), trim);
  belt.position.y = 0.86;
  const band = mk(new THREE.BoxGeometry(0.66, 0.09, 0.02), M(t.stripe));
  band.position.set(0, 1.28, -0.175);
  root.add(torso, belt, band);

  for (const sx of [-0.42, 0.42]) {
    const arm = mk(new THREE.BoxGeometry(0.2, 0.55, 0.2), sleeve);
    arm.position.set(sx, 1.1, -0.1);
    arm.rotation.x = -0.5;
    root.add(arm);
  }
  const catchGlove = mk(new THREE.BoxGeometry(0.24, 0.22, 0.24), pads);
  catchGlove.position.set(-0.46, 1.35, -0.3);
  const blocker = mk(new THREE.BoxGeometry(0.22, 0.2, 0.26), pads);
  blocker.position.set(0.44, 0.92, -0.45);
  root.add(catchGlove, blocker);

  const head = mk(new THREE.SphereGeometry(0.16, 16, 12), skin);
  head.position.y = 1.66;
  const helmet = mk(new THREE.SphereGeometry(0.18, 16, 12), jersey);
  helmet.position.y = 1.72;
  const mask = mk(new THREE.BoxGeometry(0.26, 0.14, 0.05), trim);
  mask.position.set(0, 1.62, -0.17);
  root.add(head, helmet, mask);

  // Goalie stick lies on the ice in front of the pads
  const stick = new THREE.Group();
  const shaft = mk(new THREE.BoxGeometry(0.05, 0.05, 1.5), wood);
  shaft.position.set(0.3, 0.03, -0.75);
  const blade = mk(new THREE.BoxGeometry(0.06, 0.22, 0.45), wood);
  blade.position.set(0.3, 0.11, -1.5);
  stick.add(shaft, blade);
  g.add(stick);

  g.userData = { root, legs };
  return g;
}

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
    saveP: opts.saveP ?? 0.7,
    drop: 0,          // goalie butterfly amount, 0 = standing, 1 = full butterfly
    ...skillOf(!!opts.human),
    mesh: opts.goalie ? buildGoalieMesh(team) : buildSkaterMesh(team, false),
  };
  s.mesh.visible = !s.human; // the human sees through their own eyes
  scene.add(s.mesh);
  placeAtSpot(s);
  return s;
}

function placeAtSpot(s) {
  const att = TEAMS[s.team].attack;
  if (s.practicePartner) {
    s.x = PARTNER_SPOT.x;
    s.z = PARTNER_SPOT.z;
  } else if (s.isGoalie) {
    s.x = -att * GOALIE_X;
    s.z = 0;
  } else {
    const [fx, fz] = SPOTS[s.role];
    s.x = att * fx;
    s.z = fz;
  }
  s.h = att > 0 ? 0 : Math.PI;
  s.vx = 0;
  s.vz = 0;
  s.carryT = 0;
  s.cool = 0;
}

function buildRoster(mode) {
  for (const s of [...skaters, ...goalies]) scene.remove(s.mesh);
  skaters.length = 0;
  goalies.length = 0;

  me = makeEntity('home', 'C', { human: true });
  skaters.push(me);

  if (mode === 'practice') {
    partner = makeEntity('home', 'W1', { partner: true });
    skaters.push(partner);
    goalies.push(makeEntity('away', 'G', { goalie: true, saveP: 0.5 }));
  } else {
    partner = null;
    for (const r of ['W1', 'W2', 'D1', 'D2']) skaters.push(makeEntity('home', r));
    for (const r of ['C', 'W1', 'W2', 'D1', 'D2']) skaters.push(makeEntity('away', r));
    goalies.push(makeEntity('home', 'G', { goalie: true }));
    goalies.push(makeEntity('away', 'G', { goalie: true }));
  }
  for (const c of cones) c.group.visible = mode === 'practice';
  if (crowd.bodies) crowd.bodies.visible = crowd.heads.visible = mode === 'game';
}

function faceoff() {
  for (const s of skaters) placeAtSpot(s);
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
  const tz = clamp(puck.z * 0.5, -1.4, 1.4);
  g.z += clamp(tz - g.z, -4.5 * dt, 4.5 * dt);
  // Butterfly: drop to the ice as the puck nears the crease
  const gap = Math.abs(puck.x - g.x);
  const want = gap < 12 ? clamp((12 - gap) / 6, 0, 1) : 0;
  g.drop = (g.drop || 0) + clamp(want - (g.drop || 0), -4 * dt, 4 * dt);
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
    if (o.team !== m.team) best = Math.min(best, dist(o, m));
  }
  return best;
}

function nearestEnemy(s) {
  let best = { o: null, d: Infinity };
  for (const o of [...skaters, ...goalies]) {
    if (o.team === s.team) continue;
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
    if (s.carryT >= s.decideT) {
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
  const mates = skaters.filter((m) => m.team === s.team && !m.human);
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

function separate() {
  for (let i = 0; i < skaters.length; i++) {
    for (let j = i + 1; j < skaters.length; j++) {
      const a = skaters[i];
      const b = skaters[j];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const d = Math.hypot(dx, dz);
      if (d > 0 && d < 0.9) {
        const push = (0.9 - d) / 2;
        const ux = dx / d;
        const uz = dz / d;
        a.x -= ux * push; a.z -= uz * push;
        b.x += ux * push; b.z += uz * push;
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
}

function passTo(s, tx, tz) {
  const dx = tx - puck.x;
  const dz = tz - puck.z;
  const d = Math.hypot(dx, dz) || 1;
  const v = clamp(d * ICE_FRICTION * 1.3, 6, 22);
  releasePuck(s, (dx / d) * v, (dz / d) * v);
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
  let bd = 1.2;
  for (const s of skaters) {
    if (s.cool > 0) continue;
    const d = dist(s, puck);
    if (d < bd) { bd = d; best = s; }
  }
  if (best) givePuck(best);
}

function checkSteal(dt) {
  const c = puck.carrier;
  if (!c) return;
  for (const s of skaters) {
    if (s.team === c.team || s.human) continue;
    // Computer carriers hang on to the puck better than the human does
    if (dist(s, c) < 1.2 && Math.random() < (c.human ? 0.35 : 0.22) * dt) {
      transfer(s);
      return;
    }
  }
}

function pokeCheck() {
  if (!playable() || me.pokeCd > 0) return;
  me.pokeCd = 0.9;
  const c = puck.carrier;
  if (!c || c.team === me.team) return;
  if (dist(me, c) < 2.0 && Math.random() < 0.55) transfer(me);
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
  shootAt(s, dx / d, dz / d, rand(0.6, 1), d > 14 && Math.random() < 0.4 ? 1 : 0);
  return true;
}

function tryPass(s) {
  const att = TEAMS[s.team].attack;
  let best = null;
  let bestScore = -Infinity;
  for (const m of skaters) {
    if (m === s || m.team !== s.team) continue;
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
    if (m === me || m.team !== me.team) continue;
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
    puck.x = c.x + f.x * 0.85;
    puck.z = c.z + f.z * 0.85;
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
    if (Math.abs(zc) < RINK.mouth && puck.y < 1.1) {
      onGoal(sx > 0 ? 'home' : 'away');
      return;
    }
  }

  // The net frame is solid from the back and sides
  if (puck.y < 1.2) {
    const hit = pushOutOfNet(puck, 0);
    if (hit) {
      const vn = puck.vx * hit.nx + puck.vz * hit.nz;
      if (vn < 0) { puck.vx -= 1.3 * vn * hit.nx; puck.vz -= 1.3 * vn * hit.nz; }
    }
  }

  // Boards, including the rounded corners: bounce with some energy loss
  const wall = constrainToRink(puck, BOARD_PAD_PUCK);
  if (wall) {
    const vn = puck.vx * wall.nx + puck.vz * wall.nz;
    if (vn > 0) {
      puck.vx -= 1.55 * vn * wall.nx;
      puck.vz -= 1.55 * vn * wall.nz;
    }
  }

  // Goalie saves: roll once per approach
  for (const g of goalies) {
    if (g.cool > 0 || Math.sign(puck.vx) !== Math.sign(g.x)) continue;
    if (Math.abs(puck.x - g.x) < 1.6 && Math.abs(puck.z - g.z) < 1.2 && puck.y < 1.2) {
      g.cool = 0.6;
      if (Math.random() < g.saveP) {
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
  if (game.mode === 'practice') {
    game.goals++;
    game.phaseT = 1.2;
    showBanner('GOAL!', 1.2);
  } else {
    game.score[team]++;
    crowd.cheer = 3.5;
    game.phaseT = 2.4;
    showBanner(`GOAL! ${TEAMS[team].name}`, 2.2);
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
  buildRoster('game');
  faceoff();
  beginSession('GAME');
  showBanner('vs ST. BONAVENTURE', 2.5);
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
  return running && !paused && !modalOpen && document.pointerLockElement === renderer.domElement;
}

function requestLock() {
  if (!renderer) return;
  const p = renderer.domElement.requestPointerLock();
  if (p && p.catch) p.catch(() => {});
}

function startCharge() {
  if (playable()) charging = true;
}

function releaseCharge() {
  if (!charging) return;
  charging = false;
  if (playable() && puck.carrier === me) {
    const f = dirOf(me.h);
    shootAt(me, f.x, f.z, Math.max(0.12, charge), keys.q ? 1 : 0);
  }
  charge = 0;
}

function bindInput() {
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space') e.preventDefault();
    switch (e.code) {
      case 'KeyW': keys.w = true; break;
      case 'KeyA': keys.a = true; break;
      case 'KeyS': keys.s = true; break;
      case 'KeyD': keys.d = true; break;
      case 'ShiftLeft':
      case 'ShiftRight': keys.shift = true; break;
      case 'Space': if (!e.repeat) startCharge(); break;
      case 'KeyE': if (!e.repeat) humanPass(); break;
      case 'KeyF': if (!e.repeat) pokeCheck(); break;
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
    if (!document.pointerLockElement && running && !modalOpen) {
      requestLock();
      return;
    }
    if (e.button === 0) startCharge();
    if (e.button === 2 && playable()) humanPass();
  });
  document.addEventListener('mouseup', (e) => {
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
// Skating animation: the faster a skater goes, the wider each leg swings, so
// strides get longer as speed builds. Standing still gives short, flat legs.
function animateSkater(s) {
  const sp = Math.hypot(s.vx, s.vz);
  const speedFrac = clamp(sp / 12, 0, 1);
  const moving = clamp((sp - 0.5) / 4, 0, 1);
  const amp = moving * (0.12 + 0.4 * speedFrac); // swing in radians = stride length
  s.phase = (s.phase || 0) + frameDt * (3 + 3 * speedFrac) * moving;
  s.amp = amp;
  const swing = Math.sin(s.phase) * amp;
  const [left, right] = s.mesh.userData.legs;
  left.rotation.x = swing;
  right.rotation.x = -swing;
  // Lower the body as the stride opens so the blades stay on the ice
  s.mesh.position.set(s.x, -(1 - Math.cos(amp)) * 0.86, s.z);
  // Lean into lateral motion (carving)
  s.mesh.rotation.set(0, faceRot(s.h), clamp(-(s.vs || 0) * 0.03, -0.3, 0.3));
}

// Goalie pose: pads fan out flat and the upper body drops as the puck gets close
function animateGoalie(g) {
  const { root, legs } = g.mesh.userData;
  const d = g.drop || 0;
  g.mesh.position.set(g.x, 0, g.z);
  g.mesh.rotation.set(0, faceRot(g.h), 0);
  root.position.y = -0.45 * d;
  legs[0].rotation.z = -1.45 * d;
  legs[1].rotation.z = 1.45 * d;
}

function syncMeshes() {
  for (const s of skaters) animateSkater(s);
  for (const g of goalies) animateGoalie(g);
  puck.mesh.position.set(puck.x, puck.y + 0.025, puck.z);
  const sp = Math.hypot(me.vx, me.vz);
  const phase = me.phase || 0;
  const bob = Math.abs(Math.sin(phase * 2)) * 0.03 * clamp(sp / 12, 0, 1);
  camera.position.set(me.x, EYE_HEIGHT + bob, me.z);
  camera.rotation.set(pitch, faceRot(me.h), clamp((me.vs || 0) * 0.006, -0.06, 0.06));
  // First-person skates step forward and back with each stride
  const swing = Math.sin(phase) * (me.amp || 0) * 0.8;
  fpSkates[0].position.z = -0.55 - swing;
  fpSkates[1].position.z = -0.55 + swing;
}

function simulate(dt) {
  for (const s of skaters) {
    s.cool = Math.max(0, s.cool - dt);
    s.pokeCd = Math.max(0, s.pokeCd - dt);
  }
  for (const g of goalies) g.cool = Math.max(0, g.cool - dt);

  updatePhases(dt);
  const frozen = game.phase !== 'play';

  for (const s of skaters) {
    if (frozen) {
      s.vx = 0;
      s.vz = 0;
      continue;
    }
    if (s.human) updateHuman(s, dt);
    else if (game.mode === 'practice') updatePartner(s, dt);
    else updateAI(s, dt);
  }
  for (const g of goalies) updateGoalie(g, dt);
  separate();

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
  if (running && !paused) simulate(dt);
  frameDt = dt;
  syncMeshes();
  if (debugCam) {
    camera.position.set(debugCam.x, debugCam.y, debugCam.z);
    camera.rotation.set(debugCam.pitch, debugCam.yaw, 0);
  }
  updateCrowd(now / 1000, dt);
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
    <li><b>Shift</b> sprint &nbsp; <b>Esc</b> pause</li>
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
};

init();
