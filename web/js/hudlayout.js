/* Live Fire HUD layout: every control can be moved and resized, and the buttons' see-through level set.
   The layout is saved on this phone as centre points (fractions of the screen) plus a size, so it fits any
   phone in landscape. Without a saved layout the HUD uses its built-in arrangement. */
import { $, h, store, clamp } from './util.js';

export const ITEMS = [
  { id: 'fire', sel: '#btnFire', name: 'Fire' },
  { id: 'aim', sel: '#btnAim', name: 'Aim' },
  { id: 'fire2', sel: '#btnFire2', name: 'Second fire' },
  { id: 'reload', sel: '#btnReload', name: 'Reload' },
  { id: 'swap', sel: '#btnSwap', name: 'Swap weapon' },
  { id: 'nades', sel: '#nades', name: 'Grenades' },
  { id: 'ammo', sel: '#hud .ammo', name: 'Ammo' },
  { id: 'vitals', sel: '#hud .hud-tl', name: 'Health and pause' },
  { id: 'radar', sel: '#hud .hud-tr', name: 'Radar and kill feed' },
  { id: 'score', sel: '#matchBar', name: 'Score' },
];
const MIN_S = 0.6, MAX_S = 1.8;

export function loadLayout() { return store.get('hud', null); }
export function saveLayout(L) { store.set('hud', L || null); }

/** Put the saved layout (or the built-in one when L is empty) on the HUD. */
export function applyLayout(L) {
  const hud = $('#hud'); if (!hud) return;
  hud.style.setProperty('--hud-op', String(L && L.op != null ? L.op : 1));
  const custom = !!(L && L.items && Object.keys(L.items).length);
  hud.classList.toggle('custom', custom);
  for (const it of ITEMS) {
    const el = $(it.sel); if (!el) continue;
    const p = custom ? L.items[it.id] : null;
    el.dataset.hl = it.id;
    if (p) { el.style.left = (p.x * 100).toFixed(2) + '%'; el.style.top = (p.y * 100).toFixed(2) + '%'; el.style.setProperty('--hl-t', `translate(-50%,-50%) scale(${p.s.toFixed(3)})`); }
    else { el.style.left = el.style.top = ''; el.style.removeProperty('--hl-t'); }
  }
}

/** Where everything is right now, as a layout (used to start editing from the built-in arrangement). */
function measure(op) {
  const hud = $('#hud'), R = hud.getBoundingClientRect(), items = {};
  for (const it of ITEMS) {
    const el = $(it.sel); if (!el) continue;
    const r = el.getBoundingClientRect(); if (!r.width) continue;
    items[it.id] = { x: (r.left + r.width / 2 - R.left) / R.width, y: (r.top + r.height / 2 - R.top) / R.height, s: 1 };
  }
  return { v: 1, op, items };
}

/** The editor. opts: { sets, saveSets, onClose } */
export function openEditor(opts) {
  const hud = $('#hud'), game = $('#game');
  const saved = loadLayout();
  const before = saved ? JSON.parse(JSON.stringify(saved)) : null;
  // show everything, even controls that are hidden in the current match
  game.classList.add('hl-editing');
  const shownTemp = [];
  for (const sel of ['#btnFire2', '#nades', '#radar']) { const el = $(sel); if (el && (el.classList.contains('hidden') || el.classList.contains('off'))) { shownTemp.push([el, el.className]); el.classList.remove('hidden', 'off'); } }
  const nb = $('#nades'); const fakeNades = !nb.childElementCount;
  if (fakeNades) for (const k of ['frag', 'smoke', 'flash', 'emp']) nb.append(h('button.nade', { 'data-k': k, html: opts.nadeIcon ? opts.nadeIcon[k] : '' }, h('b', '1')));
  const mb = $('#matchBar'); const fakeBar = !mb.textContent.trim();
  if (fakeBar) mb.innerHTML = '<div class="mb-time">3:00</div>';

  applyLayout(null);
  const L = saved && saved.items ? JSON.parse(JSON.stringify(saved)) : measure(saved ? saved.op : 1);
  if (L.op == null) L.op = 1;
  for (const it of ITEMS) if (!L.items[it.id]) { const m = measure(L.op).items[it.id]; if (m) L.items[it.id] = m; }
  applyLayout(L);

  // overlay: catches every touch so nothing fires while editing
  const frames = {};
  const guideX = h('i.hl-guide.x'), guideY = h('i.hl-guide.y');
  const ov = h('div.hl-over#hlOver', guideX, guideY);
  for (const it of ITEMS) { frames[it.id] = h('div.hl-frame', h('span', it.name)); ov.append(frames[it.id]); }
  const nameEl = h('b.hl-name', 'Tap a control');
  const size = h('input.hl-size', { type: 'range', min: MIN_S * 100, max: MAX_S * 100, step: 1, value: 100, disabled: true, 'aria-label': 'Size' });
  const sizeN = h('span.hl-num', '—');
  const op = h('input.hl-op', { type: 'range', min: 25, max: 100, step: 1, value: Math.round(L.op * 100), 'aria-label': 'Button opacity' });
  const opN = h('span.hl-num', Math.round(L.op * 100) + '%');
  const f2 = h('input.sw', { type: 'checkbox', checked: !!opts.sets.fire2, 'aria-label': 'Use the second fire button' });
  const bar = h('div.hl-bar',
    h('div.hl-sel', nameEl, h('label.hl-ctl', h('small', 'Size'), size, sizeN)),
    h('label.hl-ctl', h('small', 'Opacity'), op, opN),
    h('label.hl-ctl.f2', h('small', '2nd fire'), f2),
    h('div.hl-btns',
      h('button.btn.ghost.sm', { onclick: () => flip() , 'aria-label': 'Move this bar' }, '⇅'),
      h('button.btn.ghost.sm', { onclick: () => reset() }, 'Reset'),
      h('button.btn.ghost.sm', { onclick: () => close(false) }, 'Cancel'),
      h('button.btn.primary.sm', { onclick: () => close(true) }, h('b', 'Save'))));
  const hint = h('p.hl-hint', 'Drag to move. Pinch or use the slider to resize.');
  ov.append(bar, hint);
  game.append(ov);

  let sel = null;
  const R = () => hud.getBoundingClientRect();
  function frame() {
    const r0 = R();
    for (const it of ITEMS) {
      const el = $(it.sel), f = frames[it.id]; if (!el) continue;
      const r = el.getBoundingClientRect();
      Object.assign(f.style, { left: r.left - r0.left - 4 + 'px', top: r.top - r0.top - 4 + 'px', width: r.width + 8 + 'px', height: r.height + 8 + 'px' });
      f.classList.toggle('on', sel === it.id);
      f.classList.toggle('below', r.top - r0.top < 26);
      f.classList.toggle('dim', it.id === 'fire2' && !f2.checked);
    }
    if (sel) { const s = L.items[sel].s; size.value = Math.round(s * 100); sizeN.textContent = Math.round(s * 100) + '%'; }
  }
  function select(id) {
    sel = id; const it = ITEMS.find((x) => x.id === id);
    nameEl.textContent = it ? it.name : 'Tap a control'; size.disabled = !it;
    if (!it) sizeN.textContent = '—';
    frame();
  }
  /** Keep a control fully on screen after a move or resize. */
  function fit(id) {
    const p = L.items[id], el = $(ITEMS.find((x) => x.id === id).sel), r0 = R();
    const w = el.offsetWidth * p.s / r0.width / 2, hh = el.offsetHeight * p.s / r0.height / 2;
    p.x = clamp(p.x, Math.min(0.5, w + 0.005), Math.max(0.5, 1 - w - 0.005));
    p.y = clamp(p.y, Math.min(0.5, hh + 0.005), Math.max(0.5, 1 - hh - 0.005));
  }
  function pick(cx, cy) {
    let best = null, area = 1e9;
    for (const it of ITEMS) {
      const el = $(it.sel); if (!el) continue;
      const r = el.getBoundingClientRect(), pad = 10;
      if (cx >= r.left - pad && cx <= r.right + pad && cy >= r.top - pad && cy <= r.bottom + pad && r.width * r.height < area) { best = it.id; area = r.width * r.height; }
    }
    return best;
  }

  // pointer handling: one finger drags, two fingers pinch-resize the selected control
  const pts = new Map(); let drag = null, pinch = null;
  ov.addEventListener('pointerdown', (e) => {
    if (bar.contains(e.target)) return;
    e.preventDefault(); try { ov.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      const id = pick(e.clientX, e.clientY); select(id);
      if (id) drag = { id, sx: e.clientX, sy: e.clientY, ox: L.items[id].x, oy: L.items[id].y };
    } else if (pts.size === 2 && sel) {
      const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: L.items[sel].s }; drag = null;
    }
  });
  ov.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const r0 = R();
    if (pinch && pts.size >= 2 && sel) {
      const [a, b] = [...pts.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
      L.items[sel].s = clamp(pinch.s * d / Math.max(20, pinch.d), MIN_S, MAX_S); fit(sel); applyLayout(L); frame(); return;
    }
    if (!drag) return;
    const p = L.items[drag.id];
    p.x = drag.ox + (e.clientX - drag.sx) / r0.width; p.y = drag.oy + (e.clientY - drag.sy) / r0.height;
    // snap to the centre lines
    const snapX = Math.abs(p.x - 0.5) < 0.012, snapY = Math.abs(p.y - 0.5) < 0.02;
    if (snapX) p.x = 0.5; if (snapY) p.y = 0.5;
    guideX.classList.toggle('on', snapX); guideY.classList.toggle('on', snapY);
    fit(drag.id); applyLayout(L); frame();
  });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (!pts.size) { drag = null; guideX.classList.remove('on'); guideY.classList.remove('on'); } };
  ov.addEventListener('pointerup', up); ov.addEventListener('pointercancel', up);

  size.addEventListener('input', () => { if (!sel) return; L.items[sel].s = +size.value / 100; fit(sel); applyLayout(L); frame(); });
  op.addEventListener('input', () => { L.op = +op.value / 100; opN.textContent = op.value + '%'; applyLayout(L); });
  f2.addEventListener('change', frame);
  function flip() { bar.classList.toggle('low'); hint.classList.toggle('low'); }
  function reset() {
    applyLayout(null);
    const m = measure(1); L.items = m.items; L.op = 1; op.value = 100; opN.textContent = '100%';
    applyLayout(L); select(null);
  }
  function close(save) {
    ov.remove(); game.classList.remove('hl-editing'); removeEventListener('resize', frame);
    if (fakeNades) nb.innerHTML = '';
    if (fakeBar) mb.innerHTML = '';
    for (const [el, cls] of shownTemp) el.className = cls;
    if (save) {
      // a layout identical to the built-in one is stored as "built-in" so future HUD changes still apply
      applyLayout(null); const def = measure(1);
      const same = Object.keys(def.items).every((k) => L.items[k] && Math.abs(L.items[k].x - def.items[k].x) < 0.004 && Math.abs(L.items[k].y - def.items[k].y) < 0.004 && Math.abs(L.items[k].s - 1) < 0.01);
      const out = same ? (L.op < 0.995 ? { v: 1, op: L.op, items: {} } : null) : L;
      saveLayout(out); applyLayout(out);
      opts.sets.fire2 = f2.checked; opts.saveSets();
    } else applyLayout(before);
    opts.onClose && opts.onClose(save);
  }
  addEventListener('resize', frame);
  requestAnimationFrame(frame);
  setTimeout(frame, 300);
}
