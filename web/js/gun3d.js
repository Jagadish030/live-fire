/* Live Fire first-person weapon, drawn over the camera picture with three.js.
   Each gun is built from side-profile silhouettes (extruded with bevelled edges so the light
   catches them), cylinders for barrels, and a working sight. Lighting follows the brightness of
   the real camera picture so the gun sits in the scene instead of glowing on top of it. */
import * as THREE from '../vendor/three.module.min.js';
import { CAMOS } from './rules.js';
import { GLTFLoader } from '../vendor/three-addons/GLTFLoader.js';

/* Detailed weapon models made in Blender (tools/blender): rounded edges, real cut-outs and baked
   shadows in every crevice. Same measurements as the built-in shapes below, so sights, muzzle flash,
   brass and reload all line up. Until a file has loaded (or if it fails) the built-in shape is used. */
const GLB = { ar7: { file: 'ar7.glb', ao: 'ar7_ao.jpg' } };
const MODEL_DIR = new URL('../models/', import.meta.url).href;
const glbCache = {};
function loadGLB(id) {
  if (glbCache[id]) return glbCache[id];
  const spec = GLB[id]; if (!spec) return null;
  glbCache[id] = Promise.all([
    new GLTFLoader().loadAsync(MODEL_DIR + spec.file),
    spec.ao ? new THREE.TextureLoader().loadAsync(MODEL_DIR + spec.ao) : Promise.resolve(null),
  ]).then(([gltf, ao]) => {
    if (ao) { ao.flipY = false; ao.colorSpace = THREE.NoColorSpace; ao.anisotropy = 4; }
    const gun = [], mag = [];
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      let a = o, isMag = false; while (a) { if (/mag/i.test(a.name)) isMag = true; a = a.parent; }
      const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld);
      (isMag ? mag : gun).push({ g, m: (o.material && o.material.name || 'body').replace(/\.\d+$/, '') });
    });
    return { gun, mag, ao };
  }).catch((e) => { console.warn('weapon model failed, using built-in', id, e); glbCache[id] = null; return null; });
  return glbCache[id];
}

const D = Math.PI / 180;

/* ------------------------------------------------------------ part helpers */
function profile(points, width, bevel = 0.0025) {
  const s = new THREE.Shape(); s.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) s.lineTo(points[i][0], points[i][1]);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(0.001, width - bevel * 2), bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.8, bevelSegments: 2, curveSegments: 6 });
  g.rotateY(Math.PI / 2); g.translate(-(width - bevel * 2) / 2, 0, 0); g.computeVertexNormals();
  return g; // u (toward muzzle) -> -z, v -> y, width along x (centred)
}
function tube(u0, u1, r, v, segs = 20, x = 0, r2, open = false) {
  const g = new THREE.CylinderGeometry(r2 ?? r, r, u1 - u0, segs, 1, open);
  g.rotateX(Math.PI / 2); g.translate(x, v, -(u0 + u1) / 2); return g;
}
function block(u0, u1, v0, v1, w, x = 0) { const g = new THREE.BoxGeometry(w, v1 - v0, u1 - u0); g.translate(x, (v0 + v1) / 2, -(u0 + u1) / 2); return g; }
function railTeeth(u0, u1, v, w, step = 0.0105) { const out = []; for (let u = u0; u < u1 - step * 0.5; u += step) out.push(block(u, u + step * 0.55, v, v + 0.005, w)); return out; }

/* ---------------------------------------------------------------- models
   Every model: parts (geometry + material key), sight = { u, v } (eye line through the optic),
   muzzle = { u, v }, eject = { u, v }, mag = parts that drop out during a reload. */
function buildModel(id) {
  const P = [], M = [];
  const add = (g, m, list = P) => list.push({ g, m });
  const addAll = (gs, m) => gs.forEach((g) => add(g, m));
  let sight, muzzle, eject, optic = 'dot', scale = 1;
  if (id === 'ar7' || id === 'lmg') {
    const lmg = id === 'lmg';
    add(profile([[0, -0.018], [0, 0.056], [0.045, 0.062], [0.19, 0.05], [0.2, 0.012], [0.12, -0.03], [0.02, -0.052]], 0.034), 'accent');      // stock
    add(profile([[0.004, -0.02], [0.004, 0.05], [0.012, 0.052], [0.012, -0.024]], 0.036, 0.002), 'rubber');                                     // butt pad
    add(tube(0.17, 0.25, 0.0135, 0.035), 'metalDark');                                                                                           // buffer tube
    add(profile([[0.22, 0.0], [0.22, 0.046], [0.43, 0.046], [0.445, 0.006], [0.41, -0.022], [0.3, -0.022], [0.262, -0.012]], 0.031), 'body');   // lower
    add(profile([[0.215, 0.046], [0.215, lmg ? 0.1 : 0.086], [0.455, lmg ? 0.1 : 0.086], [0.455, 0.046]], lmg ? 0.05 : 0.033), 'body');           // upper
    add(profile([[0.268, -0.012], [0.305, -0.012], [0.29, -0.112], [0.252, -0.118], [0.246, -0.094]], 0.029), 'accent');                        // grip
    add(profile([[0.3, -0.022], [0.302, -0.04], [0.37, -0.04], [0.372, -0.022], [0.364, -0.022], [0.362, -0.034], [0.31, -0.034], [0.308, -0.022]], 0.01, 0.0015), 'metalDark'); // guard
    add(block(0.318, 0.326, -0.034, -0.012, 0.006), 'metal');                                                                                    // trigger
    add(block(0.33, 0.4, 0.05, 0.074, 0.002, 0.0172), 'void');                                                                                    // ejection port
    add(block(0.2, 0.222, 0.07, 0.082, 0.05), 'metalDark');                                                                                       // charging handle
    if (lmg) {
      add(profile([[0.33, -0.022], [0.44, -0.022], [0.45, -0.13], [0.32, -0.13]], 0.07), 'accent', M);                                        // box mag
      add(block(0.34, 0.43, -0.1, -0.06, 0.072), 'metalDark', M);
      add(profile([[0.455, 0.03], [0.455, 0.1], [0.78, 0.098], [0.78, 0.03]], 0.05), 'body');
      add(tube(0.78, 0.98, 0.012, 0.062), 'metalDark'); add(tube(0.96, 1.03, 0.018, 0.062, 16, 0, 0.016), 'metal');
      add(block(0.5, 0.75, 0.0, 0.016, 0.012, -0.012), 'metalDark'); add(block(0.5, 0.75, 0.0, 0.016, 0.012, 0.012), 'metalDark');            // folded bipod
      add(profile([[0.27, 0.1], [0.29, 0.135], [0.41, 0.135], [0.43, 0.1], [0.4, 0.1], [0.39, 0.122], [0.31, 0.122], [0.3, 0.1]], 0.014), 'metalDark'); // carry handle
      muzzle = { u: 1.03, v: 0.062 };
    } else {
      add(profile([[0.37, -0.02], [0.412, -0.02], [0.428, -0.1], [0.446, -0.172], [0.4, -0.182], [0.384, -0.104]], 0.024), 'accent', M);       // curved mag
      add(profile([[0.455, 0.034], [0.455, 0.086], [0.735, 0.086], [0.735, 0.034]], 0.042), 'body');                                            // handguard
      for (let i = 0; i < 5; i++) { add(block(0.48 + i * 0.05, 0.515 + i * 0.05, 0.05, 0.068, 0.002, 0.0212), 'void'); add(block(0.48 + i * 0.05, 0.515 + i * 0.05, 0.05, 0.068, 0.002, -0.0212), 'void'); }
      add(tube(0.735, 0.84, 0.0085, 0.06), 'metalDark'); add(tube(0.84, 0.89, 0.0135, 0.06, 6), 'metal');
      add(profile([[0.69, 0.088], [0.7, 0.122], [0.715, 0.122], [0.72, 0.088]], 0.012, 0.0015), 'metalDark');                                 // front sight
      muzzle = { u: 0.89, v: 0.06 };
    }
    addAll(railTeeth(0.22, lmg ? 0.44 : 0.73, lmg ? 0.1 : 0.086, 0.022), 'metalDark');
    const rv = lmg ? 0.105 : 0.091;
    add(block(0.3, 0.375, rv, rv + 0.012, 0.03), 'metalDark');                                                                                    // optic mount
    add(tube(0.305, 0.37, 0.0185, rv + 0.034, 32, 0, undefined, true), 'metalDark'); add(tube(0.302, 0.312, 0.0205, rv + 0.034, 32, 0, undefined, true), 'metal'); add(tube(0.36, 0.372, 0.0205, rv + 0.034, 32, 0, undefined, true), 'metalDark');
    sight = { u: 0.34, v: rv + 0.034 }; eject = { u: 0.36, v: 0.062 };
  } else if (id === 'vx9') {
    add(profile([[0.05, 0.0], [0.05, 0.05], [0.07, 0.052], [0.07, 0.006]], 0.03), 'rubber');
    add(tube(0.07, 0.2, 0.006, 0.042, 10, 0.012)); P[P.length - 1].m = 'metalDark'; add(tube(0.07, 0.2, 0.006, 0.042, 10, -0.012), 'metalDark'); add(tube(0.07, 0.2, 0.006, 0.004, 10, 0), 'metalDark'); // wire stock
    add(profile([[0.2, -0.02], [0.2, 0.08], [0.5, 0.08], [0.52, 0.04], [0.5, -0.02]], 0.034), 'body');
    add(profile([[0.24, -0.02], [0.28, -0.02], [0.27, -0.118], [0.232, -0.122], [0.226, -0.098]], 0.029), 'accent');
    add(profile([[0.33, -0.02], [0.37, -0.02], [0.376, -0.19], [0.334, -0.19]], 0.022), 'accent', M);
    add(profile([[0.285, -0.02], [0.287, -0.036], [0.33, -0.036], [0.332, -0.02], [0.325, -0.02], [0.323, -0.03], [0.292, -0.03], [0.29, -0.02]], 0.01, 0.0015), 'metalDark');
    add(tube(0.5, 0.66, 0.017, 0.045, 24), 'metalDark'); add(tube(0.655, 0.665, 0.018, 0.045, 24), 'metal');                                 // suppressor
    add(profile([[0.4, -0.02], [0.43, -0.07], [0.46, -0.07], [0.47, -0.02]], 0.022), 'accent');                                               // foregrip
    addAll(railTeeth(0.21, 0.5, 0.08, 0.02), 'metalDark');
    add(block(0.28, 0.35, 0.085, 0.097, 0.028), 'metalDark'); add(tube(0.285, 0.345, 0.017, 0.118, 32, 0, undefined, true), 'metalDark');
    sight = { u: 0.315, v: 0.118 }; muzzle = { u: 0.665, v: 0.045 }; eject = { u: 0.34, v: 0.06 };
  } else if (id === 'sg12') {
    add(profile([[0, -0.03], [0, 0.05], [0.05, 0.055], [0.25, 0.045], [0.27, 0.01], [0.22, -0.01], [0.04, -0.06]], 0.036), 'accent');
    add(profile([[0.004, -0.03], [0.004, 0.05], [0.014, 0.052], [0.014, -0.034]], 0.038, 0.002), 'rubber');
    add(profile([[0.25, -0.012], [0.25, 0.062], [0.46, 0.062], [0.46, -0.012]], 0.034), 'body');
    add(profile([[0.3, -0.012], [0.302, -0.03], [0.37, -0.03], [0.372, -0.012], [0.364, -0.012], [0.362, -0.024], [0.31, -0.024], [0.308, -0.012]], 0.01, 0.0015), 'metalDark');
    add(tube(0.46, 0.98, 0.0105, 0.045), 'metalDark'); add(tube(0.46, 0.9, 0.0125, 0.015), 'metalDark');                                         // barrel + tube mag
    add(profile([[0.56, -0.006], [0.56, 0.036], [0.72, 0.036], [0.72, -0.006]], 0.046), 'accent', M);                                          // pump (moves)
    for (let i = 0; i < 6; i++) add(block(0.575 + i * 0.024, 0.585 + i * 0.024, -0.007, 0.037, 0.047), 'rubber', M);
    add(tube(0.965, 0.975, 0.003, 0.061, 8), 'metal');                                                                                           // bead
    add(profile([[0.27, 0.062], [0.29, 0.07], [0.44, 0.07], [0.46, 0.062]], 0.022), 'metalDark');
    sight = { u: 0.3, v: 0.071 }; muzzle = { u: 0.98, v: 0.045 }; eject = { u: 0.38, v: 0.04 }; optic = 'iron';
  } else if (id === 'br4') {
    add(profile([[0, -0.03], [0, 0.06], [0.05, 0.072], [0.07, 0.06], [0.22, 0.05], [0.24, 0.01], [0.18, -0.02], [0.17, -0.05], [0.05, -0.06]], 0.036), 'accent');
    add(profile([[0.23, -0.004], [0.23, 0.062], [0.5, 0.062], [0.5, -0.004]], 0.036), 'body');
    add(profile([[0.255, -0.004], [0.29, -0.004], [0.276, -0.112], [0.238, -0.118], [0.232, -0.09]], 0.029), 'accent');
    add(profile([[0.36, -0.004], [0.41, -0.004], [0.41, -0.09], [0.36, -0.09]], 0.026), 'accent', M);
    add(profile([[0.5, 0.01], [0.5, 0.06], [0.8, 0.06], [0.8, 0.01]], 0.04), 'body');
    add(tube(0.8, 1.06, 0.0095, 0.04), 'metalDark'); add(tube(1.04, 1.1, 0.0145, 0.04, 8), 'metal');
    addAll(railTeeth(0.23, 0.6, 0.062, 0.022), 'metalDark');
    add(block(0.3, 0.32, 0.066, 0.09, 0.03), 'metalDark'); add(block(0.46, 0.48, 0.066, 0.09, 0.03), 'metalDark');
    add(tube(0.2, 0.58, 0.016, 0.108, 28), 'metalDark'); add(tube(0.5, 0.6, 0.026, 0.108, 28, 0, 0.016), 'metalDark'); add(tube(0.2, 0.25, 0.022, 0.108, 28, 0, 0.016), 'metalDark');
    add(tube(0.36, 0.4, 0.011, 0.128, 16), 'metal'); // turret
    sight = { u: 0.22, v: 0.108 }; muzzle = { u: 1.1, v: 0.04 }; eject = { u: 0.38, v: 0.04 }; optic = 'scope';
  } else if (id === 'p17') {
    add(profile([[0.2, 0.02], [0.2, 0.058], [0.39, 0.058], [0.39, 0.02]], 0.028), 'metalDark');                                              // slide
    for (let i = 0; i < 6; i++) add(block(0.205 + i * 0.007, 0.209 + i * 0.007, 0.024, 0.054, 0.0285), 'void');
    add(profile([[0.2, -0.004], [0.2, 0.02], [0.385, 0.02], [0.385, 0.004], [0.3, -0.004]], 0.026), 'body');
    add(profile([[0.2, -0.004], [0.245, -0.004], [0.228, -0.125], [0.185, -0.128], [0.192, -0.06]], 0.03), 'body', M);
    add(profile([[0.245, -0.004], [0.248, -0.022], [0.3, -0.022], [0.302, -0.004], [0.295, -0.004], [0.293, -0.016], [0.252, -0.016], [0.25, -0.004]], 0.01, 0.0015), 'body');
    add(block(0.205, 0.215, 0.058, 0.066, 0.02), 'metalDark'); add(block(0.375, 0.383, 0.058, 0.066, 0.006), 'metalDark');
    sight = { u: 0.22, v: 0.066 }; muzzle = { u: 0.39, v: 0.04 }; eject = { u: 0.3, v: 0.05 }; optic = 'iron'; scale = 1;
  } else if (id === 'rail') {
    add(profile([[0, -0.03], [0, 0.06], [0.2, 0.06], [0.22, 0.0], [0.05, -0.05]], 0.04), 'accent');
    add(profile([[0.2, -0.01], [0.2, 0.09], [0.62, 0.085], [0.66, 0.03], [0.62, -0.01]], 0.05), 'body');
    add(profile([[0.27, -0.01], [0.31, -0.01], [0.295, -0.115], [0.255, -0.12], [0.25, -0.095]], 0.03), 'accent');
    for (let i = 0; i < 7; i++) add(tube(0.66 + i * 0.045, 0.685 + i * 0.045, 0.028, 0.04, 24), 'glow');
    add(tube(0.66, 0.99, 0.008, 0.06), 'metal'); add(tube(0.66, 0.99, 0.008, 0.02), 'metal');
    add(block(0.3, 0.4, 0.09, 0.1, 0.03), 'metalDark'); add(tube(0.3, 0.38, 0.018, 0.125, 32, 0, undefined, true), 'metalDark');
    sight = { u: 0.34, v: 0.125 }; muzzle = { u: 0.99, v: 0.04 }; eject = null;
  } else return null;
  const eye = { ar7: 0.3, lmg: 0.3, vx9: 0.283, sg12: 0.262, br4: 0.2, p17: 0.2, rail: 0.298 }[id] || sight.u - 0.04;
  return { parts: P, mag: M, sight, muzzle, eject, optic, scale, eye };
}

/* ------------------------------------------------------------- textures */
function flashTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64); r.addColorStop(0, 'rgba(255,250,230,1)'); r.addColorStop(0.18, 'rgba(255,210,120,.95)'); r.addColorStop(0.45, 'rgba(255,140,40,.35)'); r.addColorStop(1, 'rgba(255,90,0,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2 + Math.random() * 0.3; g.strokeStyle = 'rgba(255,200,110,.5)'; g.lineWidth = 3 + Math.random() * 4; g.beginPath(); g.moveTo(64, 64); g.lineTo(64 + Math.cos(a) * 60, 64 + Math.sin(a) * 60); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function noiseTex(scale, contrast) { // fine stipple: breaks up flat CG surfaces the way real polymer and parkerised steel do
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'); const im = g.createImageData(256, 256);
  for (let i = 0; i < im.data.length; i += 4) { const v = 128 + (Math.random() - 0.5) * 255 * contrast; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(scale, scale); return t;
}
function envScene() { // soft outdoor light: bright sky dome, darker ground, a warm sun patch
  const s = new THREE.Scene();
  const geo = new THREE.SphereGeometry(10, 32, 16);
  const mat = new THREE.ShaderMaterial({ side: THREE.BackSide, uniforms: {}, vertexShader: 'varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: 'varying vec3 p; void main(){ float h = p.y; vec3 sky = mix(vec3(.55,.6,.68), vec3(.9,.92,.95), smoothstep(0.,.8,h)); vec3 gnd = vec3(.18,.17,.16); vec3 c = h > 0. ? sky : mix(vec3(.35,.33,.3), gnd, smoothstep(0.,-.5,h)); float sun = pow(max(dot(p, normalize(vec3(-.5,.6,.4))),0.), 40.); c += vec3(3.,2.6,2.)*sun; gl_FragColor = vec4(c,1.); }' });
  s.add(new THREE.Mesh(geo, mat));
  return s;
}

/* --------------------------------------------------------------- viewer */
export class GunView {
  constructor(canvas) {
    this.canvas = canvas;
    this.r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    this.r.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75));
    this.r.outputColorSpace = THREE.SRGBColorSpace; this.r.localClippingEnabled = true;
    this.clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0); // world space: hides what sits behind the optic when aiming
    this.r.toneMapping = THREE.ACESFilmicToneMapping; this.r.toneMappingExposure = 1.0;
    this.scene = new THREE.Scene();
    this.cam = new THREE.PerspectiveCamera(56, 16 / 9, 0.01, 10);
    const pm = new THREE.PMREMGenerator(this.r); this.scene.environment = pm.fromScene(envScene(), 0.02).texture; pm.dispose();
    this.hemi = new THREE.HemisphereLight(0xdfe6f0, 0x2a2622, 0.6); this.scene.add(this.hemi);
    this.key = new THREE.DirectionalLight(0xfff1dc, 2.2); this.key.position.set(0.9, 1.6, 1.3); this.scene.add(this.key);
    this.rim = new THREE.DirectionalLight(0xcfe0ff, 1.2); this.rim.position.set(-1.6, 0.8, -1.2); this.scene.add(this.rim);
    this.flashLight = new THREE.PointLight(0xffb060, 0, 1.2, 2); this.scene.add(this.flashLight);
    this.root = new THREE.Group(); this.scene.add(this.root);
    this.mats = this.makeMats('factory');
    this.flashTex = flashTexture();
    this.flash = new THREE.Group();
    for (let i = 0; i < 3; i++) { const m = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.16), new THREE.MeshBasicMaterial({ map: this.flashTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })); m.rotation.y = i === 0 ? 0 : i === 1 ? Math.PI / 2 : 0; if (i === 2) { m.rotation.x = Math.PI / 2; m.scale.set(0.8, 0.8, 0.8); } this.flash.add(m); }
    this.flash.visible = false;
    this.shells = []; const sg = new THREE.CylinderGeometry(0.0045, 0.0045, 0.022, 8); const sm = new THREE.MeshStandardMaterial({ color: 0xc9a24a, metalness: 0.95, roughness: 0.28 });
    for (let i = 0; i < 14; i++) { const m = new THREE.Mesh(sg, sm); m.visible = false; this.scene.add(m); this.shells.push({ m, v: new THREE.Vector3(), w: new THREE.Vector3(), life: 0 }); }
    this.state = { ads: 0, kick: 0, kickV: 0, rot: 0, rotV: 0, swayX: 0, swayY: 0, reload: 0, reloadDur: 0, swap: 0, t: 0, lower: 0, shellReload: false };
    this.cur = null; this.weapon = null; this.visible = true;
  }
  makeMats(camoId) {
    const c = CAMOS.find((x) => x.id === camoId) || CAMOS[0];
    const st = this.stipple || (this.stipple = noiseTex(14, 0.55)), fine = this.fine || (this.fine = noiseTex(30, 0.35));
    return {
      body: new THREE.MeshStandardMaterial({ color: c.body, metalness: 0.12, roughness: 0.68, roughnessMap: st, bumpMap: st, bumpScale: 0.6 }),
      accent: new THREE.MeshStandardMaterial({ color: c.accent, metalness: 0.06, roughness: 0.78, roughnessMap: st, bumpMap: st, bumpScale: 0.9 }),
      metal: new THREE.MeshStandardMaterial({ color: c.metal, metalness: 0.92, roughness: 0.3, roughnessMap: fine }),
      metalDark: new THREE.MeshStandardMaterial({ color: '#25272a', metalness: 0.8, roughness: 0.4, roughnessMap: fine, bumpMap: fine, bumpScale: 0.25 }),
      rubber: new THREE.MeshStandardMaterial({ color: '#141414', metalness: 0, roughness: 0.95 }),
      void: new THREE.MeshStandardMaterial({ color: '#060606', metalness: 0.2, roughness: 0.9 }),
      glow: new THREE.MeshStandardMaterial({ color: '#0b2a33', emissive: '#22d3ee', emissiveIntensity: 1.6, metalness: 0.6, roughness: 0.3 }),
      glass: new THREE.MeshPhysicalMaterial({ color: '#6f5fa8', metalness: 0.1, roughness: 0.04, transparent: true, opacity: 0.26, envMapIntensity: 2.4, clearcoat: 1, side: THREE.DoubleSide }),
      lensRing: new THREE.MeshStandardMaterial({ color: '#111214', metalness: 0.6, roughness: 0.5 }),
    };
  }
  setWeapon(id, camo) {
    if (this.weapon === id && this.camo === camo) return;
    this.weapon = id; this.camo = camo;
    if (this.cur) { this.root.remove(this.cur.group); if (!this.cur.hi) this.cur.group.traverse((o) => o.geometry && o.geometry.dispose()); }
    this.mats = this.makeMats(camo);
    for (const m of Object.values(this.mats)) m.clippingPlanes = [this.clip];
    const md = buildModel(id); if (!md) { this.cur = null; return; }
    const g = new THREE.Group(), inner = new THREE.Group(), magG = new THREE.Group();
    const hi = this.glb && this.glb[id];
    if (hi) {
      // the Blender model: same materials (so finishes still apply) plus its baked crevice shadows
      const mats = {};
      const matFor = (k) => mats[k] || (mats[k] = (() => { const m = (this.mats[k] || this.mats.body).clone(); if (hi.ao) { m.aoMap = hi.ao; m.aoMapIntensity = 1; } m.clippingPlanes = [this.clip]; return m; })());
      for (const p of hi.gun) inner.add(new THREE.Mesh(p.g, matFor(p.m)));
      for (const p of hi.mag) magG.add(new THREE.Mesh(p.g, matFor(p.m)));
      this.hiMats = mats;
    } else {
      for (const p of md.parts) inner.add(new THREE.Mesh(p.g, this.mats[p.m] || this.mats.body));
      for (const p of md.mag) magG.add(new THREE.Mesh(p.g, this.mats[p.m] || this.mats.body));
      const pending = loadGLB(id);
      if (pending) pending.then((res) => { if (!res) return; (this.glb || (this.glb = {}))[id] = res; if (this.weapon === id) { this.weapon = null; this.setWeapon(id, this.camo); this.state.swap = 0; } });
    }
    inner.add(magG);
    // optic glass + reticle
    if (md.optic === 'dot') {
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.0175, 32), this.mats.glass); lens.position.set(0, md.sight.v, -(md.sight.u + 0.02)); inner.add(lens);
      const inside = new THREE.Mesh(new THREE.CylinderGeometry(0.0176, 0.0176, 0.06, 32, 1, true), new THREE.MeshStandardMaterial({ color: '#050505', roughness: 0.9, side: THREE.BackSide }));
      inside.rotation.x = Math.PI / 2; inside.position.set(0, md.sight.v, -(md.sight.u + 0.005)); inner.add(inside);
      const dot = new THREE.Mesh(new THREE.CircleGeometry(0.0011, 12), new THREE.MeshBasicMaterial({ color: 0xff2a1a, toneMapped: false })); dot.position.set(0, md.sight.v, -(md.sight.u + 0.021)); inner.add(dot);
      this.dot = dot;
    } else this.dot = null;
    // place so the sight's eye point is at the inner origin
    inner.position.set(0, -md.sight.v, md.sight.u - 0.12);
    g.add(inner);
    this.flash.position.set(0, md.muzzle.v - md.sight.v, -(md.muzzle.u - md.sight.u + 0.12) - 0.03);
    g.add(this.flash);
    this.root.add(g);
    this.cur = { group: g, inner, mag: magG, md, hi: !!hi };
    this.state.swap = 1;
  }
  setShow(v) { this.visible = v; this.canvas.style.visibility = v ? 'visible' : 'hidden'; }
  resize(w, h) { this.r.setSize(w, h, false); this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); }

  fire(kick = 1) {
    const s = this.state; s.kickV += 0.9 * kick; s.rotV += (2.2 + Math.random()) * kick; s.side = (Math.random() - 0.5) * kick;
    this.flash.visible = true; this.flash.rotation.z = Math.random() * Math.PI; this.flash.scale.setScalar(0.8 + Math.random() * 0.5); this.flashT = 0.045;
    this.flashLight.intensity = 3.5;
    const md = this.cur && this.cur.md;
    if (md && md.eject) { const sh = this.shells.find((x) => x.life <= 0); if (sh) {
      const p = new THREE.Vector3(0.016, md.eject.v - md.sight.v, -(md.eject.u - md.sight.u + 0.12)); this.cur.group.localToWorld(p);
      sh.m.position.copy(p); sh.v.set(0.9 + Math.random() * 0.5, 0.7 + Math.random() * 0.4, 0.15); sh.w.set(Math.random() * 30, Math.random() * 30, 0); sh.life = 0.7; sh.m.visible = true; } }
  }
  reload(dur, shell) { this.state.reload = dur; this.state.reloadDur = dur; this.state.shellReload = !!shell; }
  cancelReload() { this.state.reload = 0; }

  /** dt seconds, opts: { ads 0..1, rate {x,y} deg/s, lum 0..1, moving } */
  render(dt, o) {
    if (!this.visible) return;
    const s = this.state; s.t += dt;
    s.ads += ((o.ads ? 1 : 0) - s.ads) * Math.min(1, dt * 14);
    // springs
    s.kickV += (-s.kick * 260 - s.kickV * 22) * dt; s.kick += s.kickV * dt;
    s.rotV += (-s.rot * 240 - s.rotV * 20) * dt; s.rot += s.rotV * dt;
    const tx = (o.rate ? o.rate.y : 0) * 0.0009, ty = (o.rate ? o.rate.x : 0) * 0.0009;
    s.swayX += (Math.max(-0.05, Math.min(0.05, tx)) - s.swayX) * Math.min(1, dt * 6); s.swayY += (Math.max(-0.05, Math.min(0.05, ty)) - s.swayY) * Math.min(1, dt * 6);
    if (s.swap > 0) s.swap = Math.max(0, s.swap - dt * 2.8);
    const breathe = Math.sin(s.t * 1.6) * 0.0022 * (1 - s.ads * 0.7);
    if (this.cur && o.showcase) { // armory turntable: side view, slow swing
      const g = this.cur.group, md = this.cur.md;
      const cz = -((md.muzzle.u) / 2 - md.sight.u + 0.12), cy = -md.sight.v + 0.02;
      const th = Math.PI / 2 + Math.sin(s.t * 0.45) * 0.42, tilt = 0.12 + Math.sin(s.t * 0.3) * 0.05;
      const len = md.muzzle.u, dist = 0.3 + len * 0.78;
      g.rotation.set(tilt, th, 0);
      const c = new THREE.Vector3(0, cy, cz).applyEuler(g.rotation);
      g.position.set(-c.x, -c.y + 0.03, -dist - c.z);
      this.flash.visible = false;
      this.cur.group.visible = true;
    } else if (this.cur) {
      const g = this.cur.group, a = s.ads;
      // hip: lower right, angled in; ADS: the sight on the screen centre
      const hip = { x: 0.118, y: -0.118, z: -0.27, ry: 3.5 * D, rz: -3 * D, rx: 1.5 * D };
      const ads = { x: 0, y: 0, z: -0.085, ry: 0, rz: 0, rx: 0 };
      let rl = 0, magDrop = 0;
      if (s.reload > 0) {
        s.reload = Math.max(0, s.reload - dt); const p = 1 - s.reload / s.reloadDur;
        if (s.shellReload) rl = Math.sin(Math.min(1, p) * Math.PI) * 0.4;
        else { rl = Math.sin(Math.min(1, p * 1.15) * Math.PI); magDrop = p < 0.45 ? Math.min(1, p / 0.25) : p < 0.7 ? 1 - (p - 0.45) / 0.25 : 0; }
      }
      const low = Math.max(s.swap, o.lower || 0);
      g.position.set(hip.x + (ads.x - hip.x) * a - s.swayX + (s.side || 0) * s.kick * 0.2, hip.y + (ads.y - hip.y) * a + breathe - s.swayY - low * 0.25 - rl * 0.03, hip.z + (ads.z - hip.z) * a + s.kick * 0.035);
      g.rotation.set(hip.rx * (1 - a) + s.rot * D * 1.2 + rl * 0.5 - low * 0.9, hip.ry * (1 - a) + s.swayX * 2, hip.rz * (1 - a) - rl * 0.45);
      // aiming: cut away everything between the eye and the optic's rear lens
      const eyeZ = -(g.position.z + (-(this.cur.md.eye - this.cur.md.sight.u) - 0.12)) - 0.004;
      this.clip.constant = a > 0.6 ? -Math.max(0.011, eyeZ * Math.min(1, (a - 0.6) / 0.3)) : 0;
      this.cur.mag.position.y = -magDrop * 0.16; this.cur.mag.position.z = magDrop * 0.02;
      if (this.cur.md.optic === 'scope') this.cur.group.visible = a < 0.85; // the scope overlay takes over
    }
    if (this.flashT > 0) { this.flashT -= dt; if (this.flashT <= 0) this.flash.visible = false; }
    this.flashLight.intensity *= Math.exp(-dt * 40);
    if (this.cur) { const p = this.flash.getWorldPosition(new THREE.Vector3()); this.flashLight.position.copy(p); }
    for (const sh of this.shells) if (sh.life > 0) { sh.life -= dt; sh.v.y -= 3.2 * dt; sh.m.position.addScaledVector(sh.v, dt); sh.m.rotation.x += sh.w.x * dt; sh.m.rotation.z += sh.w.y * dt; if (sh.life <= 0) sh.m.visible = false; }
    // match the camera's exposure: dim scene -> dim gun
    const lum = o.lum == null ? 0.5 : o.lum;
    const k = 0.35 + Math.min(1.2, lum * 1.9);
    this.hemi.intensity = 0.3 * k; this.key.intensity = 2.3 * k; this.rim.intensity = 1.1 * k; this.r.toneMappingExposure = 0.8 + k * 0.25;
    this.scene.environmentIntensity = 0.35 + k * 0.45;
    this.r.render(this.scene, this.cam);
  }
}
