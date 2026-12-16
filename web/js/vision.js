/* Live Fire camera vision.
   - Back camera + MediaPipe Pose (on the phone, no server) finds up to 4 people.
   - Each person gets hit zones in video pixels: head circle, torso quad, arm/leg capsules.
   - Distance is estimated from the body's size in the picture.
   - IDENTITY: every person's clothing is turned into a colour signature (white-balanced
     hue/brightness histograms of the torso and thighs). Signatures from Player Scan are compared
     against it; only a confident, stable match can be shot. Anyone else is a CIVILIAN.
   - ?sim replaces the camera with drawn figures so the whole game can be tested on a PC. */
import { clamp, segDist, OneEuro } from './util.js';

const MP = new URL('../vendor/mediapipe/', import.meta.url).href;
const MODEL = { lite: MP + 'pose_landmarker_lite.task', full: MP + 'pose_landmarker_full.task' };
const HFOV = 66; // typical phone main camera, landscape, degrees
const L = { nose: 0, lEar: 7, rEar: 8, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lHip: 23, rHip: 24, lKn: 25, rKn: 26, lAn: 27, rAn: 28 };
const NB = 28; // signature bins: 12 hues x 2 saturations + 4 greys

export const STRICT = {
  relaxed: { match: 0.70, margin: 0.04, civ: 0.56 },
  normal: { match: 0.76, margin: 0.06, civ: 0.62 },
  strict: { match: 0.82, margin: 0.08, civ: 0.68 },
};

export class Vision {
  constructor({ video, sim }) {
    this.video = video; this.sim = sim ? new SimCam(sim) : null;
    this.persons = []; this.tracks = []; this.trackSeq = 0;
    this.roster = []; this.mode = 'scan'; this.strict = STRICT.normal; this.self = null;
    this.zoom = 1; this.lum = 0.5; this.fps = 0; this.ready = false; this.err = null;
    this.small = document.createElement('canvas'); this.sctx = this.small.getContext('2d', { willReadFrequently: true });
    this.lastSample = 0; this.lastVT = -1; this.busy = false; this.detMs = 0; this.frames = 0; this.fpsT = performance.now();
    this.wb = [1, 1, 1];
    this.memory = []; // identities of people who just left the picture, to re-tag them instantly
    this.learned = {}; // pid -> views this phone learned during play (its own camera and light)
    this.now = 0;
  }
  get vw() { return this.sim ? this.sim.w : this.video.videoWidth || 1280; }
  get vh() { return this.sim ? this.sim.h : this.video.videoHeight || 720; }
  get source() { return this.sim ? this.sim.canvas : this.video; }

  async start(quality = 'lite', onStage) {
    if (this.sim) { this.ready = true; return; }
    onStage && onStage('camera');
    const want = { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } } };
    this.stream = await navigator.mediaDevices.getUserMedia(want);
    this.video.srcObject = this.stream; this.video.muted = true; this.video.playsInline = true;
    await this.video.play().catch(() => {});
    await new Promise((r) => { if (this.video.readyState >= 2) r(); else this.video.onloadeddata = () => r(); });
    onStage && onStage('model');
    const vision = await import(MP + 'vision_bundle.mjs');
    const files = await vision.FilesetResolver.forVisionTasks(MP + 'wasm');
    const opt = (d) => ({ baseOptions: { modelAssetPath: MODEL[quality] || MODEL.lite, delegate: d }, runningMode: 'VIDEO', numPoses: 4,
      minPoseDetectionConfidence: 0.4, minPosePresenceConfidence: 0.4, minTrackingConfidence: 0.4 });
    try { this.lm = await vision.PoseLandmarker.createFromOptions(files, opt('GPU')); }
    catch (e) { this.lm = await vision.PoseLandmarker.createFromOptions(files, opt('CPU')); }
    this.ready = true;
  }
  stop() { try { this.stream && this.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ } try { this.lm && this.lm.close(); } catch (e) { /* ignore */ } this.lm = null; this.ready = false; }
  /** Android Chrome can switch on the phone's torch through the camera track. */
  async torch(on) { try { const t = this.stream && this.stream.getVideoTracks()[0]; if (t && t.getCapabilities && t.getCapabilities().torch) { await t.applyConstraints({ advanced: [{ torch: !!on }] }); return true; } } catch (e) { /* not supported */ } return false; }

  /** Who can be shot. list: [{ pid, rel: 'enemy'|'ally', views: [sig, ...] }] */
  setRoster(list, mode, strict) {
    list = list || [];
    // the same roster arrives again on every room update: only start over when it really changed
    const key = (mode || 'scan') + '|' + (strict || 'normal') + '|' + list.map((r) => r.pid + ':' + r.rel + ':' + (r.views ? r.views.length + ':' + (r.views[0] && r.views[0].t ? r.views[0].t.slice(0, 4).join() : '') : 0)).join(';');
    this.roster = list; this.mode = mode || 'scan'; this.strict = STRICT[strict] || STRICT.normal;
    if (key === this.rosterKey) return;
    this.rosterKey = key;
    for (const t of this.tracks) { t.score = {}; t.n = 0; t.state = 'unknown'; t.pid = null; t.drop = 0; }
    this.memory = [];
  }

  /* ---------------------------------------------------------- per frame */
  update(t) {
    if (!this.ready) return;
    const tm = performance.now();
    let poses = null;
    if (this.sim) { poses = this.sim.step(t); }
    else {
      const v = this.video;
      if (!this.lm || v.readyState < 2 || v.currentTime === this.lastVT) return;
      // on slow phones skip every other frame instead of falling behind
      if (this.detMs > 45 && (this.frames & 1)) { this.frames++; return; }
      this.lastVT = v.currentTime;
      try { const r = this.lm.detectForVideo(v, tm); poses = r.landmarks || []; } catch (e) { return; }
      this.detMs = this.detMs * 0.8 + (performance.now() - tm) * 0.2;
    }
    this.frames++;
    if (tm - this.fpsT > 1000) { this.fps = Math.round(this.frames * 1000 / (tm - this.fpsT)); this.frames = 0; this.fpsT = tm; }
    const sampleNow = tm - this.lastSample > 66;
    if (sampleNow && !this.sim) { this.grab(); this.lastSample = tm; }
    const persons = [];
    for (let i = 0; i < poses.length; i++) {
      const p = this.build(poses[i], this.sim ? this.sim.meta[i] : null);
      if (!p) continue;
      if (this.sim) p.sig = this.sim.meta[i].sig;
      else if (sampleNow) p.sig = this.signature(p);
      persons.push(p);
    }
    const ts = tm / 1000; this.now = ts;
    this.associate(persons, ts);
    // steady hit zones: smooth each person's joints over time (fast moves still pass through)
    for (let i = 0; i < persons.length; i++) {
      const p = persons[i], tr = p.track; if (!tr) continue;
      const q = this.build(this.smooth(tr, p.lm, ts), p.meta);
      if (!q) continue;
      for (const k of ['track', 'id', 'state', 'pid', 'conf', 'sig', 'dist']) q[k] = p[k];
      persons[i] = q; tr.last = q;
    }
    // a missed detection (motion blur, recoil shake) must not make a person vanish for a frame:
    // keep recently seen people for a moment, moved along with their last motion
    for (const tr of this.tracks) {
      if (tr.seen === ts || !tr.last) continue;
      const age = ts - tr.seen; if (age > 0.35) continue;
      persons.push(shift(tr.last, tr.vx * Math.min(age, 0.15), tr.vy * Math.min(age, 0.15), tr, this));
    }
    this.persons = persons;
  }
  smooth(tr, lm, t) {
    if (!tr.f) tr.f = [];
    const out = new Array(lm.length);
    for (let i = 0; i < lm.length; i++) {
      const f = tr.f[i] || (tr.f[i] = [new OneEuro(1.6, 6), new OneEuro(1.6, 6)]);
      out[i] = { x: f[0].filter(lm[i].x, t), y: f[1].filter(lm[i].y, t), visibility: lm[i].visibility };
    }
    return out;
  }

  /** Landmarks (0..1) -> geometry in video pixels. */
  build(lm, meta) {
    const W = this.vw, H = this.vh;
    const P = (i) => ({ x: lm[i].x * W, y: lm[i].y * H, v: lm[i].visibility == null ? 1 : lm[i].visibility });
    const ls = P(L.lSh), rs = P(L.rSh);
    if (ls.v < 0.35 && rs.v < 0.35) return null;
    const shW = Math.hypot(ls.x - rs.x, ls.y - rs.y);
    if (shW < W * 0.015) return null;
    const sm = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
    let lh = P(L.lHip), rh = P(L.rHip);
    const hipsOk = lh.v > 0.3 && rh.v > 0.3 && lh.y < H * 1.05 && rh.y < H * 1.05;
    if (!hipsOk) { const d = shW * 1.45; lh = { x: ls.x, y: ls.y + d, v: 0 }; rh = { x: rs.x, y: rs.y + d, v: 0 }; }
    const hm = { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 };
    const torsoLen = Math.hypot(hm.x - sm.x, hm.y - sm.y);
    // head
    const nose = P(L.nose), le = P(L.lEar), re = P(L.rEar);
    const earW = le.v > 0.3 && re.v > 0.3 ? Math.hypot(le.x - re.x, le.y - re.y) : 0;
    const hr = Math.max(earW * 0.72, shW * 0.27, torsoLen * 0.17);
    let hc = nose.v > 0.3 ? { x: nose.x, y: nose.y - hr * 0.25 } : { x: sm.x, y: sm.y - hr * 1.6 };
    if (earW) hc = { x: (le.x + re.x + nose.x) / 3, y: Math.min(nose.y, (le.y + re.y) / 2) - hr * 0.18 };
    // torso quad, widened a little (clothes are wider than the skeleton)
    const grow = (a, b, k) => ({ x: a.x + (a.x - b.x) * k, y: a.y + (a.y - b.y) * k });
    const torso = [grow(ls, rs, 0.16), grow(rs, ls, 0.16), grow(rh, lh, 0.22), grow(lh, rh, 0.22)];
    const limbs = [];
    const seg = (a, b, r) => { const A = P(a), B = P(b); if (A.v > 0.3 && B.v > 0.3) limbs.push({ a: A, b: B, r }); };
    seg(L.lSh, L.lEl, shW * 0.12); seg(L.rSh, L.rEl, shW * 0.12); seg(L.lEl, L.lWr, shW * 0.1); seg(L.rEl, L.rWr, shW * 0.1);
    if (hipsOk) { seg(L.lHip, L.lKn, shW * 0.17); seg(L.rHip, L.rKn, shW * 0.17); seg(L.lKn, L.lAn, shW * 0.13); seg(L.rKn, L.rAn, shW * 0.13); }
    // distance from size: torso length is ~0.5 m and changes least when people turn
    const f = (Math.max(W, H) / 2) / Math.tan(HFOV / 2 * Math.PI / 180);
    const dT = hipsOk ? 0.5 * f / torsoLen : 0;
    const dS = 0.36 * f / (shW * 1.12);
    const dist = clamp(hipsOk ? dT * 0.75 + Math.min(dT * 1.4, dS) * 0.25 : dS, 0.6, 120);
    // box
    const xs = [hc.x - hr, hc.x + hr, ...torso.map((q) => q.x), ...limbs.flatMap((s) => [s.a.x, s.b.x])];
    const ys = [hc.y - hr, ...torso.map((q) => q.y), ...limbs.flatMap((s) => [s.a.y, s.b.y])];
    const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    // phone raised: both wrists up in front of the chest/face, close together
    const lw = P(L.lWr), rw = P(L.rWr);
    let phoneUp = false;
    if (lw.v > 0.35 && rw.v > 0.35) {
      const up = lw.y < hm.y - torsoLen * 0.25 && rw.y < hm.y - torsoLen * 0.25;
      const close = Math.hypot(lw.x - rw.x, lw.y - rw.y) < shW * 1.7;
      phoneUp = up && close;
    }
    return { lm, head: { x: hc.x, y: hc.y, r: hr }, torso, limbs, shW, torsoLen, hipsOk, dist, box, phoneUp, cx: (sm.x + hm.x) / 2, cy: (sm.y + hm.y) / 2, ls, rs, lh, rh, meta };
  }

  /* --------------------------------------------------- colour signature */
  grab() {
    const W = this.vw, H = this.vh, sw = 192, sh = Math.round(192 * H / W);
    if (this.small.width !== sw || this.small.height !== sh) { this.small.width = sw; this.small.height = sh; }
    this.sctx.drawImage(this.source, 0, 0, sw, sh);
    this.img = this.sctx.getImageData(0, 0, sw, sh);
    // grey-world white balance + exposure, so two phones / two rooms see similar colours
    const d = this.img.data; let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 16) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    r /= n; g /= n; b /= n; const m = (r + g + b) / 3 || 1;
    this.wb = [clamp(m / (r || 1), 0.6, 1.6), clamp(m / (g || 1), 0.6, 1.6), clamp(m / (b || 1), 0.6, 1.6)];
    this.expo = clamp(118 / m, 0.55, 2.2);
    this.lum = m / 255;
  }
  pix(x, y) { // video px -> balanced rgb (0..1), 3x3 average
    const im = this.img; if (!im) return null;
    const sx = Math.round(x / this.vw * im.width), sy = Math.round(y / this.vh * im.height);
    if (sx < 1 || sy < 1 || sx >= im.width - 1 || sy >= im.height - 1) return null;
    let r = 0, g = 0, b = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const i = ((sy + dy) * im.width + sx + dx) * 4; r += im.data[i]; g += im.data[i + 1]; b += im.data[i + 2]; }
    const k = this.expo / 9 / 255;
    return [clamp(r * k * this.wb[0], 0, 1), clamp(g * k * this.wb[1], 0, 1), clamp(b * k * this.wb[2], 0, 1)];
  }
  signature(p) {
    const T = new Float32Array(NB); let tn = 0;
    const [a, b, c, d] = [p.ls, p.rs, p.rh, p.lh];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
      const u = 0.18 + 0.64 * (i / 5), v = 0.12 + 0.76 * (j / 5);
      const top = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, bot = { x: d.x + (c.x - d.x) * u, y: d.y + (c.y - d.y) * u };
      const x = top.x + (bot.x - top.x) * v, y = top.y + (bot.y - top.y) * v;
      const px = this.pix(x, y); if (px) { addBin(T, px); tn++; }
    }
    let Lg = null;
    if (p.hipsOk) {
      const lk = p.lm[L.lKn], rk = p.lm[L.rKn];
      Lg = new Float32Array(NB); let ln = 0;
      for (const [h, k] of [[p.lh, lk], [p.rh, rk]]) {
        if (!k || (k.visibility != null && k.visibility < 0.3)) continue;
        for (let s = 0; s < 4; s++) { const tt = 0.2 + s * 0.18; const px = this.pix(h.x + (k.x * this.vw - h.x) * tt, h.y + (k.y * this.vh - h.y) * tt); if (px) { addBin(Lg, px); ln++; } }
      }
      if (ln < 3) Lg = null; else norm(Lg);
    }
    if (tn < 12) return null;
    norm(T);
    return { t: Array.from(T, r3), l: Lg ? Array.from(Lg, r3) : null };
  }

  /* --------------------------------------------- tracking + identity */
  associate(persons, t) {
    const used = new Set();
    // closest first, so two people crossing don't swap tracks
    const pairs = [];
    for (let i = 0; i < persons.length; i++) for (const tr of this.tracks) {
      const p = persons[i], dt = Math.min(0.3, t - tr.seen);
      const px = tr.cx + tr.vx * dt, py = tr.cy + tr.vy * dt;
      pairs.push({ i, tr, d: Math.hypot(px - p.cx, py - p.cy) / Math.max(p.shW, 30) });
    }
    pairs.sort((a, b) => a.d - b.d);
    const got = new Map();
    for (const q of pairs) { if (q.d > 3 || got.has(q.i) || used.has(q.tr)) continue; got.set(q.i, q.tr); used.add(q.tr); }
    for (let i = 0; i < persons.length; i++) {
      const p = persons[i];
      let tr = got.get(i);
      if (!tr) { tr = { id: ++this.trackSeq, score: {}, n: 0, age: 0, born: t, dist: p.dist, state: 'unknown', pid: null, vx: 0, vy: 0, cx: p.cx, cy: p.cy, seen: t, sigs: [], drop: 0 }; this.tracks.push(tr); }
      const dt = t - tr.seen;
      if (dt > 0.25 && tr.pid) tr.drop = Math.max(tr.drop, 1);
      if (dt > 0 && dt < 0.5 && tr.age) { const k = 0.4; tr.vx = tr.vx * (1 - k) + ((p.cx - tr.cx) / dt) * k; tr.vy = tr.vy * (1 - k) + ((p.cy - tr.cy) / dt) * k; }
      tr.cx = p.cx; tr.cy = p.cy; tr.seen = t; tr.age++;
      tr.dist = tr.dist * 0.7 + p.dist * 0.3; p.dist = tr.dist;
      p.track = tr;
      if (p.sig) { tr.sig = p.sig; tr.sigT = t; tr.sigs.push(p.sig); if (tr.sigs.length > 10) tr.sigs.shift(); this.scoreTrack(tr, p, t); }
      p.id = tr.id; p.state = tr.state; p.pid = tr.pid; p.conf = tr.conf || 0;
    }
    // forget tracks that left; remember who they were for a few seconds
    const keep = [];
    for (const tr of this.tracks) {
      if (t - tr.seen < 1.2) { keep.push(tr); continue; }
      if (tr.pid && tr.sigs.length >= 3) this.memory.push({ pid: tr.pid, sig: sigAverage(tr.sigs), t: tr.seen });
    }
    this.tracks = keep;
    this.memory = this.memory.filter((m) => t - m.t < 6).slice(-8);
  }
  views(pid, r) { const l = this.learned[pid]; return l && l.length ? r.views.concat(l) : r.views; }
  scoreTrack(tr, p, t) {
    const S = this.strict;
    if (this.mode === 'open') { // 1v1 without scanning: anyone in the picture is the opponent
      const e = this.roster.find((r) => r.rel === 'enemy');
      tr.state = e ? 'enemy' : 'unknown'; tr.pid = e ? e.pid : null; tr.conf = 1; return;
    }
    tr.n++;
    const k = Math.max(0.35, 1 / tr.n); // the first readings count fully, then settle into a running average
    const base = {};
    for (const r of this.roster) {
      if (!r.views || !r.views.length) continue;
      let s = 0, s0 = 0;
      for (const v of r.views) s0 = Math.max(s0, sigSim(p.sig, v));
      s = s0; const l = this.learned[r.pid]; if (l) for (const v of l) s = Math.max(s, sigSim(p.sig, v) - 0.01);
      base[r.pid] = s0;
      const prev = tr.score[r.pid]; tr.score[r.pid] = prev == null ? s : prev * (1 - k) + s * k;
    }
    const ranked = this.roster.filter((r) => tr.score[r.pid] != null).map((r) => ({ r, s: tr.score[r.pid] })).sort((a, b) => b.s - a.s);
    const best = ranked[0], second = ranked[1];
    if (!best) { tr.state = 'civ'; tr.pid = null; tr.conf = 0; return; }
    const bonus = p.phoneUp ? 0.03 : -0.01;
    const s = best.s + bonus, margin = second ? best.s - second.s : 1;
    tr.conf = s;
    // already identified: hold on to it through small dips, so the tag doesn't flicker while you aim
    if (tr.pid) {
      const mine = (tr.score[tr.pid] || 0) + bonus, rival = ranked.find((x) => x.r.pid !== tr.pid);
      // this reading alone: if it clearly isn't them (a different person stepped into the track), let go fast
      let now = 0; const rr = this.roster.find((x) => x.pid === tr.pid);
      if (rr && rr.views) for (const v of this.views(tr.pid, rr)) now = Math.max(now, sigSim(p.sig, v));
      if (now < S.civ - 0.05) tr.drop += 1;
      const ok = mine >= S.civ + 0.03 && now >= S.civ - 0.05 && !(rival && rival.s > mine + S.margin);
      if (ok) { tr.drop = 0; const r = this.roster.find((x) => x.pid === tr.pid); if (r) tr.state = r.rel; this.learn(tr, base, ranked, t); return; }
      if (++tr.drop < 3) return;
      tr.pid = null; tr.state = 'unknown'; tr.drop = 0;
    }
    // someone who stepped out of view a moment ago is recognised straight away
    if (tr.n <= 4) {
      for (const m of this.memory) {
        const r = this.roster.find((x) => x.pid === m.pid); if (!r) continue;
        if (sigSim(p.sig, m.sig) >= S.match + 0.1 && (tr.score[m.pid] || 0) >= best.s - S.margin) { tr.state = r.rel; tr.pid = r.pid; tr.drop = 0; return; }
      }
    }
    if (s >= S.match && margin >= S.margin && tr.n >= 2) { tr.state = best.r.rel; tr.pid = best.r.pid; tr.drop = 0; tr.since = t; }
    else if (s < S.civ && tr.n >= 2) { tr.state = 'civ'; tr.pid = null; }
    else if (tr.state !== 'civ' || s >= S.civ) { tr.state = 'unknown'; tr.pid = null; tr.guess = best.r.pid; }
  }
  /** While a player is clearly identified, store how THIS phone sees them (its camera, this light):
      later sightings then match faster. Only from very clear, unambiguous matches against the scan itself. */
  learn(tr, base, ranked, t) {
    const S = this.strict, pid = tr.pid;
    if (!tr.since) tr.since = t;
    if (t - tr.since < 0.8 || tr.sigs.length < 6) return;
    const b0 = base[pid] || 0; let other = 0; for (const k in base) if (k !== pid) other = Math.max(other, base[k]);
    if (b0 < S.match + 0.02 || b0 - other < S.margin * 1.5) return;
    const L = this.learned[pid] || (this.learned[pid] = []);
    if (L.lastT && t - L.lastT < 3) return;
    const sig = sigAverage(tr.sigs);
    // never learn a picture that looks more like someone else's scan
    for (const r of this.roster) if (r.pid !== pid && r.views) for (const v of r.views) if (sigSim(sig, v) > b0 - S.margin) return;
    L.push(sig); if (L.length > 2) L.shift(); L.lastT = t;
  }

  /* ------------------------------------------------------- hit test */
  /** Screen mapping: the video fills the screen (object-fit: cover) and is zoomed about the centre. */
  scale(W, H) { return Math.max(W / this.vw, H / this.vh) * this.zoom; }
  toScreen(x, y, W, H) { const s = this.scale(W, H); return { x: W / 2 + (x - this.vw / 2) * s, y: H / 2 + (y - this.vh / 2) * s }; }
  toVideo(sx, sy, W, H) { const s = this.scale(W, H); return { x: this.vw / 2 + (sx - W / 2) / s, y: this.vh / 2 + (sy - H / 2) / s }; }

  /** What is under video point (x,y)? Returns { person, zone } for the closest (largest) person, or null. */
  hitTest(x, y, tolPx = 0) {
    let hit = null;
    for (const p of this.persons) {
      const tol = Math.max(tolPx, p.shW * 0.1);
      let zone = null;
      if (Math.hypot(x - p.head.x, y - p.head.y) <= p.head.r + tol * 0.5) zone = 'head';
      else if (inQuad(x, y, p.torso) || quadDist(x, y, p.torso) <= tol) zone = 'body';
      else for (const s of p.limbs) if (segDist(x, y, s.a.x, s.a.y, s.b.x, s.b.y) <= s.r + tol) { zone = 'limb'; break; }
      if (zone && (!hit || p.shW > hit.person.shW)) hit = { person: p, zone };
    }
    return hit;
  }
  /** Signature of the one person in view, for Player Scan. */
  scanSample() {
    const ps = this.persons;
    if (!ps.length) return { err: 'none' };
    const big = ps.slice().sort((a, b) => b.shW - a.shW);
    if (big.length > 1 && big[1].shW > big[0].shW * 0.6) return { err: 'many' };
    const p = big[0];
    if (!p.hipsOk) return { err: 'far', p };
    const sig = p.sig || (p.track && p.track.sig && this.now - p.track.sigT < 0.25 ? p.track.sig : null);
    if (!sig) return { err: 'wait', p };
    return { sig, p };
  }
  /** A small JPEG of what the camera sees right now, for the killcam. */
  snapshot(w = 360, draw) {
    const c = document.createElement('canvas'); const s = this.source; const W = this.vw, H = this.vh;
    // crop to what was on screen (zoomed centre)
    const cw = W / this.zoom, ch = H / this.zoom;
    c.width = w; c.height = Math.round(w * 9 / 16);
    const g = c.getContext('2d');
    const ar = c.width / c.height, sw = Math.min(cw, ch * ar), sh = sw / ar;
    try { g.drawImage(s, (W - sw) / 2, (H - sh) / 2, sw, sh, 0, 0, c.width, c.height); } catch (e) { return null; }
    draw && draw(g, c.width, c.height);
    try { return c.toDataURL('image/jpeg', 0.68); } catch (e) { return null; }
  }
}

/* ---------------------------------------------------------- signature math */
function rgb2hsv(r, g, b) { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0; if (d) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; } return [h, mx ? d / mx : 0, mx]; }
function addBin(H, [r, g, b]) {
  const [h, s, v] = rgb2hsv(r, g, b);
  if (s >= 0.2 && v >= 0.16) {
    const off = s >= 0.45 ? 12 : 0; const f = h / 30, i0 = Math.floor(f) % 12, i1 = (i0 + 1) % 12, w = f - Math.floor(f);
    H[off + i0] += 1 - w; H[off + i1] += w;
  } else { // greys: black, dark, mid, light (soft)
    const f = clamp(v * 3, 0, 2.999), i0 = Math.floor(f), w = f - i0;
    H[24 + i0] += 1 - w; H[24 + Math.min(3, i0 + 1)] += w;
  }
}
function norm(H) { let s = 0; for (const x of H) s += x; if (s) for (let i = 0; i < H.length; i++) H[i] /= s; }
function bc(a, b) { let s = 0; for (let i = 0; i < NB; i++) s += Math.sqrt(Math.max(0, a[i]) * Math.max(0, b[i])); return s; }
const r3 = (x) => Math.round(x * 1000) / 1000;
export function sigSim(a, b) {
  if (!a || !b || !a.t || !b.t) return 0;
  const t = bc(a.t, b.t);
  if (a.l && b.l) return t * 0.7 + bc(a.l, b.l) * 0.3;
  return t;
}
/** Average several signatures (one scan collects ~20). */
export function sigAverage(list) {
  const T = new Float32Array(NB), Lg = new Float32Array(NB); let ln = 0;
  for (const s of list) { for (let i = 0; i < NB; i++) T[i] += s.t[i]; if (s.l) { ln++; for (let i = 0; i < NB; i++) Lg[i] += s.l[i]; } }
  norm(T); if (ln) norm(Lg);
  return { t: Array.from(T, r3), l: ln >= list.length * 0.4 ? Array.from(Lg, r3) : null };
}
/** How steady a set of samples is (1 = identical): used to reject a scan that caught two people. */
export function sigSpread(list) { if (list.length < 2) return 1; const avg = sigAverage(list); return list.reduce((s, x) => s + sigSim(x, avg), 0) / list.length; }

/** A copy of person p moved by (dx,dy) video px: used to keep a person for a moment after a missed detection. */
function shift(p, dx, dy, tr, v) {
  const m = (q) => ({ ...q, x: q.x + dx, y: q.y + dy });
  const lm = p.lm.map((q) => ({ ...q, x: q.x + dx / v.vw, y: q.y + dy / v.vh }));
  return { ...p, lm, head: { ...p.head, x: p.head.x + dx, y: p.head.y + dy }, torso: p.torso.map(m), limbs: p.limbs.map((s) => ({ ...s, a: m(s.a), b: m(s.b) })),
    box: { x0: p.box.x0 + dx, x1: p.box.x1 + dx, y0: p.box.y0 + dy, y1: p.box.y1 + dy }, cx: p.cx + dx, cy: p.cy + dy, ls: m(p.ls), rs: m(p.rs), lh: m(p.lh), rh: m(p.rh),
    sig: null, coast: true, track: tr, id: tr.id, state: tr.state, pid: tr.pid, conf: tr.conf || 0, dist: tr.dist };
}
function inQuad(x, y, q) { let inside = false; for (let i = 0, j = q.length - 1; i < q.length; j = i++) { const a = q[i], b = q[j]; if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside; } return inside; }
function quadDist(x, y, q) { let d = 1e9; for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; d = Math.min(d, segDist(x, y, a.x, a.y, b.x, b.y)); } return d; }

/* ------------------------------------------------------------- simulator
   Draws people on a canvas (a beach at dusk) and hands their landmarks straight to the pipeline.
   meta per person: { pid or null (civilian), sig } so identity matching runs for real. */
export class SimCam {
  constructor(opts) {
    this.w = 1280; this.h = 720; this.canvas = document.createElement('canvas'); this.canvas.width = this.w; this.canvas.height = this.h;
    this.g = this.canvas.getContext('2d'); this.people = []; this.meta = []; this.opts = opts || {};
    this.yaw = 0; this.pitch = 0;
  }
  /** people: [{ pid, color, sig, civ }] */
  setPeople(list) {
    this.people = list.map((p, i) => ({ ...p, ph: i * 2.1 + Math.random() * 3, wx: (i - (list.length - 1) / 2) * 3.5, wz: 8 + i * 4 + Math.random() * 4, sp: 0.4 + Math.random() * 0.5 }));
  }
  step(t) {
    const g = this.g, W = this.w, H = this.h;
    // backdrop: dusk sky, sea, wet sand (moves with the phone's turn)
    const hz = H * 0.42 + this.pitch * 300;
    const sky = g.createLinearGradient(0, 0, 0, hz); sky.addColorStop(0, '#2b3a55'); sky.addColorStop(1, '#c98b6a');
    g.fillStyle = sky; g.fillRect(0, 0, W, hz);
    const sea = g.createLinearGradient(0, hz, 0, H); sea.addColorStop(0, '#6f7f93'); sea.addColorStop(0.25, '#56677c'); sea.addColorStop(1, '#2e3440');
    g.fillStyle = sea; g.fillRect(0, hz, W, H - hz);
    g.fillStyle = 'rgba(255,220,180,.25)'; g.fillRect(0, hz - 2, W, 3);
    const poses = []; this.meta = [];
    for (const p of this.people) {
      const x = p.wx + Math.sin(t * p.sp + p.ph) * 4 - this.yaw * 12, z = p.wz + Math.cos(t * p.sp * 0.7 + p.ph) * 3;
      if (z < 1.5) continue;
      const f = (W / 2) / Math.tan(33 * Math.PI / 180);
      const sx = W / 2 + x / z * f, foot = hz + 1.0 / z * f * 1.6, sc = f / z; // 1.75 m tall
      if (sx < -200 || sx > W + 200) continue;
      const lm = figure(sx, foot, sc, t * 3 + p.ph, p.raised !== false);
      drawFigure(g, lm, sc, p.color || '#888', p.legs || '#333');
      poses.push(lm.map((q) => ({ x: q.x / W, y: q.y / H, visibility: 0.95 })));
      this.meta.push({ pid: p.pid, sig: p.sig });
    }
    return poses;
  }
}
function figure(x, foot, s, ph, raised) {
  const P = (dx, dy) => ({ x: x + dx * s, y: foot - dy * s });
  const sw = Math.sin(ph) * 0.12;
  const pts = new Array(33).fill(null).map(() => P(0, 1.5));
  pts[0] = P(0, 1.62); pts[2] = P(-0.03, 1.65); pts[5] = P(0.03, 1.65); pts[7] = P(-0.08, 1.63); pts[8] = P(0.08, 1.63);
  pts[11] = P(-0.2, 1.42); pts[12] = P(0.2, 1.42);
  if (raised) { pts[13] = P(-0.22, 1.22); pts[14] = P(0.22, 1.22); pts[15] = P(-0.06, 1.45); pts[16] = P(0.06, 1.45); }
  else { pts[13] = P(-0.24, 1.15); pts[14] = P(0.24, 1.15); pts[15] = P(-0.25 + sw, 0.9); pts[16] = P(0.25 - sw, 0.9); }
  pts[23] = P(-0.13, 0.92); pts[24] = P(0.13, 0.92);
  pts[25] = P(-0.14 + sw, 0.48); pts[26] = P(0.14 - sw, 0.48); pts[27] = P(-0.14 + sw * 2, 0.06); pts[28] = P(0.14 - sw * 2, 0.06);
  return pts;
}
function drawFigure(g, p, s, body, legs) {
  g.lineCap = 'round';
  const line = (a, b, w, c) => { g.strokeStyle = c; g.lineWidth = w * s; g.beginPath(); g.moveTo(p[a].x, p[a].y); g.lineTo(p[b].x, p[b].y); g.stroke(); };
  line(23, 25, 0.16, legs); line(24, 26, 0.16, legs); line(25, 27, 0.12, legs); line(26, 28, 0.12, legs);
  g.fillStyle = body; g.beginPath(); g.moveTo(p[11].x - 0.04 * s, p[11].y); g.lineTo(p[12].x + 0.04 * s, p[12].y); g.lineTo(p[24].x + 0.03 * s, p[24].y); g.lineTo(p[23].x - 0.03 * s, p[23].y); g.closePath(); g.fill();
  line(11, 13, 0.1, body); line(12, 14, 0.1, body); line(13, 15, 0.08, '#c89a7a'); line(14, 16, 0.08, '#c89a7a');
  g.fillStyle = '#111'; g.fillRect((p[15].x + p[16].x) / 2 - 0.06 * s, p[15].y - 0.1 * s, 0.12 * s, 0.07 * s);
  g.fillStyle = '#c89a7a'; g.beginPath(); g.arc(p[0].x, p[0].y - 0.02 * s, 0.11 * s, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#1b1b1b'; g.beginPath(); g.arc(p[0].x, p[0].y - 0.07 * s, 0.1 * s, Math.PI, 0); g.fill();
}
/** A synthetic signature for a solid colour shirt/trousers, for the simulator. */
export function simSig(hex, legsHex) {
  const T = new Float32Array(NB), Lg = new Float32Array(NB);
  const rgb = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
  for (let i = 0; i < 30; i++) { const c = rgb(hex).map((x) => clamp(x + (Math.random() - 0.5) * 0.12, 0, 1)); addBin(T, c); const d = rgb(legsHex).map((x) => clamp(x + (Math.random() - 0.5) * 0.1, 0, 1)); addBin(Lg, d); }
  norm(T); norm(Lg); return { t: Array.from(T, r3), l: Array.from(Lg, r3) };
}
