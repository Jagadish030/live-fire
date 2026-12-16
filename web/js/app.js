/* Live Fire phone app: profile, home, hosting/joining, lobby, Player Scan, results.
   The fight itself lives in combat.js. */
import { $, $$, h, esc, store, uid, clamp, fmtTime } from './util.js';
import { WEAPONS, PRIMARIES, MODES, MODE_ORDER, COLORS, TEAMS, CAMOS, CODE_CHARS, modeFits, levelFor, VERSION } from './rules.js';
import { createHost, createClient, loopback, makeCode } from './net.js';
import { Engine } from './engine.js';
import { Vision, sigAverage, sigSpread, sigSim, simSig } from './vision.js';
import { Sensors } from './geo.js';
import * as A from './audio.js';
import { Combat, NADE_ICON } from './combat.js';
import { applyLayout, loadLayout, openEditor } from './hudlayout.js';

const Q = new URLSearchParams(location.search);
const LOCAL = Q.has('local'), SIM = Q.has('sim');

/* ------------------------------------------------------------ profile */
const prof = Object.assign({ name: '', xp: 0, primary: 'ar7', camo: 'factory', kills: 0, deaths: 0, matches: 0, wins: 0 }, store.get('profile', {}));
const sets = Object.assign({ vol: 85, haptic: true, qual: 'lite', lefty: false, fire2: false, fps: false }, store.get('settings', {}));
const saveProf = () => store.set('profile', prof);
const saveSets = () => store.set('settings', sets);
if (Q.get('name')) prof.name = Q.get('name').slice(0, 14);
let pid = sessionStorage.getItem('lf.pid'); if (!pid) { pid = uid(10); sessionStorage.setItem('lf.pid', pid); }

export const app = {
  pid, prof, sets, saveSets: () => saveSets(), local: LOCAL, sim: SIM,
  net: null, engine: null, hostNet: null, isHost: false, code: null,
  room: null, sigs: {}, combat: null, vision: null, sensors: new Sensors(),
  send(m) { this.net && this.net.send(m); },
  toast, show, haptic,
};
window.LF = app; // test hook

/* ------------------------------------------------------------ helpers */
let toastT = 0;
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.classList.toggle('err', !!err); t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); if (err) A.sfxError(); }
function haptic(p) { if (sets.haptic && navigator.vibrate) try { navigator.vibrate(p); } catch (e) { /* ignore */ } }
let cur = 'home';
function show(id) {
  for (const s of $$('.screen')) s.classList.toggle('hidden', s.id !== id);
  cur = id; checkRotate();
  if (id === 'armory') armory.open(); else armory.close();
}
function checkRotate() {
  const needLand = cur === 'game' || cur === 'scan';
  const portrait = innerHeight > innerWidth;
  $('#rotate').classList.toggle('hidden', !(needLand && portrait));
}
addEventListener('resize', checkRotate);
function boot(on, t, s) { $('#boot').classList.toggle('on', on); if (t) $('#bootT').textContent = t; $('#bootS').textContent = s || ''; }
/** Fullscreen + landscape lock. Never waits more than ~0.7 s: some browsers leave these promises hanging. */
const within = (p, ms) => Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => setTimeout(r, ms))]);
async function goFull() {
  try { if (!document.fullscreenElement && document.documentElement.requestFullscreen) await within(document.documentElement.requestFullscreen({ navigationUI: 'hide' }), 500); } catch (e) { /* ignore */ }
  try { if (screen.orientation && screen.orientation.lock) await within(screen.orientation.lock('landscape'), 200); } catch (e) { /* not allowed here */ }
}
let wake = null;
async function keepAwake() { try { if ('wakeLock' in navigator && !wake) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch (e) { /* ignore */ } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && app.combat) keepAwake(); });
app.goFull = goFull; app.keepAwake = keepAwake; app.boot = boot;

/* --------------------------------------------------------------- home */
function renderProfile() {
  $('#callsign').value = prof.name;
  const L = levelFor(prof.xp);
  $('#lvlN').textContent = L.level; $('#lvlBar').style.width = (100 * L.into / L.need) + '%'; $('#lvlXp').textContent = `${L.into} / ${L.need} XP`;
}
$('#callsign').addEventListener('input', (e) => { prof.name = e.target.value.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 14); saveProf(); });
$$('[data-go]').forEach((b) => b.addEventListener('click', () => { A.audioInit(); A.sfxTap(); show(b.dataset.go); }));
$('#btnHost').addEventListener('click', () => { A.audioInit(); if (!needName()) return; host(); });
$('#btnJoin').addEventListener('click', () => { A.audioInit(); if (!needName()) return; const c = $('#joinCode').value.trim().toUpperCase(); if (c.length !== 4) { toast('Type the 4-letter room code', true); return; } join(c); });
$('#joinCode').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
$('#joinCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnJoin').click(); });
function needName() { if (prof.name.trim().length >= 2) return true; toast('Type your callsign first', true); $('#callsign').focus(); return false; }
if (!window.isSecureContext && !LOCAL) $('#homeNote').textContent = 'This page is not on https, so phones will block the camera. Open the https address.';

/* ----------------------------------------------------------- settings */
function bindSettings() {
  $('#setVol').value = sets.vol; $('#setHaptic').checked = sets.haptic; $('#setQual').value = sets.qual; $('#setLefty').checked = sets.lefty; $('#setFire2').checked = sets.fire2; $('#setFps').checked = sets.fps;
  $('#setVol').oninput = (e) => { sets.vol = +e.target.value; A.audioSet(true, sets.vol / 100); saveSets(); };
  $('#setVol').onchange = () => { A.audioInit(); A.sfxShot('rifle'); };
  $('#setHaptic').onchange = (e) => { sets.haptic = e.target.checked; saveSets(); haptic(30); };
  $('#setQual').onchange = (e) => { sets.qual = e.target.value; saveSets(); if (app.vision && !SIM) { app.vision.stop(); app.vision = null; } };
  $('#setLefty').onchange = (e) => { sets.lefty = e.target.checked; saveSets(); };
  $('#setFire2').onchange = (e) => { sets.fire2 = e.target.checked; saveSets(); };
  $('#setFps').onchange = (e) => { sets.fps = e.target.checked; saveSets(); };
  $('#setLayout').onclick = async () => { A.sfxTap(); await goFull(); show('game'); app.editHud(() => show('settings')); };
  A.audioSet(true, sets.vol / 100);
}

/* ---------------------------------------------------------- networking */
function host() {
  closeNet();
  app.isHost = true;
  const code = makeCode(CODE_CHARS, 4); app.code = code;
  app.engine = new Engine(code, pid);
  const lb = loopback(pid); app.engine.addLink(lb.link); lb.client.onMsg = onMsg; app.net = lb.client;
  app.hostNet = createHost({ code, local: LOCAL, onLink: (L) => app.engine.addLink(L), onStatus: (s) => {
    netStatus(s === 'ready' ? 'Room online' : s === 'taken' ? 'Code busy, retrying' : s === 'offline' ? 'No internet' : 'Connecting…', s === 'ready' ? 'ok' : s === 'offline' ? 'bad' : '');
    if (s === 'taken') { toast('That code is busy. Making a new room…'); setTimeout(host, 400); }
  } });
  hello();
  show('lobby');
}
function join(code) {
  closeNet();
  app.isHost = false; app.code = code;
  netStatus('Connecting…');
  app.net = createClient({ code, pid, local: LOCAL, onOpen: hello, onMsg, onClose: () => { netStatus('Reconnecting…', 'bad'); },
    onStatus: (s) => { if (s === 'notfound') netStatus('Room not found', 'bad'); else if (s === 'open') netStatus('Connected', 'ok'); else if (s === 'offline') netStatus('No internet', 'bad'); } });
  show('lobby'); renderLobby();
}
function hello() { app.send({ t: 'hello', role: 'player', name: prof.name, level: levelFor(prof.xp).level, loadout: { primary: prof.primary, camo: prof.camo }, ver: VERSION }); }
function closeNet() {
  try { app.net && app.net.close(); } catch (e) { /* ignore */ }
  try { app.hostNet && app.hostNet.destroy(); } catch (e) { /* ignore */ }
  try { app.engine && app.engine.destroy(); } catch (e) { /* ignore */ }
  app.net = null; app.hostNet = null; app.engine = null; app.room = null; app.sigs = {};
}
function netStatus(t, cls = '') { const n = $('#netState'); n.textContent = t; n.className = 'net ' + cls; }
$('#leaveLobby').addEventListener('click', () => { if (app.isHost && app.room && app.room.players.length > 1 && !confirm('Leave? This closes the room for everyone.')) return; closeNet(); show('home'); renderProfile(); });

function onMsg(m) {
  switch (m.t) {
    case 'welcome': app.isHost = m.hostPid === pid; break;
    case 'room': app.room = m; app.isHost = m.hostPid === pid; if (cur === 'lobby') renderLobby(); if (cur === 'scan') scan.renderTargets(); if (app.combat) app.combat.onRoom(m); break;
    case 'sigs': app.sigs = m.sigs || {}; if (cur === 'lobby') renderLobby(); if (cur === 'scan') { scan.renderTargets(); scan.roster(); } if (app.combat) app.combat.roster(); break;
    case 'st': app.combat && app.combat.onState(m); break;
    case 'me': app.combat && app.combat.onMe(m.me); break;
    case 'radar': app.combat && app.combat.onRadar(m); break;
    case 'killcam': app.combat && app.combat.onKillcam(m); break;
    case 'kicked': closeNet(); show('home'); toast('The host removed you from the room', true); break;
    case 'full': toast('That room is full (8 players)', true); break;
    case 'busy': toast('A match is running. You will join the next one.'); break;
    case 'ev': onEvent(m); break;
  }
}
function onEvent(e) {
  switch (e.k) {
    case 'err': toast(e.msg, true); break;
    case 'needscan':
      if (confirm(`Not scanned yet: ${e.names.join(', ')}.\n\nWithout a scan, these players can't be hit. Start anyway?`)) app.send({ t: 'start', force: true });
      break;
    case 'match': startMatch(e); break;
    case 'lobby': endMatch(); show('lobby'); renderLobby(); break;
    case 'over': app.combat && app.combat.onEvent(e); setTimeout(() => results(e), 2600); break;
    default: app.combat && app.combat.onEvent(e);
  }
}

/* -------------------------------------------------------------- lobby */
const isHost = () => app.room && app.room.hostPid === pid;
const me = () => app.room && app.room.players.find((p) => p.pid === pid);
function renderLobby() {
  const R = app.room;
  $('#roomCode').textContent = app.code || '----';
  renderQr();
  if (!R) { $('#plist').innerHTML = '<p class="dim">Connecting to the room…</p>'; return; }
  const H = isHost(), M = MODES[R.cfg.mode], n = R.players.length;
  $('#pCount').textContent = `${n} / 8`;
  // teams
  const tb = $('#teamBar'); tb.classList.toggle('hidden', !M.teams);
  if (M.teams) {
    tb.innerHTML = '';
    TEAMS.forEach((t) => { const b = h('button', { style: { borderColor: t.hex, background: me() && me().team === t.id ? t.hex : 'transparent', color: me() && me().team === t.id ? '#000' : t.hex }, onclick: () => { A.sfxTap(); app.send({ t: 'team', v: t.id }); } }, `${t.name} · ${R.players.filter((p) => p.team === t.id).length}`); tb.append(b); });
    if (H) tb.append(h('button', { style: { gridColumn: 'span 2', fontSize: '16px', color: 'var(--text-2)' }, onclick: () => app.send({ t: 'shuffle' }) }, 'Shuffle teams'));
  }
  const list = $('#plist'); list.innerHTML = '';
  for (const p of R.players) {
    const c = COLORS[p.color] || COLORS[0];
    const team = M.teams ? TEAMS[p.team] : null;
    const scanned = p.scanned && p.scanned.length;
    const row = h('div.pl' + (p.on ? '' : '.off'),
      h('div.sw-c', { style: { background: c.hex } }, String(p.level || 1)),
      h('div.nm', h('b', p.name + (p.pid === pid ? ' (you)' : '')), h('small', `${WEAPONS[p.loadout.primary] ? WEAPONS[p.loadout.primary].name : ''}${team ? ' · ' + team.name : ''} · ${c.name} badge`)),
      h('div.st',
        p.pid === R.hostPid ? h('span.tag2.host', 'Host') : null,
        R.cfg.ident === 'scan' ? h('span.tag2' + (scanned ? '.ok' : ''), scanned ? 'Scanned' : 'Not scanned') : null,
        h('span.tag2' + (p.ready ? '.ok' : ''), p.ready ? 'Ready' : '…'),
        H && p.pid !== pid ? h('button.kick', { 'aria-label': 'Remove ' + p.name, onclick: () => { if (confirm('Remove ' + p.name + '?')) app.send({ t: 'kick', pid: p.pid }); } }, '×') : null));
    list.append(row);
  }
  // scan card
  const need = R.players.filter((p) => !(p.scanned && p.scanned.length));
  const sc = $('#scanState');
  if (R.cfg.ident === 'open') { sc.textContent = 'Off for 1 v 1'; sc.className = 'pill'; $('#scanHelp').textContent = 'Anyone in your sights counts as your opponent. Only use this when nobody else is around.'; }
  else { sc.textContent = need.length ? `${R.players.length - need.length} / ${R.players.length} scanned` : 'All scanned'; sc.className = 'pill ' + (need.length ? 'warn' : 'ok');
    $('#scanHelp').textContent = 'Point your phone at each player for a few seconds. Only scanned players can be hit, so people walking past are safe. One phone can scan everyone.'; }
  $('#btnScan').disabled = R.cfg.ident === 'open';
  // config
  $('#cfgWho').textContent = H ? 'You set the rules' : 'Host sets the rules';
  const ml = $('#modeList'); ml.innerHTML = '';
  for (const id of MODE_ORDER) {
    const MM = MODES[id], fits = modeFits(id, n);
    ml.append(h('button.mode' + (R.cfg.mode === id ? '.on' : '') + (fits ? '' : '.no'), { disabled: !H, onclick: () => { A.sfxTap(); sendCfg({ mode: id, ident: id === 'duel' ? R.cfg.ident : n > 2 ? 'scan' : R.cfg.ident }); } }, MM.short, h('small', MM.min === MM.max ? `${MM.min} players` : `${MM.min}–${MM.max}`)));
  }
  $('#modeDesc').textContent = M.desc;
  const c = R.cfg;
  setCtl('#cfgLoc', 'checked', c.loc, H); setCtl('#cfgIdent', 'value', c.ident, H); setCtl('#cfgStrict', 'value', c.strict, H); setCtl('#cfgFF', 'checked', c.ff, H);
  fillSel('#cfgTime', [0, 2, 3, 5, 8, 10, 12, 15, 20].map((v) => [v, v ? v + ' min' : `Mode default (${M.time} min)`]), c.time, H);
  fillSel('#cfgScore', scoreOpts(c.mode).map((v) => [v, v ? String(v) : `Mode default (${M.scoreLimit})`]), c.score, H);
  $('#rowScore').classList.toggle('hidden', !M.scoreLimit);
  $('#rowFF').classList.toggle('hidden', !M.teams);
  $('#rowZone').classList.toggle('hidden', !c.loc); setCtl('#cfgZone', 'value', String(c.zone), H);
  $('#identHelp').textContent = c.ident === 'scan' ? 'Bystanders are never hit' : 'Only safe when nobody else is near';
  $('#locHelp').textContent = c.loc ? 'ON: radar, real crates, play zone. Everyone is asked for location.' : 'OFF: best indoors. Crates still drop to you.';
  // me
  const m = me();
  $('#myGun').textContent = WEAPONS[prof.primary].name;
  const mt = $('#myTeam'); mt.classList.toggle('hidden', !M.teams || !m);
  if (M.teams && m) { const t = TEAMS[m.team]; mt.innerHTML = `Team <b style="color:${t.hex}">${t.name}</b> · wear something ${t.badge} (badge, band or shirt)`; }
  $('#btnReady').classList.toggle('hidden', H);
  $('#btnStart').classList.toggle('hidden', !H);
  if (m) { $('#btnReady').querySelector('b').textContent = m.ready ? 'Ready ✓' : 'Ready'; $('#btnReady').querySelector('small').textContent = m.ready ? 'Waiting for the host to start' : 'Opens the camera'; }
  if (H) {
    const fits = modeFits(c.mode, n);
    const unready = R.players.filter((p) => !p.ready && p.pid !== pid);
    $('#startHint').textContent = !fits ? `${M.name} needs ${M.min === M.max ? M.min : M.min + '–' + M.max} players` : unready.length ? `Waiting: ${unready.map((p) => p.name).join(', ')}` : 'Everyone is ready';
    $('#btnStart').disabled = !fits;
  }
}
function scoreOpts(mode) { const M = MODES[mode]; if (!M.scoreLimit) return [0]; if (mode === 'koth') return [0, 60, 90, 120, 180, 240]; if (mode === 'duel') return [0, 2, 3, 4, 5]; if (M.teams) return [0, 15, 20, 30, 40, 50, 75]; return [0, 5, 10, 15, 20, 25, 30]; }
function setCtl(sel, prop, v, en) { const e = $(sel); if (e[prop] !== v) e[prop] = v; e.disabled = !en; }
function fillSel(sel, opts, v, en) { const e = $(sel); const key = opts.map((o) => o[0]).join(','); if (e.dataset.k !== key) { e.innerHTML = ''; for (const [val, txt] of opts) e.append(h('option', { value: val }, txt)); e.dataset.k = key; } e.value = String(v); e.disabled = !en; }
function sendCfg(c) { app.send({ t: 'cfg', cfg: c }); }
$('#cfgLoc').addEventListener('change', (e) => { sendCfg({ loc: e.target.checked }); if (e.target.checked) app.sensors.startGPS(); });
$('#cfgIdent').addEventListener('change', (e) => sendCfg({ ident: e.target.value }));
$('#cfgStrict').addEventListener('change', (e) => sendCfg({ strict: e.target.value }));
$('#cfgTime').addEventListener('change', (e) => sendCfg({ time: +e.target.value }));
$('#cfgScore').addEventListener('change', (e) => sendCfg({ score: +e.target.value }));
$('#cfgZone').addEventListener('change', (e) => sendCfg({ zone: +e.target.value }));
$('#cfgFF').addEventListener('change', (e) => sendCfg({ ff: e.target.checked }));
$('#btnShare').addEventListener('click', async () => { const url = joinUrl(); try { if (navigator.share) await navigator.share({ title: 'Live Fire', text: `Join my Live Fire match: ${app.code}`, url }); else { await navigator.clipboard.writeText(url); toast('Link copied'); } } catch (e) { /* cancelled */ } });
function joinUrl() { const u = new URL('play.html', location.href); u.searchParams.set('join', app.code); if (LOCAL) u.searchParams.set('local', ''); if (SIM) u.searchParams.set('sim', ''); return u.href; }
let qrFor = '';
function renderQr() { if (!app.code || qrFor === app.code) return; qrFor = app.code; const q = $('#roomQr'); q.innerHTML = ''; if (window.QRCode) try { new window.QRCode(q, { text: joinUrl(), width: 240, height: 240, colorDark: '#0b0d0e', colorLight: '#ece8de', correctLevel: window.QRCode.CorrectLevel.M }); } catch (e) { /* ignore */ } }

$('#btnReady').addEventListener('click', async () => {
  A.audioInit(); const m = me(); if (!m) return;
  if (m.ready) { app.send({ t: 'ready', v: false }); return; }
  await goFull(); await app.sensors.enableMotion();
  if (!(await ensureCamera())) return;
  if (app.room && app.room.cfg.loc) app.sensors.startGPS();
  app.send({ t: 'ready', v: true }); haptic(20);
});
$('#btnStart').addEventListener('click', async () => {
  A.audioInit(); await goFull(); await app.sensors.enableMotion();
  if (!(await ensureCamera())) return;
  if (app.room && app.room.cfg.loc) app.sensors.startGPS();
  app.send({ t: 'ready', v: true });
  app.send({ t: 'start' });
});

/* ------------------------------------------------------------- camera */
async function ensureCamera() {
  if (app.vision && app.vision.ready) return true;
  if (!SIM && !window.isSecureContext) { toast('The camera needs the https address of this game', true); return false; }
  if (!SIM && !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { toast('This browser cannot use the camera. Use Chrome.', true); return false; }
  const v = new Vision({ video: $('#video'), sim: SIM ? {} : null });
  boot(true, 'Starting camera…', 'Allow the camera when the phone asks.');
  try {
    await v.start(sets.qual, (st) => { if (st === 'model') boot(true, 'Loading body tracking…', 'About 10 seconds the first time.'); });
    app.vision = v;
    if (SIM) { $('#simHost').innerHTML = ''; $('#simHost').append(v.sim.canvas); }
    boot(false);
    return true;
  } catch (e) {
    boot(false);
    const msg = e && e.name === 'NotAllowedError' ? 'Camera blocked. Allow it in the browser settings (the lock icon next to the address).' : 'Could not start the camera: ' + (e && e.message || e);
    toast(msg, true); console.error(e);
    return false;
  }
}
app.ensureCamera = ensureCamera;
/** Simulated people for ?sim (other players wear their badge colour). */
export function simPeople() {
  if (!app.room) return [];
  const list = [];
  for (const p of app.room.players) if (p.pid !== pid) { const c = COLORS[p.color]; list.push({ pid: p.pid, color: c.hex, legs: '#2c3440', sig: simSig(c.hex, '#2c3440') }); }
  list.push({ pid: null, color: '#d8d2c4', legs: '#5a4630', sig: simSig('#d8d2c4', '#5a4630'), raised: false }); // a bystander
  return list;
}
app.simPeople = simPeople;

/* --------------------------------------------------------------- scan */
const scan = {
  target: null, phase: 'pick', samples: [], views: [], raf: 0,
  async open() {
    A.audioInit(); await goFull();
    if (!(await ensureCamera())) return;
    show('scan');
    const view = $('#view'); $('#scan').prepend(view); // reuse the one camera picture
    $('#scanVideo').classList.add('hidden');
    if (SIM) app.vision.sim.setPeople(simPeople().slice(0, 1));
    this.pick(null);
    this.roster();
    this.loop();
  },
  close() { cancelAnimationFrame(this.raf); this.raf = 0; $('#game').prepend($('#view')); show('lobby'); renderLobby(); },
  roster() { if (app.vision) app.vision.setRoster(buildRoster(), 'scan', app.room ? app.room.cfg.strict : 'normal'); },
  pick(p) {
    this.target = p; this.samples = []; this.views = []; this.phase = p ? 'front' : 'pick';
    $('#scanWho').textContent = p ? `Scanning ${p.name}` : 'Player Scan';
    this.prompt(p ? `Point at ${p.name}: whole body in the frame, 2–6 m away. Nobody else in view.` : 'Choose who to scan. One phone can scan everyone.');
    $('#scanProg').style.width = '0%';
    if (SIM && p) { const all = simPeople(); app.vision.sim.setPeople(all.filter((x) => x.pid === p.pid)); }
    this.renderTargets();
  },
  prompt(t) { $('#scanPrompt').textContent = t; },
  renderTargets() {
    const box = $('#scanTargets'); if (!box || !app.room) return; box.innerHTML = '';
    for (const p of app.room.players) {
      if (p.pid === pid) continue;
      const mine = app.sigs[p.pid] && app.sigs[p.pid][pid];
      const any = p.scanned && p.scanned.length;
      box.append(h('button.scan-t' + (this.target && this.target.pid === p.pid ? '.on' : ''), { onclick: () => { A.sfxTap(); this.pick(p); } },
        h('i', { style: { background: COLORS[p.color].hex } }), p.name, any ? h('span.ok', mine ? '✓ by you' : '✓') : null));
    }
    if (app.room.players.length < 2) box.append(h('p.dim', 'Waiting for other players to join.'));
  },
  loop() {
    const c = $('#scanOver'), g = c.getContext('2d');
    let last = performance.now();
    const step = () => {
      this.raf = requestAnimationFrame(step);
      const t = performance.now(), W = c.clientWidth, H = c.clientHeight;
      if (c.width !== W * devicePixelRatio) { c.width = W * devicePixelRatio; c.height = H * devicePixelRatio; }
      g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0); g.clearRect(0, 0, W, H);
      const v = app.vision; v.zoom = 1; v.update(t / 1000);
      // draw skeletons + live identity tags, so players can check the scan works
      for (const p of v.persons) drawTag(g, v, p, W, H, true);
      if (t - last < 100) return; last = t;
      if (this.phase !== 'front' && this.phase !== 'back') return;
      const s = v.scanSample();
      if (s.err === 'none') { this.prompt(`Can't see anyone. Point at ${this.target.name}.`); return; }
      if (s.err === 'many') { this.prompt('Two people in view. Only the person being scanned should be in the frame.'); return; }
      if (s.err === 'far') { this.prompt(`Step back so ${this.target.name}'s whole body (at least to the knees) is in view.`); return; }
      if (s.err === 'wait') return;
      this.samples.push(s.sig); A.sfxScan();
      const need = 12, prog = Math.min(1, this.samples.length / need);
      $('#scanProg').style.width = (this.phase === 'front' ? prog * 50 : 50 + prog * 50) + '%';
      this.prompt(this.phase === 'front' ? `Hold steady… scanning ${this.target.name}'s front` : `Hold steady… scanning ${this.target.name}'s back`);
      if (this.samples.length >= need) {
        // drop the odd sample (a hand across the shirt, a shadow) instead of starting over
        const avg = sigAverage(this.samples), good = this.samples.filter((x) => sigSim(x, avg) >= 0.8);
        if (good.length < 9 || sigSpread(good) < 0.8) { this.samples = good.length >= 6 ? good : []; this.prompt('The picture kept changing (someone walked in?). Hold steady…'); return; }
        this.views.push(sigAverage(good)); this.samples = [];
        if (this.phase === 'front') { this.phase = 'back'; A.sfxLocked(); haptic(30); this.prompt(`Now ask ${this.target.name} to turn around.`); this.pauseUntil = t + 1800; this.phase = 'turn'; setTimeout(() => { if (this.phase === 'turn') this.phase = 'back'; }, 1800); }
        else { this.finish(); }
      }
    };
    step();
  },
  finish() {
    const p = this.target; A.sfxLocked(); haptic([30, 40, 30]);
    app.send({ t: 'sig', target: p.pid, sig: { views: this.views, at: Date.now() } });
    toast(`${p.name} scanned. Point at people to check the tags.`);
    this.phase = 'done'; $('#scanProg').style.width = '100%';
    this.prompt(`${p.name} is scanned. Check: their tag should show their name. Pick the next player or go back.`);
    const next = app.room.players.find((q) => q.pid !== pid && !(q.scanned && q.scanned.length) && q.pid !== p.pid);
    if (SIM) app.vision.sim.setPeople(simPeople());
    if (next) setTimeout(() => { if (this.phase === 'done' && cur === 'scan') this.pick(next); }, 2600);
  },
};
$('#btnScan').addEventListener('click', () => scan.open());
$('#scanBack').addEventListener('click', () => scan.close());

/** Everyone except me, with the best signatures known for them. */
export function buildRoster(relOf) {
  const R = app.room; if (!R) return [];
  const out = [];
  for (const p of R.players) {
    if (p.pid === pid) continue;
    const by = app.sigs[p.pid] || {};
    const mine = by[pid];
    const views = mine ? mine.views : Object.values(by).flatMap((s) => s.views || []);
    out.push({ pid: p.pid, name: p.name, rel: relOf ? relOf(p) : 'enemy', views });
  }
  return out;
}
app.buildRoster = buildRoster;

/** Draw a person's tag (used by scan and by combat). */
export function drawTag(g, v, p, W, H, scanning) {
  const a = v.toScreen(p.box.x0, p.box.y0, W, H), b = v.toScreen(p.box.x1, p.box.y1, W, H);
  const st = p.state, R = app.room;
  const pl = p.pid && R ? R.players.find((q) => q.pid === p.pid) : null;
  const col = st === 'enemy' ? '#ff453a' : st === 'ally' ? '#3ec6ff' : st === 'civ' ? 'rgba(236,232,222,.7)' : '#ffb400';
  const x0 = a.x, y0 = a.y, x1 = b.x, y1 = b.y, L = Math.min(18, (x1 - x0) * 0.25);
  g.strokeStyle = col; g.lineWidth = 2;
  if (st === 'enemy' || scanning) { g.beginPath(); for (const [x, y, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) { g.moveTo(x + dx * L, y); g.lineTo(x, y); g.lineTo(x, y + dy * L); } g.stroke(); }
  let label = st === 'enemy' || st === 'ally' ? (pl ? pl.name : '?') : st === 'civ' ? 'CIVILIAN' : 'CONFIRMING…';
  if (scanning && st === 'enemy') label = (pl ? pl.name : '?') + ' ✓';
  const sub = st === 'civ' ? '' : Math.round(p.dist) + ' m';
  g.font = '600 13px Hind, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'bottom';
  const cx = (x0 + x1) / 2, ty = Math.max(18, y0 - 6);
  g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.75)'; g.strokeText(label + (sub ? '  ' + sub : ''), cx, ty);
  g.fillStyle = col; g.fillText(label + (sub ? '  ' + sub : ''), cx, ty);
}
app.drawTag = drawTag;

/* -------------------------------------------------------------- match */
function startMatch(e) {
  if (!app.vision) { ensureCamera().then((ok) => { if (ok) startMatch(e); }); return; }
  if (app.combat) app.combat.stop();
  $('#game').prepend($('#view'));
  cancelAnimationFrame(scan.raf);
  show('game');
  keepAwake();
  app.combat = new Combat(app, e);
}
function endMatch() { if (app.combat) { app.combat.stop(); app.combat = null; } }
app.endMatch = endMatch;
app.leave = () => { endMatch(); closeNet(); show('home'); renderProfile(); };

/* ------------------------------------------------------------ results */
function results(e) {
  if (cur !== 'game' && cur !== 'results') return;
  endMatch();
  const mine = e.results.find((r) => r.pid === pid);
  const M = MODES[e.mode];
  show('results');
  $('#resMode').textContent = M.name.toUpperCase();
  const won = mine && mine.won;
  const title = $('#resTitle');
  title.textContent = e.winTeam === -1 ? 'DRAW' : won ? 'VICTORY' : 'DEFEAT'; title.className = won ? 'win' : 'lose';
  won ? A.sfxVictory() : A.sfxDefeat();
  const R = app.room;
  let sub = '';
  if (M.teams) sub = `${TEAMS[0].name} ${e.teamScore[0]} – ${e.teamScore[1]} ${TEAMS[1].name}`;
  else if (e.winners.length === 1) { const w = e.results.find((r) => r.pid === e.winners[0]); sub = w ? `${w.name} wins` : ''; }
  else if (e.mode === 'infect') sub = e.reason === 'infected' ? 'Everyone was infected' : 'The survivors held out';
  $('#resSub').textContent = sub;
  // my card + XP
  const box = $('#resMe'); box.innerHTML = '';
  if (mine) {
    const before = levelFor(prof.xp);
    prof.xp += mine.xp; prof.kills += mine.kills; prof.deaths += mine.deaths; prof.matches++; if (won) prof.wins++; saveProf();
    const after = levelFor(prof.xp);
    box.append(h('div.place', ordinal(mine.place), h('small', `of ${e.results.length}`)));
    box.append(h('div.kv',
      kv('Kills', mine.kills), kv('Deaths', mine.deaths), kv('Assists', mine.assists),
      kv('Accuracy', mine.acc + '%'), kv('Headshots', mine.heads), kv('Damage', mine.dmg)));
    box.append(h('div.xp-line', h('span', `Level ${after.level}`), h('b', `+${mine.xp} XP`)));
    const bar = h('div.lvl-bar', h('i', { style: { width: (100 * before.into / before.need) + '%' } })); box.append(bar);
    setTimeout(() => { bar.firstChild.style.width = (after.level > before.level ? 100 : 100 * after.into / after.need) + '%'; }, 200);
    const med = Object.entries(mine.medals || {});
    if (med.length) box.append(h('div.medals', med.map(([k, n]) => h('span.medal', MEDAL[k] || k, n > 1 ? h('b', '×' + n) : null))));
    if (after.level > before.level) {
      const unl = [...PRIMARIES.filter((w) => WEAPONS[w].unlock > before.level && WEAPONS[w].unlock <= after.level).map((w) => WEAPONS[w].name), ...CAMOS.filter((c) => c.unlock > before.level && c.unlock <= after.level).map((c) => c.name + ' finish')];
      box.append(h('div.unlock', h('b', `LEVEL ${after.level}`), unl.length ? ` · Unlocked: ${unl.join(', ')}` : ''));
      A.sfxMedal();
    }
  }
  // table
  const tb = $('#resTable'); tb.innerHTML = '';
  const t = h('table.sb', h('thead', h('tr', h('th', 'PLAYER'), h('th', M.teams ? 'TEAM' : '#'), h('th', 'SCORE'), h('th', 'K'), h('th', 'D'), h('th', 'ACC'))));
  const body = h('tbody');
  for (const r of e.results) body.append(h('tr' + (r.pid === pid ? '.me' : ''), h('td', h('span.dot', { style: { background: COLORS[r.color].hex } }), r.name), h('td', M.teams ? TEAMS[r.team].name : String(r.place)), h('td', h('b', String(r.score))), h('td', String(r.kills)), h('td', String(r.deaths)), h('td', r.acc + '%')));
  t.append(body); tb.append(t);
  const H = isHost();
  $('#btnAgain').classList.toggle('hidden', !H); $('#btnToLobby').classList.toggle('hidden', !H); $('#resWait').classList.toggle('hidden', H);
  renderProfile();
}
const MEDAL = { head: 'Headshot', first: 'First blood', payback: 'Payback', long: 'Long shot', clutch: 'Clutch', streak2: 'Double kill', streak3: 'Triple kill', streak5: 'Rampage', streak7: 'Unstoppable', streak10: 'Untouchable', assist: 'Assist', revive: 'Revive' };
app.MEDAL = MEDAL;
function kv(k, v) { return h('div', h('small', k.toUpperCase()), h('b', String(v))); }
function ordinal(n) { return n + (n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'); }
$('#btnAgain').addEventListener('click', () => { A.sfxTap(); app.send({ t: 'again' }); });
$('#btnToLobby').addEventListener('click', () => { A.sfxTap(); app.send({ t: 'lobby' }); });

/* ------------------------------------------------------------- armory */
const armory = {
  view: null, raf: 0, sel: null,
  async open() {
    this.sel = prof.primary;
    if (!this.view) { const { GunView } = await import('./gun3d.js'); this.view = new GunView($('#armCanvas')); }
    this.render(); this.loop();
  },
  close() { cancelAnimationFrame(this.raf); this.raf = 0; },
  render() {
    const L = levelFor(prof.xp).level, W = WEAPONS[this.sel];
    $('#armCls').textContent = W.cls; $('#armName').textContent = W.name; $('#armBlurb').textContent = W.blurb;
    const list = $('#armList'); list.innerHTML = '';
    for (const id of PRIMARIES) {
      const w = WEAPONS[id], locked = w.unlock > L;
      list.append(h('button.arm-item' + (id === prof.primary ? '.on' : '') + (locked ? '.locked' : ''), { onclick: () => { A.sfxTap(); this.sel = id; if (!locked) { prof.primary = id; saveProf(); hello(); app.send({ t: 'profile', loadout: { primary: prof.primary, camo: prof.camo } }); } this.render(); } },
        h('span', h('b', w.name), h('small', ' ' + w.cls)), h('small', locked ? `Level ${w.unlock}` : id === prof.primary ? 'Equipped' : '')));
    }
    const cl = $('#camoList'); cl.innerHTML = '';
    for (const c of CAMOS) {
      const locked = c.unlock > L;
      cl.append(h('button.camo' + (c.id === prof.camo ? '.on' : '') + (locked ? '.locked' : ''), { 'aria-label': c.name, title: c.name, 'data-lvl': 'L' + c.unlock, style: { background: `linear-gradient(135deg,${c.body} 0 55%,${c.accent} 55% 80%,${c.metal} 80%)` },
        onclick: () => { if (locked) { toast(`${c.name} unlocks at level ${c.unlock}`); return; } A.sfxTap(); prof.camo = c.id; saveProf(); app.send({ t: 'profile', loadout: { primary: prof.primary, camo: prof.camo } }); this.render(); } }));
    }
    const st = $('#armStats'); st.innerHTML = '';
    const bar = (k, v) => h('div.stat', h('small', k), h('i', { style: { '--v': Math.round(clamp(v, 0.05, 1) * 100) + '%' } }));
    st.append(bar('Damage', W.dmg * (W.pellets ? 0.55 : 1) / 60), bar('Fire rate', W.rpm / 900), bar('Range', W.r1 / 80), bar('Control', 1 - W.kick / 2.6), bar('Magazine', W.mag / 75), bar('Reload', 1 - W.reload / 5));
    this.view.setWeapon(this.sel, prof.camo);
  },
  loop() {
    let last = performance.now();
    const step = (t) => {
      this.raf = requestAnimationFrame(step);
      const c = $('#armCanvas'); const W = c.clientWidth, H = c.clientHeight; if (!W) return;
      if (this.size !== W + 'x' + H) { this.size = W + 'x' + H; this.view.resize(W, H); }
      const dt = Math.min(0.05, (t - last) / 1000); last = t;
      this.view.render(dt, { showcase: true, lum: 0.85 });
    };
    this.raf = requestAnimationFrame(step);
  },
};

/** Open the HUD layout editor on the game screen. */
app.editHud = (done) => {
  openEditor({ sets, saveSets, nadeIcon: NADE_ICON, onClose: () => { $('#btnFire2').classList.toggle('hidden', !sets.fire2); done && done(); } });
};

/* --------------------------------------------------------------- start */
applyLayout(loadLayout());
bindSettings();
renderProfile();
show('home');
const jc = Q.get('join'); if (jc) $('#joinCode').value = jc.toUpperCase().slice(0, 4);
if (Q.has('auto') && prof.name) { if (Q.get('auto') === 'host') host(); else if (jc) join(jc.toUpperCase()); }
addEventListener('pagehide', () => { try { app.net && app.net.close(); } catch (e) { /* ignore */ } });
export { fmtTime, esc };
