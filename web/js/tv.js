/* Live Fire TV: hosts the room or watches one. Shows lobby, live scoreboard, kill feed,
   killcam pop-ups, the overhead map and results. */
import { $, $$, h, uid, fmtTime } from './util.js';
import { MODES, COLORS, TEAMS, WEAPONS, CODE_CHARS, VERSION } from './rules.js';
import { createHost, createClient, loopback, makeCode } from './net.js';
import { Engine } from './engine.js';
import { drawRadar } from './radar.js';

const Q = new URLSearchParams(location.search);
const LOCAL = Q.has('local');
const pid = 'tv-' + uid(8);
let net = null, engine = null, hostNet = null, code = null;
let room = null, st = null, radar = null;
window.LFTV = { get engine() { return engine; } }; // test hook

function show(id) { for (const s of $$('.stage')) s.classList.toggle('hidden', s.id !== id); }
function status(t, cls = '') { const n = $('#net'); n.textContent = t; n.className = 'net ' + cls; }

function hostOnTV() {
  code = makeCode(CODE_CHARS, 4);
  engine = new Engine(code, pid, { tv: true });
  const lb = loopback(pid); engine.addLink(lb.link); lb.client.onMsg = onMsg; net = lb.client;
  hostNet = createHost({ code, local: LOCAL, onLink: (L) => engine.addLink(L), onStatus: (s) => status(s === 'ready' ? 'Room online' : s === 'offline' ? 'No internet' : 'Connecting…', s === 'ready' ? 'ok' : s === 'offline' ? 'bad' : '') });
  net.send({ t: 'hello', role: 'tv', ver: VERSION });
  show('lobby'); renderLobby();
}
function watch(c) {
  code = c;
  net = createClient({ code, pid, local: LOCAL, onOpen: () => net.send({ t: 'hello', role: 'tv', ver: VERSION }), onMsg, onClose: () => status('Reconnecting…', 'bad'),
    onStatus: (s) => status(s === 'open' ? 'Watching ' + code : s === 'notfound' ? 'Room not found' : 'Connecting…', s === 'open' ? 'ok' : s === 'notfound' ? 'bad' : '') });
  show('lobby'); renderLobby();
}
$('#optHost').addEventListener('click', hostOnTV);
$('#btnWatch').addEventListener('click', () => { const c = $('#watchCode').value.trim().toUpperCase(); if (c.length === 4) watch(c); });
$('#watchCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnWatch').click(); });
// TV remote: arrows move between the two options
addEventListener('keydown', (e) => { if (!$('#start').classList.contains('hidden') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { const f = document.activeElement === $('#optHost') ? $('#watchCode') : $('#optHost'); f.focus(); } });

function onMsg(m) {
  switch (m.t) {
    case 'room': room = m; if (m.phase === 'lobby') { show('lobby'); renderLobby(); } break;
    case 'st': st = m; if (!$('#results').classList.contains('hidden')) break; show('match'); renderMatch(); break;
    case 'radar': radar = m; break;
    case 'killcam': popKillcam(m); break;
    case 'reel': reel = m.killcams || []; if (!$('#results').classList.contains('hidden')) renderReel(); break;
    case 'ev': onEv(m); break;
  }
}
let reel = [];
function name(p) { const q = room && room.players.find((x) => x.pid === p); return q ? q.name : '—'; }
function col(p) { const q = room && room.players.find((x) => x.pid === p); if (!q) return '#ccc'; return room && MODES[room.cfg.mode].teams ? TEAMS[q.team].hex : COLORS[q.color].hex; }

/* ------------------------------------------------------------- lobby */
let qrFor = '';
function renderLobby() {
  $('#code').textContent = code || '----';
  const url = new URL('play.html', location.href); url.searchParams.set('join', code); if (LOCAL) url.searchParams.set('local', '');
  $('#joinUrl').textContent = url.host + url.pathname.replace(/play\.html$/, '') + ' · code ' + code;
  if (qrFor !== code && window.QRCode) { qrFor = code; $('#qr').innerHTML = ''; try { new window.QRCode($('#qr'), { text: url.href, width: 300, height: 300, colorDark: '#0b0d0e', colorLight: '#ece8de', correctLevel: window.QRCode.CorrectLevel.M }); } catch (e) { /* ignore */ } }
  $('#topMid').textContent = '';
  if (!room) { $('#lobHint').textContent = 'Waiting for the room…'; return; }
  const M = MODES[room.cfg.mode], c = room.cfg;
  $('#lobMode').textContent = 'NEXT MATCH'; $('#lobModeName').textContent = M.name; $('#lobModeDesc').textContent = M.desc;
  const chips = [`${c.time || M.time} min`, M.scoreLimit ? `Score ${c.score || M.scoreLimit}` : null, c.loc ? 'Location map ON' : 'Location map off', c.ident === 'scan' ? 'Scanned players only' : 'Anyone in sights (1 v 1)', M.teams && c.ff ? 'Friendly fire' : null].filter(Boolean);
  $('#lobChips').innerHTML = chips.map((x, i) => `<span class="chip${i === 2 && c.loc ? ' on' : ''}">${x}</span>`).join('');
  const r = $('#roster'); r.innerHTML = '';
  for (const p of room.players) {
    const color = M.teams ? TEAMS[p.team].hex : COLORS[p.color].hex;
    const scanned = p.scanned && p.scanned.length;
    r.append(h('div.rp', { style: { '--c': color } }, h('b', p.name), h('small', `${WEAPONS[p.loadout.primary] ? WEAPONS[p.loadout.primary].name : ''} · Level ${p.level}${M.teams ? ' · ' + TEAMS[p.team].name : ''}`),
      h('div.tags', p.pid === room.hostPid ? h('span.tg.ok', 'Sets the rules') : null, c.ident === 'scan' ? h('span.tg' + (scanned ? '.ok' : ''), scanned ? 'Scanned' : 'Not scanned') : null, h('span.tg' + (p.ready ? '.ok' : ''), p.ready ? 'Ready' : 'Getting ready'))));
  }
  for (let i = room.players.length; i < Math.max(4, Math.min(8, room.players.length + 1)); i++) r.append(h('div.rp.empty', h('b', 'Open slot'), h('small', 'Scan the code to join')));
  $('#lobHint').textContent = room.players.length < 2 ? 'Scan the QR code with each phone, or open the game and type the code.' : 'The host phone starts the match when everyone is ready.';
}

/* ------------------------------------------------------------- match */
function renderMatch() {
  if (!st || !room) return;
  const M = MODES[st.mode];
  $('#topMid').textContent = st.paused ? 'PAUSED' : `${M.name.toUpperCase()} · ${fmtTime(st.left)}`;
  $('#mCount').classList.toggle('hidden', st.ph !== 'countdown');
  if (st.ph === 'countdown') { $('#mCountN').textContent = Math.max(1, Math.ceil(st.count)); $('#mCountMode').textContent = M.name.toUpperCase(); }
  $('#mPause').classList.toggle('hidden', !st.paused);
  if (st.paused) $('#mPauseBy').textContent = 'BY ' + String(st.paused.name).toUpperCase();
  const b = $('#mBoard');
  const rows = st.sc.slice().sort((a, c) => (M.teams ? a.team - c.team : 0) || c.s - a.s || c.k - a.k);
  let html = '';
  if (M.teams) html += `<div class="team-score">${TEAMS.map((t) => `<div style="--c:${t.hex}"><small>${t.name.toUpperCase()}</small><b>${st.ts[t.id]}</b></div>`).join('')}</div>`;
  if (st.mode === 'duel') html += `<div class="team-score">${st.sc.map((s) => `<div style="--c:${col(s.pid)}"><small>${esc(name(s.pid)).toUpperCase()}</small><b>${(st.wins && st.wins[s.pid]) || 0}</b></div>`).join('')}</div>`;
  html += rows.map((s) => `<div class="sbr${s.a ? '' : ' dead'}" style="--c:${col(s.pid)}"><i></i><div><b>${esc(name(s.pid))}</b><small>${s.k} K · ${s.d} D${s.inf ? ' · INFECTED' : ''}${st.jugg === s.pid ? ' · JUGGERNAUT' : ''}${st.king === s.pid ? ' · KING' : ''}${s.out ? ' · OUT' : s.dn ? ' · DOWN' : ''}</small></div><div class="hpb"><span style="width:${s.a ? Math.min(100, s.hp) : 0}%"></span></div><div class="s">${s.s}</div></div>`).join('');
  b.innerHTML = html;
  // centre: map when location is on, else the big objective
  const map = $('#map'); map.classList.toggle('hidden', !st.loc);
  const spot = $('#mSpot');
  if (st.loc) { spot.innerHTML = ''; drawMap(); }
  else {
    let big = '', small = 'TIME LEFT';
    if (st.mode === 'koth' && st.king) { small = 'KING'; big = esc(name(st.king)); }
    else if (st.mode === 'jugg' && st.jugg) { small = 'JUGGERNAUT'; big = esc(name(st.jugg)); }
    else if (st.mode === 'infect') { small = 'SURVIVORS'; big = String(st.sc.filter((s) => !s.inf).length); }
    else if (st.mode === 'lms') { small = 'STILL STANDING'; big = String(st.sc.filter((s) => !s.out).length); }
    else big = fmtTime(st.left);
    spot.innerHTML = `<small>${small}</small><b>${big}</b>`;
  }
}
function drawMap() {
  const c = $('#map'); const s = Math.round(c.clientWidth * (devicePixelRatio || 1)); if (!s) return;
  if (c.width !== s) { c.width = s; c.height = s; }
  const colors = {}, names = {}; if (room) for (const p of room.players) { colors[p.pid] = col(p.pid); names[p.pid] = p.name; }
  drawRadar(c.getContext('2d'), s, s, radar, { tv: true, northUp: true, fit: true, colors, names });
}
setInterval(() => { if (st && st.loc && !$('#match').classList.contains('hidden')) drawMap(); }, 500);

function onEv(e) {
  if (e.k === 'kill') { feed(e); if (e.special && e.special.length) for (const s of e.special) if (s !== 'head') banner(MEDAL[s] || s, name(e.killer)); }
  if (e.k === 'go') banner('FIGHT', room ? MODES[room.cfg.mode].name : '');
  if (e.k === 'round') banner(e.winner ? `${name(e.winner).toUpperCase()} TAKES ROUND ${e.round}` : `ROUND ${e.round} DRAWN`, '');
  if (e.k === 'jugg') banner('NEW JUGGERNAUT', name(e.pid));
  if (e.k === 'king') banner('NEW KING', name(e.pid));
  if (e.k === 'infected') banner('INFECTED', name(e.pid));
  if (e.k === 'revived') banner('REVIVED', `${name(e.by)} → ${name(e.pid)}`);
  if (e.k === 'drop' && !e.personal) banner('CRATE LANDED', '');
  if (e.k === 'over') setTimeout(() => results(e), 2400);
  if (e.k === 'lobby') { show('lobby'); renderLobby(); }
}
const MEDAL = { first: 'FIRST BLOOD', payback: 'PAYBACK', long: 'LONG SHOT', clutch: 'CLUTCH', streak2: 'DOUBLE KILL', streak3: 'TRIPLE KILL', streak5: 'RAMPAGE', streak7: 'UNSTOPPABLE', streak10: 'UNTOUCHABLE' };
function feed(e) {
  const W = e.w && WEAPONS[e.w] ? WEAPONS[e.w].name : e.w === 'frag' ? 'Frag' : e.w === 'zone' ? 'Zone' : '';
  const row = h('div.mf', e.killer ? h('span', { style: { color: col(e.killer) } }, name(e.killer)) : null, h('span.w', W), e.zone === 'head' ? h('span.hs', 'HEADSHOT') : null, h('span', { style: { color: col(e.victim) } }, name(e.victim)), e.dist ? h('span.w', e.dist + ' m') : null);
  const f = $('#mFeed'); f.prepend(row); while (f.childElementCount > 9) f.lastChild.remove();
}
function banner(t, s) { const b = h('div.mb2', t, s ? h('small', s) : null); const box = $('#mBanner'); box.prepend(b); while (box.childElementCount > 2) box.lastChild.remove(); setTimeout(() => b.remove(), 2600); }
let kcQueue = [], kcBusy = false;
function popKillcam(k) { kcQueue.push(k); if (!kcBusy) nextKc(); }
function nextKc() {
  const k = kcQueue.shift(); if (!k) { kcBusy = false; return; } kcBusy = true;
  const img = new Image(); img.src = k.img; img.alt = `${name(k.killer)}'s view`;
  const W = k.w && WEAPONS[k.w] ? WEAPONS[k.w].name : '';
  const card = h('div.kc', img, h('div', h('span', { style: { color: col(k.killer) } }, name(k.killer)), h('small', k.zone === 'head' ? 'HEADSHOT' : 'ELIMINATED'), h('span', { style: { color: col(k.victim) } }, name(k.victim)), h('small', W)));
  const s = $('#kcStack'); s.innerHTML = ''; s.append(card);
  setTimeout(() => { card.classList.add('out'); setTimeout(() => { card.remove(); nextKc(); }, 500); }, 3600);
}

/* ------------------------------------------------------------ results */
function results(e) {
  show('results');
  const M = MODES[e.mode];
  $('#rMode').textContent = M.name.toUpperCase();
  let title = 'MATCH OVER', sub = '';
  if (M.teams) { title = e.winTeam === -1 ? 'DRAW' : `${TEAMS[e.winTeam].name.toUpperCase()} WINS`; sub = `${e.teamScore[0]} – ${e.teamScore[1]}`; }
  else if (e.mode === 'infect') { title = e.reason === 'infected' ? 'INFECTION WINS' : 'SURVIVORS WIN'; }
  else if (e.winners[0]) { title = `${name(e.winners[0]).toUpperCase()} WINS`; }
  $('#rTitle').textContent = title; $('#rSub').textContent = sub;
  const pd = $('#podium'); pd.innerHTML = '';
  for (const r of e.results) pd.append(h('div.pd', { style: { '--c': M.teams ? TEAMS[r.team].hex : COLORS[r.color].hex } }, h('div.pl', '#' + r.place), h('b', r.name), h('p', `${r.score} pts · ${r.kills} K / ${r.deaths} D · ${r.acc}% acc · ${r.heads} HS`)));
  renderReel();
  $('#topMid').textContent = '';
}
function renderReel() {
  const rl = $('#reel'); rl.innerHTML = '';
  for (const k of reel.slice(-3)) { const img = new Image(); img.src = k.img; img.alt = ''; rl.append(h('div.kc', img, h('div', h('span', { style: { color: col(k.killer) } }, name(k.killer)), h('small', k.zone === 'head' ? 'HEADSHOT' : 'ELIMINATED'), h('span', { style: { color: col(k.victim) } }, name(k.victim))))); }
}
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/* -------------------------------------------------------------- start */
const w = Q.get('watch'); if (w) watch(w.toUpperCase()); else if (Q.has('host')) hostOnTV();
