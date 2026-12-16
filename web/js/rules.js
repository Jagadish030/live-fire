/* Live Fire: game rules shared by the host engine, the phones and the TV.
   Everything here is data: weapons, grenades, modes, supply drops, progression. */

export const VERSION = '1.0.0';
export const PEER_PREFIX = 'livefire-room-';
export const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const MAX_PLAYERS = 8;

/* Player colours double as the badge colour the player can wear. The order is chosen so that
   small groups get colours that are as far apart as possible on the colour wheel. */
export const COLORS = [
  { id: 'red', name: 'Red', hex: '#ff3b30', hue: 2 },
  { id: 'blue', name: 'Blue', hex: '#2f7bff', hue: 220 },
  { id: 'lime', name: 'Lime', hex: '#5fe03a', hue: 105 },
  { id: 'magenta', name: 'Magenta', hex: '#ff2fb4', hue: 320 },
  { id: 'yellow', name: 'Yellow', hex: '#ffd21a', hue: 50 },
  { id: 'cyan', name: 'Cyan', hex: '#16d6e6', hue: 185 },
  { id: 'orange', name: 'Orange', hex: '#ff7a12', hue: 26 },
  { id: 'violet', name: 'Violet', hex: '#9a5cff', hue: 268 },
];
export const TEAMS = [
  { id: 0, name: 'Alpha', hex: '#ff4b3a', badge: 'red' },
  { id: 1, name: 'Bravo', hex: '#2f8bff', badge: 'blue' },
];

/* ---------------------------------------------------------------- weapons
   dmg: body damage per shot (shotgun: all pellets). head/limb: zone multipliers.
   r0..r1: metres where damage falls off linearly to minMul. spread: hip-fire cone in degrees,
   ads: multiplier while aiming, bloom: extra degrees per shot (recovers), kick: visual + aim climb. */
export const WEAPONS = {
  ar7: { id: 'ar7', name: 'AR-7', cls: 'Assault Rifle', slot: 'primary', unlock: 1, auto: true, rpm: 690, mag: 30, reserve: 120, reload: 2.35, dmg: 24, head: 1.8, limb: 0.8, r0: 16, r1: 45, minMul: 0.62, spread: 2.4, ads: 0.35, bloom: 0.32, bloomMax: 3.2, kick: 0.9, zoom: 1.55, sound: 'rifle',
    blurb: 'Balanced automatic. Strong at every range if you control the climb.' },
  vx9: { id: 'vx9', name: 'VX-9', cls: 'SMG', slot: 'primary', unlock: 1, auto: true, rpm: 880, mag: 32, reserve: 128, reload: 1.95, dmg: 19, head: 1.6, limb: 0.85, r0: 8, r1: 24, minMul: 0.5, spread: 2.0, ads: 0.5, bloom: 0.26, bloomMax: 3.6, kick: 0.6, zoom: 1.3, sound: 'smg',
    blurb: 'Very fast fire rate. Win close fights and move between cover.' },
  sg12: { id: 'sg12', name: 'SG-12', cls: 'Shotgun', slot: 'primary', unlock: 2, auto: false, rpm: 72, mag: 6, reserve: 30, reload: 0.55, shellReload: true, dmg: 112, head: 1.25, limb: 0.85, r0: 4, r1: 13, minMul: 0.12, spread: 4.5, ads: 0.75, bloom: 0, bloomMax: 0, kick: 2.4, zoom: 1.15, pellets: 9, sound: 'shotgun',
    blurb: 'Pump action. One clean hit up close ends the fight. Useless at range.' },
  br4: { id: 'br4', name: 'BR-4', cls: 'Marksman', slot: 'primary', unlock: 3, auto: false, rpm: 230, mag: 10, reserve: 50, reload: 2.7, dmg: 52, head: 2.2, limb: 0.75, r0: 30, r1: 80, minMul: 0.78, spread: 5.0, ads: 0.08, bloom: 1.2, bloomMax: 4, kick: 2.0, zoom: 2.6, sound: 'marksman',
    blurb: 'Semi-auto with a 2.6x scope. Two body shots or one to the head.' },
  lmg: { id: 'lmg', name: 'K-60', cls: 'Light Machine Gun', slot: 'primary', unlock: 5, auto: true, rpm: 620, mag: 75, reserve: 150, reload: 4.6, dmg: 23, head: 1.6, limb: 0.8, r0: 18, r1: 50, minMul: 0.62, spread: 3.2, ads: 0.4, bloom: 0.22, bloomMax: 3.8, kick: 1.0, zoom: 1.45, sound: 'lmg',
    blurb: 'Huge magazine for holding a lane. Reloads are slow: pick your moment.' },
  p17: { id: 'p17', name: 'P-17', cls: 'Pistol', slot: 'sidearm', unlock: 1, auto: false, rpm: 400, mag: 15, reserve: 60, reload: 1.5, dmg: 22, head: 1.9, limb: 0.85, r0: 8, r1: 26, minMul: 0.5, spread: 2.2, ads: 0.4, bloom: 0.7, bloomMax: 3, kick: 1.1, zoom: 1.2, sound: 'pistol',
    blurb: 'Sidearm. Switching to it is faster than reloading.' },
  /* power weapon from supply drops: one magazine, no reserve */
  rail: { id: 'rail', name: 'HX Rail', cls: 'Power weapon', slot: 'power', unlock: 99, auto: false, rpm: 75, mag: 5, reserve: 0, reload: 0, dmg: 140, head: 1.5, limb: 1, r0: 60, r1: 120, minMul: 0.9, spread: 3, ads: 0.05, bloom: 0, bloomMax: 0, kick: 3.0, zoom: 3.2, sound: 'rail',
    blurb: 'Supply-drop rail rifle. Five shots that end any fight.' },
  claws: { id: 'claws', name: 'Infected', cls: 'Melee', slot: 'infected', unlock: 99, auto: false, rpm: 150, mag: 999, reserve: 0, reload: 0, dmg: 55, head: 1, limb: 1, r0: 0, r1: 4.5, minMul: 0, maxRange: 4.5, spread: 6, ads: 1, bloom: 0, bloomMax: 0, kick: 0.4, zoom: 1, sound: 'claw',
    blurb: 'Close the distance: you only hurt people within arm-and-a-lunge range.' },
};
export const PRIMARIES = ['ar7', 'vx9', 'sg12', 'br4', 'lmg'];

/** Damage one hit does after zone and distance (before armour). */
export function hitDamage(w, zone, dist) {
  const W = WEAPONS[w]; if (!W) return 0;
  if (W.maxRange && dist > W.maxRange) return 0;
  let fall = 1;
  if (dist > W.r0) fall = dist >= W.r1 ? W.minMul : 1 - (1 - W.minMul) * ((dist - W.r0) / (W.r1 - W.r0));
  if (W.pellets) { // pellets spread out: fewer land the further away the target is
    const frac = Math.max(0.12, Math.min(1, 1.15 - dist / 14));
    fall = Math.min(fall, frac);
  }
  const z = zone === 'head' ? W.head : zone === 'limb' ? W.limb : 1;
  return Math.round(W.dmg * z * fall);
}

/* -------------------------------------------------------------- grenades
   Every grenade needs a locked target: it is "thrown" at the person in your sights.
   range: furthest it reaches. */
export const GRENADES = {
  frag: { id: 'frag', name: 'Frag', fuse: 1.3, range: 22, start: 1, max: 2, desc: 'Up to 95 damage, less the further away they are.' },
  smoke: { id: 'smoke', name: 'Smoke', fuse: 0.9, range: 28, start: 1, max: 2, dur: 7, desc: 'Fills their view with smoke for 7 seconds.' },
  flash: { id: 'flash', name: 'Flash', fuse: 1.1, range: 18, start: 1, max: 2, dur: 3.2, desc: 'Blinds and deafens them for 3 seconds.' },
  emp: { id: 'emp', name: 'EMP', fuse: 0.8, range: 25, start: 0, max: 1, dur: 7, desc: 'Kills their HUD, radar and target tags for 7 seconds.' },
};
export const GRENADE_ORDER = ['frag', 'smoke', 'flash', 'emp'];
export function fragDamage(dist) { return Math.round(Math.max(25, 95 - Math.max(0, dist - 4) * 3.2)); }

/* ---------------------------------------------------------------- drops */
export const DROPS = {
  ammo: { id: 'ammo', name: 'Ammo crate', desc: '+2 magazines', w: 30 },
  armor: { id: 'armor', name: 'Armour plates', desc: '+50 armour', w: 22 },
  med: { id: 'med', name: 'Trauma kit', desc: 'Full health', w: 18 },
  nades: { id: 'nades', name: 'Grenade pouch', desc: '+1 of each grenade', w: 16 },
  radar: { id: 'radar', name: 'Radar scan', desc: 'Reveals every enemy for 5 s', w: 9, needsLoc: true },
  rail: { id: 'rail', name: 'HX Rail', desc: 'Power weapon, 5 shots', w: 5 },
};

/* ----------------------------------------------------------------- modes
   teams: two teams. lives: 0 = unlimited respawns. score: what wins. */
export const MODES = {
  ffa: { id: 'ffa', name: 'Free-for-All', short: 'FFA', min: 2, max: 8, teams: false, lives: 0, respawn: 6, regen: true, scoreLimit: 15, time: 8,
    desc: 'Everyone for themselves. First to the kill limit wins.' },
  tdm: { id: 'tdm', name: 'Team Deathmatch', short: 'TDM', min: 2, max: 8, teams: true, lives: 0, respawn: 6, regen: true, scoreLimit: 30, time: 10,
    desc: 'Alpha against Bravo. Every kill counts for your team.' },
  duel: { id: 'duel', name: 'Duel', short: 'DUEL', min: 2, max: 2, teams: false, lives: 1, respawn: 0, regen: false, rounds: 5, scoreLimit: 3, time: 2,
    desc: 'One against one, one life per round. First to win 3 rounds.' },
  lms: { id: 'lms', name: 'Last One Standing', short: 'LMS', min: 3, max: 8, teams: false, lives: 2, respawn: 8, regen: false, time: 12,
    desc: 'Two lives each. Be the last one alive. With the map on, the zone closes in.' },
  koth: { id: 'koth', name: 'King of the Hill', short: 'KOTH', min: 2, max: 8, teams: false, lives: 0, respawn: 7, regen: true, scoreLimit: 120, time: 10,
    desc: 'Map on: hold the hill zone alone to score. Map off: the King scores every second they stay alive; kill the King to take the crown.' },
  jugg: { id: 'jugg', name: 'Juggernaut', short: 'JUGG', min: 3, max: 8, teams: false, lives: 0, respawn: 6, regen: true, scoreLimit: 12, time: 10,
    desc: 'One player has 400 armour and the K-60. Kill the Juggernaut to become it. Points only for kills as or on the Juggernaut.' },
  squad: { id: 'squad', name: 'Squad Revive', short: 'SQUAD', min: 4, max: 8, teams: true, lives: 0, respawn: 15, regen: true, scoreLimit: 25, time: 12, downed: 20,
    desc: 'Teams. A killed player goes down for 20 s; a teammate holds REVIVE on them to bring them back.' },
  infect: { id: 'infect', name: 'Infection', short: 'INFECT', min: 3, max: 8, teams: false, lives: 0, respawn: 4, regen: true, time: 6,
    desc: 'One player starts infected and can only hurt you up close. Anyone they kill joins them. Survive the clock.' },
};
export const MODE_ORDER = ['ffa', 'tdm', 'duel', 'lms', 'koth', 'jugg', 'squad', 'infect'];

export const DEFAULT_CFG = {
  mode: 'ffa',
  loc: false,           // location map for this match (host can change mid-match)
  ident: 'scan',        // 'scan' = Player Scan (protects bystanders), 'open' = anyone in the sights (1v1 only)
  strict: 'normal',     // relaxed | normal | strict: how sure the camera must be before a hit counts
  time: 0,              // minutes, 0 = mode default
  score: 0,             // 0 = mode default
  ff: false,            // friendly fire
  zone: 60,             // play-area radius in metres (map on)
};

/* Health */
export const HP = 100, ARMOR_MAX = 100, JUGG_ARMOR = 400;
export const REGEN_DELAY = 5, REGEN_RATE = 12;
export const SPAWN_SHIELD = 3;

/* ------------------------------------------------------------ progression */
export function levelFor(xp) { let l = 1, need = 600; while (xp >= need && l < 50) { xp -= need; l++; need = Math.round(600 + (l - 1) * 180); } return { level: l, into: xp, need }; }
export const XP = { kill: 100, head: 40, assist: 40, win: 300, place2: 150, place3: 80, played: 120, revive: 60, crate: 25, round: 60 };

/* Camo finishes, unlocked by level. Purely visual: changes the 3D weapon materials. */
export const CAMOS = [
  { id: 'factory', name: 'Factory', unlock: 1, body: '#2b2d2f', accent: '#1a1b1c', metal: '#55595d' },
  { id: 'coyote', name: 'Coyote', unlock: 2, body: '#9c8460', accent: '#2a2724', metal: '#4b4c4d' },
  { id: 'od', name: 'Ranger Green', unlock: 4, body: '#4c5438', accent: '#232521', metal: '#4b4c4d' },
  { id: 'urban', name: 'Urban Grey', unlock: 6, body: '#6e7378', accent: '#2c2e30', metal: '#5c6064' },
  { id: 'night', name: 'Night Ops', unlock: 9, body: '#15171a', accent: '#0c0d0e', metal: '#3a3d41' },
  { id: 'gold', name: 'Gilded', unlock: 15, body: '#2a2622', accent: '#1a1714', metal: '#c9a24a' },
];

export function modeTime(cfg) { const M = MODES[cfg.mode]; return (cfg.time || M.time) * 60; }
export function modeScore(cfg) { const M = MODES[cfg.mode]; return cfg.score || M.scoreLimit || 0; }

/** Which modes can run with this many players. */
export function modeFits(id, n) { const M = MODES[id]; return n >= M.min && n <= M.max; }
