/* Live Fire match engine. Runs only on the HOST device (a phone or the TV).
   It is the referee: phones report what their camera saw ("I shot Ravi in the head at 14 m"),
   the engine checks the shot is possible (alive, not a teammate, fire rate, range) and decides
   damage, kills, respawns, scores and the winner. Everything in a match runs on the match clock
   `mt`, which stops while the game is paused. */
import {
  WEAPONS, GRENADES, DROPS, MODES, DEFAULT_CFG, HP, ARMOR_MAX, JUGG_ARMOR, REGEN_DELAY, REGEN_RATE, SPAWN_SHIELD,
  XP, COLORS, hitDamage, fragDamage, modeTime, modeScore, modeFits, MAX_PLAYERS, VERSION,
} from './rules.js';

const now = () => performance.now() / 1000;
const R_EARTH = 6371000;

export class Engine {
  constructor(code, hostPid, opts = {}) {
    this.code = code; this.hostPid = hostPid;
    this.tvHosted = !!opts.tv; this.tvPid = opts.tv ? hostPid : null;
    this.players = new Map();   // pid -> player
    this.tvs = new Map();       // pid -> link (spectator screens)
    this.cfg = { ...DEFAULT_CFG };
    this.phase = 'lobby';
    this.sigs = {};             // target pid -> { scanner pid -> signature }
    this.mt = 0;                // match clock (s), frozen while paused
    this.paused = null;         // { by, name } while paused
    this.origin = null;         // GPS origin for the local metre grid
    this.drops = []; this.dropSeq = 0; this.nadeQ = [];
    this.killcams = [];
    this.lastTick = now(); this.acc = { st: 0, radar: 0 };
    this.timer = setInterval(() => this.tick(), 100);
  }
  destroy() { clearInterval(this.timer); }

  /* ------------------------------------------------------------ links */
  addLink(L) {
    L.onmsg = (m) => { try { this.onMsg(L, m); } catch (e) { console.error('engine', e); } };
    L.onclose = () => this.dropLink(L);
  }
  dropLink(L) {
    const tv = this.tvs.get(L.pid); if (tv === L) { this.tvs.delete(L.pid); return; }
    const p = this.players.get(L.pid); if (!p || p.link !== L) return;
    p.connected = false; p.link = null; p.leftAt = now();
    if (this.tvHosted && p.pid === this.hostPid) { // hand the rules to the next phone
      const next = [...this.players.values()].find((q) => q.connected);
      if (next) { this.hostPid = next.pid; next.link.send({ t: 'welcome', pid: next.pid, hostPid: this.hostPid, code: this.code, ver: VERSION }); }
    }
    this.roomChanged();
  }
  send(pid, m) { const p = this.players.get(pid); if (p && p.link) p.link.send(m); }
  toTV(m) { for (const L of this.tvs.values()) L.send(m); }
  all(m, tv = true) { for (const p of this.players.values()) if (p.link) p.link.send(m); if (tv) this.toTV(m); }

  onMsg(L, m) {
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'hello') return this.hello(L, m);
    const p = this.players.get(L.pid);
    const isHost = L.pid === this.hostPid;
    if (!p) { if (this.tvs.get(L.pid) === L && m.t === 'killcam') return; return; }
    switch (m.t) {
      case 'profile': if (this.phase === 'lobby' || true) { if (m.name) p.name = clean(m.name); if (m.loadout) p.loadout = safeLoadout(m.loadout); if (m.level) p.level = m.level | 0; this.roomChanged(); } break;
      case 'ready': p.ready = !!m.v; this.roomChanged(); break;
      case 'team': if (this.phase === 'lobby' && (m.v === 0 || m.v === 1)) { p.team = m.v; this.roomChanged(); } break;
      case 'cfg': if (isHost && this.phase === 'lobby') { this.setCfg(m.cfg); } break;
      case 'setloc': if (isHost) { this.cfg.loc = !!m.v; if (!this.cfg.loc) this.drops = this.drops.filter((d) => d.forPid); this.roomChanged(); this.all({ t: 'ev', k: 'loc', v: this.cfg.loc }); } break;
      case 'shuffle': if (isHost && this.phase === 'lobby') { this.balanceTeams(true); this.roomChanged(); } break;
      case 'kick': if (isHost && m.pid !== this.hostPid) { const k = this.players.get(m.pid); if (k) { k.link && k.link.send({ t: 'kicked' }); this.players.delete(m.pid); this.roomChanged(); } } break;
      case 'start': if (isHost) this.start(!!m.force); break;
      case 'again': if (isHost && this.phase === 'over') this.start(true); break;
      case 'lobby': if (isHost) this.toLobby(); break;
      case 'end': if (isHost && this.isMatch()) this.finish('host'); break;
      case 'pause': this.pause(p, !!m.v); break;
      case 'sig': if (m.sig && typeof m.target === 'string' && this.players.has(m.target) && m.target !== p.pid) {
        (this.sigs[m.target] ||= {})[p.pid] = m.sig; this.all({ t: 'sigs', sigs: this.sigs }); this.roomChanged(); } break;
      case 'unsig': if (typeof m.target === 'string' && this.sigs[m.target]) { delete this.sigs[m.target]; this.all({ t: 'sigs', sigs: this.sigs }); this.roomChanged(); } break;
      case 'pos': this.pos(p, m); break;
      case 'shot': this.shot(p, m); break;
      case 'nade': this.nade(p, m); break;
      case 'spot': this.spot(p, m); break;
      case 'claim': this.claim(p, m); break;
      case 'revive': this.revive(p, m); break;
      case 'killcam': this.killcam(p, m); break;
      case 'ping': p.link && p.link.send({ t: 'pong', id: m.id }); break;
    }
  }

  hello(L, m) {
    if (m.role === 'tv') { this.tvs.set(L.pid, L); L.send({ t: 'welcome', pid: L.pid, hostPid: this.hostPid, code: this.code, ver: VERSION }); this.sendRoom(L); L.send({ t: 'sigs', sigs: this.sigs }); if (this.isMatch()) this.sendState(); return; }
    let p = this.players.get(L.pid);
    if (!p) {
      if (this.players.size >= MAX_PLAYERS) { L.send({ t: 'full' }); return; }
      if (this.isMatch() && this.phase !== 'over') { // late joiners watch until the next match
        L.send({ t: 'busy' });
      }
      const used = new Set([...this.players.values()].map((q) => q.color));
      let color = 0; while (used.has(color)) color++;
      p = { pid: L.pid, name: clean(m.name) || 'Player', color, team: 0, ready: false, level: m.level | 0 || 1, loadout: safeLoadout(m.loadout), joinedAt: now(), m: null };
      this.players.set(L.pid, p);
      // a TV that hosts the room does not play: the first phone in sets the rules
      if (this.tvHosted && (!this.players.has(this.hostPid) || this.hostPid === this.tvPid)) { this.hostPid = L.pid; for (const q of this.players.values()) q.link && q.link.send({ t: 'welcome', pid: q.pid, hostPid: this.hostPid, code: this.code, ver: VERSION }); }
      if (MODES[this.cfg.mode].teams) this.balanceTeams(false);
    }
    p.link = L; p.connected = true; p.name = clean(m.name) || p.name; if (m.loadout) p.loadout = safeLoadout(m.loadout); if (m.level) p.level = m.level | 0;
    L.send({ t: 'welcome', pid: L.pid, hostPid: this.hostPid, code: this.code, ver: VERSION });
    L.send({ t: 'sigs', sigs: this.sigs });
    this.roomChanged();
    if (this.isMatch()) { this.sendState(); if (p.m) L.send({ t: 'ev', k: 'resume', loadout: this.loadoutFor(p) }); }
  }

  /* ------------------------------------------------------------ lobby */
  pub(p) { return { pid: p.pid, name: p.name, color: p.color, team: p.team, ready: p.ready, level: p.level, on: p.connected, loadout: p.loadout, scanned: this.scannedBy(p.pid) }; }
  scannedBy(pid) { return Object.keys(this.sigs[pid] || {}); }
  sendRoom(L) { L.send(this.roomMsg()); }
  roomMsg() { return { t: 'room', code: this.code, hostPid: this.hostPid, phase: this.phase, cfg: this.cfg, players: [...this.players.values()].map((p) => this.pub(p)) }; }
  roomChanged() {
    clearTimeout(this._rt); this._rt = setTimeout(() => this.all(this.roomMsg()), 30);
  }
  setCfg(c) {
    if (!c || typeof c !== 'object') return;
    const n = { ...this.cfg };
    if (MODES[c.mode]) n.mode = c.mode;
    if ('loc' in c) n.loc = !!c.loc;
    if (c.ident === 'scan' || c.ident === 'open') n.ident = c.ident;
    if (['relaxed', 'normal', 'strict'].includes(c.strict)) n.strict = c.strict;
    if ('time' in c) n.time = clampN(c.time, 0, 30);
    if ('score' in c) n.score = clampN(c.score, 0, 500);
    if ('ff' in c) n.ff = !!c.ff;
    if ('zone' in c) n.zone = clampN(c.zone, 20, 400);
    const teamsBefore = MODES[this.cfg.mode].teams;
    this.cfg = n;
    if (MODES[n.mode].teams && !teamsBefore) this.balanceTeams(true);
    this.roomChanged();
  }
  balanceTeams(all) {
    const ps = [...this.players.values()];
    if (all) ps.forEach((p, i) => { p.team = i % 2; });
    else { const c = [0, 0]; ps.slice(0, -1).forEach((p) => c[p.team]++); const last = ps[ps.length - 1]; if (last) last.team = c[0] <= c[1] ? 0 : 1; }
  }
  active() { return [...this.players.values()].filter((p) => p.m); }
  isMatch() { return this.phase === 'countdown' || this.phase === 'live' || this.phase === 'round' || this.phase === 'over'; }

  start(force) {
    const ps = [...this.players.values()].filter((p) => p.connected);
    const M = MODES[this.cfg.mode];
    const err = (msg) => this.send(this.hostPid, { t: 'ev', k: 'err', msg });
    if (!modeFits(this.cfg.mode, ps.length)) return err(`${M.name} needs ${M.min === M.max ? M.min : M.min + '–' + M.max} players. There ${ps.length === 1 ? 'is' : 'are'} ${ps.length}.`);
    if (this.cfg.ident === 'open' && ps.length > 2) return err('"Anyone in the sights" only works for 1 v 1. Switch to Player Scan.');
    if (M.teams) { const c = [0, 0]; ps.forEach((p) => c[p.team]++); if (!c[0] || !c[1]) return err('Both teams need at least one player.'); }
    if (!force && this.cfg.ident === 'scan') {
      const miss = ps.filter((p) => !this.scannedBy(p.pid).length);
      if (miss.length) return this.send(this.hostPid, { t: 'ev', k: 'needscan', names: miss.map((p) => p.name) });
    }
    // fresh match state
    for (const p of this.players.values()) p.m = null;
    this.mt = 0; this.paused = null; this.drops = []; this.nadeQ = []; this.killcams = []; this.firstBlood = false;
    this.teamScore = [0, 0]; this.round = 1; this.roundWins = {}; this.roundEndAt = 0;
    this.timeLimit = modeTime(this.cfg); this.scoreLimit = modeScore(this.cfg);
    this.zone = null; this.hill = null; this.king = null; this.jugg = null; this.nextDrop = 25;
    for (const p of ps) {
      p.m = { hp: HP, ar: 0, alive: true, down: false, downUntil: 0, respawnAt: 0, lives: M.lives || 0, out: false,
        shieldUntil: 0, lastDmg: -99, kills: 0, deaths: 0, assists: 0, shots: 0, hits: 0, heads: 0, dmg: 0, streak: 0, best: 0,
        score: 0, revives: 0, crates: 0, damagers: new Map(), bucket: {}, nades: startNades(), power: null, infected: false,
        pos: null, revealUntil: -99, lastKiller: null, medals: [], nextPersonalDrop: 30 + Math.random() * 25, placed: 0 };
      this.roundWins[p.pid] = 0;
    }
    if (this.cfg.mode === 'jugg') this.makeJugg(pickRandom(ps));
    if (this.cfg.mode === 'koth' && !this.cfg.loc) this.king = pickRandom(ps).pid;
    if (this.cfg.mode === 'infect') { const n = ps.length >= 6 ? 2 : 1; shuffled(ps).slice(0, n).forEach((p) => { p.m.infected = true; }); }
    this.phase = 'countdown'; this.countEnd = 5;
    this.roomChanged();
    for (const p of ps) this.send(p.pid, { t: 'ev', k: 'match', cfg: this.cfg, loadout: this.loadoutFor(p), sigs: this.sigs });
    this.toTV({ t: 'ev', k: 'match', cfg: this.cfg });
    this.sendState();
  }
  toLobby() {
    this.phase = 'lobby'; this.paused = null;
    for (const p of this.players.values()) { p.m = null; p.ready = false; }
    for (const [pid, p] of this.players) if (!p.connected) this.players.delete(pid);
    this.all({ t: 'ev', k: 'lobby' });
    this.roomChanged();
  }
  pause(p, v) {
    if (this.phase !== 'live' && this.phase !== 'countdown' && this.phase !== 'round') return;
    if (v && !this.paused) { this.paused = { by: p.pid, name: p.name }; this.all({ t: 'ev', k: 'pause', by: p.pid, name: p.name }); }
    else if (!v && this.paused && (this.paused.by === p.pid || p.pid === this.hostPid)) { this.paused = null; this.all({ t: 'ev', k: 'resume2', name: p.name }); }
    this.sendState();
  }

  /** Weapons a player is carrying right now (the phone builds its HUD from this). */
  loadoutFor(p) {
    const m = p.m; const lo = p.loadout;
    if (m && m.infected) return { primary: 'claws', sidearm: null, camo: lo.camo };
    if (m && this.jugg === p.pid) return { primary: 'lmg', sidearm: 'p17', camo: lo.camo, jugg: true };
    return { primary: lo.primary, sidearm: 'p17', camo: lo.camo, power: m && m.power ? m.power.w : null };
  }

  /* ------------------------------------------------------------ combat */
  canFight(p) { return p.m && p.m.alive && !p.m.down && !p.m.out; }
  enemies(a, b) {
    if (a.pid === b.pid) return false;
    const M = MODES[this.cfg.mode];
    if (this.cfg.mode === 'infect') return a.m.infected !== b.m.infected;
    if (M.teams) return a.team !== b.team || this.cfg.ff;
    return true;
  }
  live() { return this.phase === 'live' && !this.paused; }

  shot(p, m) {
    if (!this.live() || !this.canFight(p)) return;
    const W = WEAPONS[m.w]; if (!W) return;
    const lo = this.loadoutFor(p);
    if (![lo.primary, lo.sidearm, lo.power].includes(m.w)) return;
    // fire-rate bucket (allows small bursts from network jitter, blocks impossible rates)
    const b = p.m.bucket[m.w] || (p.m.bucket[m.w] = { tok: 3, t: now() });
    const t = now(); b.tok = Math.min(4, b.tok + (t - b.t) * (W.rpm / 60)); b.t = t;
    if (b.tok < 0.95) return; b.tok -= 1;
    if (m.w === 'rail') { if (!p.m.power || p.m.power.shots <= 0) return; p.m.power.shots--; if (p.m.power.shots <= 0) { p.m.power = null; this.send(p.pid, { t: 'ev', k: 'power', w: null }); } }
    p.m.shots++;
    p.m.shieldUntil = 0; // firing drops spawn protection
    if (this.cfg.loc && p.m.pos) p.m.revealUntil = this.mt + 2; // gunfire shows you on enemy radar
    const h = m.hit; if (!h || typeof h.pid !== 'string') return;
    const v = this.players.get(h.pid); if (!v || !v.m || !this.canFight(v)) return;
    if (!this.enemies(p, v)) return;
    const dist = clampN(+h.dist || 10, 0.5, 150);
    const zone = h.zone === 'head' || h.zone === 'limb' ? h.zone : 'body';
    const dmg = hitDamage(m.w, zone, dist);
    if (dmg <= 0) { this.send(p.pid, { t: 'ev', k: 'range' }); return; }
    p.m.hits++; if (zone === 'head') p.m.heads++;
    this.damage(p, v, dmg, { w: m.w, zone, dist, sid: m.sid });
  }

  damage(a, v, dmg, info) {
    const vm = v.m;
    if (this.mt < vm.shieldUntil) { this.send(a.pid, { t: 'ev', k: 'shielded', pid: v.pid }); return; }
    if (this.cfg.mode === 'jugg' && this.jugg === v.pid) dmg = Math.round(dmg * 0.85);
    let left = dmg, arHit = 0;
    if (vm.ar > 0) { arHit = Math.min(vm.ar, left); vm.ar -= arHit; left -= arHit; }
    const hpHit = Math.min(vm.hp, left); vm.hp -= hpHit;
    const dealt = arHit + hpHit;
    vm.lastDmg = this.mt;
    if (a) {
      a.m.dmg += dealt;
      const d = vm.damagers.get(a.pid) || { dmg: 0, t: 0 }; d.dmg += dealt; d.t = this.mt; vm.damagers.set(a.pid, d);
    }
    const kill = vm.hp <= 0;
    const bearing = a ? this.bearing(v, a) : null;
    if (a) this.send(a.pid, { t: 'ev', k: 'hitm', pid: v.pid, dmg: dealt, zone: info.zone, kill, brk: arHit > 0 && vm.ar <= 0, sid: info.sid, w: info.w });
    this.send(v.pid, { t: 'ev', k: 'dmg', from: a ? a.pid : null, dmg: dealt, zone: info.zone, w: info.w, hp: Math.max(0, vm.hp), ar: vm.ar, bearing, dist: info.dist });
    if (kill) this.kill(v, a, info);
    else this.sendMe(v);
  }

  kill(v, a, info) {
    const vm = v.m, M = MODES[this.cfg.mode];
    vm.hp = 0;
    const special = [];
    // squad revive: first you go down, a teammate can bring you back
    if (this.cfg.mode === 'squad' && !vm.down) {
      vm.down = true; vm.downUntil = this.mt + M.downed; vm.alive = true;
    } else { vm.alive = false; vm.down = false; }
    vm.deaths++; vm.streak = 0; vm.power = null;
    if (a && a.pid !== v.pid) {
      const am = a.m;
      am.kills++; am.streak++; am.best = Math.max(am.best, am.streak);
      if (info.zone === 'head') special.push('head');
      if (!this.firstBlood) { this.firstBlood = true; special.push('first'); }
      if (am.lastKiller === v.pid) { special.push('payback'); am.lastKiller = null; }
      if (info.dist >= 35) special.push('long');
      if (am.hp < 20 && am.hp > 0) special.push('clutch');
      if ([2, 3, 5, 7, 10].includes(am.streak)) special.push('streak' + am.streak);
      am.medals.push(...special);
      vm.lastKiller = a.pid;
      this.scoreKill(a, v);
    }
    // assists
    for (const [pid, d] of vm.damagers) if ((!a || pid !== a.pid) && d.dmg >= 25 && this.mt - d.t < 12) { const q = this.players.get(pid); if (q && q.m) { q.m.assists++; q.m.medals.push('assist'); this.send(pid, { t: 'ev', k: 'assist', pid: v.pid }); } }
    vm.damagers.clear();
    // respawn / elimination
    if (!vm.alive) this.afterDeath(v);
    const feed = { t: 'ev', k: 'kill', killer: a ? a.pid : null, victim: v.pid, w: info.w, zone: info.zone, dist: Math.round(info.dist || 0), special, down: vm.down, sid: info.sid };
    this.all(feed);
    this.modeKill(v, a);
    this.sendMe(v); if (a) this.sendMe(a);
    this.checkWin();
  }
  afterDeath(v) {
    const vm = v.m, M = MODES[this.cfg.mode];
    if (this.cfg.mode === 'duel') { vm.respawnAt = 0; return; }
    if (M.lives) { vm.lives--; if (vm.lives <= 0) { vm.out = true; vm.respawnAt = 0; return; } }
    vm.respawnAt = this.mt + (vm.infected ? 4 : M.respawn);
  }
  scoreKill(a, v) {
    const mode = this.cfg.mode, am = a.m;
    if (mode === 'tdm' || mode === 'squad') { this.teamScore[a.team]++; am.score++; }
    else if (mode === 'jugg') { if (this.jugg === a.pid || this.jugg === v.pid) am.score++; }
    else if (mode === 'koth') { am.score += 5; }
    else if (mode === 'infect') { if (!am.infected) am.score += 1; else am.score += 2; }
    else am.score++;
  }
  modeKill(v, a) {
    const mode = this.cfg.mode;
    if (mode === 'jugg' && v.pid === this.jugg) {
      const next = a && a.pid !== v.pid ? a : pickRandom(this.active().filter((p) => p.pid !== v.pid && this.canFight(p)));
      if (next) this.makeJugg(next);
    }
    if (mode === 'koth' && !this.cfg.loc && v.pid === this.king) {
      const next = a && a.pid !== v.pid ? a : null;
      this.king = next ? next.pid : null;
      if (next) this.all({ t: 'ev', k: 'king', pid: next.pid });
    }
    if (mode === 'infect' && a && a.m.infected && !v.m.infected) {
      v.m.infected = true; v.m.respawnAt = this.mt + 4;
      this.all({ t: 'ev', k: 'infected', pid: v.pid });
      this.send(v.pid, { t: 'ev', k: 'loadout', loadout: this.loadoutFor(v) });
    }
    if (mode === 'duel') { this.roundOver(a && a.pid !== v.pid ? a : null); }
  }
  makeJugg(p) {
    const prev = this.jugg && this.players.get(this.jugg);
    this.jugg = p.pid;
    if (prev && prev.m) this.send(prev.pid, { t: 'ev', k: 'loadout', loadout: this.loadoutFor(prev) });
    p.m.ar = JUGG_ARMOR; if (p.m.alive) p.m.hp = HP;
    this.all({ t: 'ev', k: 'jugg', pid: p.pid });
    this.send(p.pid, { t: 'ev', k: 'loadout', loadout: this.loadoutFor(p) });
  }

  respawn(p) {
    const m = p.m;
    m.alive = true; m.down = false; m.hp = HP; m.ar = this.jugg === p.pid ? JUGG_ARMOR : 0; m.respawnAt = 0;
    m.shieldUntil = this.mt + SPAWN_SHIELD; m.nades = startNades(); m.lastDmg = -99;
    this.send(p.pid, { t: 'ev', k: 'spawn', loadout: this.loadoutFor(p) });
    this.sendMe(p);
  }
  revive(p, m) {
    if (!this.live() || this.cfg.mode !== 'squad' || !this.canFight(p)) return;
    const v = this.players.get(m.pid); if (!v || !v.m || !v.m.down || v.team !== p.team) return;
    v.m.down = false; v.m.hp = 50; v.m.shieldUntil = this.mt + 2; v.m.lastDmg = this.mt;
    p.m.revives++; p.m.score += 1; p.m.medals.push('revive');
    this.all({ t: 'ev', k: 'revived', pid: v.pid, by: p.pid });
    this.sendMe(v);
  }

  nade(p, m) {
    if (!this.live() || !this.canFight(p)) return;
    const G = GRENADES[m.kind]; if (!G || !(p.m.nades[m.kind] > 0)) return;
    const v = this.players.get(m.target); if (!v || !v.m || !this.canFight(v) || !this.enemies(p, v)) return;
    const dist = clampN(+m.dist || 10, 0.5, 200);
    if (dist > G.range) { this.send(p.pid, { t: 'ev', k: 'nadefar', kind: m.kind }); return; }
    p.m.nades[m.kind]--;
    p.m.shieldUntil = 0;
    this.nadeQ.push({ at: this.mt + G.fuse, kind: m.kind, from: p.pid, to: v.pid, dist });
    this.send(v.pid, { t: 'ev', k: 'incoming', kind: m.kind, from: p.pid, fuse: G.fuse });
    this.sendMe(p);
  }
  detonate(n) {
    const a = this.players.get(n.from), v = this.players.get(n.to);
    if (!v || !v.m || !this.canFight(v)) return;
    if (n.kind === 'frag') { if (a && a.m) this.damage(a, v, fragDamage(n.dist), { w: 'frag', zone: 'body', dist: n.dist }); }
    else { const G = GRENADES[n.kind]; this.send(v.pid, { t: 'ev', k: 'fx', kind: n.kind, dur: G.dur, from: n.from }); if (a) this.send(a.pid, { t: 'ev', k: 'nadehit', kind: n.kind, pid: v.pid }); }
  }

  spot(p, m) {
    if (!this.live() || !this.canFight(p)) return;
    const v = this.players.get(m.pid); if (!v || !v.m || !this.enemies(p, v)) return;
    v.m.revealUntil = Math.max(v.m.revealUntil, this.mt + 3);
  }

  /* -------------------------------------------------------- location */
  pos(p, m) {
    if (!p.m && this.phase !== 'lobby') return;
    const lat = +m.lat, lon = +m.lon; if (!isFinite(lat) || !isFinite(lon)) return;
    if (!this.origin) this.origin = { lat, lon, k: Math.cos(lat * Math.PI / 180) };
    const o = this.origin;
    const x = (lon - o.lon) * Math.PI / 180 * R_EARTH * o.k, y = (lat - o.lat) * Math.PI / 180 * R_EARTH;
    const pos = { x, y, acc: clampN(+m.acc || 30, 1, 500), hdg: isFinite(+m.hdg) ? +m.hdg : null, t: this.mt };
    if (p.m) p.m.pos = pos; else p.lobbyPos = pos;
  }
  bearing(from, to) {
    if (!this.cfg.loc) return null;
    const a = from.m && from.m.pos, b = to.m && to.m.pos; if (!a || !b) return null;
    const dx = b.x - a.x, dy = b.y - a.y; if (Math.hypot(dx, dy) < 3) return null;
    return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  }
  radarFor(p) {
    const out = { t: 'radar', pts: [], drops: [], zone: this.zone, hill: this.hill };
    if (!this.cfg.loc) return out;
    const all = this.active();
    for (const q of all) {
      const pos = q.m.pos; if (!pos) continue;
      const ally = q.pid === p.pid || !this.enemies(p, q);
      const shown = ally || this.mt < q.m.revealUntil || (p.m && this.mt < (p.m.radarUntil || 0)) || (this.cfg.mode === 'jugg' && q.pid === this.jugg);
      if (!shown) continue;
      out.pts.push({ pid: q.pid, x: r1(pos.x), y: r1(pos.y), acc: Math.round(pos.acc), hdg: ally ? pos.hdg : null, rel: q.pid === p.pid ? 'me' : ally ? 'ally' : 'enemy', st: q.m.alive ? (q.m.down ? 'down' : 'ok') : 'dead', age: r1(this.mt - pos.t) });
    }
    for (const d of this.drops) if (!d.forPid) out.drops.push({ id: d.id, kind: d.kind, x: r1(d.x), y: r1(d.y) });
    return out;
  }
  tvRadar() {
    const out = { t: 'radar', pts: [], drops: [], zone: this.zone, hill: this.hill, tv: true };
    if (!this.cfg.loc) return out;
    for (const q of this.active()) { const pos = q.m.pos; if (!pos) continue; out.pts.push({ pid: q.pid, x: r1(pos.x), y: r1(pos.y), acc: Math.round(pos.acc), hdg: pos.hdg, rel: 'any', st: q.m.alive ? (q.m.down ? 'down' : 'ok') : 'dead', age: r1(this.mt - pos.t) }); }
    for (const d of this.drops) if (!d.forPid) out.drops.push({ id: d.id, kind: d.kind, x: r1(d.x), y: r1(d.y) });
    return out;
  }
  centre() {
    const ps = this.active().map((p) => p.m.pos).filter(Boolean);
    if (!ps.length) return null;
    return { x: ps.reduce((s, q) => s + q.x, 0) / ps.length, y: ps.reduce((s, q) => s + q.y, 0) / ps.length };
  }
  randomPoint(r) {
    const c = this.zone ? { x: this.zone.x, y: this.zone.y } : this.centre(); if (!c) return null;
    const rr = (this.zone ? this.zone.r : r) * 0.8;
    const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * rr;
    return { x: c.x + Math.sin(a) * d, y: c.y + Math.cos(a) * d };
  }

  /* ----------------------------------------------------------- drops */
  rollDrop() {
    const opts = Object.values(DROPS).filter((d) => !d.needsLoc || this.cfg.loc);
    let s = opts.reduce((a, d) => a + d.w, 0) * Math.random();
    for (const d of opts) { s -= d.w; if (s <= 0) return d.id; }
    return 'ammo';
  }
  claim(p, m) {
    if (!this.live() || !this.canFight(p)) return;
    const i = this.drops.findIndex((d) => d.id === m.id); if (i < 0) { this.send(p.pid, { t: 'ev', k: 'gone', id: m.id }); return; }
    const d = this.drops[i];
    if (d.forPid && d.forPid !== p.pid) return;
    if (!d.forPid) {
      const pos = p.m.pos; if (!pos) return;
      const dist = Math.hypot(pos.x - d.x, pos.y - d.y);
      if (dist > Math.max(9, Math.min(25, pos.acc * 1.1 + 5))) { this.send(p.pid, { t: 'ev', k: 'toofar', id: d.id, dist: Math.round(dist) }); return; }
    }
    this.drops.splice(i, 1);
    const m2 = p.m; m2.crates++;
    const give = { t: 'ev', k: 'give', kind: d.kind, id: d.id };
    if (d.kind === 'armor') m2.ar = Math.max(m2.ar, Math.min(ARMOR_MAX, m2.ar + 50));
    if (d.kind === 'med') m2.hp = HP;
    if (d.kind === 'nades') for (const k in m2.nades) m2.nades[k] = Math.min(GRENADES[k].max, m2.nades[k] + 1);
    if (d.kind === 'radar') { m2.radarUntil = this.mt + 5; const M = MODES[this.cfg.mode]; if (M.teams) for (const q of this.active()) if (q.team === p.team) q.m.radarUntil = this.mt + 5; }
    if (d.kind === 'rail') { m2.power = { w: 'rail', shots: 5 }; give.loadout = this.loadoutFor(p); }
    this.send(p.pid, give);
    if (!d.forPid) this.all({ t: 'ev', k: 'taken', id: d.id, by: p.pid, kind: d.kind });
    this.sendMe(p);
  }
  dropTick() {
    if (this.cfg.loc) {
      this.nextDrop -= 0.1;
      if (this.nextDrop <= 0) {
        this.nextDrop = 35 + Math.random() * 20;
        if (this.drops.filter((d) => !d.forPid).length < 3) {
          const pt = this.randomPoint(this.cfg.zone);
          if (pt) { const d = { id: 'd' + (++this.dropSeq), kind: this.rollDrop(), x: pt.x, y: pt.y, at: this.mt }; this.drops.push(d); this.all({ t: 'ev', k: 'drop', id: d.id, kind: d.kind, x: d.x, y: d.y }); }
        }
      }
    }
    // personal drops work everywhere (indoors too): "scan the floor" to collect
    for (const p of this.active()) {
      if (!this.canFight(p) || p.m.infected) continue;
      p.m.nextPersonalDrop -= 0.1;
      if (p.m.nextPersonalDrop <= 0) {
        p.m.nextPersonalDrop = (this.cfg.loc ? 70 : 45) + Math.random() * 25;
        if (this.drops.some((d) => d.forPid === p.pid)) continue;
        const d = { id: 'd' + (++this.dropSeq), kind: this.rollDrop(), forPid: p.pid, at: this.mt, until: this.mt + 30 };
        this.drops.push(d); this.send(p.pid, { t: 'ev', k: 'drop', id: d.id, kind: d.kind, personal: true, ttl: 30 });
      }
    }
    this.drops = this.drops.filter((d) => !d.until || d.until > this.mt);
  }

  /* -------------------------------------------------------- killcams */
  killcam(p, m) {
    if (typeof m.img !== 'string' || m.img.length > 160000 || !m.img.startsWith('data:image/')) return;
    const v = this.players.get(m.victim); if (!v) return;
    const kc = { t: 'killcam', killer: p.pid, victim: v.pid, img: m.img, w: m.w, zone: m.zone, dist: m.dist, at: this.mt };
    this.send(v.pid, kc); this.toTV(kc);
    this.killcams.push({ killer: p.pid, victim: v.pid, img: m.img, zone: m.zone, dist: m.dist, w: m.w });
    if (this.killcams.length > 24) this.killcams.shift();
    if (this.phase === 'over') this.toTV({ t: 'reel', killcams: this.killcams.slice(-6) }); // the winning kill's picture lands after the whistle
  }

  /* ------------------------------------------------------------- tick */
  tick() {
    const t = now(); let dt = t - this.lastTick; this.lastTick = t; dt = Math.min(dt, 0.5);
    // forget players who left the lobby
    if (this.phase === 'lobby') for (const [pid, p] of this.players) if (!p.connected && t - p.leftAt > 20 && pid !== this.hostPid) { this.players.delete(pid); this.roomChanged(); }
    if (!this.isMatch() || this.phase === 'over') return;
    if (this.paused) { this.acc.st += dt; if (this.acc.st > 1) { this.acc.st = 0; this.sendState(); } return; }
    this.mt += dt;
    if (this.phase === 'countdown') { if (this.mt >= this.countEnd) { this.phase = 'live'; this.mt0 = this.mt; this.all({ t: 'ev', k: 'go' }); this.setupZones(); this.roomChanged(); } }
    else if (this.phase === 'round') { if (this.mt >= this.roundEndAt) this.nextRound(); }
    else if (this.phase === 'live') this.liveTick(dt);
    this.acc.st += dt; if (this.acc.st >= 0.25) { this.acc.st = 0; this.sendState(); }
    this.acc.radar += dt; if (this.acc.radar >= 1) { this.acc.radar = 0; if (this.cfg.loc) { for (const p of this.active()) this.send(p.pid, this.radarFor(p)); this.toTV(this.tvRadar()); } }
  }
  liveTick(dt) {
    const M = MODES[this.cfg.mode];
    for (const p of this.active()) {
      const m = p.m;
      if (!m.alive && !m.out && m.respawnAt && this.mt >= m.respawnAt) this.respawn(p);
      if (m.down && this.mt >= m.downUntil) { m.down = false; m.alive = false; m.respawnAt = this.mt + M.respawn; this.all({ t: 'ev', k: 'bled', pid: p.pid }); this.sendMe(p); }
      if (M.regen && m.alive && !m.down && m.hp < HP && this.mt - m.lastDmg > REGEN_DELAY) { m.hp = Math.min(HP, m.hp + REGEN_RATE * dt); }
    }
    while (this.nadeQ.length && this.nadeQ[0].at <= this.mt) this.detonate(this.nadeQ.shift());
    this.nadeQ.sort((a, b) => a.at - b.at);
    this.dropTick();
    this.zoneTick(dt);
    this.modeTick(dt);
    const left = this.timeLimit - (this.mt - this.mt0);
    if (this.cfg.mode === 'duel') { if (left <= 0) this.roundTimeout(); }
    else if (left <= 0) this.finish('time');
    this.checkWin();
  }
  setupZones() {
    if (!this.cfg.loc) return;
    const c = this.centre(); if (!c) return;
    this.zone = { x: c.x, y: c.y, r: this.cfg.zone, r0: this.cfg.zone };
    if (this.cfg.mode === 'koth') this.moveHill();
  }
  moveHill() { const pt = this.randomPoint(this.cfg.zone * 0.6); if (pt) { this.hill = { x: pt.x, y: pt.y, r: 9, until: this.mt + 75 }; this.all({ t: 'ev', k: 'hill' }); } }
  zoneTick(dt) {
    if (!this.cfg.loc) return;
    if (!this.zone) { this.setupZones(); return; }
    const z = this.zone;
    if (this.cfg.mode === 'lms') { // closes over the match to 12 m
      const f = Math.min(1, (this.mt - this.mt0) / (this.timeLimit * 0.85));
      z.r = z.r0 + (12 - z.r0) * f;
    }
    for (const p of this.active()) {
      const m = p.m; if (!m.pos || !this.canFight(p)) { if (m) m.outside = 0; continue; }
      const d = Math.hypot(m.pos.x - z.x, m.pos.y - z.y) - m.pos.acc * 0.5;
      if (d > z.r) {
        m.outside = (m.outside || 0) + dt;
        if (m.outside > 0.1 && m.outside - dt <= 0.1) this.send(p.pid, { t: 'ev', k: 'outside' });
        if (m.outside > 6) { m.zoneAcc = (m.zoneAcc || 0) + dt * (this.cfg.mode === 'lms' ? 10 : 6); if (m.zoneAcc >= 5) { const d5 = Math.floor(m.zoneAcc); m.zoneAcc -= d5; this.damage(null, p, d5, { w: 'zone', zone: 'body', dist: 0 }); } }
      } else if (m.outside) { m.outside = 0; this.send(p.pid, { t: 'ev', k: 'inside' }); }
    }
  }
  modeTick(dt) {
    const mode = this.cfg.mode;
    if (mode === 'koth') {
      if (this.cfg.loc) {
        if (!this.hill || this.mt > this.hill.until) this.moveHill();
        if (this.hill) {
          const inHill = this.active().filter((p) => this.canFight(p) && p.m.pos && Math.hypot(p.m.pos.x - this.hill.x, p.m.pos.y - this.hill.y) <= this.hill.r + Math.min(8, p.m.pos.acc * 0.5));
          this.hill.holder = inHill.length === 1 ? inHill[0].pid : null; this.hill.contested = inHill.length > 1;
          if (inHill.length === 1) inHill[0].m.score += dt;
        }
      } else {
        const k = this.king && this.players.get(this.king);
        if (k && k.m && this.canFight(k)) k.m.score += dt;
        else if (!this.king || (k && k.m && k.m.out)) { const c = this.active().filter((p) => this.canFight(p)); const n = pickRandom(c); if (n) { this.king = n.pid; this.all({ t: 'ev', k: 'king', pid: n.pid }); } }
      }
    }
  }
  roundOver(winner) {
    if (this.phase !== 'live') return;
    if (winner) this.roundWins[winner.pid] = (this.roundWins[winner.pid] || 0) + 1;
    if (winner) winner.m.score = this.roundWins[winner.pid];
    this.all({ t: 'ev', k: 'round', winner: winner ? winner.pid : null, round: this.round, wins: this.roundWins });
    if (winner && this.roundWins[winner.pid] >= this.scoreLimit) { this.finish('score'); return; }
    this.phase = 'round'; this.roundEndAt = this.mt + 5;
  }
  roundTimeout() {
    const ps = this.active().filter((p) => this.canFight(p)).sort((a, b) => (b.m.hp + b.m.ar) - (a.m.hp + a.m.ar));
    const w = ps.length === 2 && ps[0].m.hp + ps[0].m.ar > ps[1].m.hp + ps[1].m.ar ? ps[0] : null;
    this.roundOver(w);
  }
  nextRound() {
    this.round++; this.phase = 'live'; this.mt0 = this.mt;
    for (const p of this.active()) this.respawn(p);
    this.all({ t: 'ev', k: 'roundgo', round: this.round });
  }
  checkWin() {
    if (this.phase !== 'live') return;
    const mode = this.cfg.mode, ps = this.active();
    if (mode === 'tdm' || mode === 'squad') { if (this.teamScore.some((s) => s >= this.scoreLimit)) this.finish('score'); return; }
    if (mode === 'lms') { const alive = ps.filter((p) => !p.m.out); if (alive.length <= 1) this.finish('last'); return; }
    if (mode === 'infect') { const surv = ps.filter((p) => !p.m.infected); if (!surv.length) this.finish('infected'); return; }
    if (mode === 'duel') return;
    if (this.scoreLimit && ps.some((p) => p.m.score >= this.scoreLimit)) this.finish('score');
  }

  /* ---------------------------------------------------------- results */
  finish(reason) {
    if (this.phase === 'over') return;
    this.phase = 'over';
    const mode = this.cfg.mode, M = MODES[mode], ps = this.active();
    let winTeam = null, winners = [];
    if (M.teams) { winTeam = this.teamScore[0] === this.teamScore[1] ? -1 : this.teamScore[0] > this.teamScore[1] ? 0 : 1; }
    let order;
    if (mode === 'lms') order = ps.slice().sort((a, b) => (+b.m.out === +a.m.out ? 0 : a.m.out ? 1 : -1) || (b.m.lives - a.m.lives) || (b.m.kills - a.m.kills));
    else if (mode === 'infect') order = ps.slice().sort((a, b) => (+a.m.infected - +b.m.infected) || (b.m.score - a.m.score));
    else order = ps.slice().sort((a, b) => (b.m.score - a.m.score) || (b.m.kills - a.m.kills) || (a.m.deaths - b.m.deaths) || (b.m.dmg - a.m.dmg));
    order.forEach((p, i) => { p.m.placed = i + 1; });
    if (M.teams) winners = winTeam >= 0 ? ps.filter((p) => p.team === winTeam).map((p) => p.pid) : [];
    else if (mode === 'infect') { const surv = ps.filter((p) => !p.m.infected); winners = surv.length ? surv.map((p) => p.pid) : ps.map((p) => p.pid); }
    else winners = order.length ? [order[0].pid] : [];
    const results = order.map((p) => {
      const m = p.m, won = winners.includes(p.pid);
      let xp = XP.played + m.kills * XP.kill + m.heads * XP.head + m.assists * XP.assist + m.revives * XP.revive + m.crates * XP.crate;
      if (won) xp += XP.win; else if (!M.teams && m.placed === 2) xp += XP.place2; else if (!M.teams && m.placed === 3) xp += XP.place3;
      return { pid: p.pid, name: p.name, color: p.color, team: p.team, place: m.placed, won, score: Math.round(m.score), kills: m.kills, deaths: m.deaths, assists: m.assists,
        acc: m.shots ? Math.round(100 * m.hits / m.shots) : 0, heads: m.heads, dmg: Math.round(m.dmg), best: m.best, revives: m.revives, xp, medals: countMedals(m.medals), loadout: p.loadout, infected: m.infected };
    });
    const msg = { t: 'ev', k: 'over', reason, mode, winTeam, winners, teamScore: this.teamScore, results, killcams: this.killcams.slice(-6).map((k) => ({ killer: k.killer, victim: k.victim, zone: k.zone, dist: k.dist, w: k.w })) };
    this.all(msg);
    this.toTV({ t: 'reel', killcams: this.killcams.slice(-6) });
    this.roomChanged();
  }

  /* ------------------------------------------------------------ state */
  meFor(p) {
    const m = p.m; if (!m) return null;
    return { hp: Math.ceil(m.hp), ar: Math.ceil(m.ar), alive: m.alive, down: m.down, downIn: m.down ? Math.max(0, m.downUntil - this.mt) : 0,
      respawnIn: !m.alive && m.respawnAt ? Math.max(0, m.respawnAt - this.mt) : 0, out: m.out, lives: m.lives, nades: m.nades,
      shield: this.mt < m.shieldUntil, power: m.power, infected: m.infected, outside: m.outside || 0, radar: this.mt < (m.radarUntil || 0) };
  }
  sendMe(p) { if (p.link && p.m) p.link.send({ t: 'me', me: this.meFor(p) }); }
  stateMsg() {
    const ps = this.active();
    return { t: 'st', ph: this.phase, paused: this.paused, mt: this.mt,
      count: this.phase === 'countdown' ? Math.max(0, this.countEnd - this.mt) : 0,
      left: this.phase === 'live' || this.phase === 'round' ? Math.max(0, this.timeLimit - (this.mt - (this.mt0 || 0))) : this.timeLimit,
      mode: this.cfg.mode, loc: this.cfg.loc, scoreLimit: this.scoreLimit, ts: this.teamScore, round: this.round, wins: this.roundWins,
      king: this.king, jugg: this.jugg, hill: this.hill ? { holder: this.hill.holder || null, contested: !!this.hill.contested } : null,
      sc: ps.map((p) => ({ pid: p.pid, s: Math.floor(p.m.score), k: p.m.kills, d: p.m.deaths, a: p.m.alive && !p.m.down, dn: p.m.down, out: p.m.out, inf: p.m.infected, l: p.m.lives, hp: Math.ceil(p.m.hp), ar: Math.ceil(p.m.ar), team: p.team, on: p.connected })) };
  }
  sendState() {
    const s = this.stateMsg();
    for (const p of this.players.values()) if (p.link) { p.link.send(s); if (p.m) p.link.send({ t: 'me', me: this.meFor(p) }); }
    this.toTV(s);
  }
}

/* ------------------------------------------------------------ helpers */
function clean(s) { return String(s || '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 14); }
function clampN(v, a, b) { v = +v; if (!isFinite(v)) v = a; return Math.max(a, Math.min(b, v)); }
function r1(v) { return Math.round(v * 10) / 10; }
function pickRandom(a) { return a && a.length ? a[Math.floor(Math.random() * a.length)] : null; }
function shuffled(a) { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; }
function startNades() { const o = {}; for (const k in GRENADES) o[k] = GRENADES[k].start; return o; }
function safeLoadout(lo) {
  lo = lo || {};
  const primary = ['ar7', 'vx9', 'sg12', 'br4', 'lmg'].includes(lo.primary) ? lo.primary : 'ar7';
  return { primary, camo: typeof lo.camo === 'string' ? lo.camo.slice(0, 12) : 'factory' };
}
function countMedals(list) { const o = {}; for (const k of list) o[k] = (o[k] || 0) + 1; return o; }
export { COLORS };
