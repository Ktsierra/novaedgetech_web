/**
 * Where everything in the city stands: buildings, bridges, lamps, trees and the lanes its traffic keeps to. Plain
 * numbers, no graphics: city.ts builds the meshes from it, and the tests hold it to its own rules (nothing in the
 * river, nothing on a road, nothing in front of the tower).
 *
 * Everything is about half life size (a storey is 1.65 units, a car 2.3 long), so a skyline fits in the valley.
 */

/** the street grid: a block and the street beside it */
export const CELL = 15, STREET = 4;
export const RIVER_W = 10.5, QUAY_W = 1.4, QUAY_TOP = 0.7;
/** the drive along each bank: its centre line, half its width, and where the buildings may start */
export const DRIVE = 15, DRIVE_HALF = 2.05, BANK = 19.4;
/** the city fills the valley out to FLAT (from the river); the mountains only rise beyond it */
export const FLAT = 140, Z_NEAR = 275, Z_FAR = -650, X_MIN = -300, X_MAX = 300;
/** past the tower the city thins into low sprawl running down the valley to the horizon */
export const SPRAWL = -250;
/** the open forecourt round the tower */
export const PLAZA = 25;
/** height of a storey */
export const STOREY = 1.65;
/** how high the bridges cross, and from where to where they climb (distance from the river's centre) */
export const DECK = 3.2, RAMP_IN = 19, RAMP_OUT = 34;

const LAMP_GAP = 9;

export interface PlanOpts {
  /** the river's centre line */
  pathX: (z: number) => number;
  /** z where the river ends, in the basin before the tower */
  riverEnd: number;
  /** `base`..`top`: the shaft that holds the window the journey ends in */
  tower: { x: number; z: number; base: number; top: number };
  mobile: boolean;
}

/** what a box is drawn as (the facade shader reads it) */
export const FACADE = 0, MACHINERY = 1, TOWER = 2;

export interface Boxes {
  /** x, base y, z */
  pos: number[];
  /** width, height, depth */
  size: number[];
  /** the building's own number (0..1), what it is drawn as, and the height of its roof */
  info: number[];
}

export interface Roof { x: number; y: number; z: number }
/** a wall facing the visitor that nothing stands in front of */
export interface Front extends Roof { w: number; side: number }

export interface Lane {
  /** 0: along x, at z = fixed. 1: along z, at x = fixed (or that far from the river, for a drive) */
  axis: 0 | 1;
  fixed: number;
  from: number;
  to: number;
  kind: number;
  /** units a second; negative drives the other way */
  speed: number;
  gap: number;
}
export const ON_STREET = 0, ON_BRIDGE = 1, ON_DRIVE = 2;

/** deterministic PRNG (mulberry32): the same skyline on every visit */
export const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const smooth = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };

/** height of a bridge's deck, `dx` from the river's centre (the traffic shader works out the same) */
export const deckHeight = (dx: number) => DECK * (1 - smooth((Math.abs(dx) - RAMP_IN) / (RAMP_OUT - RAMP_IN)));

/** every lot in a block: centre offset and size */
const wholeBlock = (l: number) => [[0, 0, l, l]];
const halves = (l: number, across: boolean) => across
  ? [[-l / 4, 0, l / 2, l], [l / 4, 0, l / 2, l]]
  : [[0, -l / 4, l, l / 2], [0, l / 4, l, l / 2]];
const quarters = (l: number) => [[-l / 4, -l / 4, l / 2, l / 2], [l / 4, -l / 4, l / 2, l / 2], [-l / 4, l / 4, l / 2, l / 2], [l / 4, l / 4, l / 2, l / 2]];

const onRiver = (o: PlanOpts, x: number, z: number, pad: number) => z > o.riverEnd - 8 && Math.abs(x - o.pathX(z)) - pad < BANK;
const onPlaza = (o: PlanOpts, x: number, z: number, pad: number) => Math.hypot(x - o.tower.x, z - o.tower.z) - pad < PLAZA;

export function planBuildings(o: PlanOpts) {
  const { pathX, tower, mobile } = o;
  const r = rng(20251022);
  const boxes: Boxes = { pos: [], size: [], info: [] };
  const roofs: Roof[] = [], walls: Front[] = [], built: Roof[] = [];

  const add = (x: number, y: number, z: number, w: number, h: number, d: number, seed: number, kind = FACADE, roof = 0) => {
    boxes.pos.push(x, y, z);
    boxes.size.push(w, h, d);
    boxes.info.push(seed, kind, roof);
  };
  /** what stands on a roof: a plant room and a few units */
  const machinery = (x: number, y: number, z: number, w: number, d: number, seed: number) => {
    if (mobile && r() < 0.5) return;
    add(x + (r() - 0.5) * w * 0.3, y, z + (r() - 0.5) * d * 0.3, w * (0.3 + r() * 0.25), 1 + r() * 1.4, d * (0.3 + r() * 0.25), seed, MACHINERY);
    for (let i = 0; i < 3; i++) {
      add(x + (r() - 0.5) * w * 0.7, y, z + (r() - 0.5) * d * 0.7, 0.5 + r() * 0.9, 0.35 + r() * 0.6, 0.5 + r() * 0.9, seed, MACHINERY);
    }
  };
  /** one building: a few boxes near the river, where they can be told apart, and a plain one further out */
  const raise = (x: number, z: number, w: number, d: number, wanted: number, seed: number, near: boolean) => {
    const h = Math.max(3, Math.round(wanted / STOREY)) * STOREY;
    if (!near || h < 13) {
      add(x, 0, z, w, h + 0.45, d, seed, FACADE, h);
      if (near) machinery(x, h + 0.2, z, w, d, seed);
      return h;
    }
    let y = 0, tw = w, td = d;
    if (r() < 0.55) { // a podium, with the tower set back on it
      y = (3 + Math.floor(r() * 3)) * STOREY;
      add(x, 0, z, w, y + 0.4, d, seed, FACADE, y);
      tw = w * (0.72 + r() * 0.14);
      td = d * (0.72 + r() * 0.14);
    }
    const steps = h > 26 && r() < 0.6 ? (h > 40 && r() < 0.6 ? 2 : 1) : 0;
    for (let i = 0; i <= steps; i++) {
      const end = i === steps ? h : Math.round((y + (h - y) * (0.45 + r() * 0.25)) / STOREY) * STOREY;
      add(x, y, z, tw, end - y + 0.45, td, seed, FACADE, h);
      y = end;
      if (i < steps) { tw *= 0.8; td *= 0.8; }
    }
    machinery(x, h + 0.2, z, tw, td, seed);
    if (h > 34) {
      add(x, h, z, tw * 0.5, 2.6, td * 0.5, seed, MACHINERY);
      if (r() < 0.55) add(x, h + 2.6, z, 0.16, 6 + r() * 6, 0.16, seed, MACHINERY);
    }
    return h;
  };

  for (let gz = Math.floor(Z_FAR / CELL); gz < Math.ceil(Z_NEAR / CELL); gz++) {
    for (let gx = Math.floor(X_MIN / CELL); gx < Math.ceil(X_MAX / CELL); gx++) {
      const cx = gx * CELL + CELL / 2, cz = gz * CELL + CELL / 2, dx = Math.abs(cx - pathX(cz));
      if (cz < SPRAWL) {
        // ---- the sprawl: low and sparse under the open sky, with the odd tower ----
        const far = (SPRAWL - cz) / (SPRAWL - Z_FAR);
        if (dx > FLAT + 40 * far || r() > (mobile ? 0.6 : 1) * (0.6 - 0.25 * far)) continue;
        const x = cx + (r() - 0.5) * 3, z = cz + (r() - 0.5) * 3, w = 6 + r() * 5, d = 6 + r() * 5;
        raise(x, z, w, d, 4 + r() * (16 - 8 * far) + (r() < 0.04 ? 26 : 0), r() * 0.999 + 0.001, false);
        continue;
      }
      // ---- the riverside city, thinning out toward the foothills ----
      if (dx > FLAT || r() > (mobile ? 0.7 : 1) * (1 - smooth((dx - 100) / 40) * 0.4)) continue;
      const l = CELL - STREET, q = r();
      const lots = q < (dx < 70 ? 0.68 : 0.5) ? wholeBlock(l) : q < 0.88 ? halves(l, r() < 0.5) : quarters(l);
      for (const [ox, oz, lw, ld] of lots) {
        const x = cx + ox, z = cz + oz;
        const w = (lw - 0.5) * (0.88 + 0.12 * r()), d = (ld - 0.5) * (0.88 + 0.12 * r());
        if (onRiver(o, x, z, w / 2) || onPlaza(o, x, z, Math.max(w, d) / 2)) continue;
        const toTower = Math.hypot(x - tower.x, z - tower.z), bank = Math.abs(x - pathX(z));
        // the tall ones crowd the banks and the tower
        let h = 8 + Math.pow(r(), 2) * 18 + 34 * Math.exp(-toTower / 120) * r() + 30 * Math.exp(-Math.max(0, bank - 20) / 30) * Math.pow(r(), 0.8);
        if (r() < 0.07 && bank > 30 && bank < 100) h = 58 + r() * 34; // a few that stand over the rest
        if (lots.length > 2) h = Math.min(h, 15);
        if (bank > 105) h = Math.min(h, 10 + r() * 12);
        if (toTower < 90) h = Math.min(h, 46); // the one we are flying to stays the tallest around
        const top = raise(x, z, w, d, h, r() * 0.999 + 0.001, bank < (mobile ? 48 : 72) && z > -215);
        if (top > 22) roofs.push({ x, y: top, z });
        built.push({ x, y: top, z: z + d / 2 });
        if (lots.length === 1 && bank < 34 && top > 20 && top < 60) walls.push({ x, y: top, z: z + d / 2, w, side: Math.sign(x - pathX(z)) });
      }
    }
  }

  // ---- the tower the journey ends in: a slim glass shaft on a podium, stepped twice, with a lit crown ----
  const SEED = 0.4242, crown = tower.top + 32;
  add(tower.x, 0, tower.z - 1.4, 24, 6.4, 13, SEED, FACADE, 60);
  add(tower.x, tower.base, tower.z, 16, tower.top - tower.base, 16, SEED, TOWER, crown);
  add(tower.x, tower.top, tower.z, 12.8, 17.45, 12.8, SEED, TOWER, crown);
  add(tower.x, tower.top + 17.45, tower.z, 9.6, 14.55, 9.6, SEED, TOWER, crown);
  add(tower.x, crown, tower.z, 5, 3.4, 5, SEED, MACHINERY);
  add(tower.x, crown + 3.4, tower.z, 0.3, 17, 0.3, SEED, MACHINERY);

  // the walls with at least nine units showing over whatever stands before them
  const hidden = (f: Front) => Math.max(0, ...built.filter(b => Math.abs(b.x - f.x) < 9 && b.z > f.z && b.z - f.z < 34).map(b => b.y));
  const fronts = walls.filter(f => f.y > 16 && f.y - hidden(f) > 9);
  return { boxes, roofs, fronts, hub: { x: tower.x, y: crown, z: tower.z } };
}

/** z of every bridge: each fourth cross street */
export const planBridges = (o: PlanOpts) => {
  const at: number[] = [];
  for (let gz = Math.ceil((o.riverEnd + 6) / CELL); gz * CELL < Z_NEAR; gz++) if (gz % 4 === 0) at.push(gz * CELL);
  return at;
};

/** lamp posts along both drives, clear of the bridges. `side` is the bank they stand on */
export const planDriveLamps = (o: PlanOpts, bridges: number[]) => {
  const out: { x: number; z: number; side: number }[] = [];
  for (let k = Math.ceil((o.riverEnd + 2) / LAMP_GAP); (k + 0.5) * LAMP_GAP < Z_NEAR; k++) {
    const z = (k + 0.5) * LAMP_GAP;
    if (bridges.some(b => Math.abs(b - z) < 2.4)) continue;
    for (const side of [-1, 1]) out.push({ x: o.pathX(z) + side * 17.7, z, side });
  }
  return out;
};

/** the lamps on every other street: too far off to be more than their light (x, z pairs) */
export const planStreetLamps = (o: PlanOpts) => {
  const out: number[] = [], EVERY = 7.5;
  const put = (x: number, z: number) => {
    const reach = FLAT + (z < SPRAWL ? 30 : 0);
    if (Math.abs(x - o.pathX(z)) <= reach && !onRiver(o, x, z, 0) && !onPlaza(o, x, z, 0)) out.push(x, z);
  };
  // on alternate sides of the street (the ground shader puts their light in the same places)
  const side = (k: number) => (k & 1 ? 1 : -1) * 1.8;
  const step = o.mobile ? 2 : 1;
  for (let gz = Math.floor(Z_FAR / CELL); gz < Math.ceil(Z_NEAR / CELL); gz++) {
    for (let k = X_MIN / EVERY; k < X_MAX / EVERY; k += step) put((k + 0.5) * EVERY, gz * CELL + side(k));
  }
  for (let gx = X_MIN / CELL; gx < X_MAX / CELL; gx++) {
    for (let k = Math.floor(Z_FAR / EVERY); k < Z_NEAR / EVERY; k += step) put(gx * CELL + side(k), (k + 0.5) * EVERY);
  }
  return out;
};

/** trees between the lamps of the drives and before the tower: x, z, size, turn */
export const planTrees = (o: PlanOpts, bridges: number[]) => {
  const out: number[] = [], r = rng(77);
  for (let k = Math.ceil((o.riverEnd + 2) / LAMP_GAP); k * LAMP_GAP < Z_NEAR; k += o.mobile ? 2 : 1) {
    const z = k * LAMP_GAP;
    for (const side of [-1, 1]) {
      if (bridges.some(b => Math.abs(b - z) < 3) || r() < 0.1) continue;
      out.push(o.pathX(z) + side * (18.15 + r() * 0.2), z + r() * 0.8, 0.9 + r() * 0.45, r() * 6.283);
    }
  }
  for (const side of [-1, 1]) for (let k = 0; k < 4; k++) out.push(o.tower.x + side * (6.2 + k * 0.2), o.tower.z + 11 + k * 3.4, 0.95, r() * 6.283);
  return out;
};

/** two ways on each drive and on every street, keeping right */
export const planLanes = (o: PlanOpts, bridges: number[]) => {
  const r = rng(78), { mobile } = o;
  const drives: Lane[] = [], streets: Lane[] = [];
  for (const bank of [-1, 1]) {
    for (const way of [-1, 1]) drives.push({ axis: 1, fixed: bank * DRIVE - way, from: o.riverEnd - 2, to: Z_NEAR, kind: ON_DRIVE, speed: way * (7 + r() * 2.5), gap: mobile ? 10 : 6.6 });
  }
  const gap = () => (mobile ? 30 : 13) + r() * 14, speed = () => 3.4 + r() * 3;
  for (let gz = Math.floor(-430 / CELL); gz < Math.ceil(Z_NEAR / CELL); gz++) {
    const z = gz * CELL, kind = bridges.includes(z) ? ON_BRIDGE : ON_STREET;
    for (const way of [-1, 1]) streets.push({ axis: 0, fixed: z + way * 0.75, from: -165, to: 165, kind, speed: way * speed(), gap: gap() });
  }
  for (let gx = -11; gx <= 11; gx++) {
    for (const way of [-1, 1]) streets.push({ axis: 1, fixed: gx * CELL - way * 0.75, from: -430, to: Z_NEAR, kind: ON_STREET, speed: way * speed(), gap: gap() });
  }
  return { drives, streets };
};
