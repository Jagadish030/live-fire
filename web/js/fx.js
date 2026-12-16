/* Live Fire grenade effects, drawn on one canvas over the camera picture.
   - Thrower: the grenade flies to the target, lands at their feet and goes off there, sized to how far away
     they are (the size of their body in the picture gives pixels per metre). Frag: flash, fireball, sparks,
     debris, shock ring, dust and a rising smoke column. Smoke: a canister pouring out a growing cloud.
     Flash: a blinding burst with a lens streak. EMP: a blue pulse with arcing lightning.
   - Victim: frag blast (flash, flying dirt, dust haze), a screen-filling smoke cloud that thins out with gaps,
     EMP static and glitches, and a fuse warning while a grenade is on its way.
   Smoke and dust are pre-drawn soft puff textures; fire and light use additive blending. */
import { clamp } from './util.js';

const rnd = (a, b) => a + Math.random() * (b - a);
const ease = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);

/* ------------------------------------------------------------------ textures */
/** Fractal value noise, 0..1, for natural-looking smoke. */
function fbm(size, seed) {
  let st = seed * 15485863 % 2147483647 || 1; const R = () => (st = st * 48271 % 2147483647) / 2147483647;
  const out = new Float32Array(size * size); let wsum = 0;
  for (const [cells, w] of [[3, 0.5], [6, 0.26], [12, 0.14], [24, 0.1]]) {
    const gsz = cells + 1, grid = new Float32Array(gsz * gsz); for (let i = 0; i < grid.length; i++) grid[i] = R();
    for (let y = 0; y < size; y++) {
      const fy = y / size * cells, iy = fy | 0, ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = x / size * cells, ix = fx | 0, tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
        const a = grid[iy * gsz + ix], b = grid[iy * gsz + ix + 1], c = grid[(iy + 1) * gsz + ix], d = grid[(iy + 1) * gsz + ix + 1];
        out[y * size + x] += w * ((a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy);
      }
    }
    wsum += w;
  }
  for (let i = 0; i < out.length; i++) out[i] /= wsum;
  return out;
}
/** A soft, irregular smoke puff: wispy noisy edge, lit from above, darker and denser in the core. */
function puffTex(size, rgb, seed, dens = 1) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
  const n = fbm(size, seed + 1), im = g.createImageData(size, size), d = im.data;
  const ss = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x, dx = x / size * 2 - 1, dy = y / size * 2 - 1, r = Math.sqrt(dx * dx + dy * dy), v = n[i];
    const edge = 1 - ss(0.25, 0.95, r + (v - 0.5) * 0.7);
    const a = clamp(edge * (0.25 + v * 1.1), 0, 1);
    const light = 0.72 + 0.4 * v - dy * 0.2;
    d[i * 4] = clamp(rgb[0] * light, 0, 255); d[i * 4 + 1] = clamp(rgb[1] * light, 0, 255); d[i * 4 + 2] = clamp(rgb[2] * light, 0, 255);
    d[i * 4 + 3] = Math.pow(a, 1.25) * 255 * dens;
  }
  g.putImageData(im, 0, 0);
  return c;
}
function glowTex(size, stops) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [o, col] of stops) gr.addColorStop(o, col);
  g.fillStyle = gr; g.fillRect(0, 0, size, size); return c;
}
function noiseTex(size) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
  const im = g.createImageData(size, size), d = im.data;
  for (let i = 0; i < d.length; i += 4) { const v = Math.random() * 255; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
  g.putImageData(im, 0, 0); return c;
}
let TEX = null;
function textures() {
  if (TEX) return TEX;
  TEX = {
    smoke: [0, 1, 2, 3].map((i) => puffTex(128, [222, 222, 218], i + 1)),
    dark: [0, 1, 2].map((i) => puffTex(128, [96, 88, 80], i + 7, 0.9)),
    dust: [0, 1, 2].map((i) => puffTex(128, [158, 136, 104], i + 13, 0.85)),
    fire: glowTex(128, [[0, 'rgba(255,250,225,1)'], [0.2, 'rgba(255,205,110,.95)'], [0.5, 'rgba(255,120,30,.5)'], [1, 'rgba(160,30,0,0)']]),
    white: glowTex(128, [[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,255,250,.85)'], [0.6, 'rgba(230,240,255,.25)'], [1, 'rgba(200,220,255,0)']]),
    blue: glowTex(128, [[0, 'rgba(235,250,255,1)'], [0.25, 'rgba(120,210,255,.8)'], [0.6, 'rgba(40,120,255,.3)'], [1, 'rgba(20,60,255,0)']]),
    noise: [0, 1, 2].map(() => noiseTex(128)),
  };
  return TEX;
}

/* ------------------------------------------------------------------ effects */
export class FX {
  constructor(canvas, vision) {
    this.c = canvas; this.g = canvas.getContext('2d'); this.v = vision;
    this.world = [];   // grenades thrown by me, anchored to the target
    this.screen = [];  // things happening to me
    this.parts = [];   // world particles (metres, around an anchor)
    this.shake = 0;
    textures();
  }
  resize(W, H) { this.W = W; this.H = H; this.c.width = Math.round(W); this.c.height = Math.round(H); }
  clear() { this.world = []; this.screen = []; this.parts = []; this.g.clearRect(0, 0, this.c.width, this.c.height); }
  get busy() { return this.world.length || this.screen.length || this.parts.length; }

  /* ---------------------------------------------------------- thrower */
  /** I threw a grenade at pid. It lands at their feet and goes off after `fuse` seconds. */
  throw(kind, pid, fuse, t, dist) {
    const a = this.anchor({ pid });
    this.world.push({ kind, a, t0: t, fuse, dist, flight: Math.min(0.75, fuse * 0.62), boom: false, spin: rnd(-14, 14) });
  }
  /** Ground point and pixels-per-metre for a target, following them while they are in view. */
  anchor(a) {
    const v = this.v, p = v.persons.find((q) => q.pid === a.pid && !q.coast) || v.persons.find((q) => q.pid === a.pid);
    if (p) {
      const g = v.toScreen((p.box.x0 + p.box.x1) / 2, p.box.y1, this.W, this.H);
      const s = v.scale(this.W, this.H), ppm = clamp(p.shW * s / 0.4, 6, 900);
      if (a.x == null) { a.x = g.x; a.y = g.y; a.ppm = ppm; }
      else { a.x += (g.x - a.x) * 0.35; a.y += (g.y - a.y) * 0.35; a.ppm += (ppm - a.ppm) * 0.2; }
      a.seen = true;
    } else if (a.x == null) { a.x = this.W * 0.5; a.y = this.H * 0.62; a.ppm = 40; a.seen = false; }
    return a;
  }
  boom(n, t) {
    const a = n.a, P = this.parts;
    if (n.kind === 'frag') {
      P.push({ k: 'glow', tex: 'white', a, x: 0, y: 0.4, r0: 0.5, r1: 1.6, t0: t, life: 0.1, alpha: 1 });
      for (let i = 0; i < 5; i++) P.push({ k: 'glow', tex: 'fire', a, x: rnd(-0.35, 0.35), y: rnd(0.15, 0.8), r0: 0.3, r1: rnd(0.8, 1.25), t0: t + rnd(0, 0.04), life: rnd(0.12, 0.22), alpha: 0.9 });
      for (let i = 0; i < 26; i++) { const an = rnd(0.2, Math.PI - 0.2), sp = rnd(6, 15); P.push({ k: 'spark', a, x: 0, y: 0.3, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp, t0: t, life: rnd(0.15, 0.4), w: rnd(0.7, 1.3) }); }
      for (let i = 0; i < 18; i++) { const an = rnd(0.35, Math.PI - 0.35), sp = rnd(3, 9); P.push({ k: 'debris', a, x: rnd(-0.2, 0.2), y: 0.15, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp, rot: rnd(0, 6), vr: rnd(-18, 18), s: rnd(0.03, 0.09), t0: t, life: rnd(0.7, 1.3) }); }
      P.push({ k: 'ring', a, t0: t, life: 0.28, r1: 2.6, alpha: 0.35 });
      // dirt fountain thrown up in a cone, then the grey-brown cloud it leaves behind
      for (let i = 0; i < 14; i++) { const an = rnd(1.1, Math.PI - 1.1); P.push({ k: 'puff', tex: 'dust', i: i % 3, a, x: rnd(-0.2, 0.2), y: 0.2, vx: Math.cos(an) * rnd(2, 4), vy: Math.sin(an) * rnd(4, 8), r0: 0.15, r1: rnd(0.5, 0.85), t0: t + rnd(0, 0.05), life: rnd(0.9, 1.4), alpha: 0.85, drag: 3 }); }
      for (let i = 0; i < 10; i++) { const an = (i / 10) * Math.PI * 2; P.push({ k: 'puff', tex: 'dust', i: i % 3, a, x: Math.cos(an) * 0.3, y: 0.15, vx: Math.cos(an) * rnd(2, 3.5), vy: rnd(0.1, 0.4), z: Math.sin(an), r0: 0.3, r1: rnd(0.7, 1.1), t0: t + 0.03, life: rnd(1.4, 2.2), alpha: 0.6, drag: 2.4, flat: 0.6 }); }
      for (let i = 0; i < 12; i++) P.push({ k: 'puff', tex: 'dark', i: i % 3, a, x: rnd(-0.35, 0.35), y: rnd(0.3, 0.9), vx: rnd(-0.4, 0.4) + 0.25, vy: rnd(1, 2.4), r0: 0.3, r1: rnd(0.8, 1.3), t0: t + 0.05 + i * 0.025, life: rnd(1.8, 2.8), alpha: 0.55, drag: 0.9 });
      this.shake = Math.max(this.shake, clamp(a.ppm / 60, 0.15, 0.9));
    } else if (n.kind === 'smoke') {
      // a canister pours smoke for a few seconds; the cloud grows, drifts and lingers
      for (let i = 0; i < 64; i++) {
        const d = i / 64 * 4.5;
        P.push({ k: 'puff', tex: 'smoke', i: i % 4, a, x: rnd(-0.1, 0.1), y: 0.1, vx: rnd(-0.5, 0.5) + 0.35, vy: rnd(0.4, 1.2), z: rnd(-1, 1), r0: 0.25, r1: rnd(1.1, 1.9), t0: t + d, life: rnd(5.5, 8), alpha: rnd(0.75, 0.95), drag: 0.35, grow: 0.9, rot: rnd(0, 6.3), vr: rnd(-0.3, 0.3) });
      }
      for (let i = 0; i < 10; i++) { const an = rnd(0.4, Math.PI - 0.4); P.push({ k: 'spark', a, x: 0, y: 0.15, vx: Math.cos(an) * 3, vy: Math.sin(an) * 3, t0: t, life: 0.3, w: 1, col: '255,235,200' }); }
    } else if (n.kind === 'flash') {
      P.push({ k: 'glow', tex: 'white', a, x: 0, y: 0.6, r0: 1.5, r1: 4.5, t0: t, life: 0.45, alpha: 1 });
      P.push({ k: 'streak', a, x: 0, y: 0.6, t0: t, life: 0.5, w: 14, h: 0.22 });
      P.push({ k: 'full', col: '255,255,255', t0: t, life: 0.25, alpha: clamp(n.a.ppm / 220, 0.08, 0.5) });
      for (let i = 0; i < 8; i++) P.push({ k: 'puff', tex: 'smoke', i: i % 4, a, x: rnd(-0.3, 0.3), y: rnd(0.3, 0.9), vx: rnd(-0.4, 0.4), vy: rnd(0.3, 0.8), r0: 0.3, r1: rnd(0.8, 1.3), t0: t + 0.1, life: rnd(1.5, 2.4), alpha: 0.5, drag: 0.8 });
    } else if (n.kind === 'emp') {
      P.push({ k: 'glow', tex: 'blue', a, x: 0, y: 0.9, r0: 0.6, r1: 3.2, t0: t, life: 0.7, alpha: 1, pulse: true });
      P.push({ k: 'ring', a, t0: t, life: 0.6, r1: 6, col: '120,210,255' });
      P.push({ k: 'ring', a, t0: t + 0.15, life: 0.7, r1: 5, col: '120,210,255' });
      P.push({ k: 'arcs', a, t0: t, life: 1.1 });
      for (let i = 0; i < 22; i++) { const an = rnd(0, Math.PI * 2), sp = rnd(2, 7); P.push({ k: 'spark', a, x: 0, y: 0.9, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp, t0: t, life: rnd(0.3, 0.6), w: 1.4, col: '150,225,255', nograv: true }); }
    }
  }

  /* ------------------------------------------------------------ victim */
  incoming(kind, fuse, t) { this.screen.push({ k: 'incoming', kind, t0: t, life: fuse }); }
  hit(kind, dur, t) {
    const W = this.W, H = this.H, S = this.screen;
    if (kind === 'frag') {
      S.push({ k: 'full', col: '255,214,160', t0: t, life: 0.18, alpha: 0.85 });
      for (let i = 0; i < 70; i++) { // dirt and grit thrown at the lens
        const an = rnd(0, Math.PI * 2), sp = rnd(400, 1500);
        S.push({ k: 'grit', x: W / 2 + rnd(-W * 0.15, W * 0.15), y: H * 0.65 + rnd(-H * 0.1, H * 0.15), vx: Math.cos(an) * sp, vy: Math.sin(an) * sp - 200, s: rnd(1.5, 4), g: rnd(0, 1), t0: t, life: rnd(0.25, 0.6) });
      }
      for (let i = 0; i < 12; i++) S.push({ k: 'haze', tex: 'dust', i: i % 3, x: rnd(0, W), y: rnd(H * 0.45, H * 1.1), vx: rnd(-30, 30), vy: rnd(-40, -10), r: rnd(0.35, 0.6) * Math.max(W, H), t0: t + rnd(0, 0.15), life: rnd(1.8, 2.8), alpha: 0.55 });
      this.shake = Math.max(this.shake, 1);
    }
    if (kind === 'smoke') {
      // a thick cloud that covers the view, then thins out unevenly so gaps open up
      const n = 20, D = Math.max(W, H);
      for (let i = 0; i < n; i++) {
        // a few big dense banks plus smaller wisps; each clears at its own time so gaps open up
        const big = i < 8;
        S.push({ k: 'haze', tex: 'smoke', i: i % 4, x: rnd(-0.05, 1.05) * W, y: rnd(0, 1.1) * H, vx: rnd(-22, 22), vy: rnd(-12, 3), r: (big ? rnd(0.42, 0.6) : rnd(0.22, 0.36)) * D,
          rot: rnd(0, 6.3), vr: rnd(-0.08, 0.08), t0: t + rnd(0, 0.45), life: big ? dur + rnd(-2.6, 0.6) : dur + rnd(-4, -1), alpha: big ? rnd(0.78, 0.95) : rnd(0.55, 0.8), fadeIn: 0.6, fadeOut: rnd(1.6, 2.8), grow: big ? 0.05 : 0.12 });
      }
    }
    if (kind === 'emp') {
      S.push({ k: 'static', t0: t, life: dur });
      S.push({ k: 'edgearcs', t0: t, life: 1.2 });
    }
  }

  /* ------------------------------------------------------------- frame */
  frame(dt, t) {
    const g = this.g, W = this.W, H = this.H, T = textures();
    if (!W) return;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H);
    if (!this.busy) return;
    // grenades in flight / about to go off
    for (const n of this.world) {
      const a = this.anchor(n.a), age = t - n.t0;
      if (!n.boom && age >= n.fuse) { n.boom = true; this.boom(n, t); this.onBoom && this.onBoom(n); }
      if (n.boom) continue;
      const f = age / n.flight;
      const size = Math.max(5, a.ppm * 0.09);
      let x, y, sz, rot = age * n.spin;
      if (f < 1) {
        const k = ease(f), sx = W * 0.82, sy = H * 1.04;
        x = sx + (a.x - sx) * k; y = sy + (a.y - sy) * f - Math.sin(Math.PI * f) * H * 0.28;
        sz = 22 + (size - 22) * k;
      } else { // landed: a small bounce, then rests at their feet
        const b = Math.max(0, 1 - (age - n.flight) * 5); x = a.x + (1 - b) * size * 0.8; y = a.y - Math.abs(Math.sin((age - n.flight) * 18)) * b * size * 1.2; sz = size; rot = n.spin * n.flight + b * 2;
      }
      drawGrenade(g, n.kind, x, y, sz, rot, age);
      if (n.kind === 'smoke' && f >= 1 && Math.random() < 0.5) this.parts.push({ k: 'puff', tex: 'smoke', i: (Math.random() * 4) | 0, a, x: 0, y: 0.1, vx: rnd(-0.3, 0.3), vy: rnd(0.5, 1), r0: 0.08, r1: 0.4, t0: t, life: 0.8, alpha: 0.6, drag: 0.5 });
    }
    this.world = this.world.filter((n) => !n.boom);
    // world particles (metres around the anchor; x right, y up)
    const P = this.parts; const keep = [];
    for (const p of P) {
      const age = t - p.t0; if (age < 0) { keep.push(p); continue; }
      const f = age / p.life; if (f >= 1) continue; keep.push(p);
      const a = p.a || null; if (a) this.anchor(a);
      const m = a ? a.ppm : 1;
      if (p.vx != null) {
        const drag = p.drag || 0; const dd = Math.exp(-drag * dt);
        p.vx *= dd; if (!p.nograv && (p.k === 'spark' || p.k === 'debris')) p.vy -= 9.8 * dt; else p.vy *= dd;
        p.x += p.vx * dt; p.y += p.vy * dt;
        if ((p.k === 'debris' || p.k === 'spark') && p.y < 0) { p.y = 0; p.vy *= -0.3; p.vx *= 0.6; }
      }
      const sx = a ? a.x + p.x * m : 0, sy = a ? a.y - p.y * m + (p.z || 0) * m * 0.12 : 0;
      if (p.k === 'glow') {
        const r = (p.r0 + (p.r1 - p.r0) * ease(f)) * m; let al = p.alpha * (1 - f) * (1 - f);
        if (p.pulse) al *= 0.6 + 0.4 * Math.sin(age * 40);
        g.globalCompositeOperation = 'lighter'; g.globalAlpha = al; g.drawImage(T[p.tex], sx - r, sy - r, r * 2, r * 2);
      } else if (p.k === 'puff') {
        const grow = p.grow ? Math.pow(f, 0.6) : ease(f);
        const r = (p.r0 + (p.r1 - p.r0) * grow) * m;
        const al = p.alpha * Math.min(1, age / 0.25) * (f > 0.55 ? 1 - (f - 0.55) / 0.45 : 1);
        g.globalCompositeOperation = 'source-over'; g.globalAlpha = al;
        if (p.rot != null || p.flat) { if (p.vr) p.rot += p.vr * dt; g.save(); g.translate(sx, sy); if (p.rot) g.rotate(p.rot); g.scale(1, p.flat || 1); g.drawImage(T[p.tex][p.i], -r, -r, r * 2, r * 2); g.restore(); }
        else g.drawImage(T[p.tex][p.i], sx - r, sy - r, r * 2, r * 2);
      } else if (p.k === 'spark') {
        g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1 - f; g.strokeStyle = `rgba(${p.col || '255,200,110'},1)`; g.lineWidth = p.w * Math.min(2, m / 60 + 0.6);
        g.beginPath(); g.moveTo(sx, sy); g.lineTo(sx - p.vx * m * 0.03, sy + p.vy * m * 0.03); g.stroke();
      } else if (p.k === 'debris') {
        p.rot += p.vr * dt; const s = Math.max(1.5, p.s * m);
        g.globalCompositeOperation = 'source-over'; g.globalAlpha = Math.min(1, (1 - f) * 2); g.fillStyle = '#2a2420';
        g.save(); g.translate(sx, sy); g.rotate(p.rot); g.fillRect(-s / 2, -s / 3, s, s * 0.66); g.restore();
      } else if (p.k === 'ring') {
        const r = p.r1 * ease(f) * m; g.globalCompositeOperation = 'lighter'; g.globalAlpha = (1 - f) * (p.alpha || 0.7);
        g.strokeStyle = `rgba(${p.col || '255,240,220'},1)`; g.lineWidth = Math.max(1.5, m * 0.08 * (1 - f));
        g.beginPath(); g.ellipse(a.x, a.y, r, r * 0.3, 0, 0, Math.PI * 2); g.stroke();
      } else if (p.k === 'streak') {
        const al = (1 - f) * (1 - f); g.globalCompositeOperation = 'lighter'; g.globalAlpha = al;
        const w = p.w * m * (0.6 + f * 0.6), hh = Math.max(3, p.h * m);
        g.drawImage(T.white, sx - w / 2, sy - hh / 2, w, hh);
      } else if (p.k === 'full') {
        g.globalCompositeOperation = 'lighter'; g.globalAlpha = p.alpha * (1 - f); g.fillStyle = `rgb(${p.col})`; g.fillRect(0, 0, W, H);
      } else if (p.k === 'arcs') {
        g.globalCompositeOperation = 'lighter'; const al = (1 - f);
        const cx = a.x, cy = a.y - 0.9 * m;
        for (let i = 0; i < 6; i++) bolt(g, cx, cy, cx + rnd(-2, 2) * m, cy + rnd(-1.6, 1.4) * m, al, m);
      }
    }
    this.parts = keep;
    // things happening to me (screen space)
    const S = []; let staticOn = null;
    for (const s of this.screen) {
      const age = t - s.t0; if (age < 0) { S.push(s); continue; }
      const f = age / s.life; if (f >= 1) continue; S.push(s);
      if (s.k === 'full') { g.globalCompositeOperation = 'lighter'; g.globalAlpha = s.alpha * (1 - f) * (1 - f); g.fillStyle = `rgb(${s.col})`; g.fillRect(0, 0, W, H); }
      else if (s.k === 'grit') {
        const k = age; const x = s.x + s.vx * k, y = s.y + s.vy * k + 600 * k * k, sz = s.s * (1 + age * 5);
        g.globalCompositeOperation = 'source-over'; g.globalAlpha = Math.min(1, (1 - f) * 1.6); g.fillStyle = s.g > 0.5 ? '#3b3026' : '#6b5a46';
        g.beginPath(); g.ellipse(x, y, sz, sz * 0.75, s.vx, 0, Math.PI * 2); g.fill();
      } else if (s.k === 'haze') {
        s.x += s.vx * dt; s.y += s.vy * dt; if (s.vr) s.rot += s.vr * dt;
        const fin = s.fadeIn ? clamp(age / s.fadeIn, 0, 1) : clamp(age / 0.2, 0, 1);
        const fo = s.fadeOut ? clamp((s.life - age) / s.fadeOut, 0, 1) : (1 - f);
        const al = s.alpha * fin * fo; const r = s.r * (1 + age * (s.grow || 0.03));
        g.globalCompositeOperation = 'source-over'; g.globalAlpha = al;
        if (s.rot) { g.save(); g.translate(s.x, s.y); g.rotate(s.rot); g.drawImage(T[s.tex][s.i], -r, -r, r * 2, r * 2); g.restore(); }
        else g.drawImage(T[s.tex][s.i], s.x - r, s.y - r, r * 2, r * 2);
      } else if (s.k === 'static') staticOn = { s, f, age };
      else if (s.k === 'edgearcs') {
        g.globalCompositeOperation = 'lighter'; const al = 1 - f, m = Math.min(W, H) / 6;
        for (let i = 0; i < 5; i++) { const side = Math.random() < 0.5; const x0 = side ? rnd(0, W) : (Math.random() < 0.5 ? 0 : W), y0 = side ? (Math.random() < 0.5 ? 0 : H) : rnd(0, H); bolt(g, x0, y0, x0 + rnd(-1, 1) * m * 2, y0 + rnd(-1, 1) * m * 2, al, m); }
      } else if (s.k === 'incoming') {
        // fuse warning: grenade badge with a countdown ring
        const x = W / 2, y = H * 0.74, R = Math.min(30, H * 0.06), blink = 0.55 + 0.45 * Math.abs(Math.sin(age * 9));
        g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
        g.fillStyle = 'rgba(0,0,0,.55)'; g.beginPath(); g.arc(x, y, R + 6, 0, Math.PI * 2); g.fill();
        g.strokeStyle = `rgba(255,69,58,${blink})`; g.lineWidth = 4; g.beginPath(); g.arc(x, y, R + 2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - f)); g.stroke();
        drawGrenade(g, s.kind, x, y + 2, R * 0.9, 0, age, true);
      }
    }
    this.screen = S;
    if (staticOn) {
      const { f, age } = staticOn, k = f < 0.15 ? 1 : f > 0.75 ? (1 - f) / 0.25 : 0.55 + 0.25 * Math.random();
      g.globalCompositeOperation = 'source-over';
      const nt = T.noise[(age * 30 | 0) % 3]; const pat = g.createPattern(nt, 'repeat');
      g.globalAlpha = 0.16 * k; g.fillStyle = pat; g.save(); g.translate(rnd(0, 128), rnd(0, 128)); g.fillRect(-128, -128, W + 256, H + 256); g.restore();
      // tearing bars and dropouts
      for (let i = 0; i < 4; i++) if (Math.random() < 0.5 * k) { const y = rnd(0, H), hh = rnd(2, 26); g.globalAlpha = rnd(0.15, 0.45) * k; g.fillStyle = Math.random() < 0.5 ? '#3ec6ff' : '#ff2d75'; g.fillRect(0, y, W, hh); }
      if (Math.random() < 0.05 * k) { g.globalAlpha = 0.65; g.fillStyle = '#000'; g.fillRect(0, 0, W, H); }
    }
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    this.shake = Math.max(0, this.shake - dt * 2.5);
  }
}

/* ---------------------------------------------------------------- drawing */
function drawGrenade(g, kind, x, y, s, rot, age, icon) {
  g.save(); g.translate(x, y); g.rotate(rot); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
  const body = kind === 'frag' ? '#3d4a2c' : kind === 'smoke' ? '#5b5f5c' : kind === 'flash' ? '#4a4f55' : '#23303a';
  const grd = g.createLinearGradient(-s / 2, -s / 2, s / 2, s / 2); grd.addColorStop(0, lighten(body, 60)); grd.addColorStop(0.5, body); grd.addColorStop(1, '#111');
  g.fillStyle = grd;
  if (kind === 'frag' || kind === 'emp') { g.beginPath(); g.ellipse(0, 0, s * 0.42, s * 0.5, 0, 0, Math.PI * 2); g.fill(); }
  else { const w = s * 0.62, hh = s * 1.05; g.beginPath(); g.roundRect ? g.roundRect(-w / 2, -hh / 2, w, hh, w * 0.2) : g.rect(-w / 2, -hh / 2, w, hh); g.fill(); }
  // fuse head and spoon
  g.fillStyle = '#8e8a80'; g.fillRect(-s * 0.13, -s * 0.66, s * 0.26, s * 0.18);
  g.strokeStyle = '#a9a59a'; g.lineWidth = Math.max(1, s * 0.07); g.beginPath(); g.moveTo(s * 0.1, -s * 0.6); g.quadraticCurveTo(s * 0.42, -s * 0.5, s * 0.36, -s * 0.1); g.stroke();
  if (kind === 'frag') { g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = Math.max(0.6, s * 0.04); for (const yy of [-0.18, 0.1, 0.36]) { g.beginPath(); g.moveTo(-s * 0.4, yy * s); g.lineTo(s * 0.4, yy * s); g.stroke(); } }
  if (kind === 'smoke' || kind === 'flash') { g.fillStyle = kind === 'smoke' ? '#d8d4c4' : '#e7c64a'; g.fillRect(-s * 0.31, -s * 0.08, s * 0.62, s * 0.14); }
  if (kind === 'emp') { g.fillStyle = `rgba(90,200,255,${0.6 + 0.4 * Math.sin(age * 20)})`; g.beginPath(); g.arc(0, 0, s * 0.14, 0, Math.PI * 2); g.fill(); }
  if (!icon && kind === 'frag') { g.fillStyle = `rgba(255,60,40,${Math.sin(age * 16) > 0 ? 0.9 : 0.2})`; g.beginPath(); g.arc(-s * 0.05, -s * 0.6, Math.max(1, s * 0.05), 0, Math.PI * 2); g.fill(); }
  g.restore();
}
function lighten(hex, n) { const v = parseInt(hex.slice(1), 16); const r = Math.min(255, (v >> 16) + n), gg = Math.min(255, ((v >> 8) & 255) + n), b = Math.min(255, (v & 255) + n); return `rgb(${r},${gg},${b})`; }
/** A jagged lightning bolt from (x0,y0) to (x1,y1). */
function bolt(g, x0, y0, x1, y1, al, m) {
  const pts = [[x0, y0]]; const n = 7;
  for (let i = 1; i < n; i++) { const f = i / n; pts.push([x0 + (x1 - x0) * f + rnd(-1, 1) * m * 0.18, y0 + (y1 - y0) * f + rnd(-1, 1) * m * 0.18]); }
  pts.push([x1, y1]);
  for (const [w, a] of [[Math.max(4, m * 0.08), 0.25], [Math.max(1.5, m * 0.025), 0.95]]) {
    g.globalAlpha = al * a; g.strokeStyle = a > 0.5 ? '#e6f8ff' : '#5ab8ff'; g.lineWidth = w; g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (const p of pts) g.lineTo(p[0], p[1]); g.stroke();
  }
}
