/* ======================================================================
   Sound: everything is synthesized with WebAudio (no sound files).
   Skate scrape, stick/puck hits, boards, body checks, punches, whistle,
   goal horn and a crowd that swells with the action. Browsers only allow
   audio after a click, so call unlock() from a user gesture.
   Press M to mute.
   ====================================================================== */
let ctx = null;
let master = null;
let noiseBuf = null;
let skate = null;
let crowd = null;
let muted = false;
const lastPlayed = {};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function unlock() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { ctx = new AC(); } catch (e) { ctx = null; return; }
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.85;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp);
    comp.connect(ctx.destination);
    const len = ctx.sampleRate * 2;
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    skate = loop('bandpass', 1800, 0.9);
    crowd = loop('lowpass', 700, 0.5);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
}

function loop(type, f, q) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const filt = ctx.createBiquadFilter();
  filt.type = type;
  filt.frequency.value = f;
  filt.Q.value = q;
  const gain = ctx.createGain();
  gain.gain.value = 0;
  src.connect(filt);
  filt.connect(gain);
  gain.connect(master);
  src.start(0, Math.random());
  return { filt, gain };
}

// Output node for one sound: volume and left/right position
function dest(o) {
  const g = ctx.createGain();
  g.gain.value = o.vol ?? 1;
  if (ctx.createStereoPanner && o.pan) {
    const p = ctx.createStereoPanner();
    p.pan.value = clamp(o.pan, -1, 1);
    g.connect(p);
    p.connect(master);
  } else {
    g.connect(master);
  }
  return g;
}

// Short burst of filtered noise (clicks, thuds, scrapes)
function burst(o) {
  const t = ctx.currentTime + (o.delay || 0);
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = o.type || 'bandpass';
  f.frequency.setValueAtTime(o.f, t);
  if (o.f2) f.frequency.exponentialRampToValueAtTime(o.f2, t + o.dur);
  f.Q.value = o.q ?? 1;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(o.gain, t + (o.atk || 0.004));
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  src.connect(f);
  f.connect(g);
  g.connect(dest(o));
  src.start(t, Math.random());
  src.stop(t + o.dur + 0.05);
}

// Pitched sound (thump bodies, whistle, horn)
function tone(o) {
  const t = ctx.currentTime + (o.delay || 0);
  const osc = ctx.createOscillator();
  osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(o.f, t);
  if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t + o.dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(o.gain, t + (o.atk || 0.005));
  if (o.hold) g.gain.setValueAtTime(o.gain, t + o.hold);
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
  let last = osc;
  if (o.lp) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = o.lp;
    osc.connect(f);
    last = f;
  }
  last.connect(g);
  g.connect(dest(o));
  if (o.vib) {
    const lfo = ctx.createOscillator();
    const lg = ctx.createGain();
    lfo.frequency.value = o.vib;
    lg.gain.value = o.f * 0.012;
    lfo.connect(lg);
    lg.connect(osc.frequency);
    lfo.start(t);
    lfo.stop(t + o.dur + 0.05);
  }
  osc.start(t);
  osc.stop(t + o.dur + 0.05);
}

// Stops the same sound from firing many times in a row
function gate(name, secs) {
  const now = performance.now() / 1000;
  if (now - (lastPlayed[name] || 0) < secs) return false;
  lastPlayed[name] = now;
  return true;
}

const on = (fn) => (...a) => {
  if (!ctx || ctx.state !== 'running' || muted) return;
  try { fn(...a); } catch (e) { /* sound must never break the game */ }
};

export const sfx = {
  // slap/wrist shot: sharp crack plus a low thump. power 0..1
  shot: on((p, o = {}) => {
    if (!gate('shot', 0.05)) return;
    const v = (o.vol ?? 1) * (0.5 + 0.5 * p);
    burst({ ...o, type: 'highpass', f: 2400, dur: 0.06, gain: 0.5 * v, q: 0.7 });
    burst({ ...o, type: 'bandpass', f: 1500, f2: 500, dur: 0.14, gain: 0.45 * v, q: 1.2 });
    tone({ ...o, f: 150, f2: 55, dur: 0.16, gain: 0.55 * v, lp: 400 });
  }),
  pass: on((o = {}) => {
    if (!gate('pass', 0.05)) return;
    const v = o.vol ?? 1;
    burst({ ...o, type: 'bandpass', f: 1900, f2: 900, dur: 0.07, gain: 0.28 * v, q: 1.4 });
    tone({ ...o, f: 190, f2: 90, dur: 0.08, gain: 0.25 * v, lp: 350 });
  }),
  // puck or body against the boards. v = impact speed
  board: on((v, o = {}) => {
    if (!gate('board', 0.07)) return;
    const k = clamp(v / 18, 0.15, 1) * (o.vol ?? 1);
    burst({ ...o, type: 'lowpass', f: 700, f2: 150, dur: 0.3, gain: 0.7 * k, q: 0.7 });
    tone({ ...o, f: 95, f2: 40, dur: 0.28, gain: 0.5 * k, lp: 300 });
    burst({ ...o, type: 'bandpass', f: 3200, dur: 0.2, gain: 0.16 * k, q: 3 }); // glass rattle
  }),
  net: on((v, o = {}) => {
    if (!gate('net', 0.1)) return;
    const k = clamp(v / 18, 0.2, 1) * (o.vol ?? 1);
    burst({ ...o, type: 'lowpass', f: 1200, f2: 300, dur: 0.35, gain: 0.45 * k, q: 0.6 });
    tone({ ...o, f: 1500, f2: 1100, dur: 0.25, gain: 0.06 * k, type: 'triangle' }); // post ping
  }),
  save: on((o = {}) => {
    if (!gate('save', 0.15)) return;
    const v = o.vol ?? 1;
    burst({ ...o, type: 'lowpass', f: 900, f2: 200, dur: 0.18, gain: 0.7 * v, q: 0.8 });
    tone({ ...o, f: 120, f2: 60, dur: 0.18, gain: 0.45 * v, lp: 300 });
  }),
  // body check. s = strength 0..1
  hit: on((s, o = {}) => {
    if (!gate('hit', 0.12)) return;
    const v = (0.45 + 0.55 * s) * (o.vol ?? 1);
    burst({ ...o, type: 'lowpass', f: 500, f2: 90, dur: 0.4, gain: 0.95 * v, q: 0.7 });
    tone({ ...o, f: 85, f2: 32, dur: 0.38, gain: 0.8 * v, lp: 260 });
    burst({ ...o, type: 'bandpass', f: 2200, dur: 0.1, gain: 0.3 * v, q: 1 });   // pads and plastic
  }),
  punch: on((k, o = {}) => {
    if (!gate('punch', 0.06)) return;
    const v = k * (o.vol ?? 1);
    burst({ ...o, type: 'lowpass', f: 800, f2: 200, dur: 0.14, gain: 0.7 * v, q: 0.8 });
    tone({ ...o, f: 130, f2: 60, dur: 0.14, gain: 0.5 * v, lp: 320 });
  }),
  bell: on((o = {}) => {
    for (let i = 0; i < 2; i++) {
      tone({ ...o, f: 880, dur: 0.9, gain: 0.16, type: 'triangle', delay: i * 0.38 });
      tone({ ...o, f: 1760, dur: 0.5, gain: 0.05, type: 'sine', delay: i * 0.38 });
    }
  }),
  whistle: on((o = {}) => {
    tone({ ...o, f: 3050, dur: 0.5, hold: 0.38, gain: 0.2, type: 'sine', vib: 28, atk: 0.02 });
    tone({ ...o, f: 3200, dur: 0.5, hold: 0.38, gain: 0.12, type: 'sine', vib: 31, atk: 0.02 });
  }),
  horn: on(() => {
    for (const [f, g] of [[110, 0.22], [165, 0.16], [220, 0.1]]) {
      tone({ f, dur: 2.0, hold: 1.4, gain: g, type: 'sawtooth', lp: 900, atk: 0.06 });
    }
  }),
  // short crowd swell on top of the ambience
  roar: on((k = 1, dur = 2.5) => {
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(450, t);
    f.frequency.linearRampToValueAtTime(900, t + dur * 0.4);
    f.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.3 * k, t + 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.1);
  }),
};

// Continuous layers: your skates on the ice and the crowd. Call every frame.
export function update(dt, s) {
  if (!ctx || !skate) return;
  const t = ctx.currentTime;
  const sp = clamp(s.speed / 14, 0, 1);
  const skateGain = s.active ? sp * 0.11 + s.brake * 0.16 : 0;
  skate.gain.gain.setTargetAtTime(skateGain, t, 0.08);
  skate.filt.frequency.setTargetAtTime(1300 + sp * 2200 + s.brake * 1200, t, 0.1);
  const crowdGain = s.active ? 0.03 + s.crowd * 0.2 : 0.012;
  crowd.gain.gain.setTargetAtTime(crowdGain, t, 0.35);
  crowd.filt.frequency.setTargetAtTime(420 + s.crowd * 900, t, 0.35);
}

export function toggleMute() {
  muted = !muted;
  if (master) master.gain.value = muted ? 0 : 0.85;
  return muted;
}

export function info() {
  return { ctx: !!ctx, state: ctx ? ctx.state : 'none', muted };
}
