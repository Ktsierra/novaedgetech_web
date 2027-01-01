import type * as T from 'three';
import { FLAT, Front, Lane, PLAZA, PlanOpts, QUAY_TOP, QUAY_W, RAMP_OUT, RIVER_W, Roof, X_MAX, X_MIN, Z_FAR, Z_NEAR, deckHeight, planBridges, planBuildings, planDriveLamps, planLanes, planStreetLamps, planTrees, rng } from './cityplan';
import * as glsl from './cityshaders';
import { turn } from './schedule';

type Three = typeof import('three');
type V3 = [number, number, number];

/**
 * The city along the river the camera flies down, by the visitor's own time of day: towers with rooms behind
 * their glass, roads with cars on them, street lamps, trees, bridges, a river that mirrors it all, and the network
 * layer (light running along thin lines from the tower to the rooftops). Nothing is downloaded for it: cityplan.ts
 * says where things stand, cityshaders.ts how they look, and this file puts the two together in a dozen draws.
 */
export interface CityOpts extends PlanOpts {
  /** the river's centre line in GLSL (`float pathX(float z)`): the same curve as `pathX` */
  pathGlsl: string;
  /** the lit window the journey flies into */
  win: glsl.TowerWindow;
  fog: T.Fog;
}

export interface City {
  /** the sheet of rooms behind the lit windows: blank until it is given its picture */
  rooms: T.Texture;
  objects: T.Object3D[];
  /** red beacons on the tallest roofs (x, y, z triplets) */
  beacons: number[];
  /**
   * key light direction + colour·intensity, hemisphere sky / ground colour·intensity, 0 (day) .. 1 (night), raw
   * sky colour mirrored by glass in daylight
   */
  setLight: (keyDir: T.Vector3, key: T.Color, sky: T.Color, ground: T.Color, night: number, skyRaw: T.Vector3) => void;
  /** for a graphics card that can't keep up: a coarser mirror in the river, and no rooms behind the windows */
  simplify: () => void;
  update: (t: number, cam: T.Vector3) => void;
  /** drawing-buffer size, and the size the river's reflection is made for */
  setSize: (w: number, h: number, baseW: number, baseH: number) => void;
  dispose: () => void;
}

const WATER_Y = 0.08;
const STONE: V3 = [0.17, 0.165, 0.16], STEEL: V3 = [0.12, 0.13, 0.145], TAR: V3 = [0.085, 0.088, 0.095], DARK: V3 = [0, 0, 0];
const CYAN: V3 = [0, 0.78, 0.92], WARM: V3 = [0.95, 0.7, 0.42], LAMP: V3 = [1.25, 1.02, 0.74];
const PAINTS: V3[] = [[0.32, 0.33, 0.35], [0.05, 0.055, 0.065], [0.55, 0.56, 0.58], [0.09, 0.1, 0.12], [0.26, 0.04, 0.04], [0.05, 0.1, 0.2], [0.5, 0.36, 0.06], [0.16, 0.17, 0.18]];

/** the river's mirror, from three's examples (a wait for the network: asked for when the scene starts) */
export const cityHelpers = () => import('three/examples/jsm/objects/Reflector.js');

const step01 = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** collects coloured, flat-shaded faces into one mesh; `em` is light of their own */
const solid = () => {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], glow: number[] = [];
  const quad = (a: V3, b: V3, c: V3, d: V3, n: V3, colour: V3, em: V3 = DARK) => {
    for (const p of [a, b, c, a, c, d]) {
      pos.push(...p); nor.push(...n); col.push(...colour); glow.push(...em);
    }
  };
  /** a box standing on y */
  const block = (x: number, y: number, z: number, w: number, h: number, d: number, colour: V3, em: V3 = DARK) => {
    const x0 = x - w / 2, x1 = x + w / 2, y1 = y + h, z0 = z - d / 2, z1 = z + d / 2;
    quad([x0, y, z1], [x1, y, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], colour, em);
    quad([x1, y, z0], [x0, y, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], colour, em);
    quad([x1, y, z1], [x1, y, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], colour, em);
    quad([x0, y, z0], [x0, y, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], colour, em);
    quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], colour, em);
    quad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], [0, -1, 0], colour, em);
  };
  const fill = (THREE: Three, g: T.BufferGeometry) => {
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('aEm', new THREE.Float32BufferAttribute(glow, 3));
    return g;
  };
  return { quad, block, fill };
};
type Solid = ReturnType<typeof solid>;

/** both banks, on exactly the water's curve: a walk, the wall down into the water, a rail and a line of light */
const buildQuays = (s: Solid, { pathX, riverEnd }: CityOpts) => {
  const end = riverEnd - 3, outer = RIVER_W + QUAY_W, WET: V3 = [0.17, 0.165, 0.16];
  for (const side of [-1, 1]) {
    for (let z = Z_NEAR; z > end; z -= 3) {
      const z2 = Math.max(end, z - 3), c1 = pathX(z), c2 = pathX(z2);
      /** a strip from (dx, y) to (dx', y') that follows the bank */
      const strip = (d1: number, y1: number, d2: number, y2: number, n: V3, colour: V3, em?: V3) => {
        s.quad([c1 + side * d1, y1, z], [c1 + side * d2, y2, z], [c2 + side * d2, y2, z2], [c2 + side * d1, y1, z2], n, colour, em);
      };
      strip(RIVER_W, QUAY_TOP, outer, QUAY_TOP, [0, 1, 0], STONE);
      strip(RIVER_W, -0.2, RIVER_W, QUAY_TOP, [-side, 0, 0], WET);
      strip(outer, QUAY_TOP, outer, 0, [side, 0, 0], STONE);
      strip(RIVER_W - 0.03, 0.5, RIVER_W - 0.03, 0.57, [-side, 0, 0], DARK, CYAN);
      for (const y of [1, 1.24]) strip(RIVER_W + 0.2, y, RIVER_W + 0.2, y + 0.04, [-side, 0, 0], STEEL);
      s.block(c1 + side * (RIVER_W + 0.2), QUAY_TOP, z, 0.05, 0.58, 0.05, STEEL);
    }
  }
  // the end of the basin, before the tower
  const c = pathX(end);
  s.quad([c - outer, QUAY_TOP, end], [c + outer, QUAY_TOP, end], [c + outer, QUAY_TOP, end - QUAY_W], [c - outer, QUAY_TOP, end - QUAY_W], [0, 1, 0], STONE);
  s.quad([c - outer, -0.2, end], [c + outer, -0.2, end], [c + outer, QUAY_TOP, end], [c - outer, QUAY_TOP, end], [0, 0, 1], WET);
  s.quad([c - outer, 0.5, end + 0.03], [c + outer, 0.5, end + 0.03], [c + outer, 0.57, end + 0.03], [c - outer, 0.57, end + 0.03], [0, 0, 1], DARK, CYAN);
};

/** a bridge: a road that climbs from the street, over the drive and the river, and down again */
const buildBridge = (s: Solid, c: number, z: number) => {
  const HALF = 1.75;
  for (let x = -RAMP_OUT; x < RAMP_OUT; x += 2) {
    const a = c + x, b = a + 2, y1 = deckHeight(x) + 0.06, y2 = deckHeight(x + 2) + 0.06;
    const u1 = Math.max(-0.1, y1 - 0.42), u2 = Math.max(-0.1, y2 - 0.42); // its underside
    s.quad([a, y1, z + HALF], [b, y2, z + HALF], [b, y2, z - HALF], [a, y1, z - HALF], [0, 1, 0], TAR);
    s.quad([a, u1, z - HALF], [b, u2, z - HALF], [b, u2, z + HALF], [a, u1, z + HALF], [0, -1, 0], [0.13, 0.13, 0.135]);
    for (const side of [-1, 1]) {
      const zz = z + side * HALF, n: V3 = [0, 0, side];
      s.quad([a, u1, zz], [b, u2, zz], [b, y2 + 0.1, zz], [a, y1 + 0.1, zz], n, STONE);
      s.quad([a, y1 + 0.56, zz], [b, y2 + 0.56, zz], [b, y2 + 0.6, zz], [a, y1 + 0.6, zz], n, STEEL);
      s.block(a, y1, zz, 0.05, 0.6, 0.05, STEEL);
      // lit from below where it crosses the water
      const z3 = zz + side * 0.02;
      if (Math.abs(x) < 12) s.quad([a, u1 + 0.03, z3], [b, u2 + 0.03, z3], [b, u2 + 0.09, z3], [a, u1 + 0.09, z3], n, DARK, WARM);
    }
  }
  for (const side of [-1, 1]) s.block(c + side * (RIVER_W + 0.7), 0, z, 0.9, deckHeight(RIVER_W) - 0.35, 2.6, STONE);
};

/** one tree, planted many times: a trunk, and leaves on five rounded clumps with gaps between them */
const buildTree = (s: Solid, leaves: number) => {
  const r = rng(5);
  s.block(0, 0, 0, 0.12, 1.7, 0.12, [0.1, 0.08, 0.06]);
  const clumps = Array.from({ length: 5 }, (_, i) => {
    const a = i * 1.257 + r(), out = i ? 0.5 : 0;
    return [Math.cos(a) * out, 2.25 + (i ? r() * 0.45 : 0.55), Math.sin(a) * out, 0.55 + r() * 0.2];
  });
  for (let i = 0; i < leaves; i++) {
    const [cx, cy, cz, size] = clumps[i % 5];
    const up = r() * 2 - 1, a = r() * 6.283, q = Math.sqrt(1 - up * up), n: V3 = [Math.cos(a) * q, up, Math.sin(a) * q];
    const d = size * (0.72 + r() * 0.36), o: V3 = [cx + n[0] * d, cy + n[1] * d * 0.8, cz + n[2] * d];
    // a leaf (a small spray of them, at this size) turned any way
    const e = 0.13 + r() * 0.12, t = r() * 6.283, A: V3 = [Math.cos(t), (r() - 0.5) * 1.2, Math.sin(t)], B: V3 = [-Math.sin(t) * 0.6, 0.8, Math.cos(t) * 0.6];
    const at = (u: number, v: number): V3 => [o[0] + (A[0] * u + B[0] * v) * e, o[1] + (A[1] * u + B[1] * v) * e, o[2] + (A[2] * u + B[2] * v) * e];
    const k = 0.75 + r() * 0.7;
    s.quad(at(-1, 0), at(0, -0.7), at(1, 0), at(0, 0.8), n, [0.11 * k, 0.15 * k, 0.065 * k]);
  }
};

/** a car's shape, back to front: z, half its width, sill, waistline, half the width of its top, the top */
const NEAR_CAR = [
  [-1.17, 0.38, 0.24, 0.44, 0.34, 0.46], [-1.08, 0.455, 0.15, 0.51, 0.4, 0.545], [-0.74, 0.485, 0.12, 0.55, 0.41, 0.6],
  [-0.36, 0.49, 0.12, 0.555, 0.335, 0.775], [-0.05, 0.49, 0.12, 0.55, 0.34, 0.8], [0.22, 0.49, 0.12, 0.54, 0.335, 0.775],
  [0.62, 0.485, 0.12, 0.52, 0.42, 0.56], [0.98, 0.465, 0.14, 0.45, 0.4, 0.49], [1.12, 0.41, 0.17, 0.4, 0.35, 0.43], [1.17, 0.34, 0.22, 0.34, 0.3, 0.37],
];
const FAR_CAR = [
  [-1.15, 0.44, 0.15, 0.5, 0.4, 0.52], [-0.7, 0.48, 0.12, 0.55, 0.4, 0.59], [-0.35, 0.48, 0.12, 0.55, 0.34, 0.78],
  [0.22, 0.48, 0.12, 0.54, 0.34, 0.78], [0.62, 0.48, 0.12, 0.52, 0.42, 0.56], [1.15, 0.42, 0.18, 0.4, 0.36, 0.42],
];

/** `near`: rounder, with wheels, for the drives beside the river; the other streets are too far off for that */
const buildCar = (near: boolean) => {
  const pos: number[] = [], nor: number[] = [], part: number[] = [];
  const tri = (a: V3, b: V3, c: V3, kind: number) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(n[0], n[1], n[2]) || 1;
    for (const p of [a, b, c]) { pos.push(...p); nor.push(n[0] / l, n[1] / l, n[2] / l); part.push(kind); }
  };
  const quad = (a: V3, b: V3, c: V3, d: V3, kind: number) => { tri(a, b, c, kind); tri(a, c, d, kind); };
  const shape = near ? NEAR_CAR : FAR_CAR, last = shape.length - 1;
  const ring = ([z, w, sill, waist, tw, top]: number[]): V3[] => [[-w, sill, z], [-w, waist, z], [-tw, top, z], [tw, top, z], [w, waist, z], [w, sill, z]];
  const cabin = ([, , , waist, , top]: number[]) => top - waist > 0.12;
  for (let i = 0; i < last; i++) {
    const A = ring(shape[i]), B = ring(shape[i + 1]), glazed = cabin(shape[i]) || cabin(shape[i + 1]);
    const roof = shape[i][5] > 0.7 && shape[i + 1][5] > 0.7;
    for (let j = 0; j < 5; j++) {
      const flank = j === 0 || j === 4;
      quad(B[j], B[j + 1], A[j + 1], A[j], flank || !glazed || (j === 2 && roof) ? glsl.PAINT : glsl.GLASS);
    }
  }
  const A = ring(shape[0]), B = ring(shape[last]);
  quad(A[0], A[1], A[4], A[5], glsl.PAINT);
  quad(A[1], A[2], A[3], A[4], glsl.PAINT);
  quad(B[5], B[4], B[1], B[0], glsl.TYRE); // (the grille)
  quad(B[4], B[3], B[2], B[1], glsl.PAINT);
  const [h0, h1, hz] = near ? [0.355, 0.41, 1.155] : [0.3, 0.4, 1.17], [t0, t1, tz] = near ? [0.4, 0.465, -1.16] : [0.38, 0.47, -1.17];
  for (const side of [-1, 1]) {
    const [x1, x2] = side > 0 ? [0.17, 0.36] : [-0.36, -0.17];
    quad([x1, h0, hz + 0.02], [x2, h0, hz + 0.01], [x2, h1, hz - 0.03], [x1, h1, hz - 0.02], glsl.HEADLIGHT);
    quad([x2, t0, tz - 0.005], [x1, t0, tz - 0.02], [x1, t1, tz - 0.02], [x2, t1, tz - 0.005], glsl.TAILLIGHT);
    if (!near) continue;
    const R = 0.165, x = side * 0.497, SIDES = 12;
    for (const wz of [-0.72, 0.73]) {
      const rim = (i: number, r: number, at: number): V3 => {
        const a = i / SIDES * Math.PI * 2;
        return [at, R + Math.sin(a) * r, wz + Math.cos(a) * r];
      };
      for (let k = 0; k < SIDES; k++) {
        const [i, j] = side > 0 ? [k, k + 1] : [k + 1, k], face = x + side * 0.004; // (wound to face outward on both sides)
        quad(rim(i, R, x), rim(i, R * 0.6, face), rim(j, R * 0.6, face), rim(j, R, x), glsl.TYRE);
        tri(rim(i, R * 0.6, face), [face, R, wz], rim(j, R * 0.6, face), glsl.HUB);
        quad(rim(i, R, x), rim(j, R, x), rim(j, R, side * 0.36), rim(i, R, side * 0.36), glsl.TYRE);
      }
    }
  }
  if (near) quad([0.17, 0.42, -1.178], [-0.17, 0.42, -1.178], [-0.17, 0.435, -1.178], [0.17, 0.435, -1.178], glsl.TAILLIGHT);
  return { pos, nor, part };
};

/** the cars of a set of lanes: which lane each is on, where it starts, and its paint */
const fillLanes = (lanes: Lane[]) => {
  const r = rng(79), line: number[] = [], motion: number[] = [], paint: number[] = [];
  for (const l of lanes) {
    const length = l.to - l.from, n = Math.floor(length / l.gap);
    for (let i = 0; i < n; i++) {
      if (r() < 0.2) continue; // a gap in the traffic
      line.push(l.axis, l.fixed, l.from, l.to);
      motion.push(l.speed, (i + r() * 0.55) / n * length, 0.06, l.kind);
      paint.push(...PAINTS[Math.floor(r() * PAINTS.length)]);
    }
  }
  return { line, motion, paint, count: paint.length / 3 };
};

interface Poster { ratio: number; draw: (g: CanvasRenderingContext2D, w: number, h: number) => void }
/** the two screens on the fronts of buildings */
const YOURS: Poster = {
  ratio: 0.62,
  draw: (g, w, h) => {
    const bg = g.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#062534'); bg.addColorStop(1, '#0a4a5c');
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.font = '700 78px Unbounded, Arial, sans-serif';
    g.fillStyle = '#eafcff'; g.fillText('Your project', 30, h * 0.46, w - 60);
    g.fillStyle = '#00e5ff'; g.fillText('here', 30, h * 0.76);
  },
};
const OURS: Poster = {
  ratio: 1.25,
  draw: (g, w, h) => {
    g.fillStyle = '#04141d'; g.fillRect(0, 0, w, h);
    g.translate(w / 2, h * 0.42);
    g.strokeStyle = '#00e5ff'; g.lineWidth = 16;
    g.beginPath();
    for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + i * Math.PI / 3; g.lineTo(Math.cos(a) * 140, Math.sin(a) * 140); }
    g.closePath(); g.stroke();
    g.fillStyle = '#eafcff'; g.textAlign = 'center';
    g.font = '800 150px Unbounded, Arial, sans-serif'; g.fillText('N', 0, 54);
    g.font = '600 46px Unbounded, Arial, sans-serif'; g.fillText('NovaEdge', 0, h * 0.4);
  },
};

export async function buildCity(THREE: Three, o: CityOpts, helpers = cityHelpers()): Promise<City> {
  const { Reflector } = await helpers;
  const { pathX, riverEnd, mobile } = o;
  const F32 = THREE.Float32BufferAttribute, I32 = THREE.InstancedBufferAttribute;
  const trash: { dispose: () => void }[] = [];
  const keep = <D extends { dispose: () => void }>(d: D) => { trash.push(d); return d; };
  /** a mesh that is always in view, drawn where its shader puts it */
  const show = <O extends T.Object3D>(ob: O) => { ob.frustumCulled = false; return ob; };

  const noise = keep(new THREE.DataTexture(glsl.noisePixels(), 256, 256, THREE.RedFormat));
  noise.wrapS = noise.wrapT = THREE.RepeatWrapping;
  noise.magFilter = noise.minFilter = THREE.LinearFilter;
  noise.needsUpdate = true;
  // (plain dark until the picture is here: the lights are on, but there is nothing to see inside yet)
  const rooms = keep(new THREE.Texture());
  rooms.minFilter = THREE.LinearFilter;
  rooms.generateMipmaps = false;
  // shared by every shader here (the fog's colour converted to the display values they work in)
  const fogRaw = new THREE.Color();
  const U = {
    uTime: { value: 0 }, uNight: { value: 1 }, uCam: { value: new THREE.Vector3() }, uTower: { value: new THREE.Vector3(o.tower.x, o.tower.base, o.tower.z) },
    uFogCol: { value: fogRaw }, uFogNear: { value: o.fog.near }, uFogFar: { value: o.fog.far },
    uKeyDir: { value: new THREE.Vector3(0, 1, 0) }, uKey: { value: new THREE.Color() }, uSky: { value: new THREE.Color() }, uGnd: { value: new THREE.Color() },
    uSkyRefl: { value: new THREE.Vector3() }, uScale: { value: 400 }, uRooms: { value: 1 }, uNoise: { value: noise }, uRoomSheet: { value: rooms },
  };
  const shared = glsl.common(o.pathGlsl);
  const material = (vertexShader: string, fragmentShader: string, more: T.ShaderMaterialParameters = {}) =>
    keep(new THREE.ShaderMaterial({ uniforms: U, vertexShader, fragmentShader, ...more }));
  const LIGHT = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };

  // ---------- buildings: every one is a few boxes, all drawn together; the facade is worked out per pixel ----------
  await turn('city:buildings'); // (the city is laid out in pieces that take turns with the page's frames: schedule.ts)
  const { boxes, roofs, fronts, hub } = planBuildings(o);
  await turn('city:buildings sort');
  // nearest first (the camera looks down the river toward -z), so the depth test skips hidden facades instead of
  // shading them: the city overlaps itself a lot
  const order = Array.from({ length: boxes.info.length / 3 }, (_, i) => i).sort((i, j) => boxes.pos[j * 3 + 2] - boxes.pos[i * 3 + 2]);
  const sorted = (from: number[]) => {
    const out = new Float32Array(from.length);
    order.forEach((i, at) => { for (let k = 0; k < 3; k++) out[at * 3 + k] = from[i * 3 + k]; });
    return new I32(out, 3);
  };
  const box = keep(new THREE.BoxGeometry(1, 1, 1)), faces = [...(box.index?.array ?? [])];
  const attributes = { aPos: sorted(boxes.pos), aSize: sorted(boxes.size), aInfo: sorted(boxes.info) };
  // (a box's faces, six corners each: right, left, top, bottom, front, back)
  const SIDES = [...faces.slice(0, 12), ...faces.slice(24)], TOP = faces.slice(12, 18);
  const wallMat = material(glsl.buildingVertex, glsl.wallFragment(shared, o.win)), roofMat = material(glsl.buildingVertex, glsl.roofFragment(shared));
  /** the boxes of some kinds, or only some of their faces. (kind 1: plant rooms and units, which are all roof) */
  const buildings = ([[wallMat, SIDES, false], [roofMat, TOP, false], [roofMat, faces, true]] as const).map(([mat, index, plant]) => {
    const info = attributes.aInfo, picked = order.map((_, at) => at).filter(at => (info.getY(at) === 1) === plant);
    const g = keep(new THREE.InstancedBufferGeometry());
    g.setIndex([...index]);
    g.setAttribute('position', box.getAttribute('position'));
    g.setAttribute('normal', box.getAttribute('normal'));
    for (const [name, all] of Object.entries(attributes)) {
      const own = new Float32Array(picked.length * 3);
      picked.forEach((from, to) => { for (let k = 0; k < 3; k++) own[to * 3 + k] = all.array[from * 3 + k]; });
      g.setAttribute(name, new I32(own, 3));
    }
    g.instanceCount = picked.length;
    return show(new THREE.Mesh(g, mat));
  });

  // ---------- the ground ----------
  await turn('city:ground plan');
  const groundGeo = keep(new THREE.PlaneGeometry(X_MAX - X_MIN, Z_NEAR - Z_FAR));
  groundGeo.rotateX(-Math.PI / 2);
  groundGeo.translate(0, 0.05, (Z_NEAR + Z_FAR) / 2);
  const ground = show(new THREE.Mesh(groundGeo, material(glsl.groundVertex, glsl.groundFragment(shared, riverEnd), { polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })));

  // ---------- the solid things along the river, in one mesh; the trees in another ----------
  const bridges = planBridges(o), posts = planDriveLamps(o, bridges);
  const works = solid();
  buildQuays(works, o);
  await turn('city:bridges');
  for (const z of bridges) buildBridge(works, pathX(z), z);
  const lampPos: number[] = [], lampPost: number[] = [];
  for (const { x, z, side } of posts) { // a post with an arm over the road
    const head = x - side * 1.5;
    works.block(x, 0, z, 0.11, 3.7, 0.11, STEEL);
    works.block(x - side * 0.85, 3.66, z, 1.7, 0.07, 0.08, STEEL);
    works.block(head, 3.58, z, 0.5, 0.07, 0.2, [0.1, 0.1, 0.1], LAMP);
    lampPos.push(head, 3.55, z); lampPost.push(1);
  }
  const solidMat = material(glsl.solidVertex, glsl.solidFragment(shared), { side: THREE.DoubleSide });
  const bankGeo = keep(new THREE.InstancedBufferGeometry());
  works.fill(THREE, bankGeo);
  bankGeo.setAttribute('aAt', new I32(new Float32Array([0, 0, 1, 0]), 4)); // (one of it, where it is)
  bankGeo.instanceCount = 1;
  const banks = show(new THREE.Mesh(bankGeo, solidMat));
  await turn('city:trees');
  const tree = solid(), planted = planTrees(o, bridges);
  buildTree(tree, mobile ? 40 : 120);
  const treeGeo = keep(new THREE.InstancedBufferGeometry());
  tree.fill(THREE, treeGeo);
  treeGeo.setAttribute('aAt', new I32(new Float32Array(planted), 4));
  treeGeo.instanceCount = planted.length / 4;
  const trees = show(new THREE.Mesh(treeGeo, solidMat));

  // ---------- traffic: the cars, and the light they throw on the road ----------
  await turn('city:traffic');
  const lanes = planLanes(o, bridges), traffic: T.Object3D[] = [];
  const carMat = material(glsl.carVertex(shared), glsl.carFragment(shared));
  const beamMat = material(glsl.beamVertex(shared), glsl.beamFragment(shared), { ...LIGHT, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
  const pool = keep(new THREE.PlaneGeometry(3.4, 11));
  pool.rotateX(-Math.PI / 2);
  pool.translate(0, 0, 2.4);
  const fleets = [fillLanes(lanes.drives), fillLanes(lanes.streets)], all = fleets[0].count + fleets[1].count;
  // where every car is (x, y, z, how much of it there is) and which way it faces (and how bright its light falls)
  const at = new Float32Array(all * 4), way = new Float32Array(all * 4), moving: T.BufferAttribute[] = [];
  const watch = <A extends T.BufferAttribute>(a: A) => { a.setUsage(THREE.DynamicDrawUsage); moving.push(a); return a; };
  for (const [i, cars] of fleets.entries()) {
    const shape = buildCar(i === 0), from = i * fleets[0].count * 4, to = from + cars.count * 4;
    const carGeo = keep(new THREE.InstancedBufferGeometry()), beamGeo = keep(new THREE.InstancedBufferGeometry());
    carGeo.setAttribute('position', new F32(shape.pos, 3));
    carGeo.setAttribute('normal', new F32(shape.nor, 3));
    carGeo.setAttribute('aPart', new F32(shape.part, 1));
    carGeo.setAttribute('aPaint', new I32(new Float32Array(cars.paint), 3));
    beamGeo.index = pool.index;
    beamGeo.setAttribute('position', pool.getAttribute('position'));
    const mine = watch(new I32(at.subarray(from, to), 4)), ways = watch(new I32(way.subarray(from, to), 4));
    for (const g of [carGeo, beamGeo]) { g.setAttribute('aCar', mine); g.setAttribute('aWay', ways); g.instanceCount = cars.count; }
    const beams = show(new THREE.Mesh(beamGeo, beamMat));
    beams.renderOrder = 2;
    traffic.push(show(new THREE.Mesh(carGeo, carMat)), beams);
    await turn('city:traffic');
  }
  const haloGeo = keep(new THREE.BufferGeometry());
  haloGeo.setAttribute('position', new F32(new Float32Array(all * 3), 3)); // (placed in the shader)
  haloGeo.setAttribute('aCar', watch(new THREE.BufferAttribute(at, 4)));
  haloGeo.setAttribute('aWay', watch(new THREE.BufferAttribute(way, 4)));
  const halos = show(new THREE.Points(haloGeo, material(glsl.haloVertex(shared), glsl.pointFragment(shared), LIGHT)));
  const line = [...fleets[0].line, ...fleets[1].line], motion = [...fleets[0].motion, ...fleets[1].motion];
  /** moves every car along its lane to where it is at time `t` */
  const drive = (t: number) => {
    for (let i = 0; i < all; i++) {
      const k = i * 4, along = line[k] > 0.5, side = line[k + 1], from = line[k + 2], to = line[k + 3], kind = motion[k + 3], dir = Math.sign(motion[k]);
      const s = from + (((motion[k + 1] + t * motion[k]) % (to - from)) + (to - from)) % (to - from);
      let x = along ? side : s, y = motion[k + 2], fx = along ? 0 : dir, fy = 0, fz = along ? dir : 0;
      const z = along ? s : side;
      if (kind > 1.5) { // a drive follows the river
        x = pathX(z) + side;
        fx = (pathX(z + 0.5) - pathX(z - 0.5)) * dir;
      }
      const dx = Math.abs(x - pathX(z));
      let on = step01(0, 3, s - from) * step01(0, 3, to - s);
      if (kind > 0.5 && kind < 1.5) { // over the bridge
        const y0 = deckHeight(dx);
        y += y0 + 0.02;
        fx = dir; fz = 0;
        fy = deckHeight(Math.abs(x + dir - pathX(z))) - y0;
      } else if (kind < 0.5) on *= Math.min(1, step01(18.6, 20.5, dx) + (z <= riverEnd - 9 ? 1 : 0));
      if (kind < 1.5) on *= step01(PLAZA, PLAZA + 2, Math.hypot(x - o.tower.x, z - o.tower.z)) * (1 - step01(FLAT - 6, FLAT, dx));
      const l = Math.hypot(fx, fy, fz);
      at[k] = x; at[k + 1] = y; at[k + 2] = z; at[k + 3] = on;
      way[k] = fx / l; way[k + 1] = fy / l; way[k + 2] = fz / l;
      way[k + 3] = kind > 0.5 && kind < 1.5 ? 0.3 : 1; // (a bridge passes close to the camera)
    }
    for (const a of moving) a.needsUpdate = true;
  };
  drive(0);

  // ---------- lamps ----------
  await turn('city:lamps');
  const far = planStreetLamps(o);
  for (let i = 0; i < far.length; i += 2) { lampPos.push(far[i], 3, far[i + 1]); lampPost.push(0); }
  const lampGeo = keep(new THREE.BufferGeometry());
  lampGeo.setAttribute('position', new F32(lampPos, 3));
  lampGeo.setAttribute('aPost', new F32(lampPost, 1));
  const lamps = show(new THREE.Points(lampGeo, material(glsl.lampVertex(shared), glsl.pointFragment(shared), LIGHT)));

  // ---------- the river: the scene drawn again, upside down ----------
  await turn('city:river');
  const riverPos: number[] = [], riverIndex: number[] = [];
  let n = 0;
  for (let z = Z_NEAR; z >= riverEnd - 3; z -= 3, n++) {
    const c = pathX(z), a = 2 * n - 2;
    riverPos.push(c - RIVER_W, -z, 0, c + RIVER_W, -z, 0); // in its own XY plane, laid flat below
    if (n) riverIndex.push(a, a + 1, a + 3, a, a + 3, a + 2);
  }
  const riverGeo = keep(new THREE.BufferGeometry());
  riverGeo.setAttribute('position', new F32(riverPos, 3));
  riverGeo.setIndex(riverIndex);
  const river = keep(new Reflector(riverGeo, {
    textureWidth: 512, textureHeight: 512, clipBias: 0.003, multisample: 0,
    shader: {
      name: 'River',
      uniforms: {
        color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null },
        uTime: { value: 0 }, uNight: { value: 1 }, uCam: { value: new THREE.Vector3() }, uSkyRefl: { value: new THREE.Vector3() },
        uFogCol: { value: new THREE.Color() }, uFogNear: { value: o.fog.near }, uFogFar: { value: o.fog.far }, uNoise: { value: null },
      },
      vertexShader: glsl.riverVertex, fragmentShader: glsl.riverFragment,
    },
  }));
  river.rotation.x = -Math.PI / 2;
  river.position.y = WATER_Y;
  const RU = (river.material as T.ShaderMaterial).uniforms as Record<string, { value: unknown }>;
  RU.uNoise.value = noise;
  // (the reflection always refreshes every frame: skipping frames showed the previous camera's view, then snapped)
  let mirrorK = mobile ? 0.4 : 0.5, mirrorW = 0, mirrorH = 0, baseW = 2, baseH = 2;
  const sizeMirror = () => {
    const w = Math.max(64, Math.round(baseW * mirrorK)), h = Math.max(64, Math.round(baseH * mirrorK));
    if (w === mirrorW && h === mirrorH) return;
    mirrorW = w; mirrorH = h;
    river.getRenderTarget().setSize(w, h);
  };

  // ---------- the network: a thin line from the tower to rooftops all round it ----------
  await turn('city:network');
  const reach = (t: Roof) => Math.hypot(t.x - hub.x, t.z - hub.z), LINKS = mobile ? 6 : 9, PARTS = 48;
  const ends = roofs.filter(t => { const d = reach(t); return d > 60 && d < 330 && t.y > 28; });
  const linkPos: number[] = [], linkInfo: number[] = [], r = rng(80);
  for (let k = 0; k < LINKS && ends.length; k++) {
    // the best roof in each direction: close to the bearing, not too far, and tall
    const want = k / LINKS * Math.PI * 2;
    const score = (t: Roof) => {
      const off = Math.abs(((Math.atan2(t.z - hub.z, t.x - hub.x) - want + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      return off * 120 + reach(t) * 0.15 - t.y * 0.3;
    };
    const b = ends.reduce((best, t) => score(t) < score(best) ? t : best), d = reach(b), own = r();
    const A = [hub.x, hub.y, hub.z], B = [b.x, b.y + 1, b.z], M = [(A[0] + B[0]) / 2, Math.max(A[1], B[1]) + d * 0.1 + 3, (A[2] + B[2]) / 2];
    for (let i = 0; i < PARTS; i++) {
      for (const t of [i / PARTS, (i + 1) / PARTS]) {
        for (let q = 0; q < 3; q++) linkPos.push((1 - t) * (1 - t) * A[q] + 2 * t * (1 - t) * M[q] + t * t * B[q]);
        linkInfo.push(t, d, own);
      }
    }
  }
  const linkGeo = keep(new THREE.BufferGeometry());
  linkGeo.setAttribute('position', new F32(linkPos, 3));
  linkGeo.setAttribute('aLink', new F32(linkInfo, 3));
  const links = show(new THREE.LineSegments(linkGeo, material(glsl.linkVertex, glsl.linkFragment(shared), LIGHT)));

  // ---------- two screens on walls that nothing stands in front of ----------
  const screens: T.Object3D[] = [], plain = noise;
  const lit = (map: T.Texture, k: number) => material(glsl.pictureVertex, glsl.pictureFragment, { uniforms: { uMap: { value: map }, uK: { value: k } } });
  const hang = (poster: Poster, side: number, wantZ: number) => {
    const off = (f: Front) => Math.abs(f.z - wantZ), free = fronts.filter(f => f.side === side);
    const canvas = document.createElement('canvas'), g = free.length ? canvas.getContext('2d') : null;
    if (!g) return;
    const wall = free.reduce((best, f) => off(f) < off(best) ? f : best);
    canvas.width = 512; canvas.height = Math.round(512 * poster.ratio);
    poster.draw(g, canvas.width, canvas.height);
    const picture = keep(new THREE.CanvasTexture(canvas));
    picture.colorSpace = THREE.SRGBColorSpace;
    picture.anisotropy = 8;
    const w = wall.w * 0.72, h = w * poster.ratio, y = wall.y - 1.4 - h / 2;
    const frame = new THREE.Mesh(box, lit(plain, 0));
    frame.scale.set(w + 0.3, h + 0.3, 0.3);
    frame.position.set(wall.x, y, wall.z + 0.17);
    const front = new THREE.Mesh(keep(new THREE.PlaneGeometry(w, h)), lit(picture, 0.48));
    front.position.set(wall.x, y, wall.z + 0.35);
    screens.push(frame, front);
  };
  // (on a phone this one would end up right behind the section's title)
  if (!mobile) hang(YOURS, 1, 18);
  hang(OURS, -1, -34);

  const beacons: number[] = [];
  for (const t of roofs) if (t.y > 50) beacons.push(t.x, t.y + 9, t.z);
  beacons.push(hub.x, hub.y + 21, hub.z);

  const fogLinear = o.fog.color;
  return {
    rooms,
    objects: [...buildings, ground, banks, trees, river, ...traffic, halos, lamps, links, ...screens],
    beacons,
    setLight: (keyDir, key, sky, gnd, night, skyRaw) => {
      U.uKeyDir.value.copy(keyDir).normalize();
      U.uKey.value.copy(key); U.uSky.value.copy(sky); U.uGnd.value.copy(gnd);
      U.uNight.value = night;
      U.uSkyRefl.value.copy(skyRaw);
      fogRaw.copy(fogLinear).convertLinearToSRGB();
      RU.uNight.value = night;
      (RU.uSkyRefl.value as T.Vector3).copy(skyRaw);
      (RU.uFogCol.value as T.Color).copy(fogRaw);
    },
    simplify: () => { U.uRooms.value = 0; mirrorK *= 0.6; sizeMirror(); },
    update: (t, cam) => {
      U.uTime.value = RU.uTime.value = t;
      drive(t);
      U.uCam.value.copy(cam);
      (RU.uCam.value as T.Vector3).copy(cam);
    },
    setSize: (_w, h, bw, bh) => {
      baseW = bw; baseH = bh;
      sizeMirror(); // half-res reflections (0.4 on phones): plenty under the ripples
      U.uScale.value = h / (2 * Math.tan(29 * Math.PI / 180));
    },
    dispose: () => { trash.forEach(d => { d.dispose(); }); },
  };
}
