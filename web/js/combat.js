/* Live Fire combat screen: camera picture, 3D weapon, crosshair, target tags, HUD, controls.
   The phone decides WHAT it hit (camera + Player Scan); the host decides what that hit DOES. */
import { $, $$, h, clamp, fmtTime } from './util.js';
import { WEAPONS, GRENADES, GRENADE_ORDER, MODES, TEAMS, COLORS, DROPS } from './rules.js';
import { GunView } from './gun3d.js';
import { drawRadar } from './radar.js';
import * as A from './audio.js';
import { FX } from './fx.js';

export const NADE_ICON = {
  frag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><ellipse cx="12" cy="14" rx="6" ry="7"/><path d="M9 7h6v-2h-6z M15 6l3-2"/><path d="M8 12h8M8 16h8M12 7v14" opacity=".5"/></svg>',
  smoke: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="8" y="7" width="8" height="14" rx="1.5"/><path d="M9 7V5h6v2"/><path d="M5 5c1-2 3-2 4 0M15 4c1-2 3-2 4 0" opacity=".6"/></svg>',
  flash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="8" y="8" width="8" height="13" rx="1.5"/><path d="M9 8V6h6v2"/><path d="M12 1v3M5 4l2 2M19 4l-2 2" opacity=".7"/></svg>',
  emp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="13" r="6"/><path d="M13 9l-3 4h4l-3 4"/></svg>',
};
const SND = { ar7: 'rifle', vx9: 'smg', sg12: 'shotgun', br4: 'marksman', lmg: 'lmg', p17: 'pistol', rail: 'rail', claws: 'claw' };

export class Combat {
  constructor(app, e) {
    this.app = app; this.cfg = e.cfg; this.M = MODES[this.cfg.mode];
    this.vision = app.vision; this.sensors = app.sensors;
    this.root = $('#game'); this.view = $('#view');
    this.over = $('#over'); this.og = this.over.getContext('2d');
    this.gun = app.gunView || (app.gunView = new GunView($('#gunCanvas')));
    this.fx2 = new FX($('#fxCanvas'), this.vision);
    // my grenade going off over there: heard a moment later, quieter with distance
    this.fx2.onBoom = (n) => { const d = n.dist || 10; setTimeout(() => { if (n.kind === 'frag') A.sfxBoom(clamp(5 / d, 0.22, 0.8)); else if (n.kind === 'flash') A.sfxBoom(clamp(3 / d, 0.12, 0.4)); else if (n.kind === 'emp') A.sfxEmp(); }, d / 343 * 1000); };
    this.me = null; this.st = null; this.radar = null;
    this.ammo = {}; this.loadout = null; this.wid = null; this.slots = [];
    this.ads = false; this.trig = false; this.trigFresh = false; this.trig2 = false;
    this.lastShot = 0; this.bloom = 0; this.climb = 0; this.reloading = null; this.swapUntil = 0; this.pumpUntil = 0;
    this.shotSeq = 0; this.snap = null; this.marks = []; this.dmgNums = []; this.dirs = []; this.feedRows = [];
    this.aimT = null; this.aimSince = 0; this.lastSpot = 0; this.lastPos = 0; this.reviveT = 0;
    this.personal = null; this.floorT = 0; this.fx = { smoke: 0, flash: 0, emp: 0 };
    this.alive = true; this.ended = false; this.showRadar = true; this.lastCount = -1; this.t = 0;
    this.keys = {};
    this.root.classList.toggle('lefty', !!app.sets.lefty);
    $('#btnFire2').classList.toggle('hidden', !app.sets.fire2);
    $('#perf').classList.toggle('hidden', !app.sets.fps);
    this.setLoadout(e.loadout, true);
    this.roster();
    if (this.vision.sim) this.vision.sim.setPeople(app.simPeople());
    if (this.cfg.loc) this.sensors.startGPS();
    this.bind();
    this.hideOverlays();
    $('#feed').innerHTML = ''; $('#banners').innerHTML = '';
    this.resize(); this._rs = () => this.resize(); addEventListener('resize', this._rs);
    this.raf = requestAnimationFrame((t) => this.frame(t));
    this.prev = performance.now();
  }
  stop() {
    this.ended = true; cancelAnimationFrame(this.raf);
    removeEventListener('resize', this._rs);
    this.unbind();
    this.vision.zoom = 1; this.applyZoom(1);
    this.view.className = 'view';
    for (const id of ['fxSmoke', 'fxFlash', 'fxEmp', 'fxHurt', 'fxLow']) $('#' + id).style.opacity = 0;
    this.root.classList.remove('emp');
    this.fx2.clear(); this.view.style.translate = '';
  }
  hideOverlays() { for (const id of ['#dead', '#pauseOv', '#board', '#countOv']) $(id).classList.add('hidden'); $('#scope').classList.add('hidden'); $('#dropChip').classList.add('hidden'); }
  resize() {
    const W = innerWidth, H = innerHeight, d = Math.min(devicePixelRatio || 1, 2);
    this.W = W; this.H = H; this.over.width = W * d; this.over.height = H * d; this.og.setTransform(d, 0, 0, d, 0, 0);
    this.gun.resize(W, H); this.fx2.resize(W, H);
  }

  /* ------------------------------------------------------------ roster */
  relOf(p) {
    const meP = this.app.room && this.app.room.players.find((q) => q.pid === this.app.pid);
    if (this.cfg.mode === 'infect' && this.st) { const a = this.sc(this.app.pid), b = this.sc(p.pid); if (a && b) return a.inf === b.inf ? 'ally' : 'enemy'; }
    if (this.M.teams && meP) return p.team === meP.team ? 'ally' : 'enemy';
    return 'enemy';
  }
  roster() { this.vision.setRoster(this.app.buildRoster((p) => this.relOf(p)), this.cfg.ident, this.cfg.strict); this.rosterKey = this.rosterSig(); }
  rosterSig() { return this.st ? this.st.sc.map((s) => s.pid + (s.inf ? 1 : 0) + s.team).join() : ''; }
  sc(pid) { return this.st && this.st.sc.find((s) => s.pid === pid); }
  name(pid) { const p = this.app.room && this.app.room.players.find((q) => q.pid === pid); return p ? p.name : '—'; }
  color(pid) { const p = this.app.room && this.app.room.players.find((q) => q.pid === pid); if (!p) return '#ccc'; if (this.M.teams) return TEAMS[p.team].hex; return COLORS[p.color].hex; }
  onRoom() { this.roster(); }

  /* ----------------------------------------------------------- weapons */
  setLoadout(lo, fresh) {
    const prevPower = this.loadout && this.loadout.power;
    this.loadout = lo;
    const slots = [lo.primary, lo.sidearm, lo.power].filter(Boolean);
    for (const w of slots) if (fresh || !this.ammo[w]) { const W = WEAPONS[w]; this.ammo[w] = { mag: W.mag, res: W.reserve }; }
    this.slots = slots;
    if (lo.power && lo.power !== prevPower) this.equip(lo.power);
    else if (fresh || !slots.includes(this.wid)) this.equip(slots[0]);
    this.renderNades();
  }
  equip(w) {
    if (!w || w === this.wid && !this.reloading) { this.updAmmo(); return; }
    this.wid = w; this.reloading = null; this.bloom = 0; this.gun.cancelReload();
    this.gun.setWeapon(w, this.loadout.camo);
    this.swapUntil = performance.now() / 1000 + 0.42;
    if (this.ads) this.setAds(false);
    $('#wName').textContent = WEAPONS[w].name;
    A.sfxSwap(); this.updAmmo();
  }
  swap() { if (this.slots.length < 2 || !this.canAct()) return; const i = this.slots.indexOf(this.wid); this.equip(this.slots[(i + 1) % this.slots.length]); }
  reload() {
    const W = WEAPONS[this.wid], a = this.ammo[this.wid];
    if (!W || !a || this.reloading || !this.canAct() || W.mag >= 999) return;
    if (a.mag >= W.mag || a.res <= 0) { if (a.res <= 0 && a.mag === 0) { $('#ammoN').parentElement.parentElement.classList.add('empty'); this.note('OUT OF AMMO · SWAP', 'red', 1.2); } return; }
    const t = performance.now() / 1000;
    if (this.ads) this.setAds(false);
    this.reloading = { w: this.wid, until: t + W.reload, shell: !!W.shellReload };
    this.gun.reload(W.reload, W.shellReload);
    A.sfxReload(W.shellReload ? 'shell' : 'mag', W.reload);
  }
  finishReload(t) {
    const r = this.reloading, W = WEAPONS[r.w], a = this.ammo[r.w];
    if (r.shell) {
      a.mag++; a.res--;
      if (a.mag < W.mag && a.res > 0 && !this.trig) { r.until = t + W.reload; this.gun.reload(W.reload, true); A.sfxReload('shell'); }
      else { this.reloading = null; A.sfxReload('shell'); }
    } else { const n = Math.min(W.mag - a.mag, a.res); a.mag += n; a.res -= n; this.reloading = null; }
    this.updAmmo();
  }
  canAct() { return this.alive && this.st && this.st.ph === 'live' && !this.st.paused && !(this.me && (this.me.down || this.me.out)); }
  setAds(v) {
    const W = WEAPONS[this.wid]; if (!W || W.zoom <= 1.01) v = false;
    if (v && this.reloading && !this.reloading.shell) return;
    if (this.ads === v) return; this.ads = v; A.sfxAds(v);
    $('#btnAim').classList.toggle('on', v);
  }
  applyZoom(z) { const s = `scale(${z.toFixed(3)})`; for (const el of [$('#video'), $('#simHost')]) el.style.transform = s; }

  /* -------------------------------------------------------------- fire */
  tryFire(t) {
    const W = WEAPONS[this.wid]; if (!W) return;
    if (!this.canAct()) return;
    if (t < this.swapUntil || t < this.pumpUntil) return;
    if (this.reloading) { if (this.reloading.shell && this.ammo[this.wid].mag > 0) { this.reloading = null; this.gun.cancelReload(); } else return; }
    if (t - this.lastShot < 60 / W.rpm) return;
    if (!W.auto && !this.trigFresh) return;
    this.trigFresh = false;
    const a = this.ammo[this.wid];
    if (W.mag < 999 && a.mag <= 0) { A.sfxEmpty(); this.lastShot = t; this.reload(); return; }
    this.shoot(t, W, a);
  }
  shoot(t, W, a) {
    if (W.mag < 999) a.mag--;
    this.lastShot = t;
    if (W.id === 'sg12') this.pumpUntil = t + 60 / W.rpm;
    // where does the round go? spread cone + bloom + recoil climb, in screen pixels
    const spreadDeg = W.spread * (this.ads ? W.ads : 1) + this.bloom;
    const ppd = this.pxPerDeg();
    const r = Math.sqrt(Math.random()) * spreadDeg * ppd * 0.5, ang = Math.random() * Math.PI * 2;
    const sx = this.W / 2 + Math.cos(ang) * r, sy = this.H / 2 + Math.sin(ang) * r - this.climb;
    this.bloom = Math.min(W.bloomMax, this.bloom + W.bloom);
    this.climb += W.kick * ppd * (this.ads ? 0.18 : 0.3);
    const v = this.vision, p = v.toVideo(sx, sy, this.W, this.H);
    const tol = W.pellets ? W.spread * ppd * 0.35 / v.scale(this.W, this.H) : 0;
    const hit = v.hitTest(p.x, p.y, tol);
    const sid = ++this.shotSeq;
    const msg = { t: 'shot', w: W.id, sid };
    if (hit) {
      const per = hit.person, st = per.state;
      if ((st === 'enemy' || (st === 'ally' && this.cfg.ff)) && per.pid) {
        if (W.maxRange && per.dist > W.maxRange) this.note('TOO FAR · GET CLOSER', 'red', 0.8);
        else { msg.hit = { pid: per.pid, zone: hit.zone, dist: Math.round(per.dist * 10) / 10 }; this.lastHit = { pid: per.pid, x: per.head.x, y: per.head.y, sid }; this.takeSnap(sx, sy); }
      } else if (st === 'ally') this.note('FRIENDLY · HOLD FIRE', 'ally', 0.9);
      else if (st === 'civ') this.note('CIVILIAN · HOLD FIRE', 'civ', 1.1);
      else this.note('CONFIRMING TARGET…', 'unk', 0.6);
    }
    this.app.send(msg);
    A.sfxShot(SND[W.id] || 'rifle');
    this.gun.fire(W.kick);
    this.app.haptic(W.kick > 1.5 ? 35 : 12);
    if (W.kick > 1.8) { this.root.classList.remove('shake'); void this.root.offsetWidth; this.root.classList.add('shake'); }
    this.updAmmo();
    if (W.mag < 999 && a.mag === 0 && a.res > 0) setTimeout(() => { if (!this.ended && this.wid === W.id) this.reload(); }, 220);
  }
  takeSnap(sx, sy) {
    const t = performance.now();
    if (this.snap && t - this.snap.t < 140) return;
    const W = this.W, H = this.H;
    const img = this.vision.snapshot(360, (g, w, h) => { // crosshair where the round went
      const x = w / 2 + (sx - W / 2) * (w / W), y = h / 2 + (sy - H / 2) * (h / H);
      g.strokeStyle = 'rgba(255,60,40,.95)'; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.moveTo(x - 16, y); g.lineTo(x - 5, y); g.moveTo(x + 5, y); g.lineTo(x + 16, y); g.moveTo(x, y - 16); g.lineTo(x, y - 5); g.moveTo(x, y + 5); g.lineTo(x, y + 16); g.stroke();
    });
    if (img) this.snap = { t, img };
  }
  pxPerDeg() {
    const v = this.vision; const vf = 2 * Math.atan(Math.tan(33 * Math.PI / 180) * v.vh / v.vw) * 180 / Math.PI;
    const visible = vf * (this.H / (v.vh * v.scale(this.W, this.H)));
    return this.H / Math.max(4, visible);
  }
  throwNade(kind) {
    if (!this.canAct()) return;
    const n = this.me && this.me.nades ? this.me.nades[kind] : 0;
    if (!n) { this.note(`NO ${GRENADES[kind].name.toUpperCase()} LEFT`, 'red', 1); A.sfxError(); return; }
    const tg = this.target;
    if (!tg || !(tg.state === 'enemy' && tg.pid)) { this.note('NO TARGET IN YOUR SIGHTS', 'red', 1.1); A.sfxError(); return; }
    if (tg.dist > GRENADES[kind].range) { this.note(`OUT OF THROWING RANGE · ${GRENADES[kind].range} M`, 'red', 1.1); A.sfxError(); return; }
    this.app.send({ t: 'nade', kind, target: tg.pid, dist: Math.round(tg.dist * 10) / 10 });
    A.sfxPin(); this.gun.state.swap = 0.9; this.swapUntil = performance.now() / 1000 + 0.5;
    this.fx2.throw(kind, tg.pid, GRENADES[kind].fuse, performance.now() / 1000, tg.dist);
    this.banner(`${GRENADES[kind].name.toUpperCase()} OUT`, `→ ${this.name(tg.pid)}`);
  }

  /* ------------------------------------------------------------- input */
  bind() {
    this.handlers = [];
    const on = (el, ev, fn, opt) => { el.addEventListener(ev, fn, opt); this.handlers.push([el, ev, fn, opt]); };
    const press = (el, down, up) => {
      on(el, 'pointerdown', (e) => { e.preventDefault(); A.audioInit(); el.setPointerCapture && el.setPointerCapture(e.pointerId); el.classList.add('down'); down(e); this.app.goFull && !document.fullscreenElement && this.app.goFull(); });
      const rel = (e) => { el.classList.remove('down'); up && up(e); };
      on(el, 'pointerup', rel); on(el, 'pointercancel', rel); on(el, 'lostpointercapture', rel);
      on(el, 'contextmenu', (e) => e.preventDefault());
    };
    press($('#btnFire'), () => { this.trig = true; this.trigFresh = true; }, () => { this.trig = false; });
    press($('#btnFire2'), () => { this.trig2 = true; this.trigFresh = true; }, () => { this.trig2 = false; });
    let aimDown = 0;
    press($('#btnAim'), () => { aimDown = performance.now(); this.wasAds = this.ads; this.setAds(true); }, () => { const held = performance.now() - aimDown; if (held > 320) this.setAds(false); else if (this.wasAds) this.setAds(false); });
    press($('#btnReload'), () => this.reload());
    press($('#btnSwap'), () => this.swap());
    on($('#nades'), 'pointerdown', (e) => { const b = e.target.closest('.nade'); if (b) { e.preventDefault(); A.audioInit(); this.throwNade(b.dataset.k); } });
    on($('#btnPause'), 'click', () => { A.sfxTap(); this.app.send({ t: 'pause', v: true }); });
    on($('#btnResume'), 'click', () => { A.sfxTap(); this.app.send({ t: 'pause', v: false }); });
    on($('#btnScores'), 'click', () => this.board(true));
    on($('#btnEditHud'), 'click', () => { A.sfxTap(); this.editing = true; this.trig = this.trig2 = false; $('#pauseOv').classList.add('hidden'); this.app.editHud(() => { this.editing = false; if (this.st) this.onState(this.st); }); });
    on($('#matchBar'), 'click', () => this.board(true));
    on($('#board'), 'click', () => this.board(false));
    on($('#btnEnd'), 'click', () => { if (confirm('End the match now for everyone?')) this.app.send({ t: 'end' }); });
    on($('#btnQuit'), 'click', () => { if (confirm(this.app.isHost ? 'Leave? You are the host: the match ends for everyone.' : 'Leave the match?')) this.app.leave(); });
    on($('#pLoc'), 'change', (e) => { this.app.send({ t: 'setloc', v: e.target.checked }); });
    on($('#pRadar'), 'change', (e) => { this.showRadar = e.target.checked; });
    on(window, 'keydown', (e) => this.key(e, true)); on(window, 'keyup', (e) => this.key(e, false));
  }
  unbind() { for (const [el, ev, fn, opt] of this.handlers || []) el.removeEventListener(ev, fn, opt); this.handlers = []; }
  key(e, down) { // PC testing: Space fire, Shift aim, R reload, Q swap, 1-4 grenades, F floor scan, arrows turn (simulator)
    if (e.repeat && down) return;
    const k = e.key.toLowerCase(); this.keys[k] = down;
    if (k === ' ') { e.preventDefault(); this.trig = down; if (down) this.trigFresh = true; }
    if (k === 'shift' && down) this.setAds(!this.ads);
    if (!down) return;
    if (k === 'r') this.reload(); if (k === 'q') this.swap(); if (k === 'p') this.app.send({ t: 'pause', v: !(this.st && this.st.paused) });
    const ni = ['1', '2', '3', '4'].indexOf(k); if (ni >= 0) this.throwNade(GRENADE_ORDER[ni]);
    if (k === 'tab') { e.preventDefault(); this.board(!this.boardOn); }
  }

  /* -------------------------------------------------------------- frame */
  frame(now) {
    if (this.ended) return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    const dt = Math.min(0.06, (now - this.prev) / 1000); this.prev = now; this.t += dt;
    const t = now / 1000, v = this.vision, W = WEAPONS[this.wid];
    // simulator turning
    if (v.sim) { if (this.keys.arrowleft) v.sim.yaw -= dt * 0.8; if (this.keys.arrowright) v.sim.yaw += dt * 0.8; if (this.keys.arrowup) v.sim.pitch += dt * 0.3; if (this.keys.arrowdown) v.sim.pitch -= dt * 0.3; }
    // zoom
    const targetZ = this.ads && W ? W.zoom : 1;
    v.zoom += (targetZ - v.zoom) * Math.min(1, dt * 12);
    if (Math.abs(v.zoom - targetZ) < 0.002) v.zoom = targetZ;
    this.applyZoom(v.zoom);
    $('#scope').classList.toggle('hidden', !(this.ads && W && (W.id === 'br4' || W.id === 'rail') && v.zoom > W.zoom * 0.92));
    v.update(t);
    if (this.rosterKey !== this.rosterSig()) this.roster();
    // recoil + bloom recovery
    if (W) { this.bloom = Math.max(0, this.bloom - dt * (W.bloomMax * 1.6 + 0.6)); }
    this.climb = Math.max(0, this.climb - dt * (this.trig ? 60 : 180) * (this.climb > 0 ? 1 : 0));
    if (this.reloading && t >= this.reloading.until) this.finishReload(t);
    // what is under the crosshair right now
    const c = v.toVideo(this.W / 2, this.H / 2 - this.climb * 0.5, this.W, this.H);
    const hit = v.hitTest(c.x, c.y, (W && W.pellets ? 8 : 2) / v.scale(this.W, this.H));
    const tg = hit ? hit.person : null;
    if (tg && this.target && tg.id === this.target.id) { if (t - this.aimSince > 0.4 && tg.state === 'enemy' && tg.pid && t - this.lastSpot > 2.5) { this.lastSpot = t; this.app.send({ t: 'spot', pid: tg.pid }); } }
    else this.aimSince = t;
    if (tg && tg.state === 'enemy' && (!this.target || this.target.state !== 'enemy' || this.target.id !== tg.id)) A.sfxLocked();
    this.target = tg; this.targetZone = hit ? hit.zone : null;
    // revive (squad)
    const downAlly = this.cfg.mode === 'squad' && tg && tg.state === 'ally' && tg.pid && this.sc(tg.pid) && this.sc(tg.pid).dn;
    const fb = $('#btnFire'); fb.classList.toggle('revive', !!downAlly); fb.querySelector('span').textContent = downAlly ? 'REVIVE' : W && W.id === 'claws' ? 'STRIKE' : 'FIRE';
    if (downAlly && (this.trig || this.trig2) && this.canAct()) {
      this.reviveT += dt; fb.querySelector('circle').style.strokeDashoffset = 289 * (1 - this.reviveT / 3);
      if (this.reviveT >= 3) { this.app.send({ t: 'revive', pid: tg.pid }); this.reviveT = 0; this.trig = false; }
    } else {
      if (this.reviveT) { this.reviveT = 0; fb.querySelector('circle').style.strokeDashoffset = 289; }
      if (this.trig || this.trig2) this.tryFire(t);
    }
    this.dropTick(dt, t);
    this.sendPos(t);
    // 3D weapon
    const lower = !this.canAct() ? 1 : 0;
    this.gun.setShow(!!(W && W.id !== 'claws') && this.alive && !(this.me && this.me.out));
    this.gun.render(dt, { ads: this.ads && !this.reloading, rate: this.sensors.rate, lum: v.lum, lower });
    this.draw(dt, t);
    try { this.fx2.frame(dt, t); } catch (err) { this.fx2.clear(); } // an effect must never stop the game
    const sh = this.fx2.shake; this.view.style.translate = sh > 0.01 ? `${((Math.random() - 0.5) * 18 * sh).toFixed(1)}px ${((Math.random() - 0.5) * 14 * sh).toFixed(1)}px` : '';
    const smoky = this.fx.smoke > t; if (smoky !== this._smoky) { this._smoky = smoky; this.view.classList.toggle('smoked', smoky); }
    if ((this._hud = (this._hud || 0) + dt) > 0.1) { this._hud = 0; this.hudTick(t); }
  }

  /* --------------------------------------------------------- overlay */
  draw(dt, t) {
    const g = this.og, W = this.W, H = this.H, v = this.vision;
    g.clearRect(0, 0, W, H);
    const emp = this.fx.emp > t;
    // tags
    if (!emp) for (const p of v.persons) { if (p.state === 'civ' && p !== this.target) { this.app.drawTag(g, v, p, W, H, false); continue; } this.app.drawTag(g, v, p, W, H, false); }
    // crosshair (hidden when looking down a sight)
    const Wp = WEAPONS[this.wid];
    const cx = W / 2, cy = H / 2;
    const st = this.target ? this.target.state : null;
    const col = st === 'enemy' ? '#ff453a' : st === 'ally' ? '#3ec6ff' : st === 'civ' ? '#d9d4c7' : '#ffffff';
    if (Wp && !(this.ads && Wp.zoom > 1.01 && v.zoom > 1.05) && this.alive) {
      const gap = 6 + (Wp.spread * (this.ads ? Wp.ads : 1) + this.bloom) * this.pxPerDeg() * 0.5, len = 9;
      g.lineCap = 'butt'; g.lineWidth = 2;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = 4; g.beginPath(); g.moveTo(cx + dx * gap, cy + dy * gap); g.lineTo(cx + dx * (gap + len), cy + dy * (gap + len)); g.stroke(); g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(cx + dx * gap, cy + dy * gap); g.lineTo(cx + dx * (gap + len), cy + dy * (gap + len)); g.stroke(); }
      g.fillStyle = col; g.fillRect(cx - 1, cy - 1, 2, 2);
      if (Wp.pellets) { g.strokeStyle = col; g.globalAlpha = 0.5; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, cy, gap + 2, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1; }
    }
    // hit markers
    this.marks = this.marks.filter((m) => t - m.t < 0.32);
    for (const m of this.marks) {
      const a = 1 - (t - m.t) / 0.32, s = 7 + (1 - a) * 4 + (m.kill ? 4 : 0);
      g.globalAlpha = a; g.strokeStyle = m.kill ? '#ff453a' : m.armor ? '#9cc8ff' : '#ffffff'; g.lineWidth = m.kill ? 3 : 2;
      g.beginPath(); for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) { g.moveTo(cx + dx * s, cy + dy * s); g.lineTo(cx + dx * (s + 8), cy + dy * (s + 8)); } g.stroke(); g.globalAlpha = 1;
    }
    // floating damage numbers at the person who was hit
    this.dmgNums = this.dmgNums.filter((d) => t - d.t < 0.9);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const d of this.dmgNums) {
      const a = 1 - (t - d.t) / 0.9; const per = v.persons.find((p) => p.pid === d.pid);
      const at = per ? v.toScreen(per.head.x, per.head.y - per.head.r * 1.6, W, H) : { x: cx + 40, y: cy - 30 };
      g.globalAlpha = Math.min(1, a * 1.6); g.font = `600 ${d.head ? 30 : 24}px Teko, sans-serif`;
      g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.7)'; const y = at.y - (1 - a) * 26 + d.off;
      g.strokeText(String(d.n), at.x + d.dx, y); g.fillStyle = d.head ? '#ffb400' : d.armor ? '#9cc8ff' : '#ffffff'; g.fillText(String(d.n), at.x + d.dx, y);
    }
    g.globalAlpha = 1;
    // damage direction
    this.dirs = this.dirs.filter((d) => t - d.t < 1.6);
    const R = Math.min(W, H) * 0.24;
    for (const d of this.dirs) {
      const a = 1 - (t - d.t) / 1.6;
      let ang = d.bearing != null && this.sensors.heading != null ? ((d.bearing - this.sensors.heading) * Math.PI / 180) : Math.PI;
      g.save(); g.translate(cx, cy); g.rotate(ang); g.globalAlpha = a;
      const grd = g.createLinearGradient(0, -R - 14, 0, -R + 6); grd.addColorStop(0, 'rgba(255,40,20,.95)'); grd.addColorStop(1, 'rgba(255,40,20,0)');
      g.fillStyle = grd; g.beginPath(); g.arc(0, 0, R + 14, -Math.PI / 2 - 0.32, -Math.PI / 2 + 0.32); g.arc(0, 0, R, -Math.PI / 2 + 0.25, -Math.PI / 2 - 0.25, true); g.closePath(); g.fill();
      if (d.name && d.bearing == null) { g.rotate(-ang); g.font = '700 12px Hind, sans-serif'; g.fillStyle = '#ff6a5a'; g.fillText(d.name.toUpperCase(), 0, R + 30); }
      g.restore();
    }
    g.globalAlpha = 1;
    // radar
    const rc = $('#radar');
    const showR = this.cfg.loc && this.showRadar && !emp;
    rc.classList.toggle('off', !showR);
    if (showR && (this._rd = (this._rd || 0) + dt) > 0.08) {
      this._rd = 0;
      const mePt = this.radar && this.radar.pts.find((p) => p.rel === 'me');
      const names = {}; if (this.app.room) for (const p of this.app.room.players) names[p.pid] = p.name;
      drawRadar(rc.getContext('2d'), rc.width, rc.height, this.radar, { me: mePt, heading: this.sensors.heading, range: 45, names, t: this.t });
    }
  }

  /* ----------------------------------------------------------- HUD */
  hudTick(t) {
    const me = this.me, st = this.st;
    if (me) {
      const hp = Math.max(0, me.hp), ar = me.ar;
      $('#hpN').textContent = Math.ceil(hp); $('#hpBar').style.width = hp + '%'; $('#hpGhost').style.width = hp + '%';
      $('#arBar').style.width = Math.min(100, ar / (ar > 100 ? 4 : 1)) + '%';
      const low = me.alive && !me.down && hp < 35;
      $('.vitals').classList.toggle('low', low);
      $('#fxLow').style.opacity = low ? (1 - hp / 35) * 0.9 : 0;
      if (low) A.sfxHeartbeat();
      this.view.classList.toggle('low', low);
      let s = '';
      if (me.shield) s = 'Spawn shield'; else if (st && st.jugg === this.app.pid) s = 'Juggernaut'; else if (me.infected) s = 'Infected'; else if (st && st.king === this.app.pid) s = 'You are the King';
      if (me.outside) s = me.outside > 6 ? 'Outside the zone · taking damage' : `Outside the zone · return in ${Math.max(0, Math.ceil(6 - me.outside))}`;
      if (me.radar) s = 'Radar active';
      if (me.power) s = `HX Rail · ${me.power.shots} shots`;
      $('#vStatus').textContent = s;
      this.renderNades();
      // death overlay timers
      if (!me.alive || me.down) {
        const r = $('#respawn');
        if (me.down) r.innerHTML = `Bleeding out <b>${Math.ceil(me.downIn)}</b> · a teammate can revive you`;
        else if (me.out) r.textContent = 'Out of lives · watching the rest';
        else if (st && st.ph === 'round') r.textContent = 'Next round coming';
        else if (me.respawnIn > 0) r.innerHTML = `Respawn in <b>${Math.ceil(me.respawnIn)}</b>`;
        else r.textContent = '';
      }
    }
    if (st) this.matchBar(st);
    const fps = $('#perf'); if (!fps.classList.contains('hidden')) fps.textContent = `tracking ${this.vision.fps} fps · ${Math.round(this.vision.detMs || 0)} ms · ${this.vision.persons.length} in view${this.sensors.fix ? ` · GPS ±${Math.round(this.sensors.fix.acc)} m` : ''}`;
    // centre note expiry
    if (this.noteUntil && t > this.noteUntil) { $('#centerNote').classList.remove('on'); this.noteUntil = 0; }
    if (!this.noteUntil) {
      const tg = this.target;
      const n = $('#centerNote');
      if (tg && tg.state === 'unknown') { n.textContent = 'CONFIRMING TARGET…'; n.className = 'center-note on unk'; }
      else if (tg && tg.state === 'civ') { n.textContent = 'CIVILIAN'; n.className = 'center-note on civ'; }
      else n.classList.remove('on');
    }
    // fx expiry
    for (const k of ['smoke', 'flash', 'emp']) if (this.fx[k] && t > this.fx[k]) { this.fx[k] = 0; $('#fx' + k[0].toUpperCase() + k.slice(1)).style.opacity = 0; if (k === 'emp') this.root.classList.remove('emp'); }
  }
  matchBar(st) {
    const mb = $('#matchBar'), mode = st.mode, M = MODES[mode], pid = this.app.pid;
    const time = `<div class="tm${st.left < 30 && st.ph === 'live' ? ' low' : ''}"><small>${st.paused ? 'Paused' : M.short}</small><b class="num">${fmtTime(st.left)}</b></div>`;
    const mine = this.sc(pid);
    let html = '';
    if (M.teams) {
      html = `<div class="t-a"><small>${TEAMS[0].name}</small><b class="num">${st.ts[0]}</b></div>${time}<div class="t-b"><small>${TEAMS[1].name}</small><b class="num">${st.ts[1]}</b></div><div><small>To win</small><b class="num">${st.scoreLimit}</b></div>`;
    } else if (mode === 'duel') {
      const opp = st.sc.find((s) => s.pid !== pid);
      html = `<div><small>You</small><b class="num">${(st.wins && st.wins[pid]) || 0}</b></div><div class="tm"><small>Round ${st.round}</small><b class="num">${fmtTime(st.left)}</b></div><div><small>${opp ? this.name(opp.pid) : '—'}</small><b class="num">${opp && st.wins ? st.wins[opp.pid] || 0 : 0}</b></div>`;
    } else if (mode === 'lms') {
      html = `<div><small>Alive</small><b class="num">${st.sc.filter((s) => !s.out).length}</b></div>${time}<div><small>Lives</small><b class="num">${mine ? mine.l : 0}</b></div>`;
    } else if (mode === 'infect') {
      html = `<div><small>Survivors</small><b class="num">${st.sc.filter((s) => !s.inf).length}</b></div>${time}<div><small>Infected</small><b class="num">${st.sc.filter((s) => s.inf).length}</b></div>`;
    } else {
      const sorted = st.sc.slice().sort((a, b) => b.s - a.s); const lead = sorted[0];
      const rank = sorted.findIndex((s) => s.pid === pid) + 1;
      let obj = '';
      if (mode === 'koth') obj = st.loc ? (st.hill ? (st.hill.contested ? 'HILL CONTESTED' : st.hill.holder ? (st.hill.holder === pid ? 'YOU HOLD THE HILL' : this.name(st.hill.holder) + ' HOLDS') : 'TAKE THE HILL') : 'HILL MOVING') : (st.king ? (st.king === pid ? 'YOU ARE KING' : 'KING: ' + this.name(st.king)) : '');
      if (mode === 'jugg') obj = st.jugg ? (st.jugg === pid ? 'YOU: JUGGERNAUT' : 'JUGG: ' + this.name(st.jugg)) : '';
      html = `<div><small>You · #${rank || '-'}</small><b class="num">${mine ? mine.s : 0}<span style="font-size:17px;color:var(--dim)"> / ${st.scoreLimit}</span></b></div>${time}<div><small>Leader</small><b class="num" style="font-size:21px">${lead ? this.name(lead.pid) + ' ' + lead.s : '—'}</b></div>${obj ? `<div class="obj"><small>Objective</small><b>${obj}</b></div>` : ''}`;
    }
    if (mb._h !== html) { mb._h = html; mb.innerHTML = `<div class="mb">${html}</div>`; }
  }
  updAmmo() {
    const W = WEAPONS[this.wid], a = this.ammo[this.wid]; if (!W || !a) return;
    const box = $('#ammoN').closest('.ammo');
    if (W.mag >= 999) { $('#ammoN').textContent = '∞'; $('#ammoR').textContent = ''; $('#ammoPips').innerHTML = ''; box.classList.remove('low', 'empty'); return; }
    $('#ammoN').textContent = a.mag; $('#ammoR').textContent = '/ ' + a.res;
    box.classList.toggle('low', a.mag > 0 && a.mag <= Math.ceil(W.mag * 0.25)); box.classList.toggle('empty', a.mag === 0);
    const pips = $('#ammoPips'); const n = Math.min(W.mag, 40), per = W.mag / n;
    if (pips.childElementCount !== n) { pips.innerHTML = ''; for (let i = 0; i < n; i++) pips.append(h('i')); }
    const full = Math.ceil(a.mag / per); [...pips.children].forEach((p, i) => p.classList.toggle('e', i >= full));
    $('#btnSwap').classList.toggle('dis', this.slots.length < 2);
  }
  renderNades() {
    const box = $('#nades'), me = this.me;
    const infected = this.loadout && this.loadout.primary === 'claws';
    box.classList.toggle('hidden', infected);
    if (box.childElementCount !== GRENADE_ORDER.length) { box.innerHTML = ''; for (const k of GRENADE_ORDER) { const b = h('button.nade', { 'data-k': k, 'aria-label': GRENADES[k].name, html: NADE_ICON[k] }); b.append(h('b', '0')); box.append(b); } }
    for (const b of box.children) { const n = me && me.nades ? me.nades[b.dataset.k] || 0 : 0; b.querySelector('b').textContent = n; b.classList.toggle('zero', !n); }
  }
  board(on) {
    this.boardOn = on; $('#board').classList.toggle('hidden', !on); if (!on || !this.st) return;
    const st = this.st, M = MODES[st.mode];
    const rows = st.sc.slice().sort((a, b) => (M.teams ? a.team - b.team : 0) || b.s - a.s || b.k - a.k);
    $('#boardBox').innerHTML = `<table class="sb"><thead><tr><th>PLAYER</th>${M.teams ? '<th>TEAM</th>' : ''}<th>SCORE</th><th>K</th><th>D</th><th>STATUS</th></tr></thead><tbody>${rows.map((s) => `<tr class="${s.pid === this.app.pid ? 'me' : ''}${s.a ? '' : ' dead'}"><td><span class="dot" style="background:${this.color(s.pid)}"></span>${escapeHtml(this.name(s.pid))}</td>${M.teams ? `<td>${TEAMS[s.team].name}</td>` : ''}<td><b>${s.s}</b></td><td>${s.k}</td><td>${s.d}</td><td>${s.out ? 'Out' : s.dn ? 'Down' : s.a ? (s.inf ? 'Infected' : 'Alive') : 'Respawning'}${s.on ? '' : ' · offline'}</td></tr>`).join('')}</tbody></table><p class="dim" style="text-align:center;margin-top:10px">Tap to close</p>`;
  }

  /* ----------------------------------------------------- notes/banners */
  note(text, cls, dur) { const n = $('#centerNote'); n.textContent = text; n.className = 'center-note on ' + cls; this.noteUntil = performance.now() / 1000 + dur; }
  banner(text, sub, cls = '', dur = 2.2) {
    const b = h('div.bn' + (cls ? '.' + cls.split(' ').join('.') : ''), text, sub ? h('small', sub) : null);
    const box = $('#banners'); box.prepend(b); while (box.childElementCount > 3) box.lastChild.remove();
    setTimeout(() => { b.classList.add('out'); setTimeout(() => b.remove(), 320); }, dur * 1000);
  }
  feed(e) {
    const W = e.w && WEAPONS[e.w] ? WEAPONS[e.w].name : e.w === 'frag' ? 'Frag' : e.w === 'zone' ? 'Zone' : '';
    const mine = e.killer === this.app.pid || e.victim === this.app.pid;
    const row = h('div.fe' + (mine ? '.me' : ''),
      e.killer ? h('span', { style: { color: this.color(e.killer) } }, this.name(e.killer)) : null,
      h('span.w', W), e.zone === 'head' ? h('span.hs', 'HEAD') : null,
      h('span', { style: { color: this.color(e.victim) } }, this.name(e.victim)), e.down ? h('span.hs', 'DOWN') : null);
    const f = $('#feed'); f.prepend(row); while (f.childElementCount > 4) f.lastChild.remove();
    setTimeout(() => row.remove(), 6000);
  }

  /* --------------------------------------------------------- server */
  onState(st) {
    const prev = this.st; this.st = st;
    if (st.ph === 'countdown') {
      const n = Math.ceil(st.count); $('#countOv').classList.remove('hidden');
      $('#countN').textContent = n > 0 ? n : 'GO'; $('#countMode').textContent = MODES[st.mode].name.toUpperCase();
      $('#countTip').textContent = this.tip();
      if (n !== this.lastCount) { this.lastCount = n; if (n > 0) A.sfxCount(false); }
    } else $('#countOv').classList.add('hidden');
    const paused = !!st.paused;
    $('#pauseOv').classList.toggle('hidden', !paused || !!this.editing);
    if (paused) {
      $('#pauseBy').textContent = `Paused by ${st.paused.name}`;
      const H = this.app.isHost; $('#pLoc').checked = st.loc; $('#pLoc').disabled = !H; $('#pLocHelp').textContent = H ? 'Switch the map on or off for everyone' : 'Only the host can change this';
      $('#pRadar').checked = this.showRadar; $('#btnEnd').classList.toggle('hidden', !H);
      $('#btnResume').disabled = !(H || st.paused.by === this.app.pid);
    }
    if (prev && prev.loc !== st.loc) { this.cfg.loc = st.loc; if (st.loc) this.sensors.startGPS(); }
  }
  tip() {
    const m = this.cfg.mode;
    return { ffa: 'Every player is an enemy. Keep moving, use cover.', tdm: 'Stay near your team. Red frames are enemies, blue are allies.', duel: 'One life per round. First to 3 rounds.', lms: 'Two lives. Last one standing wins.',
      koth: this.cfg.loc ? 'Stand in the hill zone alone to score.' : 'The King scores every second. Kill the King to take the crown.', jugg: 'Kill the Juggernaut to become it.', squad: 'When a teammate goes down, aim at them and hold REVIVE.', infect: 'Infected can only hurt you up close. Keep your distance.' }[m] || '';
  }
  onMe(me) {
    const was = this.me; this.me = me;
  }
  onRadar(r) { this.radar = r; }
  onKillcam(k) { if (k.victim !== this.app.pid) return; const kc = $('#killcam'); kc.style.backgroundImage = `url("${k.img}")`; kc.classList.remove('hidden'); }

  onEvent(e) {
    const pid = this.app.pid, t = performance.now() / 1000;
    switch (e.k) {
      case 'go': A.sfxCount(true); this.banner('FIGHT', MODES[this.cfg.mode].name, 'big', 1.6); this.app.haptic([40, 60, 40]); break;
      case 'hitm': {
        this.marks.push({ t, kill: e.kill, armor: e.brk || false });
        this.dmgNums.push({ t, n: e.dmg, pid: e.pid, head: e.zone === 'head', dx: (Math.random() - 0.5) * 30, off: -this.dmgNums.length % 3 * 12, armor: false });
        A.sfxHit(e.zone, e.kill, false); if (e.brk) { A.sfxArmorBreak(); this.note('ARMOUR BROKEN', 'red', 0.7); }
        this.app.haptic(e.kill ? [20, 30, 50] : 8);
        if (e.kill && this.snap && e.sid && performance.now() - this.snap.t < 1500) this.app.send({ t: 'killcam', victim: e.pid, img: this.snap.img, w: e.w, zone: e.zone });
        break;
      }
      case 'shielded': this.note('SPAWN SHIELD · NO DAMAGE', 'unk', 0.8); break;
      case 'range': this.note('OUT OF RANGE', 'red', 0.7); break;
      case 'dmg': this.hurt(e); break;
      case 'kill': this.onKill(e, t); break;
      case 'assist': this.banner('ASSIST', `${this.name(e.pid)} · +40`); break;
      case 'spawn': this.setLoadout(e.loadout, true); this.spawned(); break;
      case 'resume': this.setLoadout(e.loadout, false); break;
      case 'loadout': this.setLoadout(e.loadout, true); break;
      case 'power': if (!e.w) { delete this.ammo.rail; this.setLoadout({ ...this.loadout, power: null }, false); this.banner('RAIL EMPTY', ''); } break;
      case 'incoming': this.fx2.incoming(e.kind, e.fuse || GRENADES[e.kind].fuse, t); A.sfxIncoming(); this.banner(`${GRENADES[e.kind].name.toUpperCase()} INCOMING`, `from ${this.name(e.from)}`, 'red', 1.6); this.app.haptic([60, 60, 60]); break;
      case 'fx': this.effect(e.kind, e.dur, t); break;
      case 'nadehit': this.banner(`${GRENADES[e.kind].name.toUpperCase()} HIT`, this.name(e.pid)); A.sfxHit('body', false, false); break;
      case 'nadefar': this.note('TOO FAR TO THROW', 'red', 1); break;
      case 'drop': this.onDrop(e); break;
      case 'give': this.give(e); break;
      case 'taken': if (e.by !== pid) this.banner('CRATE TAKEN', `by ${this.name(e.by)}`); break;
      case 'gone': this.personal = null; break;
      case 'toofar': this.note(`WALK CLOSER · ${e.dist} M AWAY`, 'unk', 1.2); break;
      case 'outside': A.sfxError(); this.banner('LEAVING THE PLAY ZONE', 'Turn back within 6 s', 'red'); break;
      case 'inside': this.banner('BACK IN THE ZONE', ''); break;
      case 'pause': A.sfxTick(); this.trig = this.trig2 = false; this.setAds(false); break;
      case 'resume2': A.sfxCount(false); this.banner('RESUMED', `by ${e.name}`); break;
      case 'loc': this.cfg.loc = e.v; if (e.v) this.sensors.startGPS(); this.banner(e.v ? 'LOCATION MAP ON' : 'LOCATION MAP OFF', ''); break;
      case 'king': this.banner(e.pid === pid ? 'YOU ARE THE KING' : 'NEW KING', e.pid === pid ? 'Stay alive to score' : this.name(e.pid), e.pid === pid ? '' : 'red'); break;
      case 'jugg': this.banner(e.pid === pid ? 'YOU ARE THE JUGGERNAUT' : 'NEW JUGGERNAUT', e.pid === pid ? '400 armour · K-60' : this.name(e.pid), e.pid === pid ? 'big' : 'red'); break;
      case 'hill': this.banner('THE HILL HAS MOVED', 'Check the radar'); break;
      case 'infected': if (e.pid === pid) this.banner('YOU ARE INFECTED', 'Get close to strike', 'red big', 3); else this.banner('INFECTED', this.name(e.pid), 'red'); this.roster(); break;
      case 'revived': if (e.pid === pid) { this.alive = true; this.hideDead(); this.banner('REVIVED', `by ${this.name(e.by)}`, 'blue'); } else if (e.by === pid) this.banner('REVIVE', `${this.name(e.pid)} · +60 XP`, 'blue'); break;
      case 'bled': if (e.pid === pid) { $('#deadKicker').textContent = 'BLED OUT'; } break;
      case 'round': this.banner(e.winner ? (e.winner === pid ? 'ROUND WON' : 'ROUND LOST') : 'ROUND DRAWN', `Round ${e.round}`, e.winner === pid ? 'big' : 'red big', 3); break;
      case 'roundgo': this.hideDead(); this.alive = true; this.banner(`ROUND ${e.round}`, 'Fight', 'big', 1.6); A.sfxCount(true); break;
      case 'over': this.trig = this.trig2 = false; this.setAds(false); this.banner('MATCH OVER', '', 'big', 3); A.sfxCount(true); break;
    }
  }
  hurt(e) {
    const t = performance.now() / 1000;
    $('#fxHurt').style.transition = 'none'; $('#fxHurt').style.opacity = Math.min(1, 0.35 + e.dmg / 60); void $('#fxHurt').offsetWidth; $('#fxHurt').style.transition = ''; $('#fxHurt').style.opacity = 0;
    this.dirs.push({ t, bearing: e.bearing, name: e.from ? this.name(e.from) : null });
    if (e.w === 'frag') { this.fx2.hit('frag', 0, t); A.sfxBoom(1); A.muffleFor(1.6, 700); this.view.classList.add('blast'); clearTimeout(this._bt); this._bt = setTimeout(() => this.view.classList.remove('blast'), 700); }
    A.sfxHurt(e.dmg > 40); this.app.haptic(e.dmg > 40 ? 120 : 60);
    this.root.classList.remove('shake'); void this.root.offsetWidth; this.root.classList.add('shake');
    if (e.ar === 0 && this.me && this.me.ar > 0) A.sfxArmorBreak();
    if (this.me) { this.me.hp = e.hp; this.me.ar = e.ar; }
  }
  onKill(e, t) {
    const pid = this.app.pid;
    this.feed(e);
    if (e.killer === pid && e.victim !== pid) {
      const sp = e.special || [];
      this.banner(e.down ? 'DOWNED' : 'ELIMINATED', `${this.name(e.victim)} · +100`, '', 2.4);
      const MEDAL = this.app.MEDAL;
      const big = sp.filter((s) => s !== 'head');
      if (sp.includes('head')) this.banner('HEADSHOT', '+40');
      for (const s of big) { this.banner(MEDAL[s] ? MEDAL[s].toUpperCase() : s, ''); A.sfxMedal(); }
    }
    if (e.victim === pid) this.died(e);
  }
  died(e) {
    if (e.down) { this.alive = false; this.showDead('YOU ARE DOWN', e.killer ? this.name(e.killer) : 'Down', 'Hold on: a teammate can revive you'); }
    else { this.alive = false; const W = e.w && WEAPONS[e.w] ? WEAPONS[e.w].name : e.w === 'frag' ? 'Frag grenade' : e.w === 'zone' ? 'the zone' : '';
      this.showDead(this.cfg.mode === 'infect' && this.me && !this.me.infected && e.w === 'claws' ? 'INFECTED BY' : 'ELIMINATED BY', e.killer ? this.name(e.killer) : (e.w === 'zone' ? 'The zone' : '—'), [W, e.dist ? e.dist + ' m' : '', e.zone === 'head' ? 'Headshot' : ''].filter(Boolean).join(' · ')); }
    A.sfxDeath(); this.app.haptic([80, 60, 200]);
    this.trig = this.trig2 = false; this.setAds(false); this.reloading = null;
  }
  showDead(kicker, by, info) {
    $('#deadKicker').textContent = kicker; $('#deadBy').textContent = by; $('#deadInfo').textContent = info;
    $('#killcam').classList.add('hidden'); $('#dead').classList.remove('hidden'); this.view.classList.add('dead');
  }
  hideDead() { $('#dead').classList.add('hidden'); this.view.classList.remove('dead'); }
  spawned() { this.alive = true; this.hideDead(); this.bloom = 0; this.climb = 0; if (this.cfg.mode !== 'duel') { this.banner('BACK IN', 'Spawn shield 3 s', 'blue', 1.6); A.sfxCount(false); } }
  effect(kind, dur, t) {
    this.fx[kind] = t + dur;
    if (kind !== 'flash') this.fx2.hit(kind, dur, t);
    if (kind === 'smoke') { A.sfxSmoke(); this.banner('SMOKED', 'Move or wait it out', 'red'); }
    if (kind === 'flash') {
      const f = $('#fxFlash'); f.innerHTML = ''; const img = this.vision.snapshot(480); if (img) { const i = new Image(); i.src = img; i.alt = ''; f.append(i); } // burnt-in afterimage
      f.style.transition = 'none'; f.style.opacity = 1; void f.offsetWidth; f.style.transition = `opacity ${dur}s cubic-bezier(.7,0,.9,.4)`; f.style.opacity = 0;
      A.sfxFlash(dur); this.app.haptic(300);
    }
    if (kind === 'emp') { $('#fxEmp').style.opacity = 1; this.root.classList.add('emp'); A.sfxEmp(); this.banner('EMP', 'HUD and radar down', 'red'); }
  }

  /* ---------------------------------------------------------- drops */
  onDrop(e) {
    if (e.personal) { this.personal = { id: e.id, kind: e.kind, until: performance.now() / 1000 + (e.ttl || 30) }; A.sfxDrop(); this.banner('SUPPLY DROP', DROPS[e.kind].name); }
    else { A.sfxDrop(); this.banner('CRATE LANDED', `${DROPS[e.kind].name} · check the radar`); }
  }
  dropTick(dt, t) {
    let cand = null;
    if (this.personal) { if (t > this.personal.until) this.personal = null; else cand = { ...this.personal, near: true, personal: true }; }
    if (!cand && this.cfg.loc && this.radar && this.radar.drops.length) {
      const mePt = this.radar.pts.find((p) => p.rel === 'me');
      if (mePt) {
        let best = null, bd = 1e9; for (const d of this.radar.drops) { const dd = Math.hypot(d.x - mePt.x, d.y - mePt.y); if (dd < bd) { bd = dd; best = d; } }
        if (best) cand = { ...best, dist: bd, near: bd <= Math.max(9, Math.min(25, (mePt.acc || 10) * 1.1 + 5)) };
      }
    }
    const chip = $('#dropChip');
    if (!cand || !this.canAct()) { chip.classList.add('hidden'); this.floorT = 0; return; }
    chip.classList.remove('hidden');
    $('#dropName').textContent = DROPS[cand.kind].name.toUpperCase();
    const floor = this.sensors.floor > 0.78 || this.keys.f;
    if (!cand.near) { $('#dropHint').textContent = `${Math.round(cand.dist)} m away · walk to it`; this.floorT = 0; }
    else {
      $('#dropHint').textContent = floor ? 'Scanning the floor…' : 'Point the camera at the floor to collect';
      this.floorT = floor ? this.floorT + dt : Math.max(0, this.floorT - dt * 2);
      if (this.floorT >= 1.2) { this.floorT = 0; this.app.send({ t: 'claim', id: cand.id }); if (cand.personal) this.personal = null; }
    }
    $('#dropRing').style.strokeDashoffset = 107 * (1 - Math.min(1, this.floorT / 1.2));
  }
  give(e) {
    A.sfxPickup(); this.app.haptic([20, 40, 20]);
    if (e.kind === 'ammo') { for (const w of this.slots) { const W = WEAPONS[w]; if (W.reserve) this.ammo[w].res = Math.min(W.reserve * 2, this.ammo[w].res + W.mag * (W.slot === 'primary' ? 2 : 1)); } this.updAmmo(); }
    if (e.kind === 'rail' && e.loadout) { this.setLoadout(e.loadout, false); }
    this.banner(DROPS[e.kind].name.toUpperCase(), DROPS[e.kind].desc);
  }
  sendPos(t) {
    if (!this.cfg.loc || t - this.lastPos < 1) return;
    const f = this.sensors.fix; if (!f) return;
    this.lastPos = t;
    this.app.send({ t: 'pos', lat: f.lat, lon: f.lon, acc: f.acc, hdg: this.sensors.heading });
  }
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
