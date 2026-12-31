import { describe, it, expect } from 'vitest';
import { FORM_MS, OPEN_MS, PREROLL, introClock } from '../src/journey/intro';

describe('the opening', () => {
  it('starts after the pre-roll and runs with the frames', () => {
    for (const hz of [30, 60, 165]) {
      const frame = 1000 / hz;
      let clock = NaN, opened = 0, formed = 0;
      for (let now = frame; now < 4000; now += frame) {
        clock = introClock(clock, now - PREROLL, frame);
        if (!opened && clock >= OPEN_MS) opened = now;
        if (!formed && clock >= FORM_MS) formed = now;
      }
      expect(Math.abs(opened - PREROLL - OPEN_MS)).toBeLessThan(3 * frame);
      expect(Math.abs(formed - PREROLL - FORM_MS)).toBeLessThan(3 * frame);
    }
  });

  it('opens the page before the galaxy has finished forming', () => {
    expect(OPEN_MS).toBeLessThan(FORM_MS);
  });

  it('counts down through the pre-roll, then starts the stars from the beginning', () => {
    expect(introClock(NaN, -60, 16)).toBe(-60);
    expect(introClock(-60, -44, 16)).toBe(-44);
    expect(introClock(-6, 10, 16)).toBe(10);
    expect(introClock(-20, 380, 400)).toBeCloseTo(1000 / 60); // (however long the frame before took)
    expect(introClock(NaN, 200, 16)).toBeCloseTo(1000 / 60);
  });

  it('holds the galaxy for a moment when a frame runs long, instead of skipping ahead', () => {
    expect(introClock(500, 9999, 16)).toBe(516);
    expect(introClock(500, 9999, 700)).toBe(600);
    expect(introClock(500, 9999, 4000)).toBe(4500); // the tab was in the background: catch up
  });

  it('starts a page that comes back from the background where it would have been', () => {
    expect(introClock(NaN, FORM_MS + 800, 16)).toBe(FORM_MS + 800);
    // without an intro (reduced motion) the stars "started" long ago
    expect(introClock(NaN, 99999, 16)).toBeGreaterThan(FORM_MS);
  });
});
