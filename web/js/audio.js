/* Live Fire sound: everything is synthesised with Web Audio (no sound files).
   A gunshot is layered: a sharp crack, a noisy body, a low thump, the action cycling, and an
   outdoor slap-back tail from a generated reverb. Flashbangs muffle the whole mix. */

let ctx = null, master = null, muffle = null, verb = null, verbIn = null, noise = null, comp = null;
let enabled = true, vol = 0.9;

export function audioInit() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
  ctx = new AC({ latencyHint: 'interactive' });
  comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.knee.value = 8; comp.ratio.value = 5; comp.attack.value = 0.002; comp.release.value = 0.18;
  muffle = ctx.createBiquadFilter(); muffle.type = 'lowpass'; muffle.frequency.value = 20000; muffle.Q.value = 0.5;
  master = ctx.createGain(); master.gain.value = vol;
  master.connect(muffle); muffle.connect(comp); comp.connect(ctx.destination);
  // noise source buffer
  noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate); const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  // reverb: open-air slap-back + short diffuse tail
  verb = ctx.createConvolver(); const len = Math.floor(ctx.sampleRate * 1.6); const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const ch = ir.getChannelData(c); for (let i = 0; i < len; i++) { const t = i / ctx.sampleRate; let v = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2) * 0.55; const slap = Math.abs(t - (0.11 + c * 0.013)); if (slap < 0.012) v += (Math.random() * 2 - 1) * 0.9 * (1 - slap / 0.012); ch[i] = v; } }
  verb.buffer = ir; verbIn = ctx.createGain(); verbIn.gain.value = 0.42;
  const vlp = ctx.createBiquadFilter(); vlp.type = 'lowpass'; vlp.frequency.value = 3200;
  verbIn.connect(vlp); vlp.connect(verb); verb.connect(master);
}
export function audioSet(on, v) { enabled = on; if (v != null) vol = v; if (master) master.gain.value = enabled ? vol : 0; }
export const audioCtx = () => ctx;

const T = () => ctx.currentTime;
function out(g, wet = 0) { g.connect(master); if (wet) { const s = ctx.createGain(); s.gain.value = wet; g.connect(s); s.connect(verbIn); } }
function nz(t0, dur, { type = 'lowpass', f = 2000, q = 0.7, gain = 1, a = 0.001, wet = 0, f2 = null, rate = 1 } = {}) {
  const s = ctx.createBufferSource(); s.buffer = noise; s.playbackRate.value = rate;
  const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.setValueAtTime(f, t0); fl.Q.value = q;
  if (f2) fl.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + a); g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
  s.connect(fl); fl.connect(g); out(g, wet);
  s.start(t0, Math.random() * 1.5); s.stop(t0 + dur + 0.05);
}
function tone(t0, dur, { f = 440, f2 = null, type = 'sine', gain = 0.5, a = 0.002, wet = 0 } = {}) {
  const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t0); if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + a); g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
  o.connect(g); out(g, wet); o.start(t0); o.stop(t0 + dur + 0.05);
}
const ok = () => enabled && ctx;

/* ------------------------------------------------------------- weapons */
const GUN = {
  rifle: { crack: 0.9, body: 1.0, bodyF: 1700, thump: 0.9, tf: 95, len: 0.13, wet: 0.5, mech: 0.25 },
  smg: { crack: 0.65, body: 0.8, bodyF: 2300, thump: 0.6, tf: 120, len: 0.09, wet: 0.35, mech: 0.3 },
  shotgun: { crack: 0.8, body: 1.25, bodyF: 1100, thump: 1.3, tf: 70, len: 0.24, wet: 0.75, mech: 0 },
  marksman: { crack: 1.15, body: 1.0, bodyF: 1500, thump: 1.1, tf: 80, len: 0.18, wet: 0.85, mech: 0.2 },
  lmg: { crack: 0.85, body: 1.15, bodyF: 1400, thump: 1.1, tf: 85, len: 0.14, wet: 0.55, mech: 0.3 },
  pistol: { crack: 0.85, body: 0.8, bodyF: 2000, thump: 0.6, tf: 130, len: 0.1, wet: 0.4, mech: 0.2 },
};
export function sfxShot(kind) {
  if (!ok()) return;
  const t = T(), j = 0.92 + Math.random() * 0.16;
  if (kind === 'rail') { tone(t, 0.5, { f: 1800, f2: 90, type: 'sawtooth', gain: 0.35, wet: 0.6 }); nz(t, 0.35, { type: 'bandpass', f: 4000, f2: 300, q: 1.2, gain: 0.9, wet: 0.7 }); tone(t, 0.25, { f: 70, f2: 35, gain: 0.9 }); return; }
  if (kind === 'claw') { nz(t, 0.22, { type: 'bandpass', f: 900, f2: 2600, q: 1.5, gain: 0.6, a: 0.04 }); return; }
  const G = GUN[kind] || GUN.rifle;
  nz(t, 0.018, { type: 'highpass', f: 3500, gain: G.crack, wet: G.wet * 0.5 });                       // supersonic crack
  nz(t, G.len * j, { type: 'lowpass', f: G.bodyF * j, f2: 260, gain: G.body, a: 0.0015, wet: G.wet });  // muzzle blast
  tone(t, G.len * 0.9, { f: G.tf * j, f2: G.tf * 0.45, gain: G.thump, a: 0.002 });                       // chest thump
  if (G.mech) { nz(t + 0.028, 0.02, { type: 'bandpass', f: 3100, q: 4, gain: G.mech }); nz(t + 0.05, 0.025, { type: 'bandpass', f: 1900, q: 3, gain: G.mech * 0.7 }); }
  if (kind === 'shotgun') { nz(t + 0.32, 0.05, { type: 'bandpass', f: 1400, q: 2, gain: 0.5 }); nz(t + 0.46, 0.06, { type: 'bandpass', f: 1100, q: 2, gain: 0.55 }); } // pump
}
export function sfxEmpty() { if (!ok()) return; const t = T(); nz(t, 0.025, { type: 'bandpass', f: 2600, q: 6, gain: 0.5 }); }
export function sfxReload(kind, dur) {
  if (!ok()) return; const t = T();
  if (kind === 'shell') { nz(t + 0.1, 0.04, { type: 'bandpass', f: 1800, q: 3, gain: 0.45 }); nz(t + 0.16, 0.03, { type: 'bandpass', f: 900, q: 2, gain: 0.35 }); return; }
  const out1 = dur * 0.22, in1 = dur * 0.62, bolt = dur * 0.84;
  nz(t + out1, 0.05, { type: 'bandpass', f: 1500, q: 2.5, gain: 0.45 }); tone(t + out1, 0.06, { f: 180, f2: 120, gain: 0.25 });
  nz(t + in1, 0.06, { type: 'bandpass', f: 1200, q: 2, gain: 0.6 }); tone(t + in1, 0.07, { f: 140, f2: 90, gain: 0.35 });
  nz(t + bolt, 0.03, { type: 'bandpass', f: 2800, q: 4, gain: 0.5 }); nz(t + bolt + 0.07, 0.04, { type: 'bandpass', f: 2100, q: 3, gain: 0.55 });
}
export function sfxSwap() { if (!ok()) return; const t = T(); nz(t, 0.08, { type: 'bandpass', f: 1600, f2: 900, q: 1.5, gain: 0.3 }); nz(t + 0.18, 0.03, { type: 'bandpass', f: 2600, q: 4, gain: 0.35 }); }
export function sfxAds(on) { if (!ok()) return; nz(T(), 0.06, { type: 'bandpass', f: on ? 1200 : 900, q: 1.2, gain: 0.18, a: 0.02 }); }

/* --------------------------------------------------------------- hits */
export function sfxHit(zone, kill, armor) {
  if (!ok()) return; const t = T();
  if (armor) { tone(t, 0.05, { f: 1450, type: 'square', gain: 0.07 }); nz(t, 0.05, { type: 'bandpass', f: 3800, q: 5, gain: 0.3 }); }
  else nz(t, 0.035, { type: 'bandpass', f: 2200, q: 3, gain: 0.55 });
  if (zone === 'head') { tone(t, 0.32, { f: 2650, gain: 0.16 }); tone(t, 0.25, { f: 5300, gain: 0.05 }); }
  if (kill) { tone(t + 0.02, 0.18, { f: 140, f2: 60, gain: 0.6 }); nz(t + 0.02, 0.12, { type: 'lowpass', f: 800, gain: 0.5 }); tone(t + 0.07, 0.4, { f: 1320, gain: 0.12, wet: 0.3 }); }
}
export function sfxHurt(heavy) { if (!ok()) return; const t = T(); tone(t, 0.18, { f: 95, f2: 45, gain: heavy ? 0.9 : 0.6 }); nz(t, 0.12, { type: 'lowpass', f: 600, gain: heavy ? 0.8 : 0.5 }); }
export function sfxArmorBreak() { if (!ok()) return; const t = T(); nz(t, 0.2, { type: 'highpass', f: 2500, gain: 0.5 }); tone(t, 0.15, { f: 900, f2: 300, type: 'triangle', gain: 0.2 }); }
let beat = 0;
export function sfxHeartbeat() { if (!ok()) return; const t = T(); if (t - beat < 0.7) return; beat = t; tone(t, 0.12, { f: 60, f2: 40, gain: 0.6 }); tone(t + 0.16, 0.1, { f: 55, f2: 38, gain: 0.45 }); }
export function sfxDeath() { if (!ok()) return; const t = T(); tone(t, 1.4, { f: 180, f2: 40, type: 'sawtooth', gain: 0.15, wet: 0.6 }); nz(t, 0.6, { type: 'lowpass', f: 500, f2: 80, gain: 0.6, wet: 0.5 }); muffleFor(2.2, 600); }

/* ------------------------------------------------------------ grenades */
export function sfxPin() { if (!ok()) return; const t = T(); nz(t, 0.03, { type: 'bandpass', f: 3400, q: 5, gain: 0.4 }); nz(t + 0.12, 0.05, { type: 'bandpass', f: 2200, q: 3, gain: 0.3 }); }
export function sfxIncoming() { if (!ok()) return; const t = T(); for (let i = 0; i < 3; i++) tone(t + i * 0.16, 0.08, { f: 2350, type: 'square', gain: 0.09 }); }
export function sfxBoom(near = 1) {
  if (!ok()) return; const t = T();
  nz(t, 1.4, { type: 'lowpass', f: 1800, f2: 90, gain: 1.2 * near, a: 0.003, wet: 0.9 });
  tone(t, 0.8, { f: 55, f2: 28, gain: 1.1 * near });
  nz(t, 0.05, { type: 'highpass', f: 2500, gain: 0.8 * near });
}
export function sfxFlash(dur) { if (!ok()) return; const t = T(); nz(t, 0.08, { type: 'highpass', f: 2000, gain: 1 }); tone(t, 0.5, { f: 60, f2: 30, gain: 0.8 }); muffleFor(dur, 350); tone(t + 0.05, dur, { f: 3950, gain: 0.07 }); }
export function sfxSmoke() { if (!ok()) return; const t = T(); nz(t, 1.8, { type: 'bandpass', f: 1100, f2: 500, q: 0.8, gain: 0.45, a: 0.08 }); }
export function sfxEmp() { if (!ok()) return; const t = T(); tone(t, 0.7, { f: 120, f2: 2400, type: 'sawtooth', gain: 0.12 }); nz(t, 0.5, { type: 'bandpass', f: 6000, q: 0.6, gain: 0.25, a: 0.05 }); }
export function muffleFor(dur, f = 500) { if (!ctx) return; const t = T(); muffle.frequency.cancelScheduledValues(t); muffle.frequency.setValueAtTime(f, t); muffle.frequency.setValueAtTime(f, t + dur * 0.55); muffle.frequency.exponentialRampToValueAtTime(20000, t + dur); }

/* ------------------------------------------------------------------ UI */
export function sfxTap() { if (!ok()) return; nz(T(), 0.03, { type: 'bandpass', f: 2400, q: 3, gain: 0.25 }); }
export function sfxTick() { if (!ok()) return; tone(T(), 0.05, { f: 1100, type: 'square', gain: 0.05 }); }
export function sfxCount(go) { if (!ok()) return; const t = T(); if (go) { tone(t, 0.7, { f: 220, type: 'sawtooth', gain: 0.18, wet: 0.5 }); tone(t, 0.7, { f: 330, type: 'sawtooth', gain: 0.12, wet: 0.5 }); nz(t, 0.5, { type: 'lowpass', f: 900, gain: 0.3 }); } else tone(t, 0.12, { f: 880, type: 'square', gain: 0.07 }); }
export function sfxPickup() { if (!ok()) return; const t = T(); nz(t, 0.06, { type: 'bandpass', f: 1300, q: 2, gain: 0.4 }); tone(t + 0.05, 0.12, { f: 660, gain: 0.12 }); tone(t + 0.13, 0.18, { f: 990, gain: 0.12 }); }
export function sfxDrop() { if (!ok()) return; const t = T(); tone(t, 0.18, { f: 520, gain: 0.1 }); tone(t + 0.2, 0.25, { f: 780, gain: 0.1 }); }
export function sfxScan() { if (!ok()) return; const t = T(); tone(t, 0.08, { f: 1600, gain: 0.06 }); }
export function sfxLocked() { if (!ok()) return; const t = T(); tone(t, 0.09, { f: 1200, gain: 0.08 }); tone(t + 0.09, 0.14, { f: 1800, gain: 0.08 }); }
export function sfxError() { if (!ok()) return; const t = T(); tone(t, 0.12, { f: 220, type: 'square', gain: 0.07 }); tone(t + 0.13, 0.16, { f: 165, type: 'square', gain: 0.07 }); }
export function sfxMedal() { if (!ok()) return; const t = T(); tone(t, 0.2, { f: 784, type: 'triangle', gain: 0.14 }); tone(t + 0.09, 0.3, { f: 1175, type: 'triangle', gain: 0.12, wet: 0.3 }); }
export function sfxVictory() { if (!ok()) return; const t = T(); [392, 523, 659, 784].forEach((f, i) => tone(t + i * 0.13, 0.9 - i * 0.1, { f, type: 'sawtooth', gain: 0.08, wet: 0.6 })); tone(t, 1.2, { f: 98, type: 'sawtooth', gain: 0.1, wet: 0.5 }); }
export function sfxDefeat() { if (!ok()) return; const t = T(); [330, 294, 247].forEach((f, i) => tone(t + i * 0.22, 0.8, { f, type: 'sawtooth', gain: 0.07, wet: 0.6 })); tone(t, 1.6, { f: 82, type: 'sawtooth', gain: 0.1, wet: 0.5 }); }
