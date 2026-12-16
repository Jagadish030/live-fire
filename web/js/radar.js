/* Radar / tactical map drawn on a canvas. Positions are metres east (x) and north (y) of the
   match origin. Phone corner radar: heading-up, centred on you. Full map and TV: north-up, fitted. */

const TAU = Math.PI * 2;
export const REL_COL = { me: '#ffffff', ally: '#3ec6ff', enemy: '#ff453a', any: '#e8e3d8' };
const DROP_COL = '#ffb400';

export function drawRadar(g, W, H, data, o) {
  // o: { me: {x,y}, heading (deg|null), range (m), northUp, colors: pid->hex, names: pid->str, tv, t }
  g.clearRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 2;
  const circle = !o.full;
  g.save();
  if (circle) { g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.clip(); }
  // background
  const bg = g.createRadialGradient(cx, cy, 0, cx, cy, R * 1.2); bg.addColorStop(0, 'rgba(18,24,22,.82)'); bg.addColorStop(1, 'rgba(8,10,10,.9)');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  if (!data) { g.restore(); return; }
  // view transform
  let centre = o.me || { x: 0, y: 0 }, range = o.range || 50;
  if (o.fit) { const f = fitAll(data); centre = f.c; range = Math.max(25, f.r * 1.15); }
  const k = R / range;
  const rot = o.northUp || o.heading == null ? 0 : o.heading * Math.PI / 180; // heading-up: what is ahead is drawn above you
  const P = (x, y) => { const dx = (x - centre.x) * k, dy = (y - centre.y) * k; const c = Math.cos(rot), s = Math.sin(rot); return { x: cx + dx * c - dy * s, y: cy - (dx * s + dy * c) }; };
  // grid rings + cross
  g.strokeStyle = 'rgba(190,210,200,.09)'; g.lineWidth = 1;
  const ring = niceStep(range / 2.5);
  for (let r = ring; r < range * 1.5; r += ring) { g.beginPath(); g.arc(cx, cy, r * k, 0, TAU); g.stroke(); }
  g.beginPath(); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke();
  // sweep (decorative, slow)
  if (circle && !o.tv) { const a = ((o.t || 0) * 0.9) % TAU; const sw = g.createConicGradient ? g.createConicGradient(a, cx, cy) : null; if (sw) { sw.addColorStop(0, 'rgba(120,255,170,.12)'); sw.addColorStop(0.08, 'rgba(120,255,170,0)'); sw.addColorStop(1, 'rgba(120,255,170,0)'); g.fillStyle = sw; g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.fill(); } }
  // zone
  if (data.zone) {
    const z = P(data.zone.x, data.zone.y), zr = data.zone.r * k;
    g.save(); g.beginPath(); g.rect(0, 0, W, H); g.arc(z.x, z.y, zr, 0, TAU, true); g.fillStyle = 'rgba(255,60,40,.16)'; g.fill('evenodd'); g.restore();
    g.strokeStyle = 'rgba(255,90,60,.85)'; g.lineWidth = Math.max(1.5, W / 160); g.setLineDash([6, 5]); g.beginPath(); g.arc(z.x, z.y, zr, 0, TAU); g.stroke(); g.setLineDash([]);
  }
  if (data.hill) {
    const hp = P(data.hill.x, data.hill.y), hr = data.hill.r * k;
    g.fillStyle = 'rgba(255,180,0,.16)'; g.strokeStyle = 'rgba(255,180,0,.9)'; g.lineWidth = 2;
    g.beginPath(); g.arc(hp.x, hp.y, hr, 0, TAU); g.fill(); g.stroke();
    label(g, hp.x, hp.y - hr - 4, 'HILL', '#ffb400', W);
  }
  for (const d of data.drops || []) {
    const p = P(d.x, d.y); const s = Math.max(5, W / 34);
    g.save(); g.translate(p.x, p.y);
    g.fillStyle = DROP_COL; g.strokeStyle = '#1a1200'; g.lineWidth = 1.5;
    g.beginPath(); g.rect(-s, -s * 0.75, s * 2, s * 1.5); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(-s, -s * 0.2); g.lineTo(s, -s * 0.2); g.stroke();
    g.restore();
    if (o.me && !o.tv) { const dm = Math.hypot(d.x - o.me.x, d.y - o.me.y); label(g, p.x, p.y + s + 9, Math.round(dm) + ' m', DROP_COL, W); }
  }
  // players
  for (const q of data.pts || []) {
    const p = P(q.x, q.y);
    const col = o.tv ? (o.colors && o.colors[q.pid]) || '#ddd' : q.rel === 'me' ? REL_COL.me : REL_COL[q.rel] || '#ddd';
    const fade = q.rel === 'enemy' ? Math.max(0.25, 1 - (q.age || 0) / 5) : 1;
    g.globalAlpha = fade;
    if (q.acc && (o.tv || q.rel === 'me')) { g.fillStyle = hexA(col, 0.12); g.beginPath(); g.arc(p.x, p.y, Math.min(R, q.acc * k), 0, TAU); g.fill(); }
    const s = Math.max(4.5, W / (o.tv ? 70 : 30));
    if (q.st === 'dead') { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(p.x - s, p.y - s); g.lineTo(p.x + s, p.y + s); g.moveTo(p.x + s, p.y - s); g.lineTo(p.x - s, p.y + s); g.stroke(); }
    else if (q.hdg != null) {
      const a = (q.hdg * Math.PI / 180) - rot;
      g.save(); g.translate(p.x, p.y); g.rotate(a);
      g.fillStyle = col; g.strokeStyle = 'rgba(0,0,0,.7)'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(0, -s * 1.5); g.lineTo(s, s); g.lineTo(0, s * 0.45); g.lineTo(-s, s); g.closePath(); g.fill(); g.stroke();
      g.restore();
    } else { g.fillStyle = col; g.strokeStyle = 'rgba(0,0,0,.7)'; g.lineWidth = 1.5; g.beginPath(); g.arc(p.x, p.y, s * 0.85, 0, TAU); g.fill(); g.stroke(); }
    if (q.st === 'down') { g.strokeStyle = '#ffb400'; g.lineWidth = 2; g.beginPath(); g.arc(p.x, p.y, s * 1.8, 0, TAU); g.stroke(); }
    if ((o.tv || q.rel !== 'me') && o.names && o.names[q.pid]) label(g, p.x, p.y - s * 1.9, o.names[q.pid], col, W);
    g.globalAlpha = 1;
  }
  g.restore();
  // rim + north marker
  if (circle) {
    g.strokeStyle = 'rgba(230,225,210,.35)'; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.stroke();
    const nx = cx - Math.sin(rot) * (R - 9), ny = cy - Math.cos(rot) * (R - 9);
    g.fillStyle = '#ffb400'; g.font = `600 ${Math.round(W / 11)}px Teko, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('N', nx, ny);
    g.fillStyle = 'rgba(230,225,210,.55)'; g.font = `500 ${Math.round(W / 15)}px Hind, sans-serif`; g.fillText(Math.round(range) + ' m', cx, cy + R - W / 12);
  }
}
function label(g, x, y, s, col, W) { g.font = `600 ${Math.max(10, Math.round(W / 22))}px Hind, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'bottom'; g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.8)'; g.strokeText(s, x, y); g.fillStyle = col; g.fillText(s, x, y); }
function niceStep(v) { const p = Math.pow(10, Math.floor(Math.log10(v))); const n = v / p; return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p; }
function hexA(hex, a) { if (!hex || hex[0] !== '#') return `rgba(255,255,255,${a})`; return `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`; }
function fitAll(d) {
  const xs = [], ys = [];
  for (const p of d.pts || []) { xs.push(p.x); ys.push(p.y); }
  for (const p of d.drops || []) { xs.push(p.x); ys.push(p.y); }
  if (d.zone) { xs.push(d.zone.x - d.zone.r, d.zone.x + d.zone.r); ys.push(d.zone.y - d.zone.r, d.zone.y + d.zone.r); }
  if (!xs.length) return { c: { x: 0, y: 0 }, r: 40 };
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return { c: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, r: Math.max(x1 - x0, y1 - y0) / 2 + 8 };
}
