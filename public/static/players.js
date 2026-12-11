import * as THREE from 'three';

/* ======================================================================
   Player rigs: skaters, goalies and the first-person view model.

   Everything is built from boxes. Limbs are unit-length boxes that get
   stretched between two points every frame, so arms always reach the
   stick (two-bone IK) and the stick is always held by both hands.
   Poses are driven by plain numbers (see poseSkater / poseGoalie), so the
   game code never touches individual bones.
   ====================================================================== */

export const deps = { TEAMS: null, cardinalTexture: null };

const V3 = THREE.Vector3;
const UP = new V3(0, 1, 0);
const _a = new V3();
const _b = new V3();
const _c = new V3();
const _d = new V3();
const _la = new V3();
const _lb = new V3();
const _lc = new V3();
const _ld = new V3();
const _m = new THREE.Matrix4();
const SH = new V3();
const EL = new V3();
const POLE = new V3();
const HT = new V3();
const HB = new V3();
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;

/* ---------------- Shared materials and geometry ---------------- */
const matCache = new Map();
export function mat(color, extra = {}) {
  const key = color + JSON.stringify(extra);
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.05, ...extra });
    matCache.set(key, m);
  }
  return m;
}
const geoCache = new Map();
function boxGeo(w, h, d) {
  const key = `${w}|${h}|${d}`;
  let g = geoCache.get(key);
  if (!g) {
    g = new THREE.BoxGeometry(w, h, d);
    geoCache.set(key, g);
  }
  return g;
}
function mesh(geo, m, shadow = true) {
  const o = new THREE.Mesh(geo, m);
  o.castShadow = shadow;
  o.receiveShadow = true;
  return o;
}
const box = (w, h, d, m, shadow = true) => mesh(boxGeo(w, h, d), m, shadow);
const unitBox = (w, d, m, shadow = false) => mesh(boxGeo(w, 1, d), m, shadow); // 1 tall: scaled to length

/* ---------------- Limb helpers ---------------- */
// Stretch a unit-height box so it spans from a to b
function limb(o, a, b) {
  _la.subVectors(b, a);
  const len = _la.length() || 1e-4;
  o.position.addVectors(a, b).multiplyScalar(0.5);
  o.quaternion.setFromUnitVectors(UP, _la.multiplyScalar(1 / len));
  o.scale.y = len;
}

// Same, but also controls which way the flat face points (n = face normal)
function limbFace(o, a, b, n) {
  _la.subVectors(b, a);
  const len = _la.length() || 1e-4;
  _la.multiplyScalar(1 / len);
  _lb.copy(n).addScaledVector(_la, -n.dot(_la));
  if (_lb.lengthSq() < 1e-6) _lb.set(0, 0, 1);
  _lb.normalize();
  _lc.crossVectors(_la, _lb).normalize();
  _m.makeBasis(_lc, _la, _lb);
  o.quaternion.setFromRotationMatrix(_m);
  o.position.addVectors(a, b).multiplyScalar(0.5);
  o.scale.y = len;
}

// Two-bone IK: where the elbow goes so shoulder -> elbow -> hand has lengths L1, L2
function elbowFor(sh, hand, L1, L2, pole, out) {
  _ld.subVectors(hand, sh);
  const d = _ld.length() || 1e-4;
  const dc = clamp(d, Math.abs(L1 - L2) + 0.02, L1 + L2 - 0.005);
  _ld.multiplyScalar(1 / d);
  const a = (L1 * L1 - L2 * L2 + dc * dc) / (2 * dc);
  const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
  _lc.copy(pole).addScaledVector(_ld, -pole.dot(_ld));
  if (_lc.lengthSq() < 1e-6) _lc.set(0, -1, 0);
  _lc.normalize();
  return out.copy(sh).addScaledVector(_ld, a).addScaledVector(_lc, h);
}

function makeArm(parent, sleeveMat, gloveMesh, upW = 0.13, foW = 0.11) {
  const up = unitBox(upW, upW, sleeveMat);
  const fo = unitBox(foW, foW, sleeveMat);
  parent.add(up, fo, gloveMesh);
  return { up, fo, glove: gloveMesh };
}

function poseArm(arm, sh, hand, side, L1, L2) {
  POLE.set(side * 0.8, -0.7, 0.5);
  elbowFor(sh, hand, L1, L2, POLE, EL);
  limb(arm.up, sh, EL);
  limb(arm.fo, EL, hand);
  arm.glove.position.copy(hand);
  arm.glove.quaternion.copy(arm.fo.quaternion);
}

/* ======================================================================
   Stick: a rigid shaft + blade that swings about the top hand.
   yawG sweeps it around the body, liftG raises/lowers the blade.
   ====================================================================== */
export function buildStickRig(o) {
  const yawG = new THREE.Group();
  const liftG = new THREE.Group();
  yawG.add(liftG);
  const rel = new V3().subVectors(o.J, o.T); // blade joint relative to the top hand
  const dir = rel.clone().normalize();
  const shaftW = o.shaftW ?? 0.034;
  const shaft = unitBox(shaftW, shaftW, mat(o.shaftColor ?? 0x15181d, { roughness: 0.4 }), true);
  limb(shaft, dir.clone().multiplyScalar(-(o.knob ?? 0.12)), rel);
  const bl = o.bladeLen ?? 0.32;
  const bh = o.bladeH ?? 0.12;
  const blade = box(0.04, bh, bl, mat(o.bladeColor ?? 0x0f1115));
  blade.position.set(rel.x, rel.y + bh / 2 - 0.012, rel.z - bl / 2 + 0.04);
  const tape = box(shaftW * 1.6, 0.09, shaftW * 1.6, mat(0xf3f4f6));
  tape.position.copy(dir).multiplyScalar(-(o.knob ?? 0.12) + 0.03);
  liftG.add(shaft, blade, tape);
  return {
    yawG, liftG,
    pivot: o.T.clone(),
    hT: new V3(0, 0, 0),
    hB: dir.clone().multiplyScalar(o.hand2 ?? 0.42),
  };
}

// yaw sweeps the stick around the body, lift raises the blade (negative = back),
// reach pushes it forward, raiseY lifts the hands. outT/outB receive the hand
// grip points in the parent's coordinates.
function poseStick(rig, yaw, lift, reach, raiseY, yOff, outT, outB) {
  rig.yawG.position.set(0, yOff, 0);
  rig.yawG.rotation.y = yaw;
  rig.liftG.position.set(rig.pivot.x, rig.pivot.y + raiseY, rig.pivot.z - reach);
  rig.liftG.rotation.x = lift;
  rig.yawG.updateMatrix();
  rig.liftG.updateMatrix();
  outT.copy(rig.hT).applyMatrix4(rig.liftG.matrix).applyMatrix4(rig.yawG.matrix);
  outB.copy(rig.hB).applyMatrix4(rig.liftG.matrix).applyMatrix4(rig.yawG.matrix);
}

/* ======================================================================
   Skater
   ====================================================================== */
export function buildSkater(team, o = {}) {
  const { TEAMS, cardinalTexture } = deps;
  const t = TEAMS[team];
  const jersey = mat(t.jersey);
  const trim = mat(t.trim);
  const pants = mat(t.pants);
  const skin = mat(0xf1c7a0);
  const dark = mat(0x111827);
  const sleeve = mat(t.sleeve);
  const bootM = mat(0x1f2937);
  const steel = mat(0xcbd5e1, { metalness: 0.7, roughness: 0.3 });
  const g = new THREE.Group();

  // Legs: thigh pivots at the hip, shin pivots at the knee. Skate blade under the boot.
  const legs = [];
  for (const sx of [-0.13, 0.13]) {
    const hip = new THREE.Group();
    hip.position.set(sx, 0.86, 0);
    const thigh = box(0.2, 0.43, 0.24, pants);
    thigh.position.y = -0.215;
    const knee = new THREE.Group();
    knee.position.y = -0.43;
    const shin = box(0.17, 0.3, 0.21, pants);
    shin.position.y = -0.15;
    const boot = box(0.2, 0.14, 0.3, bootM);
    boot.position.set(0, -0.35, -0.03);
    const blade = box(0.03, 0.05, 0.36, steel);
    blade.position.set(0, -0.405, -0.03);
    knee.add(shin, boot, blade);
    hip.add(thigh, knee);
    g.add(hip);
    legs.push({ hip, knee });
  }

  // Upper body leans forward about the hips
  const upper = new THREE.Group();
  upper.position.set(0, 0.9, 0);
  g.add(upper);
  const Y = (y) => y - 0.9;
  const torso = box(0.5, 0.62, 0.32, jersey);
  torso.position.y = Y(1.12);
  const belt = box(0.52, 0.07, 0.33, trim);
  belt.position.y = Y(0.86);
  const band = box(0.5, 0.09, 0.02, mat(t.stripe));
  band.position.set(0, Y(1.28), -0.165);
  upper.add(torso, belt, band);
  for (const sx of [-0.31, 0.31]) {
    const pad = box(0.17, 0.13, 0.2, sleeve);
    pad.position.set(sx, Y(1.4), 0);
    upper.add(pad);
  }
  if (team === 'home') {
    const crest = new THREE.Mesh(
      new THREE.PlaneGeometry(0.34, 0.34),
      new THREE.MeshStandardMaterial({ map: cardinalTexture(), transparent: true, alphaTest: 0.5, roughness: 0.5 })
    );
    crest.position.set(0, Y(1.13), -0.166);
    crest.rotation.y = Math.PI;
    upper.add(crest);
  }
  const head = mesh(new THREE.SphereGeometry(0.14, 16, 12), skin);
  head.position.y = Y(1.62);
  const helmet = mesh(new THREE.SphereGeometry(0.165, 16, 12), jersey);
  helmet.position.y = Y(1.67);
  upper.add(head, helmet);

  // Arms (IK) in skater space, holding the stick with both hands
  const arms = [];
  for (const side of [-1, 1]) {
    arms.push(makeArm(g, sleeve, box(0.13, 0.17, 0.14, dark, false), 0.13, 0.11));
  }
  let stick = null;
  if (o.stick !== false) {
    stick = buildStickRig({ T: new V3(0.12, 1.0, -0.32), J: new V3(0.26, 0.04, -1.0), hand2: 0.3 });
    g.add(stick.yawG);
  }
  g.userData = { legs, upper, arms, stick, gloveMats: { dark, skin } };
  return g;
}

// p: { phase, speedFrac, moving, mode, yaw, lift, reach, raiseY, handL, handR, leanAdd, hideStick, bare }
// bare = gloves off (bare fists) for fights
// Returns how far the whole body must drop so the lowest skate stays on the ice.
export function poseSkater(m, p) {
  const { legs, upper, arms, stick, gloveMats } = m.userData;
  const sf = p.speedFrac || 0;
  const mv = p.moving || 0;
  let tL, tR, kL, kR, lean;
  if (p.mode === 'sit') {
    tL = tR = 1.5; kL = kR = 1.5; lean = 0.08;
  } else if (p.mode === 'stand') {
    tL = tR = 0.06; kL = kR = 0.1; lean = 0.02;
  } else {
    const A = mv * (0.1 + 0.35 * sf);
    const phL = p.phase || 0;
    const phR = phL + Math.PI;
    tL = 0.25 + 0.25 * sf + A * Math.sin(phL);
    tR = 0.25 + 0.25 * sf + A * Math.sin(phR);
    kL = 0.45 + 0.6 * sf + mv * 0.35 * (0.5 + 0.5 * Math.sin(phL));
    kR = 0.45 + 0.6 * sf + mv * 0.35 * (0.5 + 0.5 * Math.sin(phR));
    lean = 0.08 + 0.3 * sf;
  }
  lean += p.leanAdd || 0;
  legs[0].hip.rotation.x = tL;
  legs[0].knee.rotation.x = -kL;
  legs[1].hip.rotation.x = tR;
  legs[1].knee.rotation.x = -kR;
  const hL = 0.43 * Math.cos(tL) + 0.43 * Math.cos(tL - kL);
  const hR = 0.43 * Math.cos(tR) + 0.43 * Math.cos(tR - kR);
  const bodyY = Math.max(hL, hR) - 0.86;

  upper.rotation.set(-lean, p.twist || 0, 0);
  upper.updateMatrix();

  if (stick) {
    stick.yawG.visible = !p.hideStick;
    poseStick(stick, p.yaw || 0, p.lift || 0, p.reach || 0, p.raiseY || 0, -bodyY, HT, HB);
  } else {
    HT.set(-0.2, 0.8, -0.2);
    HB.set(0.2, 0.8, -0.2);
  }
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    SH.set(side * 0.31, 0.46, 0).applyMatrix4(upper.matrix);
    const target = side < 0 ? p.handL || HB : p.handR || HT;
    poseArm(arms[i], SH, target, side, 0.38, 0.42);
    if (gloveMats) arms[i].glove.material = p.bare ? gloveMats.skin : gloveMats.dark;
  }
  return bodyY;
}

/* ======================================================================
   Goalie: pads fold under the body in the butterfly
   ====================================================================== */
export function buildGoalie(team) {
  const { TEAMS } = deps;
  const t = TEAMS[team];
  const jersey = mat(t.jersey);
  const trim = mat(t.trim);
  const sleeve = mat(t.sleeve);
  const pads = mat(t.trim, { roughness: 0.55 });
  const skin = mat(0xf1c7a0);
  const boot = mat(0x1f2937);
  const g = new THREE.Group();

  const legs = [];
  for (let i = 0; i < 2; i++) {
    legs.push({
      thigh: unitBox(0.25, 0.16, pads, true),
      shin: unitBox(0.3, 0.15, pads, true),
      foot: unitBox(0.16, 0.12, boot, true),
    });
    g.add(legs[i].thigh, legs[i].shin, legs[i].foot);
  }

  const upper = new THREE.Group(); // pivots at the hips
  g.add(upper);
  const Y = (y) => y - 0.86;
  const torso = box(0.66, 0.62, 0.34, jersey);
  torso.position.y = Y(1.12);
  const belt = box(0.68, 0.07, 0.35, trim);
  belt.position.y = Y(0.86);
  const band = box(0.66, 0.09, 0.02, mat(t.stripe));
  band.position.set(0, Y(1.28), -0.175);
  const head = mesh(new THREE.SphereGeometry(0.16, 16, 12), skin);
  head.position.y = Y(1.66);
  const helmet = mesh(new THREE.SphereGeometry(0.18, 16, 12), jersey);
  helmet.position.y = Y(1.72);
  const mask = box(0.27, 0.16, 0.05, trim);
  mask.position.set(0, Y(1.63), -0.17);
  upper.add(torso, belt, band, head, helmet, mask);
  for (const sx of [-0.4, 0.4]) {
    const pad = box(0.2, 0.15, 0.24, sleeve);
    pad.position.set(sx, Y(1.4), 0);
    upper.add(pad);
  }

  const arms = [
    makeArm(g, sleeve, box(0.27, 0.22, 0.25, trim, false)), // catching glove (left)
    makeArm(g, sleeve, box(0.22, 0.28, 0.17, trim, false)), // blocker (right)
  ];
  const stick = buildStickRig({
    T: new V3(0.4, 0.98, -0.45), J: new V3(0.32, 0.03, -1.3),
    shaftW: 0.05, shaftColor: 0x6b4f2a, bladeColor: 0x6b4f2a, bladeLen: 0.5, bladeH: 0.2, hand2: 0.0,
  });
  g.add(stick.yawG);
  g.userData = { legs, upper, arms, stick };
  return g;
}

const _hip = new V3();
const _knee = new V3();
const _foot = new V3();
const _n1 = new V3();
const _n2 = new V3();
const _n3 = new V3();
const _gl = new V3();

// d: 0 = standing, 1 = full butterfly. Thighs drop forward, shins fold out along the ice.
export function poseGoalie(m, d) {
  const { legs, upper, arms, stick } = m.userData;
  const e = d * d * (3 - 2 * d);
  const drop = 0.46 * e;
  for (let i = 0; i < 2; i++) {
    const sgn = i ? 1 : -1;
    _hip.set(sgn * 0.14, 0.86 - drop, 0);
    _knee.set(lerp(sgn * 0.14, sgn * 0.24, e), lerp(0.45, 0.17, e), lerp(0, -0.2, e));
    _foot.set(lerp(sgn * 0.14, sgn * 0.7, e), lerp(0.05, 0.15, e), lerp(0, 0.04, e));
    _n1.set(0, lerp(0, 0.5, e), lerp(-1, -0.85, e));
    _n2.set(0, lerp(0, 0.75, e), lerp(-1, -0.66, e));
    limbFace(legs[i].thigh, _hip, _knee, _n1);
    // shin pad runs knee to foot, a touch longer at both ends
    _a.subVectors(_foot, _knee).normalize();
    _b.copy(_knee).addScaledVector(_a, -0.04);
    _c.copy(_foot).addScaledVector(_a, 0.05);
    limbFace(legs[i].shin, _b, _c, _n2);
    _n3.copy(_n2);
    _b.copy(_foot).addScaledVector(_a, -0.08);
    _c.copy(_foot).addScaledVector(_a, 0.1);
    limbFace(legs[i].foot, _b, _c, _n3);
  }
  upper.position.set(0, 0.86 - drop, 0);
  upper.rotation.x = -0.14 * e;
  upper.updateMatrix();

  // stick flattens onto the ice as he drops
  poseStick(stick, 0, 0.32 * e, 0, -0.4 * e, 0, HT, HB);
  SH.set(-0.4, 0.5, 0).applyMatrix4(upper.matrix);
  _gl.set(lerp(-0.62, -0.7, e), lerp(1.3, 0.92, e), lerp(-0.52, -0.6, e));
  poseArm(arms[0], SH, _gl, -1, 0.36, 0.38);
  SH.set(0.4, 0.5, 0).applyMatrix4(upper.matrix);
  poseArm(arms[1], SH, HT, 1, 0.36, 0.38);
}

/* ======================================================================
   First-person view model: forearms and the stick, attached to the camera
   ====================================================================== */
export function buildFPRig(sleeveColor) {
  const group = new THREE.Group();
  const sleeve = mat(sleeveColor);
  const stick = buildStickRig({
    T: new V3(0.22, -0.24, -0.5), J: new V3(0.26, -1.56, -1.0),
    shaftW: 0.045, hand2: 0.4,
  });
  group.add(stick.yawG);
  const gloveDark = mat(0x14171c);
  const gloveSkin = mat(0xf1c7a0);
  const glove = () => box(0.17, 0.2, 0.18, gloveDark, false);
  const arms = [makeArm(group, sleeve, glove(), 0.16, 0.14), makeArm(group, sleeve, glove(), 0.16, 0.14)];
  group.traverse((o) => { o.castShadow = false; o.receiveShadow = false; });
  return { group, stick, arms, gloveDark, gloveSkin };
}

// The rig sits at eye height, turned with the body (not the head pitch), so the
// blade stays on the ice when you look down. Left hand = lower grip, right = top.
export function poseFPRig(fp, yaw, lift, reach, raiseY, twist = 0) {
  fp.stick.yawG.visible = true;
  fp.arms[0].glove.material = fp.arms[1].glove.material = fp.gloveDark;
  poseStick(fp.stick, yaw, lift, reach, raiseY, 0, HT, HB);
  const cs = Math.cos(twist);
  const sn = Math.sin(twist);
  poseArm(fp.arms[0], SH.set(-0.26 * cs - 0.1 * sn, -0.32, 0.1 * cs - 0.26 * sn), HB, -1, 0.6, 0.62);
  poseArm(fp.arms[1], SH.set(0.26 * cs - 0.1 * sn, -0.32, 0.1 * cs + 0.26 * sn), HT, 1, 0.6, 0.62);
}

// Fight view: stick put away, bare fists. hl / hr are the fist positions relative to the eyes
// (x right, y up, -z forward).
export function poseFPFists(fp, hl, hr) {
  fp.stick.yawG.visible = false;
  fp.arms[0].glove.material = fp.arms[1].glove.material = fp.gloveSkin;
  poseArm(fp.arms[0], SH.set(-0.26, -0.32, 0.1), hl, -1, 0.6, 0.62);
  poseArm(fp.arms[1], SH.set(0.26, -0.32, 0.1), hr, 1, 0.6, 0.62);
}
