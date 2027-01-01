/**
 * The clock of a flight.
 *
 * A flight sets off in the frame after the visitor asked for it, whatever is still being got ready. A scene further on
 * that is not there yet is worked on meanwhile, and the flight slows down ahead of it: the nearer it gets the slower it
 * goes, so it never stops dead, and it picks up speed again as soon as the scene is there. Usually everything is
 * ready, and the clock is just the time.
 */

/** how far ahead of a scene that is not ready the flight begins to slow down, in ms at full speed */
const AHEAD = 450;
/** how gently it picks up speed again, in ms */
const REGAIN = 260;
/** a frame that took longer than this counts as this long: the page was held up, and the picture does not jump to make up for it */
const LONGEST = 100;

export interface FlightClock {
  /**
   * The next frame, `dt` ms after the last one, with the page `at` this far along the journey. `gate` is where the next
   * scene that is not ready begins, or null when nothing is in the way. Returns how much of the flight's time goes by.
   */
  tick: (dt: number, at: number, gate: number | null) => number;
  /** the share of full speed it is going at: below 1 it is waiting for something */
  rate: () => number;
}

export function createFlightClock(): FlightClock {
  let rate = 1, pace = 0; // `pace`: how much of the journey goes by in a ms at full speed, from the frame before
  let was: number | null = null, passed = 0;
  return {
    tick: (dt, at, gate) => {
      const ms = Math.min(LONGEST, Math.max(0, dt));
      if (was !== null && passed > 0) pace = Math.abs(at - was) / passed;
      was = at;
      const most = gate === null || pace <= 0 ? 1 : Math.min(1, Math.abs(gate - at) / (pace * AHEAD));
      rate = most < rate ? most : rate + (most - rate) * (1 - Math.exp(-ms / REGAIN));
      passed = ms * rate;
      return passed;
    },
    rate: () => rate,
  };
}
