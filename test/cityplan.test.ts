import { describe, it, expect } from 'vitest';
import { BANK, CELL, DECK, DRIVE, DRIVE_HALF, FACADE, ON_BRIDGE, ON_DRIVE, PLAZA, PlanOpts, RIVER_W, STOREY, TOWER, deckHeight, planBridges, planBuildings, planDriveLamps, planLanes, planTrees } from '../src/journey/cityplan';

// the valley as surface.ts lays it out
const pathX = (z: number) => Math.sin(z * 0.009) * 22 + Math.sin(z * 0.023 + 1.3) * 6;
const valley = (mobile: boolean): PlanOpts => ({ pathX, riverEnd: -108, tower: { x: pathX(-135), z: -135, base: -1, top: 63 }, mobile });

describe.each([['desktop', false], ['phone', true]])('the city plan (%s)', (_name, mobile) => {
  const o = valley(mobile), { boxes, roofs, fronts, hub } = planBuildings(o), bridges = planBridges(o);
  const all = Array.from({ length: boxes.info.length / 3 }, (_, i) => {
    const [x, y, z] = boxes.pos.slice(i * 3, i * 3 + 3), [w, h, d] = boxes.size.slice(i * 3, i * 3 + 3), [seed, kind, roof] = boxes.info.slice(i * 3, i * 3 + 3);
    return { x, y, z, w, h, d, seed, kind, roof };
  });
  const standing = all.filter(b => b.y === 0 && b.kind === FACADE && Math.hypot(b.x - o.tower.x, b.z - o.tower.z) > 3);

  it('is the same city on every visit', () => {
    expect(planBuildings(o).boxes).toEqual(boxes);
  });

  it('is a city, and no more of one than the graphics card is asked for', () => {
    expect(standing.length).toBeGreaterThan(mobile ? 700 : 1100);
    expect(all.length).toBeLessThan(9000);
    expect(roofs.length).toBeGreaterThan(20);
  });

  it('builds nothing in the river or on the drives beside it', () => {
    for (const b of standing) {
      if (b.z < o.riverEnd - 8) continue;
      expect(Math.abs(b.x - pathX(b.z)) - b.w / 2).toBeGreaterThanOrEqual(BANK - 1e-6);
    }
    expect(BANK).toBeGreaterThan(DRIVE + DRIVE_HALF);
    expect(DRIVE - DRIVE_HALF).toBeGreaterThan(RIVER_W);
  });

  it('keeps the streets clear', () => {
    // (the sprawl past the tower has no streets to keep clear)
    const nearest = (v: number) => Math.abs(v - Math.round(v / CELL) * CELL);
    for (const b of standing) {
      if (b.z < -240) continue;
      expect(nearest(b.x) - b.w / 2).toBeGreaterThan(1.5);
      expect(nearest(b.z) - b.d / 2).toBeGreaterThan(1.5);
    }
  });

  it('leaves the forecourt open, and the tower the tallest thing around it', () => {
    for (const b of standing) expect(Math.hypot(b.x - o.tower.x, b.z - o.tower.z) - Math.max(b.w, b.d) / 2).toBeGreaterThanOrEqual(PLAZA - 1e-6);
    const near = roofs.filter(r => Math.hypot(r.x - o.tower.x, r.z - o.tower.z) < 90);
    expect(Math.max(...near.map(r => r.y))).toBeLessThan(o.tower.top);
    expect(hub.y).toBeGreaterThan(o.tower.top);
    expect(all.filter(b => b.kind === TOWER)).toHaveLength(3);
  });

  it('gives every building whole storeys', () => {
    for (const b of standing) expect(Math.abs(b.roof / STOREY - Math.round(b.roof / STOREY))).toBeLessThan(1e-6);
  });

  it('has a wall on each bank free for a screen', () => {
    expect(new Set(fronts.map(f => f.side))).toEqual(new Set([-1, 1]));
  });

  it('carries the bridges over the drives and brings them down to the street', () => {
    expect(bridges.length).toBeGreaterThan(3);
    expect(deckHeight(0)).toBe(DECK);
    expect(deckHeight(DRIVE + DRIVE_HALF)).toBeGreaterThan(1.5); // (a car is 0.8 high, the deck 0.42 thick)
    expect(deckHeight(40)).toBe(0);
  });

  it('puts lamps and trees beside the drives, not on them, and clear of the bridges', () => {
    const trees = planTrees(o, bridges), at: [number, number][] = planDriveLamps(o, bridges).map(l => [l.x, l.z]);
    for (let i = 0; i < trees.length; i += 4) if (trees[i + 1] > o.riverEnd) at.push([trees[i], trees[i + 1]]);
    expect(at.length).toBeGreaterThan(80);
    for (const [x, z] of at) {
      const dx = Math.abs(x - pathX(z));
      expect(dx).toBeGreaterThan(DRIVE + DRIVE_HALF);
      expect(dx).toBeLessThan(BANK);
      expect(Math.min(...bridges.map(b => Math.abs(b - z)))).toBeGreaterThan(1.9);
    }
  });

  it('keeps traffic to the right, on both drives', () => {
    const { drives, streets } = planLanes(o, bridges);
    expect(drives).toHaveLength(4);
    for (const l of drives) {
      expect(l.kind).toBe(ON_DRIVE);
      const fromMiddle = l.fixed - Math.sign(l.fixed) * DRIVE;
      // looking down the river (toward -z), right is +x
      expect(Math.sign(fromMiddle)).toBe(-Math.sign(l.speed));
      expect(Math.abs(fromMiddle)).toBeLessThan(DRIVE_HALF);
    }
    expect(streets.filter(l => l.kind === ON_BRIDGE)).toHaveLength(bridges.length * 2);
  });
});
