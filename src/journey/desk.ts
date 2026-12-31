import * as THREE from 'three';
import deskUrl from '../assets/models/desk.glbz?url';
import laptopUrl from '../assets/models/laptop.glbz?url';
import { Lit, adaptive, createGlow, eachMesh, layerRatio, loadModel, makeReflections, setLights } from './models';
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
 * The desk the journey ends at. The camera looks square on to the laptop's lid, and every frame it is placed so
 * that the lid's panel covers the page's own terminal to the pixel: what people read, type into and copy from is
 * still the page. A phone has room for the laptop alone, and downloads only that.
 *
 * `w` x `h` is the size it will be shown at (CSS pixels).
 */
export async function createDesk(canvas: HTMLCanvasElement, w: number, h: number): Promise<DeskView> {
  const phone = w < 760;
  const { root, mixer } = await loadModel(phone ? laptopUrl : deskUrl, () => turn('desk:read'));
  await turn('desk:build');
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(FOV, 1, 0.5, 60);
  scene.add(root);
  // a dark room: the warm lamp, the light of the screen, and a little from the window behind and from the front
  const lamp = new THREE.SpotLight(0xffc98a, 34, 14, 0.92, 0.75, 2), screenLight = new THREE.PointLight(0x35c8e6, 2.2, 6, 2);
  const back = new THREE.DirectionalLight(0x6f97e0, 0.35), front = new THREE.DirectionalLight(0xbdd2ff, 0.5);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(1024, 1024);
  lamp.shadow.radius = 5;
  lamp.shadow.bias = -0.0006;
  lamp.shadow.normalBias = 0.02;
  screenLight.position.set(0, 0.9, 0.35);
  back.position.set(2, 4, -6);
  front.position.set(1.5, 3, 6);
  scene.add(lamp, lamp.target, screenLight, back, front);

  // the cyan trim is off: the links under the laptop are cyan too
  setLights(root, 0.6, { cyan: 0, enamel: 0.09, amber: 0.23, mint: 0.23, cyandim: 0.23, violet: 0.37, warm: 0.37, holo3: 0.38, cool: 0.96, sun: 0.96 });
  eachMesh(root, (mesh, m) => {
    mesh.receiveShadow = true;
    mesh.castShadow = !m.transparent;
    if (m.name === 'night') m.color.setRGB(0.012, 0.017, 0.028);
    if (m.name === 'hull') m.color.setRGB(0.04, 0.052, 0.076);
    // (the screen is only dark: a reflection in it would lie right behind the words)
    if (m.name === 'screen') mesh.material = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.005, 0.011, 0.021) });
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
  const panel = find('screen'), base = find('base'), button = find('button'), needle = find('needle');
  if (!panel || !base) throw new Error('the laptop is missing its screen or its base');
  const buttonY = button?.position.y ?? 0, baseZ = base.position.z;
  const things = THINGS.flatMap(t => {
    const ob = find(t.name);
    return ob ? [{ ...t, ob, home: ob.position.clone(), own: ob.scale.x }] : [];
  });

  // ---- from here on it is the graphics card's work (warmup.ts) ----
  const renderer = await makeRenderer('desk', () => {
    const r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false }); // MSAA lives in the glow's buffer
    r.setClearColor(0, 0);
    r.outputColorSpace = THREE.LinearSRGBColorSpace;
    r.shadowMap.enabled = !phone;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.shadowMap.autoUpdate = false; // (nothing here throws a different shadow until the layout changes)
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
    lamp.position.set(lampX + 0.5, 2.45, -1);
    lamp.target.position.set(lampX + 0.7, 0, 0.5);
    lamp.intensity = roomy ? 34 : 0;
    renderer.shadowMap.needsUpdate = true;
  };
  const animate = (now: number) => {
    mixer?.update(clamp((now - last) / 1000, 0, 0.1));
    last = now;
    const s = (now - sentAt) / 1000;
    if (button) button.position.y = buttonY - (s < 0.5 ? 0.08 * Math.sin(s / 0.5 * Math.PI) : 0);
    if (needle) needle.rotation.y = s < SENDING ? -1.1 * sstep(clamp(s / 0.4, 0, 1)) * (1 - sstep(clamp((s - 1.6) / 1.2, 0, 1))) : 0;
    screenLight.intensity = 2.2 + 5 * clamp(1 - s / 2.5, 0, 1);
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
      lamp.dispose();
      scene.environment?.dispose();
      glow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
  const middle = (): Rect => { const sw = Math.min(600, W * 0.8); return { x: (W - sw) / 2, y: H * 0.25, w: sw, h: sw * 0.63 }; };
  await warmUp('desk', renderer, scene, cam, {
    small: () => {
      scene.environment = makeReflections(renderer, new THREE.Color(0.012, 0.017, 0.03), [
        { at: [0, 2.6, -5], w: 9, h: 2, colour: '#5C86C8', k: 1.1 },
        { at: [-3, 3.6, -1], w: 1.4, h: 1.4, colour: '#FFD29A', k: 7 },
        { at: [4.6, 2.4, 2], w: 2, h: 3, colour: '#8FB4FF', k: 0.8 },
        { at: [-4.6, 1.6, 3], w: 2, h: 3, colour: '#8FB4FF', k: 0.5 },
      ]);
      scene.environmentIntensity = 0.62;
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
