import * as THREE from 'three';
import shellUrl from '../assets/models/sun-shell.glbz?url';
import rocksUrl from '../assets/models/asteroids.glbz?url';
import probeUrl from '../assets/models/probe.glbz?url';
import moonUrl from '../assets/earth/moon_1024.jpg';
import giantUrl from '../assets/space/giant.webp';
import { Model, createGlow, eachMesh, fitQuality, layerRatio, loadModel, makeReflections, setLights, twin } from './models';
import { SPACE_FROM, SPACE_TO } from './legs';
import { turn } from './schedule';
import { fetchPicture, pictureTexture, uploadPicture } from './textures';
import { frameCost, makeRenderer, warmUp } from './warmup';

type V3 = [number, number, number];

/** the page's own solar-system camera, as the engine works it out for a point of the journey */
export interface SpaceFrame {
  p: number;
  now: number;
  cam: V3;
  look: V3;
  /** where the point looked at lies on screen, from the middle (CSS pixels) */
  offX: number;
  offY: number;
}

export interface SpaceView {
  /** what a frame of it cost here and how finely it is drawn because of that, in words (for the load report) */
  about: string;
  setSize: (w: number, h: number) => void;
  render: (f: SpaceFrame) => void;
  dispose: () => void;
}

/**
 * It is only ever flown through, and the galaxy, the sun and then Earth are drawn in the same frames. So it gets this
 * many pixels in all, however big the window, and this many ms of the graphics card's time in each frame.
 */
const PIXELS = 1.6e6, FRAME_MS = 5;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const seg = (p: number, a: number, b: number) => clamp((p - a) / (b - a), 0, 1);
const sstep = (t: number) => t * t * (3 - 2 * t);

/** a wide, faint ring in many fine bands, with one gap in it */
const ringPicture = () => {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 1;
  const g = c.getContext('2d');
  for (let i = 0; g && i < 512; i++) {
    const band = Math.abs(Math.sin(i * 0.11) * 0.5 + Math.sin(i * 0.037 + 2) * 0.5), gap = i > 300 && i < 326 ? 0.06 : 1;
    g.fillStyle = `rgba(214, 198, 210, ${(0.75 * band * gap * Math.min(1, i / 60) * Math.min(1, (512 - i) / 40)).toFixed(3)})`;
    g.fillRect(i, 0, 1, 1);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
};

/**
 * The solar system between the galaxy and Earth: a half-built shell round the sun, planets on their orbits, an
 * asteroid field to fly through and a probe. It shares the engine's camera and is lit from where the engine draws
 * the sun (sun.ts), so the two layers are one picture; Earth and the sun themselves only hide what is behind them.
 *
 * `w` x `h` is the size it will be shown at (CSS pixels). `progress` is told how far along it is: 0.2 once it is
 * built and only the graphics card's part is left, 1 when it is ready. The graphics card's part starts after `others`:
 * the journey has a plain sun and planets for whoever leaves before this is done.
 *
 * Throws when the card is too slow to draw it in passing (measured, once it is ready): those plain ones then stay.
 */
export async function createSpace(canvas: HTMLCanvasElement, w: number, h: number, earth: V3, others: Promise<unknown>, progress?: (done: number) => void): Promise<SpaceView> {
  const [shellModel, rocksModel, probeModel, rockPic, giantPic] = await Promise.all([
    loadModel(shellUrl), loadModel(rocksUrl), loadModel(probeUrl), fetchPicture(moonUrl), fetchPicture(giantUrl),
  ]);
  setLights(shellModel.root, 0.78, { cyan: 0.39 });
  setLights(rocksModel.root, 1.08, { cyan: 0.53 });
  setLights(probeModel.root, 1.08);
  await turn('space:build');
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(50, 1, 0.3, 1400);
  // the sun lights it, from the middle, and a trace of starlight
  scene.add(new THREE.PointLight(0xffe2bd, 4.4, 0, 0), new THREE.HemisphereLight(0x4a68a8, 0x141a2c, 0.36));

  const mixers: THREE.AnimationMixer[] = [];
  /** a model by its middle; `size` is its longest side, in the solar system's own units (the sun's radius is 1) */
  const place = ({ root, mixer }: Model, size: number) => {
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root), extent = box.getSize(new THREE.Vector3());
    root.position.sub(box.getCenter(new THREE.Vector3()));
    const g = new THREE.Group();
    g.add(root);
    g.scale.setScalar(size / Math.max(extent.x, extent.y, extent.z));
    if (mixer) mixers.push(mixer);
    scene.add(g);
    return g;
  };
  const shell = place(shellModel, 5.3), shellSize = shell.scale.x;
  const rocks = [place(twin(rocksModel), 5.2), place(rocksModel, 7)], probe = place(probeModel, 1.5);
  rocks[0].position.set(-6.6, 3.1, 15.5);
  rocks[1].position.set(9.4, 3.4, 9.2);
  probe.position.set(2.6, 2.9, 15.6);
  await turn('space:planets');

  // a rust-coloured world close in and an icy one further out (our Moon's rock, in their own colours), and a ringed giant
  const rockMap = pictureTexture(THREE, rockPic, true), giantMap = pictureTexture(THREE, giantPic, true), ringMap = ringPicture();
  const rocky = (radius: number, color: number) => new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 32), new THREE.MeshStandardMaterial({ map: rockMap, color, roughness: 1, bumpMap: rockMap, bumpScale: 1.4 }));
  const ember = rocky(0.56, 0xff9a5c), frost = rocky(1.9, 0xa9d8ff);
  const giant = new THREE.Mesh(new THREE.SphereGeometry(4.2, 64, 48), new THREE.MeshStandardMaterial({ map: giantMap, roughness: 1 }));
  const INNER = 5.6, OUTER = 9.4, ringGeo = new THREE.RingGeometry(INNER, OUTER, 128, 1);
  const at = ringGeo.attributes.position, uv = ringGeo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (Math.hypot(at.getX(i), at.getY(i)) - INNER) / (OUTER - INNER), 0.5);
  const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ map: ringMap, transparent: true, side: THREE.DoubleSide, depthWrite: false, color: 0x9a92a8 }));
  ring.rotation.x = -Math.PI / 2;
  const ringed = new THREE.Group();
  ringed.add(giant, ring);
  ringed.position.set(25, 1.5, -31);
  ringed.rotation.set(0.32, 0, -0.3);
  frost.position.set(-15, 0, -17.4);
  const planets = [ember, frost, ringed];
  scene.add(...planets);

  // drawn by other layers: here they only hide what is behind them
  const mask = new THREE.MeshBasicMaterial({ colorWrite: false }), ball = new THREE.SphereGeometry(1, 40, 28);
  const sunMask = new THREE.Mesh(ball, mask), earthMask = new THREE.Mesh(ball, mask);
  sunMask.scale.setScalar(0.985);
  earthMask.scale.setScalar(0.448);
  earthMask.position.set(...earth);
  sunMask.renderOrder = earthMask.renderOrder = -1;
  scene.add(sunMask, earthMask);

  // The shell is only part built, and its open side always faces the visitor (a little off centre, so it reads as
  // a shell): the sun inside is what they came to see. GAP is the way out of it, in the model's own directions
  const GAP = new THREE.Vector3(0.55, 0.22, 0.6).normalize();
  const FACING = new THREE.Quaternion().setFromUnitVectors(GAP, new THREE.Vector3(-0.46, 0.2, 1).normalize());

  progress?.(0.2);
  await others;
  // ---- from here on it is the graphics card's work, which waits for a still picture (warmup.ts) ----
  const renderer = await makeRenderer('space', () => {
    const r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false }); // MSAA lives in the glow's buffer
    r.setClearColor(0, 0);
    r.outputColorSpace = THREE.LinearSRGBColorSpace;
    return r;
  });
  const glow = createGlow(renderer, 0.42, true);

  let W = 0, H = 0, quality: number | null = 1, cost = 0, shown = true, last = 0;
  const tooSlow = () => quality === null;
  const resize = () => {
    const ratio = layerRatio(W, H, 1.5, PIXELS) * (quality ?? 0.5);
    renderer.setPixelRatio(ratio);
    renderer.setSize(W, H, false);
    glow.setSize(Math.round(W * ratio), Math.round(H * ratio));
  };
  const show = (on: boolean) => {
    if (on === shown) return;
    shown = on;
    canvas.style.display = on ? 'block' : 'none';
  };
  const pose = ({ p, now, cam: eye, look, offX, offY }: SpaceFrame) => {
    const t = now / 1000, dt = clamp((now - last) / 1000, 0, 0.1), born = Math.max(0.001, seg(p, SPACE_FROM, 0.27));
    last = now;
    cam.position.set(...eye);
    cam.lookAt(...look);
    cam.aspect = W / H;
    cam.setViewOffset(W, H, -offX, -offY, W, H);
    mixers.forEach(m => { m.update(dt); });
    shell.up.set(0, 1, 0);
    shell.lookAt(cam.position);
    shell.quaternion.multiply(FACING);
    shell.rotateOnAxis(GAP, Math.sin(t * 0.12) * 0.05);
    // (it draws in as the camera turns to Earth, so no edge of it is left in the corner of the services)
    shell.scale.setScalar(shellSize * born * (1 - 0.42 * sstep(seg(p, 0.43, SPACE_TO))));
    planets.forEach(b => { b.scale.setScalar(born); });
    const th = 3.5 + t * 0.02;
    ember.position.set(Math.cos(th) * 4.2, 0, Math.sin(th) * 4.2);
    ember.rotation.y = frost.rotation.y = t * 0.06;
    giant.rotation.y = t * 0.03;
    rocks[0].rotation.set(0.1, 0.5 + t * 0.01, 0.15);
    rocks[1].rotation.set(-0.15, 2.2 + t * 0.008, -0.1);
    probe.rotation.set(0.3, -0.7 + t * 0.02, 0.25);
  };
  const view: SpaceView = {
    about: '',
    setSize: (cw, ch) => {
      if (cw === W && ch === H) return;
      W = cw; H = ch;
      resize();
    },
    render: f => {
      show(f.p > SPACE_FROM && f.p < SPACE_TO);
      if (!shown) return;
      pose(f);
      glow.render(scene, cam);
    },
    dispose: () => {
      eachMesh(scene, (mesh, m) => { mesh.geometry.dispose(); m.dispose(); });
      [rockMap, giantMap, ringMap].forEach(t => { t.dispose(); });
      scene.environment?.dispose();
      glow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
  // everything in front of the camera at once, for the staged draws
  const all: SpaceFrame = { p: 0.31, now: 0, cam: [0, 6, 22], look: [0, 0, 0], offX: 0, offY: 0 };
  await warmUp('space', renderer, scene, cam, {
    small: () => {
      scene.environment = makeReflections(renderer, new THREE.Color(0.006, 0.009, 0.018), [
        { at: [-3.5, 1.4, -4], w: 2.2, h: 2.2, colour: '#FFE2BD', k: 9 },
        { at: [3, -3, -2], w: 5, h: 5, colour: '#3C86E0', k: 0.9 },
        { at: [1, 5, 2], w: 3, h: 3, colour: '#8FB4FF', k: 0.5 },
      ]);
      scene.environmentIntensity = 0.75;
      W = 96; H = 60;
      resize();
      pose(all);
    },
    frame: () => { glow.render(scene, cam); },
    uploads: [
      () => { uploadPicture(renderer, rockMap, rockPic); },
      () => { uploadPicture(renderer, giantMap, giantPic); },
    ],
    progress: done => { progress?.(0.2 + 0.8 * done); },
    real: () => {
      view.setSize(w, h);
      pose(all);
      const draw = () => { glow.render(scene, cam); };
      draw();
      // How much this card can take is found out here, behind the loader. The flight past it is over in two or three
      // seconds: too short to notice there that it runs slow, and changing its size on the way is a stutter itself
      cost = frameCost(renderer, draw);
      quality = fitQuality(cost, FRAME_MS);
      if (quality !== null && quality < 1) {
        resize();
        draw();
      }
      show(false);
    },
  });
  if (tooSlow()) {
    view.dispose();
    throw new Error(`too slow to draw here (${cost.toFixed(1)} ms a frame)`);
  }
  view.about = `${cost.toFixed(1)} ms a frame, drawn at ${String(Math.round((quality ?? 1) * 100))}% of its size`;
  return view;
}
