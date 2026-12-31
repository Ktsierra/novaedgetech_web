import { describe, expect, it } from 'vitest';
import { fitQuality } from '../src/journey/models';

describe('how finely a layer is drawn, from what a frame of it costs', () => {
  it('is drawn in full when there is time for it', () => {
    expect(fitQuality(0, 5)).toBe(1); // (a browser with a coarse clock)
    expect(fitQuality(5, 5)).toBe(1);
  });

  it('gets fewer pixels, so that a frame takes no longer than it may', () => {
    for (const cost of [6, 9, 14, 19.9]) {
      const quality = fitQuality(cost, 5) ?? 0;
      expect(quality).toBeLessThan(1);
      expect(cost * quality * quality).toBeCloseTo(5);
    }
  });

  it('is never coarser than half, and is left out when even that is far too slow', () => {
    expect(fitQuality(30, 5)).toBe(0.5);
    expect(fitQuality(40, 5)).toBe(0.5);
    expect(fitQuality(41, 5)).toBeNull();
    expect(fitQuality(500, 5)).toBeNull();
  });
});
