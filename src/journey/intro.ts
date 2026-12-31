/**
 * The opening: the galaxy forms, and part of the way through that the page opens over it. Neither waits for anything.
 * The 3D scenes are got ready afterwards, while the page is at rest (schedule.ts), and a flight waits for the ones on
 * its way (engine.ts).
 */

/** the stars start this long after the page: the loader is on screen first */
export const PREROLL = 80;
/** when the page opens, counted from there: the counter's 0 to 100 */
export const OPEN_MS = 1000;
/** how long the galaxy takes to form */
export const FORM_MS = 1600;

/** one frame at 60 a second, in ms */
const FRAME = 1000 / 60;

/**
 * The opening's clock for this frame: ms since the stars started to move, negative before.
 *
 * `prev` is its value in the last frame (NaN before the first), `late` how long ago the stars should have started
 * (negative until then), `gap` the time since the last frame.
 */
export function introClock(prev: number, late: number, gap: number): number {
  // Moving: with the frames. When one runs long the galaxy holds for a moment instead of skipping ahead, which
  // read as a glitch. (A gap of over a second is the tab coming back from the background: catch up in one go)
  if (prev > 0) return prev + (gap > 1000 ? gap : Math.min(gap, 100));
  // the pre-roll, by the clock
  if (late <= 0) return late;
  // a page first shown long after it started (it loaded in a background tab): the opening is where it would be by now
  if (Number.isNaN(prev) && late >= FORM_MS) return late;
  // the stars start from the beginning, however long the frame before took
  return Math.min(late, FRAME);
}
