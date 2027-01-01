import { describe, it, expect } from 'vitest';
import { createFlightClock } from '../src/journey/flight';

const FRAME = 1000 / 60;
/** flies 0..1 in 3 s at an even speed, with a scene at `gate` that is ready after `readyAt` ms; where it is in every frame */
const fly = (gate: number, readyAt: number, frame = FRAME) => {
  const clock = createFlightClock(), at: number[] = [0], ms = 3000;
  let t = 0, flown = 0;
  while (flown < ms && t < 20000) {
    t += frame;
    flown += clock.tick(frame, at[at.length - 1], t < readyAt && at[at.length - 1] < gate ? gate : null);
    at.push(Math.min(1, flown / ms));
  }
  return { at, took: t };
};
const speeds = (at: number[]) => at.slice(1).map((v, i) => v - at[i]);

describe('the clock of a flight', () => {
  it('is just the time when everything is ready', () => {
    const { took } = fly(0.5, 0);
    expect(took).toBeGreaterThanOrEqual(3000 - 1);
    expect(took).toBeLessThan(3000 + 2 * FRAME);
  });

  it('sets off at once and at full speed, with a scene further on that is not ready', () => {
    const { at } = fly(0.5, 4000);
    expect(at[1]).toBeCloseTo(FRAME / 3000, 5);
    expect(at[30]).toBeCloseTo(30 * FRAME / 3000, 5);
  });

  it('never goes past a scene that is not ready, and never stands still in front of it', () => {
    const { at } = fly(0.5, 2500);
    const waiting = at.slice(0, Math.floor(2500 / FRAME));
    expect(Math.max(...waiting)).toBeLessThan(0.5);
    expect(Math.min(...speeds(waiting))).toBeGreaterThan(0);
  });

  it('changes speed gently, slowing down and picking up again', () => {
    for (const frame of [1000 / 144, FRAME, 1000 / 30]) {
      const { at } = fly(0.5, 2500, frame), v = speeds(at).slice(0, -1), full = frame / 3000;
      // (no frame's step differs from the one before by more than a fraction of full speed)
      for (let i = 1; i < v.length; i++) expect(Math.abs(v[i] - v[i - 1]) / full).toBeLessThan(0.15);
      expect(at[at.length - 1]).toBe(1);
    }
  });

  it('is not late at all for a scene that is ready before the flight gets near it', () => {
    expect(fly(0.5, 900).took).toBeLessThan(3000 + 2 * FRAME);
  });

  it('does not jump to make up for a frame that took very long', () => {
    const clock = createFlightClock();
    clock.tick(FRAME, 0, null);
    expect(clock.tick(900, 0.01, null)).toBe(100);
  });
});
