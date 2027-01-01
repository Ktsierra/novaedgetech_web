import * as THREE from 'three';
import deskUrl from '../assets/models/desk.glbz?url';
import laptopUrl from '../assets/models/laptop.glbz?url';
import { createGlow } from './glow';
import { Lit, adaptive, eachMesh, layerRatio, loadModel, setLights } from './models';
import { turn } from './schedule';
import { fitQuality, frameCost, inTime, makeRenderer, verdict, warmUp } from './warmup';

/** a rectangle within the desk's stage, in CSS pixels */
export interface Rect { x: number; y: number; w: number; h: number }

/** what a frame of it may take, in ms */
const FRAME_MS = 8;

export interface DeskView {
  /** what a frame of it cost here and how finely it is drawn because of that, in words (for the load report) */
  about: string;
  setSize: (w: number, h: number) => void;
  /** draws the desk so that the laptop's screen lies exactly on `screen`, where the page's own form is. `rest`: the page is not moving */
  render: (now: number, screen: Rect, rest: boolean) => void;
  /** a message has gone out: the transmitter's button goes down and its needle swings */
  sent: (now: number) => void;
  dispose: () => void;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const sstep = (t: number) => t * t * (3 - 2 * t);

/** the laptop as it is modelled: how far its lid leans back, the panel's width and height, and where the lid's hinge is */
const LEAN = 14 * Math.PI / 180, PANEL_W = 3.06, PANEL_H = 1.93, HINGE = new THREE.Vector3(0, 0.12, -0.75);
/** a long lens, so nothing at the edges of a wide window is stretched */
const FOV = 15;
/** height of the desk's top */
const TOP = 0.02;
/** half the width of a window (in the desk's units) with room for things beside the laptop */
const ROOMY = 2.35;
/** seconds the transmitter takes over a message */
const SENDING = 3;

/**
 * What stands beside the laptop: which side, how far out, how far forward, its size, and the middle of its foot in
 * the model (sizes are about that point, so a thing stays where it is put whatever its size).
 */
const THINGS = [
  { name: 'lamp', side: -1, out: 0.42, z: -1.2, size: 0.66, foot: [-1.59, -1.47] },
  { name: 'paperweight', side: -1, out: 1.12, z: -0.72, size: 0.58, foot: [-3.6, -0.75] },
  { name: 'transmit', side: -1, out: 0.68, z: 0.78, size: 0.48, foot: [-3.25, 1.15] },
  { name: 'bonsai', side: 1, out: 0.93, z: -0.95, size: 0.55, foot: [3.35, -0.75] },
  { name: 'mug', side: 1, out: 0.5, z: 0.62, size: 0.47, foot: [2.76, 1.1] },
];

/**
 * How everything on the desk is lit, in one short program: a warm lamp, the light of the screen, a little from the window
 * behind and from the front, and a dark room with four soft lights in it to shine in metal and glass. (three's
 * general material, with its shadows and reflections, took the compiler a hundred times as long.)
 */
const VERTEX = 'varying vec3 vN; varying vec3 vW; void main() { vN = normalize(mat3(modelMatrix) * normal); vW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0); }';
const FRAGMENT = /* glsl */ `
  uniform vec3 uColor, uEmit, uEye, uLampAt, uLampTo; uniform vec4 uKind; uniform float uLamp, uScreen; uniform vec4 uFeet[6];
  varying vec3 vN; varying vec3 vW;
  const float PI = 3.1416;
  // uKind: roughness, metalness, opacity, and 1 for glass
  void main() {
    vec3 N = normalize(vN), V = normalize(uEye - vW);
    if (dot(N, V) < 0.0) N = -N;
    vec3 R = reflect(-V, N), L = uLampAt - vW, S = vec3(0.0, 0.9, 0.35) - vW;
    float far = dot(L, L), near = dot(S, S), rough = uKind.x, a = max(rough * rough, 0.12);
    L = normalize(L); S = normalize(S);
    // the lamp: a soft cone, and under it the things on the desk throw a shadow away from it
    float lamp = uLamp / far * smoothstep(0.606, 0.974, dot(-L, uLampTo)), onDesk = step(0.8, N.y) * step(vW.y, 0.06), shade = 1.0;
    for (int i = 0; i < 6; i++) {
      vec2 away = normalize(uFeet[i].xy - uLampAt.xz + 0.001), d = vW.xz - uFeet[i].xy - away * uFeet[i].z * 0.5;
      float along = dot(d, away), across = dot(d, vec2(-away.y, away.x));
      shade *= 1.0 - uFeet[i].w * exp(-(along * along * 0.45 + across * across * 1.5) / (uFeet[i].z * uFeet[i].z));
    }
    shade = mix(1.0, shade, onDesk);
    vec3 warm = vec3(1.0, 0.584, 0.255) * lamp * shade, cool = vec3(0.036, 0.578, 0.791) * uScreen / max(near, 0.02) * smoothstep(6.0, 1.0, sqrt(near));
    const vec3 BACK = normalize(vec3(2.0, 4.0, -6.0)), FRONT = normalize(vec3(1.5, 3.0, 6.0));
    vec3 E = warm * max(dot(N, L), 0.0) + cool * max(dot(N, S), 0.0) + vec3(0.056, 0.109, 0.26) * max(dot(N, BACK), 0.0) + vec3(0.255, 0.322, 0.5) * max(dot(N, FRONT), 0.0)
      + vec3(0.12, 0.17, 0.32) * (0.6 + 0.4 * N.y) * mix(1.0, shade, 0.5);
    // what it mirrors: the same lights, as wide as the surface is rough
    float w = 0.5 / (a * a), gain = 0.16 * w;
    vec3 M = (warm * exp((dot(R, L) - 1.0) * w) + cool * exp((dot(R, S) - 1.0) * w) + vec3(0.255, 0.322, 0.5) * exp((dot(R, FRONT) - 1.0) * w) + vec3(0.056, 0.109, 0.26) * exp((dot(R, BACK) - 1.0) * w)) * gain;
    vec4 wide = 1.0 / (vec4(0.3, 0.05, 0.16, 0.16) + a);
    vec4 card = exp((vec4(dot(R, vec3(0.0, 0.461, -0.887)), dot(R, vec3(-0.625, 0.75, -0.208)), dot(R, vec3(0.834, 0.435, 0.363)), dot(R, vec3(-0.811, 0.282, 0.529))) - 1.0) * wide) * wide * vec4(0.3, 0.05, 0.16, 0.16);
    M += (vec3(0.03, 0.045, 0.08) + vec3(0.118, 0.262, 0.636) * card.x + vec3(7.0, 4.53, 2.31) * card.y + vec3(0.22, 0.365, 0.8) * card.z + vec3(0.137, 0.228, 0.5) * card.w) * 0.62 * mix(1.0, shade, 0.5);
    float edge = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0), metal = uKind.y;
    vec3 shine = mix(vec3(0.04), uColor, metal);
    shine += (max(vec3(1.0 - rough), shine) - shine) * edge;
    vec3 c = uColor * (1.0 - metal) * E / PI + M * shine + uEmit;
    float alpha = uKind.z;
    if (uKind.w > 0.5) { // glass is clear face on and catches the light at its edges
      float rim = pow(1.0 - abs(dot(N, V)), 2.5);
      alpha = mix(0.07, 0.62, rim);
      c = c * 1.4 + vec3(0.05, 0.21, 0.26) * rim;
    }
    gl_FragColor = vec4(c, alpha);
  }`;

/**
 * The desk the journey ends at. The camera looks square on to the laptop's lid, and every frame it is placed so
 * that the lid's panel covers the page's own terminal to the pixel: what people read, type into and copy from is
 * still the page. A phone has room for the laptop alone, and downloads only that.
 *
 * `w` x `h` is the size it will be shown at (CSS pixels).
 */
export async function createDesk(canvas: HTMLCanvasElement, w: number, h: number, card: () => Promise<unknown>): Promise<DeskView> {
  const phone = w < 760;
  const { root, mixer } = await loadModel(phone ? laptopUrl : deskUrl, () => turn('desk:read'));
  await turn('desk:build');
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(FOV, 1, 0.5, 60);
  scene.add(root);
  // (the lamp's place and reach follow the layout: see `lay`)
  const light = {
    uEye: { value: cam.position }, uLampAt: { value: new THREE.Vector3() }, uLampTo: { value: new THREE.Vector3(0, -1, 0) }, uLamp: { value: 34 }, uScreen: { value: 2.2 },
    uFeet: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 1, 0)) },
  };

  // the cyan trim is off: the links under the laptop are cyan too
  setLights(root, 0.6, { cyan: 0, enamel: 0.09, amber: 0.23, mint: 0.23, cyandim: 0.23, violet: 0.37, warm: 0.37, holo3: 0.38, cool: 0.96, sun: 0.96 });
  eachMesh(root, (_mesh, m) => {
    if (m.name === 'night') m.color.setRGB(0.012, 0.017, 0.028);
    if (m.name === 'hull') m.color.setRGB(0.04, 0.052, 0.076);
    // (the screen is only dark: a reflection in it would lie right behind the words)
    if (m.name === 'screen') { m.color.setRGB(0, 0, 0); m.emissive.setRGB(0.005, 0.011, 0.021); m.emissiveIntensity = 1; m.roughness = 1; m.metalness = 0; }
  });
  const find = (name: string) => root.getObjectByName(name);
  const top = find('top');
  if (top) {
    eachMesh(top, (mesh, m) => {
      if (m.name === 'cyan' || m.name === 'cyandim') mesh.visible = false; // (lights along its front edge, where the footer lies)
      if (m.name === 'night') {
        const wood: Lit = m.clone();
        wood.color.setRGB(0.018, 0.024, 0.038);
        wood.roughness = 0.5;
        mesh.material = wood;
      }
    });
  }
  // (from here on all of it is drawn with the one program above)
  const made = new Map<Lit, THREE.ShaderMaterial>();
  eachMesh(root, (mesh, m) => {
    let own = made.get(m);
    if (!own) {
      own = new THREE.ShaderMaterial({
        uniforms: { ...light, uColor: { value: m.color }, uEmit: { value: m.emissive.clone().multiplyScalar(m.emissiveIntensity) }, uKind: { value: new THREE.Vector4(m.roughness, m.metalness, m.opacity, m.name === 'glass' ? 1 : 0) } },
        vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide, forceSinglePass: true, transparent: m.transparent, depthWrite: m.depthWrite,
        // (the same settings for everything: three makes another program for any that differ)
        blending: m.transparent ? m.blending : THREE.NoBlending,
      });
      made.set(m, own);
    }
    mesh.material = own;
  });
  const panel = find('screen'), base = find('base'), button = find('button'), needle = find('needle');
  if (!panel || !base) throw new Error('the laptop is missing its screen or its base');
  const buttonY = button?.position.y ?? 0, baseZ = base.position.z;
  const things = THINGS.flatMap(t => {
    const ob = find(t.name);
    return ob ? [{ ...t, ob, home: ob.position.clone(), own: ob.scale.x }] : [];
  });

  // ---- from here on it is the graphics card's work (warmup.ts) ----
  await card();
  const renderer = await makeRenderer('desk', () => {
    const r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false }); // MSAA lives in the glow's buffer
    r.setClearColor(0, 0);
    r.outputColorSpace = THREE.LinearSRGBColorSpace;
    return r;
  });
  const glow = createGlow(renderer, 0.5);

  let W = 0, H = 0, quality = 1, last = 0, sentAt = -1e9, laid = '', odd = false;
  const resize = () => {
    const ratio = layerRatio(W, H, 1.5) * quality;
    renderer.setPixelRatio(ratio);
    renderer.setSize(W, H, false);
    glow.setSize(Math.round(W * ratio), Math.round(H * ratio));
    laid = '';
  };
  const adapt = adaptive(q => { quality = q; resize(); });

  const N = new THREE.Vector3(0, Math.sin(LEAN), Math.cos(LEAN)), UP = new THREE.Vector3(0, Math.cos(LEAN), -Math.sin(LEAN)), C = new THREE.Vector3();
  /** puts the camera and everything on the desk where this window needs them */
  const lay = (s: Rect) => {
    const unit = s.w / PANEL_W, half = W / 2 / unit, tall = s.h / unit / PANEL_H;
    panel.scale.y = tall; // (the lid is as tall as the form needs)
    // a small window sees the keyboard from lower down, so the links under it keep their place
    const deep = half <= ROOMY ? 0.52 : H <= 800 ? 0.7 : 1;
    base.scale.z = deep;
    base.position.z = baseZ - 1.08 * (1 - deep);
    // square on to the middle of the panel, from where it is exactly as large as the form
    C.copy(HINGE).addScaledVector(UP, (0.165 + PANEL_H / 2) * tall).addScaledVector(N, 0.035);
    const away = H / 2 / Math.tan(FOV / 2 * Math.PI / 180) / unit;
    cam.position.copy(C).addScaledVector(N, away);
    cam.lookAt(C);
    cam.near = away * 0.3;
    cam.far = away * 3;
    cam.aspect = W / H;
    cam.setViewOffset(W, H, W / 2 - (s.x + s.w / 2), H / 2 - (s.y + s.h / 2), W, H);
    // the other things spread out with the window, and shrink a little in a narrow one
    const roomy = half > ROOMY, spread = clamp((half - 1.7) / 1.75, 0.62, 1.12), fit = clamp(half / 3.7, 0.7, 1);
    for (const { ob, home, own, side, out, z, size, foot } of things) {
      const k = size * fit;
      ob.visible = roomy;
      ob.scale.setScalar(k * own);
      ob.position.set(side * (1.72 + out * spread) - (foot[0] - home.x) * k, TOP + (home.y - TOP) * k, z - (foot[1] - home.z) * k);
    }
    const lampX = -1.72 - 0.42 * spread;
    light.uLampAt.value.set(lampX + 0.5, 2.45, -1);
    light.uLampTo.value.set(0.2, -2.45, 1.5).normalize();
    light.uLamp.value = roomy ? 34 : 0;
    // where things stand on the desk, and how far their shadows reach
    const feet = light.uFeet.value;
    feet[0].set(0, 0.1, 1.05, 0.55); // the laptop
    things.forEach(({ side, out, z, size }, i) => { feet[i + 1]?.set(side * (1.72 + out * spread), z, size * fit * 0.62, roomy ? 0.6 : 0); });
  };
  const animate = (now: number) => {
    mixer?.update(clamp((now - last) / 1000, 0, 0.1));
    last = now;
    const s = (now - sentAt) / 1000;
    if (button) button.position.y = buttonY - (s < 0.5 ? 0.08 * Math.sin(s / 0.5 * Math.PI) : 0);
    if (needle) needle.rotation.y = s < SENDING ? -1.1 * sstep(clamp(s / 0.4, 0, 1)) * (1 - sstep(clamp((s - 1.6) / 1.2, 0, 1))) : 0;
    light.uScreen.value = 2.2 + 5 * clamp(1 - s / 2.5, 0, 1);
  };
  const view: DeskView = {
    about: '',
    setSize: (cw, ch) => {
      if (cw === W && ch === H) return;
      W = cw; H = ch;
      resize();
    },
    render: (now, s, rest) => {
      if (s.w < 1 || s.h < 1) return;
      adapt(now, rest); // (counts every frame, drawn or not: it goes by how fast they come round)
      const layout = [s.x, s.y, s.w, s.h].map(v => v.toFixed(1)).join();
      // at rest only small things move (steam, leaves, the galaxy): every other frame is plenty for them
      odd = !odd;
      if (layout === laid && odd && now - sentAt > SENDING * 1000) return;
      if (layout !== laid) { laid = layout; lay(s); }
      animate(now);
      glow.render(scene, cam);
    },
    sent: now => { sentAt = now; },
    dispose: () => {
      eachMesh(scene, (mesh, m) => { mesh.geometry.dispose(); m.dispose(); });
      glow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
  const middle = (): Rect => { const sw = Math.min(600, W * 0.8); return { x: (W - sw) / 2, y: H * 0.25, w: sw, h: sw * 0.63 }; };
  await warmUp('desk', renderer, scene, cam, {
    small: () => {
      W = 96; H = 60;
      resize();
      lay({ x: 38, y: 15, w: 20, h: 13 });
    },
    frame: () => { glow.render(scene, cam); },
    real: () => {
      view.setSize(w, h);
      lay(middle());
      animate(performance.now());
      glow.render(scene, cam);
    },
    tune: async () => {
      const cost = await frameCost(renderer, () => { glow.render(scene, cam); });
      quality = fitQuality(cost, inTime(FRAME_MS)) ?? 0.5;
      view.about = verdict(cost, quality);
      resize();
      lay(middle());
      glow.render(scene, cam);
    },
  });
  return view;
}
