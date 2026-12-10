import * as THREE from 'three';

/* ======================================================================
   Arena: everything around the ice. Rounded-corner boards and glass, a
   two-level seating bowl, concrete walls, a steel-truss barrel-vault roof
   with hanging lights, a center-hung scoreboard, banners and signage.
   All geometry is built once at start-up.
   ====================================================================== */

/* ---------------- Rounded-rectangle helpers ---------------- */
// Half-width (z) of a rounded rectangle at a given x
export function roundedHalf(x, hx, hz, r) {
  const ax = Math.abs(x);
  const cx = hx - r;
  if (ax <= cx) return hz;
  const dx = ax - cx;
  if (dx >= r) return hz - r;
  return hz - r + Math.sqrt(r * r - dx * dx);
}

// Topology (point counts) for a loop around the rink. Using the same counts for
// every offset keeps points aligned so two loops can be joined into a strip.
function topoFor(hx, hz, r, d, spacing) {
  const R = r + d;
  return {
    nx: Math.max(2, Math.ceil((2 * (hx - r)) / spacing)),
    nz: Math.max(2, Math.ceil((2 * (hz - r)) / spacing)),
    na: Math.max(4, Math.ceil((Math.PI / 2 * R) / spacing)),
  };
}

// Points around the rounded rectangle offset outward by d. Each point carries the
// outward normal. The last point repeats the first so the loop closes.
function loopPts(hx, hz, r, d, topo, y = 0) {
  const R = r + d;
  const X = hx - r;
  const Z = hz - r;
  const pts = [];
  const push = (x, z, nx, nz) => pts.push({ x, y, z, nx, nz });
  for (let i = 0; i < topo.nz; i++) push(X + R, -Z + (2 * Z * i) / topo.nz, 1, 0);
  for (let i = 0; i < topo.na; i++) {
    const a = (i / topo.na) * (Math.PI / 2);
    push(X + R * Math.cos(a), Z + R * Math.sin(a), Math.cos(a), Math.sin(a));
  }
  for (let i = 0; i < topo.nx; i++) push(X - (2 * X * i) / topo.nx, Z + R, 0, 1);
  for (let i = 0; i < topo.na; i++) {
    const a = Math.PI / 2 + (i / topo.na) * (Math.PI / 2);
    push(-X + R * Math.cos(a), Z + R * Math.sin(a), Math.cos(a), Math.sin(a));
  }
  for (let i = 0; i < topo.nz; i++) push(-(X + R), Z - (2 * Z * i) / topo.nz, -1, 0);
  for (let i = 0; i < topo.na; i++) {
    const a = Math.PI + (i / topo.na) * (Math.PI / 2);
    push(-X + R * Math.cos(a), -Z + R * Math.sin(a), Math.cos(a), Math.sin(a));
  }
  for (let i = 0; i < topo.nx; i++) push(-X + (2 * X * i) / topo.nx, -(Z + R), 0, -1);
  for (let i = 0; i < topo.na; i++) {
    const a = Math.PI * 1.5 + (i / topo.na) * (Math.PI / 2);
    push(X + R * Math.cos(a), -Z + R * Math.sin(a), Math.cos(a), Math.sin(a));
  }
  pts.push({ ...pts[0] });
  return pts;
}

/* ---------------- Geometry accumulator ---------------- */
// Collects strips (quads running between two matching loops) into one mesh.
class Acc {
  constructor() {
    this.pos = [];
    this.uv = [];
    this.idx = [];
    this.n = 0;
  }

  // A and B are loops of equal length. uvf(s, p, isB) returns [u, v].
  // hint is the direction the visible face should point at the first segment.
  strip(A, B, uvf, hint, skip) {
    const n = A.length;
    const S = [0];
    for (let i = 1; i < n; i++) S.push(S[i - 1] + Math.hypot(A[i].x - A[i - 1].x, A[i].z - A[i - 1].z));
    const base = this.n;
    for (let i = 0; i < n; i++) {
      for (const isB of [false, true]) {
        const p = (isB ? B : A)[i];
        this.pos.push(p.x, p.y, p.z);
        const uv = uvf(S[i], p, isB);
        this.uv.push(uv[0], uv[1]);
      }
    }
    this.n += 2 * n;
    let flip = false;
    for (let i = 0; i < n - 1; i++) {
      const e1 = new THREE.Vector3(A[i + 1].x - A[i].x, A[i + 1].y - A[i].y, A[i + 1].z - A[i].z);
      const e2 = new THREE.Vector3(B[i].x - A[i].x, B[i].y - A[i].y, B[i].z - A[i].z);
      const nrm = e1.cross(e2);
      if (nrm.lengthSq() > 1e-10) {
        flip = nrm.dot(hint) < 0;
        break;
      }
    }
    for (let i = 0; i < n - 1; i++) {
      if (skip && skip(A[i], A[i + 1])) continue;
      const a0 = base + 2 * i;
      const b0 = a0 + 1;
      const a1 = a0 + 2;
      const b1 = a0 + 3;
      if (flip) this.idx.push(a0, b1, a1, a0, b0, b1);
      else this.idx.push(a0, a1, b1, a0, b1, b0);
    }
    return S[n - 1];
  }

  mesh(material, { cast = false, receive = true } = {}) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, material);
    m.castShadow = cast;
    m.receiveShadow = receive;
    return m;
  }
}

/* ---------------- Canvas textures ---------------- */
function canvasTex(w, h, draw, { repeat = false, aniso = 4, srgb = true } = {}) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

const std = (color, extra = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.05, ...extra });

function iceTexture(aniso) {
  return canvasTex(2048, 1024, (g, w, h) => {
    g.fillStyle = '#e8f3fa';
    g.fillRect(0, 0, w, h);
    // soft cloudy variation
    for (let i = 0; i < 160; i++) {
      const x = Math.random() * w;
      const y = Math.random() * h;
      const rad = 60 + Math.random() * 200;
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      const blue = Math.random() < 0.5;
      gr.addColorStop(0, blue ? 'rgba(170,205,230,0.12)' : 'rgba(255,255,255,0.18)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    // skate scratches
    g.lineCap = 'round';
    for (let i = 0; i < 520; i++) {
      const x = Math.random() * w;
      const y = Math.random() * h;
      const len = 80 + Math.random() * 420;
      const a = Math.random() * Math.PI * 2;
      const bend = (Math.random() - 0.5) * 160;
      g.strokeStyle = Math.random() < 0.7 ? 'rgba(255,255,255,0.35)' : 'rgba(120,160,190,0.20)';
      g.lineWidth = 0.6 + Math.random() * 1.4;
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(x + Math.cos(a) * len * 0.5 + bend * Math.sin(a), y + Math.sin(a) * len * 0.5 - bend * Math.cos(a), x + Math.cos(a) * len, y + Math.sin(a) * len);
      g.stroke();
    }
  }, { aniso });
}

const AD_PANELS = [
  { bg: '#c8102e', fg: '#ffffff', t: 'CARDINALS HOCKEY' },
  { bg: '#0b6e3a', fg: '#f2b705', t: 'ST. BONAVENTURE' },
  { bg: '#1d4ed8', fg: '#ffffff', t: 'POWER SKATE' },
  { bg: '#111827', fg: '#fbbf24', t: 'NORTHSIDE DINER' },
  { bg: '#0891b2', fg: '#ffffff', t: 'ICE ZONE' },
  { bg: '#f8fafc', fg: '#b91c1c', t: 'RINKSIDE GRILL' },
  { bg: '#7c3aed', fg: '#ffffff', t: 'FAST BREAK' },
  { bg: '#f59e0b', fg: '#111827', t: 'VALLEY SPORTS' },
];

// 2048 x 128 px covers ~17 m x 1.07 m of boards (120 px per metre both ways),
// so lettering keeps its natural proportions.
function boardTexture(aniso) {
  return canvasTex(2048, 128, (g, w, h) => {
    g.fillStyle = '#eef0f3';
    g.fillRect(0, 0, w, h);
    const pw = w / AD_PANELS.length;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    AD_PANELS.forEach((p, i) => {
      const x = i * pw;
      g.fillStyle = p.bg;
      g.fillRect(x + 6, 8, pw - 12, h - 30);
      g.fillStyle = p.fg;
      const lines = p.t.split(' ');
      let size = 44;
      g.font = `bold ${size}px Arial, Helvetica, sans-serif`;
      while (size > 14 && Math.max(...lines.map((l) => g.measureText(l).width)) > pw - 36) {
        size -= 2;
        g.font = `bold ${size}px Arial, Helvetica, sans-serif`;
      }
      const cy = 8 + (h - 30) / 2;
      lines.forEach((l, li) => g.fillText(l, x + pw / 2, cy + (li - (lines.length - 1) / 2) * (size + 4)));
    });
    // kick plate along the bottom
    g.fillStyle = '#1f2937';
    g.fillRect(0, h - 18, w, 18);
    g.fillStyle = '#facc15';
    g.fillRect(0, h - 21, w, 3);
  }, { repeat: true, aniso });
}

function wallTexture(aniso) {
  return canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#7c828d';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = '#656b76';
    g.lineWidth = 3;
    for (let y = 0; y < h; y += 64) {
      g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
      const off = (y / 64) % 2 ? 64 : 0;
      for (let x = off; x < w + 64; x += 128) {
        g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 64); g.stroke();
      }
    }
    for (let i = 0; i < 400; i++) {
      g.fillStyle = `rgba(0,0,0,${Math.random() * 0.05})`;
      g.fillRect(Math.random() * w, Math.random() * h, 6 + Math.random() * 20, 4);
    }
  }, { repeat: true, aniso });
}

function deckTexture(aniso) {
  return canvasTex(64, 64, (g, w, h) => {
    g.fillStyle = '#b9bfc9';
    g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 16) {
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.fillRect(x, 0, 3, h);
      g.fillStyle = 'rgba(255,255,255,0.18)';
      g.fillRect(x + 3, 0, 2, h);
    }
  }, { repeat: true, aniso });
}

function netTexture(color = '#191919') {
  return canvasTex(32, 32, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.strokeStyle = color;
    g.lineWidth = 4;
    g.strokeRect(0, 0, w, h);
  }, { repeat: true, srgb: true });
}

function glowTexture() {
  return canvasTex(128, 128, (g, w, h) => {
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,244,214,0.9)');
    gr.addColorStop(0.25, 'rgba(255,236,190,0.35)');
    gr.addColorStop(1, 'rgba(255,230,170,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
  });
}

function bannerTexture(number, field, trim) {
  return canvasTex(128, 192, (g, w, h) => {
    g.fillStyle = field;
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(w, 0); g.lineTo(w, h - 28); g.lineTo(w / 2, h); g.lineTo(0, h - 28);
    g.closePath(); g.fill();
    g.strokeStyle = trim; g.lineWidth = 6;
    g.beginPath();
    g.moveTo(8, 8); g.lineTo(w - 8, 8); g.lineTo(w - 8, h - 40); g.lineTo(w / 2, h - 12); g.lineTo(8, h - 40);
    g.closePath(); g.stroke();
    g.fillStyle = trim;
    g.font = 'bold 22px Arial';
    g.textAlign = 'center';
    g.fillText('CARDINALS', w / 2, 40);
    g.font = 'bold 78px Arial';
    g.fillText(number, w / 2, 118);
  });
}

function exitTexture() {
  return canvasTex(128, 48, (g, w, h) => {
    g.fillStyle = '#064e2b';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#d1fae5';
    g.font = 'bold 34px Arial';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('EXIT', w / 2, h / 2 + 2);
  });
}

function ribbonTexture() {
  return canvasTex(2048, 90, (g, w, h) => {
    g.fillStyle = '#05070b';
    g.fillRect(0, 0, w, h);
    g.font = 'bold 50px "Courier New", monospace';
    g.textBaseline = 'middle';
    const msg = 'GO CARDINALS   *   DEFENSE   *   MAKE SOME NOISE   *   LET\'S GO RED   *   ';
    let x = 10;
    let i = 0;
    while (x < w) {
      g.fillStyle = i % 2 ? '#ff4b3a' : '#ffb21f';
      g.fillText(msg, x, h / 2 + 2);
      x += g.measureText(msg).width;
      i++;
    }
    // LED dot grid
    g.fillStyle = 'rgba(0,0,0,0.55)';
    for (let y = 0; y < h; y += 4) g.fillRect(0, y, w, 1);
    for (let x2 = 0; x2 < w; x2 += 4) g.fillRect(x2, 0, 1, h);
  }, { repeat: true });
}

/* ---------------- Scoreboard (redrawn when the numbers change) ---------------- */
function makeScoreboard() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const g = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  let key = '';
  const set = (s) => {
    const k = JSON.stringify(s);
    if (k === key) return;
    key = k;
    g.fillStyle = '#06080d';
    g.fillRect(0, 0, 1024, 512);
    // team header bars
    g.fillStyle = '#c8102e';
    g.fillRect(14, 14, 316, 74);
    g.fillStyle = '#0b6e3a';
    g.fillRect(694, 14, 316, 74);
    g.fillStyle = '#ffffff';
    g.font = 'bold 40px Arial';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('CARDINALS', 172, 52);
    g.fillStyle = '#f2b705';
    g.font = 'bold 30px Arial';
    g.fillText('ST. BONAVENTURE', 852, 52);
    // scores
    g.font = 'bold 230px "Courier New", monospace';
    g.fillStyle = '#ffb21f';
    g.fillText(String(s.home).padStart(2, ' '), 172, 270);
    g.fillText(String(s.away).padStart(2, ' '), 852, 270);
    // center panel
    g.fillStyle = '#9ca3af';
    g.font = 'bold 36px Arial';
    g.fillText(s.label || 'PERIOD', 512, 56);
    g.fillStyle = '#ffb21f';
    g.font = 'bold 120px "Courier New", monospace';
    g.fillText(s.period, 512, 160);
    g.fillStyle = '#ff3b2f';
    g.font = 'bold 150px "Courier New", monospace';
    g.fillText(s.clock, 512, 340);
    // bottom strip
    g.fillStyle = '#111827';
    g.fillRect(14, 420, 996, 78);
    g.fillStyle = '#e5e7eb';
    g.font = 'bold 40px Arial';
    g.fillText('HOME', 172, 460);
    g.fillText('GUEST', 852, 460);
    g.fillStyle = '#6b7280';
    g.font = 'bold 30px Arial';
    g.fillText('FIRST-PERSON HOCKEY', 512, 460);
    tex.needsUpdate = true;
  };
  set({ home: 0, away: 0, clock: '2:00', period: 'P1', label: 'PERIOD' });
  return { texture: tex, set };
}

/* ======================================================================
   Build everything
   ====================================================================== */
export function buildArena(scene, RINK, opts = {}) {
  const aniso = opts.aniso || 4;
  const { hx, hz, r } = RINK;
  const group = new THREE.Group();
  scene.add(group);

  // Overall building: walls sit D_WALL out from the boards
  const D_WALL = 26;
  const xw = hx + D_WALL;
  const zw = hz + D_WALL;
  const Rw = r + D_WALL;
  const APEX = 26;
  const SPRING = 16;
  const RISE = APEX - SPRING;
  const RR = (zw * zw + RISE * RISE) / (2 * RISE); // roof arc radius
  const CY = APEX - RR;
  const roofY = (z) => CY + Math.sqrt(Math.max(0, RR * RR - z * z));
  const L = (d, y, topo) => loopPts(hx, hz, r, d, topo, y);
  const UP = new THREE.Vector3(0, 1, 0);
  const IN = new THREE.Vector3(-1, 0, 0);
  const OUT = new THREE.Vector3(1, 0, 0);

  const TB = { nx: 58, nz: 16, na: 20 };   // boards and glass (1 m grid on the straights)
  const TS = { nx: 58, nz: 12, na: 18 };   // seating
  const TW = { nx: 40, nz: 24, na: 28 };   // walls (match the roof edge closely)

  /* ---- Openings in the boards: team tunnels, bench gates, penalty box doors ---- */
  const TUN_X = 24;
  const TUN_HALF = 2;
  const BENCH_X = 11;
  const BENCH_HALF = 5;
  const near = (p, c, h) => Math.abs(p.x - c) <= h + 1e-6;
  const inTunnel = (p) => p.z < 0 && near(p, -TUN_X, TUN_HALF) || p.z < 0 && near(p, TUN_X, TUN_HALF);
  const blockedBoard = (p) =>
    inTunnel(p) ||
    (p.z > 0 && (near(p, -BENCH_X, 1) || near(p, BENCH_X, 1))) ||
    (p.z < 0 && (near(p, -5, 1) || near(p, 5, 1)));
  const blockedGlass = (p) =>
    blockedBoard(p) || (p.z > 0 && (near(p, -BENCH_X, BENCH_HALF) || near(p, BENCH_X, BENCH_HALF)));
  const skipBoard = (a, b) => blockedBoard(a) && blockedBoard(b);
  const skipGlass = (a, b) => blockedGlass(a) && blockedGlass(b);
  const skipTunnel = (a, b) => inTunnel(a) && inTunnel(b);

  /* ---- Floor ---- */
  const floor = new THREE.Mesh(new THREE.BoxGeometry(200, 0.2, 140), std(0x30353f, { roughness: 0.95 }));
  floor.position.set(0, -0.12, 0);
  floor.receiveShadow = true;
  group.add(floor);

  /* ---- Ice surface (rounded rectangle) ---- */
  const icePts = loopPts(hx - 0.02, hz - 0.02, r, 0, TB, 0);
  const shape = new THREE.Shape();
  icePts.forEach((p, i) => (i ? shape.lineTo(p.x, p.z) : shape.moveTo(p.x, p.z)));
  const iceGeo = new THREE.ShapeGeometry(shape);
  const ipos = iceGeo.attributes.position;
  const iuv = iceGeo.attributes.uv;
  for (let i = 0; i < ipos.count; i++) {
    iuv.setXY(i, (ipos.getX(i) + hx) / (2 * hx), (ipos.getY(i) + hz) / (2 * hz));
  }
  const ice = new THREE.Mesh(
    iceGeo,
    new THREE.MeshStandardMaterial({ map: iceTexture(aniso), color: 0xffffff, roughness: 0.14, metalness: 0.0, envMapIntensity: 0.65 })
  );
  ice.rotation.x = -Math.PI / 2;
  ice.receiveShadow = true;
  group.add(ice);

  /* ---- Boards (advertising dasher), top cap, glass, stanchions, netting ---- */
  const BH = 1.07;
  const GH = 2.1;
  const boardTex = boardTexture(aniso);
  const perim = (() => {
    const a = L(0, 0, TB);
    let s = 0;
    for (let i = 1; i < a.length; i++) s += Math.hypot(a[i].x - a[i - 1].x, a[i].z - a[i - 1].z);
    return s;
  })();
  const REPS = 4;
  {
    const face = new Acc();
    face.strip(L(0, 0, TB), L(0, BH, TB), (s, p, isB) => [(s / perim) * REPS, isB ? 1 : 0], IN, skipBoard);
    group.add(face.mesh(std(0xffffff, { map: boardTex, roughness: 0.5 }), { cast: true }));

    const outer = new Acc();
    outer.strip(L(0.25, 0, TB), L(0.25, BH, TB), (s, p, isB) => [s / 4, isB ? 1 : 0], OUT, skipBoard);
    group.add(outer.mesh(std(0xd9dde3), { cast: true }));

    const cap = new Acc();
    cap.strip(L(0, BH, TB), L(0.25, BH, TB), (s, p, isB) => [s / 4, isB ? 1 : 0], UP, skipBoard);
    group.add(cap.mesh(std(0xc8102e, { roughness: 0.4 }), { cast: true }));
  }
  {
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xcfeaff, transparent: true, opacity: 0.12, roughness: 0.05, metalness: 0.2,
      side: THREE.DoubleSide, depthWrite: false,
    });
    const glass = new Acc();
    glass.strip(L(0.12, BH, TB), L(0.12, BH + GH, TB), (s, p, isB) => [s, isB ? 1 : 0], IN, skipGlass);
    const gm = glass.mesh(glassMat, { receive: false });
    gm.renderOrder = 2;
    group.add(gm);

    const rail = new Acc();
    rail.strip(L(0.04, BH + GH, TB), L(0.22, BH + GH, TB), (s, p, isB) => [s, isB ? 1 : 0], UP, skipGlass);
    group.add(rail.mesh(std(0x2b313b, { metalness: 0.5, roughness: 0.4 }), { cast: false }));

    // Protective netting above the end glass (fades out along the sides)
    const nt = netTexture('#2b2f38');
    nt.anisotropy = 4;
    const netTop = (p) => {
      const w = Math.min(1, Math.max(0, (Math.abs(p.nx) - 0.35) / 0.4));
      return BH + GH + 1.8 * w;
    };
    const netA = L(0.12, BH + GH, TB);
    const netB = L(0.12, BH + GH, TB).map((p) => ({ ...p, y: netTop(p) }));
    const net = new Acc();
    net.strip(netA, netB, (s, p, isB) => [s / 0.12, (p.y - (BH + GH)) / 0.12], IN);
    group.add(net.mesh(
      new THREE.MeshBasicMaterial({ map: nt, transparent: true, alphaTest: 0.1, side: THREE.DoubleSide, depthWrite: false }),
      { receive: false }
    ));

    // Steel stanchions between glass panels
    const sp = topoFor(hx, hz, r, 0.1, 2.4);
    const posts = L(0.1, 0, sp).slice(0, -1).filter((p) => !blockedGlass(p));
    const post = new THREE.InstancedMesh(new THREE.BoxGeometry(0.07, GH, 0.07), std(0x20242c, { metalness: 0.5 }), posts.length);
    const m4 = new THREE.Matrix4();
    posts.forEach((p, i) => post.setMatrixAt(i, m4.makeTranslation(p.x, BH + GH / 2, p.z)));
    group.add(post);
  }

  /* ---- Team tunnels, benches, penalty boxes and the scorer's table ---- */
  const layout = { tunnels: {}, benches: {}, penalty: [], rinkZ: hz };
  const put = (geo, m, x, y, z, o = {}) => {
    const mm = new THREE.Mesh(geo, m);
    mm.position.set(x, y, z);
    mm.castShadow = o.cast !== false;
    mm.receiveShadow = true;
    if (o.ry) mm.rotation.y = o.ry;
    group.add(mm);
    return mm;
  };
  const bx = (w, h, d, m, x, y, z, o) => put(new THREE.BoxGeometry(w, h, d), m, x, y, z, o);
  const white = std(0xf2f4f7, { roughness: 0.45 });
  const navy = std(0x1b2740, { roughness: 0.6 });
  const dark = std(0x1f2937, { roughness: 0.7 });
  const rubber = std(0x22262d, { roughness: 0.95 });
  const wood = std(0x9a6b3a, { roughness: 0.6 });
  const lamp = new THREE.MeshBasicMaterial({ color: 0xfff4d6 });
  const signTex = (title, sub, bg, fg) => canvasTex(512, 96, (g, w, h) => {
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    let size = sub ? 52 : 60;
    g.font = `bold ${size}px Arial`;
    while (g.measureText(title).width > w - 30) { size -= 2; g.font = `bold ${size}px Arial`; }
    g.fillText(title, w / 2, sub ? 38 : 50);
    if (sub) { g.font = 'bold 26px Arial'; g.fillText(sub, w / 2, 76); }
    g.fillStyle = fg; g.fillRect(0, h - 6, w, 6);
  }, { aniso });
  const sign = (tex, w, h, x, y, z, ry) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex }));
    m.position.set(x, y, z);
    m.rotation.y = ry;
    group.add(m);
  };

  // Player tunnel behind the boards on the far (-z) side. Rows of seats are removed
  // here, so the tunnel runs 8 m back to where the stands start to climb.
  const TUN_LEN = 8.05;
  const buildTunnel = (cx, name, label, bg, fg) => {
    const zIn = -(hz + 0.25);
    const zEnd = zIn - TUN_LEN;
    const zc = (zIn + zEnd) / 2 - 0.1;
    const len = TUN_LEN + 0.3;
    bx(2 * TUN_HALF, 0.04, len, rubber, cx, 0.01, zc, { cast: false });                 // floor mat
    for (const sx of [-1, 1]) {
      bx(0.2, 2.9, len, white, cx + sx * (TUN_HALF + 0.1), 1.45, zc);                    // side walls
      bx(0.04, 0.12, len, std(0x1d4ed8), cx + sx * (TUN_HALF - 0.02), 1.0, zc, { cast: false });
      bx(0.04, 0.4, len, std(0xc8102e), cx + sx * (TUN_HALF - 0.02), 0.25, zc, { cast: false });
    }
    bx(2 * TUN_HALF + 0.4, 0.2, len, white, cx, 2.8, zc);                                 // ceiling
    bx(2 * TUN_HALF + 0.4, 2.9, 0.2, navy, cx, 1.45, zEnd - 0.2);                         // back wall
    for (const sx of [-0.9, 0.9]) bx(0.35, 0.04, len - 1.4, lamp, cx + sx, 2.69, zc, { cast: false });
    // dark door at the back with a lit frame
    bx(2.6, 2.3, 0.05, std(0x0a0d12), cx, 1.15, zEnd + 0.02, { cast: false });
    bx(2.8, 0.1, 0.07, std(bg), cx, 2.35, zEnd + 0.03, { cast: false });
    // header above the mouth, facing the ice
    bx(2 * TUN_HALF + 0.6, 0.55, 0.3, white, cx, 3.2, -(hz + 0.15));
    sign(signTex(label, 'ICE ENTRANCE / EXIT', bg, fg), 3.8, 0.55 * 0.9, cx, 3.2, -(hz - 0.0) + 0.01, 0);
    // white door panels folded back at the mouth, as in a real arena
    for (const sx of [-1, 1]) {
      bx(0.12, 2.5, 1.4, white, cx + sx * (TUN_HALF + 0.55), 1.25, -(hz + 0.25) - 0.75, { cast: true });
    }
    // small exit sign inside the tunnel
    const ex = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.34), new THREE.MeshBasicMaterial({ map: exitTexture() }));
    ex.position.set(cx, 2.35, zEnd + 0.7 - 0.0);
    group.add(ex);
    const pl = new THREE.PointLight(0xfff0d8, 1.1, 13, 1.6);
    pl.position.set(cx, 2.4, zc + 0.5);
    group.add(pl);
    layout.tunnels[name] = {
      x: cx, mouthZ: -(hz + 0.1), endZ: zEnd, queueZ: zEnd + 1.5, dirZ: 1,
    };
  };
  buildTunnel(-TUN_X, 'home', 'CARDINALS', '#c8102e', '#ffffff');
  buildTunnel(TUN_X, 'away', 'ST. BONAVENTURE', '#0b6e3a', '#f2b705');

  // Team benches on the near (+z) side, open to the ice through a gate
  const buildBench = (cx, name, label, bg, fg, trim) => {
    const zi = hz + 0.25;
    const zb = zi + 2.3;
    bx(10.4, 0.06, 2.3, rubber, cx, 0.03, zi + 1.15, { cast: false });
    bx(10.6, 1.45, 0.15, navy, cx, 0.78, zb + 0.07);                                      // back wall
    bx(10.6, 0.08, 0.2, std(trim), cx, 1.54, zb + 0.07);
    for (const sx of [-1, 1]) bx(0.12, 1.25, 2.3, navy, cx + sx * 5.25, 0.68, zi + 1.15);  // end walls
    bx(9.6, 0.08, 0.5, wood, cx, 0.36, zb - 0.55);                                        // bench seat
    bx(9.6, 0.5, 0.06, dark, cx, 0.68, zb - 0.28);                                        // bench back
    for (const sx of [-4.6, -2, 2, 4.6]) bx(0.08, 0.32, 0.4, dark, cx + sx, 0.2, zb - 0.55);
    sign(signTex(label, null, bg, fg), 3.4, 0.64, cx, 1.05, zb - 0.0, Math.PI);
    // glass partitions on the open side, posts at the glass opening
    for (const sx of [-1, 1]) bx(0.08, GH, 0.08, std(0x20242c, { metalness: 0.5 }), cx + sx * BENCH_HALF, BH + GH / 2, hz + 0.1);
    layout.benches[name] = { cx, seatZ: zb - 0.55, y: 0.06, facing: -1, offsets: [-4.1, -3.0, -1.9, 1.9, 3.0, 4.1] };
  };
  buildBench(-BENCH_X, 'home', 'CARDINALS', '#c8102e', '#ffffff', 0xc8102e);
  buildBench(BENCH_X, 'away', 'ST. BONAVENTURE', '#0b6e3a', '#f2b705', 0x0b6e3a);

  // Penalty boxes (one per team) with the scorer's table between them, far (-z) side
  const buildPenaltyBox = (cx) => {
    const zi = -(hz + 0.25);
    const zb = zi - 2.2;
    bx(4.2, 0.06, 2.2, rubber, cx, 0.03, zi - 1.1, { cast: false });
    bx(4.4, 1.35, 0.12, std(0x3b3f4a), cx, 0.72, zb - 0.06);
    for (const sx of [-1, 1]) bx(0.1, 1.2, 2.2, std(0x3b3f4a), cx + sx * 2.15, 0.65, zi - 1.1);
    bx(3.6, 0.08, 0.45, wood, cx, 0.46, zb + 0.5);
    for (const sx of [-1.6, 1.6]) bx(0.08, 0.42, 0.35, dark, cx + sx, 0.25, zb + 0.5);
    sign(signTex('PENALTY BOX', null, '#7f1d1d', '#ffffff'), 2.6, 0.5, cx, 1.05, zb + 0.01, 0);
    layout.penalty.push({ x: cx, seatZ: zb + 0.5, y: 0.06, facing: 1 });
  };
  buildPenaltyBox(-5);
  buildPenaltyBox(5);
  bx(4.4, 0.95, 0.9, dark, 0, 0.5, -(hz + 1.45));                                        // scorer's table
  bx(4.2, 0.04, 0.75, white, 0, 1.0, -(hz + 1.45));
  for (const sx of [-1.4, 0, 1.4]) bx(0.5, 0.3, 0.04, std(0x0f172a), sx, 1.2, -(hz + 1.4), { cast: false });
  for (const sx of [-1.4, 0, 1.4]) bx(0.5, 0.08, 0.5, dark, sx, 0.45, -(hz + 2.2));


  /* ---- Seating bowl ---- */
  const treadAcc = new Acc();
  const riserAcc = new Acc();
  const seats = [];
  const seatSpecs = [];
  const rows = [];
  // Lower bowl
  const LOW_ROWS = 12;
  for (let k = 0; k < LOW_ROWS; k++) {
    rows.push({ d0: 3.2 + 0.85 * k, d1: 3.2 + 0.85 * (k + 1), y: 0.5 + 0.42 * k, prevY: k ? 0.5 + 0.42 * (k - 1) : 0, upper: false });
  }
  const lowTop = 0.5 + 0.42 * (LOW_ROWS - 1);
  const lowEnd = 3.2 + 0.85 * LOW_ROWS;
  const UP_START = 16.9;
  const fasciaTop = lowTop + 1.4;
  const UP_ROWS = 10;
  for (let j = 0; j < UP_ROWS; j++) {
    const last = j === UP_ROWS - 1;
    rows.push({
      d0: UP_START + 0.85 * j,
      d1: last ? D_WALL : UP_START + 0.85 * (j + 1),
      y: fasciaTop + 0.5 * j,
      prevY: j ? fasciaTop + 0.5 * (j - 1) : lowTop,
      upper: true,
      first: j === 0,
    });
  }
  const TUN_ROWS = 6;
  rows.forEach((row, ri) => {
    const skipRow = ri < TUN_ROWS ? skipTunnel : undefined;
    treadAcc.strip(L(row.d0, row.y, TS), L(row.d1, row.y, TS), (s, p, isB) => [s / 3, isB ? 1 : 0], UP, skipRow);
    if (!row.first) {
      riserAcc.strip(L(row.d0, row.prevY, TS), L(row.d0, row.y, TS), (s, p, isB) => [s / 3, isB ? 1 : 0], IN, skipRow);
    }
    // seat positions
    const dc = row.d0 + 0.4;
    const st = topoFor(hx, hz, r, dc, 0.8);
    const pts = L(dc, row.y, st).slice(0, -1);
    pts.forEach((p, i) => {
      if (ri < TUN_ROWS && p.z < 0 && (near(p, TUN_X, TUN_HALF + 0.4) || near(p, -TUN_X, TUN_HALF + 0.4))) return;
      const ry = Math.atan2(-p.nx, -p.nz);
      seatSpecs.push({ p, ry, row: ri, i, upper: row.upper, y: row.y });
      seats.push({ x: p.x, y: row.y, z: p.z, ry, nx: p.nx, nz: p.nz, upper: row.upper });
    });
  });
  // concourse walkway between the bowls
  treadAcc.strip(L(lowEnd, lowTop, TS), L(UP_START, lowTop, TS), (s, p, isB) => [s / 3, isB ? 1 : 0], UP);
  group.add(treadAcc.mesh(std(0x59606c, { roughness: 0.95 })));
  // upper fascia (carries the LED ribbon board)
  const ribbonTex = ribbonTexture();
  ribbonTex.anisotropy = aniso;
  {
    const rb = new Acc();
    const pf = (() => {
      const a = L(UP_START, 0, TS);
      let s = 0;
      for (let i = 1; i < a.length; i++) s += Math.hypot(a[i].x - a[i - 1].x, a[i].z - a[i - 1].z);
      return s;
    })();
    rb.strip(L(UP_START, lowTop, TS), L(UP_START, fasciaTop, TS), (s, p, isB) => [(s / pf) * 6, isB ? 1 : 0], IN);
    group.add(rb.mesh(new THREE.MeshBasicMaterial({ map: ribbonTex }), { receive: false }));
  }
  group.add(riserAcc.mesh(std(0x3d434f, { roughness: 0.95 })));
  // handrail at the front of the concourse
  {
    const rail = new Acc();
    rail.strip(L(lowEnd - 0.05, lowTop, TS), L(lowEnd - 0.05, lowTop + 1.0, TS), (s, p, isB) => [s, isB ? 1 : 0], IN);
    group.add(rail.mesh(new THREE.MeshStandardMaterial({
      color: 0x9fb4c8, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false, roughness: 0.1,
    }), { receive: false }));
    const top = new Acc();
    top.strip(L(lowEnd - 0.12, lowTop + 1.0, TS), L(lowEnd + 0.02, lowTop + 1.0, TS), (s, p, isB) => [s, isB ? 1 : 0], UP);
    group.add(top.mesh(std(0x2b313b, { metalness: 0.5 })));
  }

  // Seat cushions and backs (instanced)
  {
    const backs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.46, 0.52, 0.07), std(0xffffff, { roughness: 0.8 }), seatSpecs.length);
    const cush = new THREE.InstancedMesh(new THREE.BoxGeometry(0.46, 0.07, 0.4), std(0xffffff, { roughness: 0.8 }), seatSpecs.length);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s1 = new THREE.Vector3(1, 1, 1);
    const pos = new THREE.Vector3();
    const col = new THREE.Color();
    seatSpecs.forEach((s, i) => {
      q.setFromAxisAngle(UP, s.ry);
      pos.set(s.p.x + s.p.nx * 0.3, s.y + 0.5, s.p.z + s.p.nz * 0.3);
      backs.setMatrixAt(i, m4.compose(pos, q, s1));
      pos.set(s.p.x + s.p.nx * 0.08, s.y + 0.22, s.p.z + s.p.nz * 0.08);
      cush.setMatrixAt(i, m4.compose(pos, q, s1));
      let c;
      if (!s.upper) c = Math.floor(s.i / 12) % 2 === 0 ? 0xb3202e : 0x931a26;
      else c = s.row % 3 === 0 ? 0xb3202e : 0x2c3442;
      col.setHex(c);
      backs.setColorAt(i, col);
      cush.setColorAt(i, col);
    });
    group.add(backs, cush);
  }

  /* ---- Perimeter wall (top edge follows the roof) ---- */
  const wallTex = wallTexture(aniso);
  {
    const w = new Acc();
    const A = L(D_WALL, 0, TW);
    const B = L(D_WALL, 0, TW).map((p) => ({ ...p, y: roofY(p.z) + 0.05 }));
    w.strip(A, B, (s, p) => [s / 6, p.y / 6], IN);
    group.add(w.mesh(std(0xffffff, { map: wallTex, roughness: 0.95 })));
  }

  /* ---- Roof: corrugated deck and steel trusses ---- */
  const deckTex = deckTexture(aniso);
  {
    const SEG = 30;
    const verts = [];
    const uvs = [];
    const idx = [];
    const xs = [];
    // fine columns near the rounded ends so the deck edge hugs the wall
    for (let x = -xw - 0.3; x < xw + 0.3; x += Math.abs(x) > xw - 7 ? 0.2 : 1) xs.push(x);
    xs.push(xw + 0.3);
    xs.forEach((x, xi) => {
      const zm = roundedHalf(Math.max(-xw, Math.min(xw, x)), xw, zw, Rw) + 0.3;
      const amax = Math.asin(Math.min(0.999, zm / RR));
      for (let j = 0; j <= SEG; j++) {
        const a = -amax + (2 * amax * j) / SEG;
        verts.push(x, CY + RR * Math.cos(a), RR * Math.sin(a));
        uvs.push(x / 1.2, (RR * a) / 1.2);
      }
      if (xi > 0) {
        const b0 = (xi - 1) * (SEG + 1);
        const b1 = xi * (SEG + 1);
        for (let j = 0; j < SEG; j++) {
          idx.push(b0 + j, b1 + j, b1 + j + 1, b0 + j, b1 + j + 1, b0 + j + 1);
        }
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    // make the underside the lit side
    const n = g.attributes.normal;
    if (n.getY(Math.floor(n.count / 2)) > 0) {
      const ia = g.index.array;
      for (let i = 0; i < ia.length; i += 3) {
        const t = ia[i + 1];
        ia[i + 1] = ia[i + 2];
        ia[i + 2] = t;
      }
      g.computeVertexNormals();
    }
    const deck = new THREE.Mesh(g, new THREE.MeshStandardMaterial({
      map: deckTex, color: 0xffffff, roughness: 0.75, metalness: 0.2, side: THREE.DoubleSide,
      emissive: 0x2a2f3a, emissiveIntensity: 0.6,
    }));
    group.add(deck);
  }

  // Trusses: one arched rib every 8 m, joined by purlins
  {
    const members = []; // [x1,y1,z1,x2,y2,z2,radius]
    const DEPTH = 2.4;
    const DA = (2 * Math.PI) / 180;
    const RT = RR - 0.15;
    const RB = RR - DEPTH;
    const top = (x, a) => [x, CY + RT * Math.cos(a), RT * Math.sin(a)];
    const bot = (x, a) => [x, CY + RB * Math.cos(a), RB * Math.sin(a)];
    const ribXs = [];
    for (let k = -8; k <= 8; k++) ribXs.push(k * 8);
    const nodeSets = ribXs.map((x) => {
      const zm = roundedHalf(x, xw, zw, Rw);
      const amax = Math.asin(zm / RR);
      const list = [];
      for (let j = -Math.floor(amax / DA); j <= Math.floor(amax / DA); j++) list.push({ j, a: j * DA });
      const J = Math.floor(amax / DA);
      if (amax - J * DA > 0.004) {
        list.unshift({ j: null, a: -amax });
        list.push({ j: null, a: amax });
      }
      return list;
    });
    const mem = (p, q, rad) => members.push([...p, ...q, rad]);
    ribXs.forEach((x, ri) => {
      const nodes = nodeSets[ri];
      for (let i = 0; i < nodes.length; i++) {
        const T = top(x, nodes[i].a);
        const B = bot(x, nodes[i].a);
        mem(T, B, 0.07);
        if (i < nodes.length - 1) {
          const T2 = top(x, nodes[i + 1].a);
          const B2 = bot(x, nodes[i + 1].a);
          mem(T, T2, 0.15);
          mem(B, B2, 0.12);
          if (i % 2 === 0) mem(T, B2, 0.06);
          else mem(B, T2, 0.06);
        }
      }
      if (ri < ribXs.length - 1) {
        const next = ribXs[ri + 1];
        const have = new Set(nodeSets[ri + 1].filter((n) => n.j !== null).map((n) => n.j));
        nodes.forEach((n) => {
          if (n.j === null || !have.has(n.j)) return;
          mem(top(x, n.a), top(next, n.a), 0.1);
          if (n.j % 2 === 0) mem(bot(x, n.a), bot(next, n.a), 0.09);
        });
      }
    });
    const geo = new THREE.CylinderGeometry(1, 1, 1, 6, 1);
    const inst = new THREE.InstancedMesh(geo, std(0x6b7483, { metalness: 0.55, roughness: 0.45, emissive: 0x1b2029, emissiveIntensity: 0.6 }), members.length);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const mid = new THREE.Vector3();
    const sc = new THREE.Vector3();
    members.forEach((m, i) => {
      a.set(m[0], m[1], m[2]);
      b.set(m[3], m[4], m[5]);
      dir.subVectors(b, a);
      const len = dir.length();
      dir.normalize();
      q.setFromUnitVectors(UP, dir);
      mid.addVectors(a, b).multiplyScalar(0.5);
      sc.set(m[6], len, m[6]);
      inst.setMatrixAt(i, m4.compose(mid, q, sc));
    });
    group.add(inst);
  }

  // Ductwork running the length of the hall
  {
    const duct = std(0x9aa3b0, { metalness: 0.6, roughness: 0.35, emissive: 0x20252e, emissiveIntensity: 0.5 });
    for (const z of [-27, 27]) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 100, 20), duct);
      m.rotation.z = Math.PI / 2;
      m.position.set(0, roofY(z) - 3.6, z);
      group.add(m);
    }
  }

  /* ---- Hanging light fixtures ---- */
  const fixtures = [];
  for (let zi = -4; zi <= 4; zi++) {
    for (let xi = -8; xi < 8; xi++) {
      const x = xi * 8 + 4;
      const z = zi * 9;
      if (Math.abs(x) > xw - 6 || roundedHalf(x, xw - 4, zw - 4, Rw) < Math.abs(z)) continue;
      fixtures.push({ x, z, roofAt: roofY(z) - 2.4, y: roofY(z) - 6.2 });
    }
  }
  {
    const house = new THREE.InstancedMesh(new THREE.BoxGeometry(2.6, 0.35, 1.3), std(0x14171d, { metalness: 0.5 }), fixtures.length);
    const panelGeo = new THREE.PlaneGeometry(2.3, 1.05);
    panelGeo.rotateX(Math.PI / 2);
    const panel = new THREE.InstancedMesh(panelGeo, new THREE.MeshBasicMaterial({ color: 0xfff6df, fog: false }), fixtures.length);
    const m4 = new THREE.Matrix4();
    const cables = [];
    const glow = new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.6, fog: false });
    fixtures.forEach((f, i) => {
      house.setMatrixAt(i, m4.makeTranslation(f.x, f.y, f.z));
      panel.setMatrixAt(i, m4.makeTranslation(f.x, f.y - 0.19, f.z));
      for (const sx of [-1, 1]) cables.push(f.x + sx * 1.1, f.y + 0.17, f.z, f.x + sx * 1.1, f.roofAt, f.z);
      const sp = new THREE.Sprite(glow);
      sp.position.set(f.x, f.y - 0.6, f.z);
      sp.scale.set(9, 9, 1);
      group.add(sp);
    });
    group.add(house, panel);
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute(cables, 3));
    group.add(new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ color: 0x20242c })));
  }

  /* ---- Center-hung scoreboard ---- */
  const scoreboard = makeScoreboard();
  {
    const faceMat = new THREE.MeshBasicMaterial({ map: scoreboard.texture, fog: false });
    const dark = std(0x0d1016, { metalness: 0.4 });
    const sb = new THREE.Mesh(new THREE.BoxGeometry(8.4, 3.4, 8.4), [faceMat, faceMat, dark, dark, faceMat, faceMat]);
    const sbY = 13.2;
    sb.position.set(0, sbY, 0);
    group.add(sb);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(8.7, 0.35, 8.7), dark);
    frame.position.set(0, sbY - 1.7, 0);
    const frameTop = frame.clone();
    frameTop.position.y = sbY + 1.7;
    group.add(frame, frameTop);
    const pts = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) pts.push(sx * 4, sbY + 1.85, sz * 4, sx * 1.2, roofY(0) - 2.4, sz * 1.2);
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    group.add(new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ color: 0x30343c })));
  }

  /* ---- Banners and exit signs ---- */
  {
    const defs = [
      ['7', '#c8102e', '#ffffff'], ['12', '#9b0c22', '#f5d76e'], ['19', '#c8102e', '#f5d76e'],
      ['21', '#111827', '#ffffff'], ['33', '#c8102e', '#ffffff'], ['4', '#0b6e3a', '#f2b705'],
    ];
    const mats = defs.map(([n, f, t]) => new THREE.MeshBasicMaterial({ map: bannerTexture(n, f, t), transparent: true, side: THREE.DoubleSide }));
    const geo = new THREE.PlaneGeometry(1.8, 2.7);
    let n = 0;
    const place = (x, y, z, ry) => {
      const m = new THREE.Mesh(geo, mats[n++ % mats.length]);
      m.position.set(x, y, z);
      m.rotation.y = ry;
      group.add(m);
    };
    // end walls: large banners high above the upper bowl
    for (const sx of [-1, 1]) {
      for (let z = -8; z <= 8.1; z += 2.7) place(sx * (xw - 0.06), 19.5, z, sx > 0 ? -Math.PI / 2 : Math.PI / 2);
    }
    // side walls (straight section only)
    for (const sz of [-1, 1]) {
      for (let x = -30; x <= 30.1; x += 6) place(x, 13.6, sz * (zw - 0.06), sz > 0 ? Math.PI : 0);
    }
    const exitMat = new THREE.MeshBasicMaterial({ map: exitTexture() });
    const exitGeo = new THREE.PlaneGeometry(1.4, 0.52);
    for (const [x, z, ry] of [[-24, zw - 0.06, Math.PI], [24, zw - 0.06, Math.PI], [-24, -zw + 0.06, 0], [24, -zw + 0.06, 0],
      [xw - 0.06, 6, -Math.PI / 2], [xw - 0.06, -6, -Math.PI / 2], [-xw + 0.06, 6, Math.PI / 2], [-xw + 0.06, -6, Math.PI / 2]]) {
      const m = new THREE.Mesh(exitGeo, exitMat);
      m.position.set(x, 8.3, z);
      m.rotation.y = ry;
      group.add(m);
    }
  }

  /* ---- Reflection of the hall on the ice ---- */
  function bakeReflection(renderer) {
    const rt = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
    const cam = new THREE.CubeCamera(0.5, 400, rt);
    cam.position.set(0, 1.6, 0);
    ice.visible = false;
    cam.update(renderer, scene);
    ice.visible = true;
    const pm = new THREE.PMREMGenerator(renderer);
    const env = pm.fromCubemap(rt.texture);
    ice.material.envMap = env.texture;
    ice.material.needsUpdate = true;
    pm.dispose();
    rt.dispose();
  }

  const update = (t) => {
    ribbonTex.offset.x = (t * 0.02) % 1;
  };

  return {
    seats,
    layout,
    scoreboard,
    ice,
    bakeReflection,
    update,
    roofY,
    xw,
    zw,
  };
}
