/**
 * ?steps: the journey taken a section at a time.
 *
 * The page is one long scroll, and the engine turns the scroll position into the journey (engine.ts). In this mode
 * a scroll gesture does not scroll the page: it starts a flight to the next section, at the flight's own pace, and
 * further scrolling is ignored until it has landed. Three gestures take a visitor from the galaxy to the contact
 * form, where free scrolling takes about ten screens.
 *
 * Underneath, nothing changes: a flight is the page being scrolled for the visitor, so the nav links, the scenes
 * and everything else that follows the scroll position work as they did.
 *
 * This file decides; the engine listens to the browser and does the scrolling (`StepEnv`).
 */

/** where a flight can land, as journey progress: the top, the services, the work, the contact form */
export const STOPS: readonly number[] = [0, 0.565, 0.76, 1];
/** how near a stop counts as being at it */
const NEAR = 0.012;
/** a new wheel gesture starts after this long without wheel events (a trackpad keeps sending them as it coasts) */
const QUIET_MS = 200;
/** a swipe has to travel this far before it counts, in px */
const SWIPE_PX = 28;
/** how long input stays ignored for a cut behind the veil (reduced motion), in ms */
export const CUT_MS = 1000;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** the next stop from `p` in that direction, or null at the end of the line */
export const stopFrom = (p: number, dir: 1 | -1, stops = STOPS): number | null => {
  if (dir > 0) return stops.find(s => s > p + NEAR) ?? null;
  return [...stops].reverse().find(s => s < p - NEAR) ?? null;
};

/** the stop the page is resting at, if it is at one */
export const stopAt = (p: number, stops = STOPS): number | null => stops.find(s => Math.abs(s - p) <= NEAR) ?? null;

/** how long a flight over `dist` of the journey takes: long enough to watch, short enough to wait for */
export const flightMs = (dist: number) => Math.round(clamp(1500 + dist * 8000, 1500, 6500));

export interface StepEnv {
  /** the loader has gone and the page is in use */
  ready: () => boolean;
  /** a form field has the focus: its keys and its scrolling are its own */
  typing: () => boolean;
  /** where the page is scrolled to, in px */
  pos: () => number;
  /** the length of the journey, in px */
  max: () => number;
  /** what there is to scroll past the journey's end (the contact column, on a screen too short for it), in px */
  tail: () => number;
  /** how much of that the column can slide up with the whole form still in view (the rest hides its top), in px */
  rise: () => number;
  /** scrolls there at once */
  jump: (top: number) => void;
  /** flies there in `ms` and says when it has landed */
  fly: (top: number, ms: number, landed: () => void) => void;
  /** goes there behind the veil (no flight: reduced motion, or too far to fly) and says when the veil is off again */
  cut: (top: number, landed: () => void) => void;
  /** the visitor asked for less motion: every step is a cut */
  reduced: boolean;
  /** the time, on the clock the events are stamped with */
  now: () => number;
}

export interface WheelLike { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean; timeStamp: number }
export interface KeyLike { key: string; shiftKey: boolean; repeat: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; timeStamp: number }
export interface TouchLike { x: number; y: number; touches: number; timeStamp: number }

export interface Stepper {
  /** A wheel event. True when the page must not scroll by itself for it (the engine cancels the event). */
  wheel: (e: WheelLike) => boolean;
  /** A key. `onControl`: the focus is on a button or a link, which Space belongs to. True as for `wheel`. */
  key: (e: KeyLike, onControl: boolean) => boolean;
  /** A finger went down, moved, lifted. `touchMove` is true as for `wheel`. */
  touchStart: (e: TouchLike) => void;
  touchMove: (e: TouchLike) => boolean;
  touchEnd: () => void;
  /** Every frame: remembers which stop the page is resting at. */
  rest: () => void;
  /** The window changed size: back to the stop the page was resting at (its position in px means something else now). */
  resized: () => void;
  /** Whether a flight is under way. */
  flying: () => boolean;
  /** Something else is moving the page now (a nav link): the flight is off. */
  release: () => void;
}

/** which way a key scrolls: Space belongs to the button or link that has the focus, when one does */
const keyDir = (e: KeyLike, onControl: boolean): 1 | -1 | 0 =>
  e.key === 'ArrowDown' || e.key === 'PageDown' ? 1
    : e.key === 'ArrowUp' || e.key === 'PageUp' ? -1
      : e.key === ' ' && !onControl ? (e.shiftKey ? -1 : 1) : 0;

export function createStepper(env: StepEnv): Stepper {
  let flying = false;
  let flight = 0; // (a flight that was called off must not unlock the one after it)
  // Input is judged by when it was made, not by when the page got round to it: on a device that is struggling, a
  // scroll made during a flight can reach the page after the flight has landed, and it is still not a new request
  let landedAt = -Infinity;
  const during = (stamp: number) => flying || (stamp > 0 && stamp < landedAt); // (0: an event with no time on it)
  let lastWheel = -Infinity;
  let parked: number | null = null;
  let touch: { x: number; y: number; at: number; done: boolean; free: boolean } | null = null;

  const progress = () => clamp(env.pos() / Math.max(1, env.max()), 0, 1);
  /**
   * Past the journey's end the contact column can have more to show (the footer, on a screen too short for it all).
   * The last stop rests as far into that as keeps the whole form in view: the page's final picture. What is left
   * beyond (a very short screen) would hide the top of the form, so that part is scrolled by hand.
   */
  const base = () => env.max() + Math.min(env.tail(), env.rise());
  const end = () => env.max() + env.tail();
  const launch = (move: (landed: () => void) => void, then?: () => void) => {
    const id = ++flight;
    flying = true;
    move(() => {
      if (id !== flight) return;
      if (then) { then(); return; }
      flying = false;
      landedAt = env.now();
    });
  };
  /** the last stop's own last few px, once the flight is in and the column's size is known */
  const settle = () => {
    const top = base(), far = top - env.pos();
    if (far <= 1) { flying = false; landedAt = env.now(); return; }
    if (env.reduced) { env.jump(top); flying = false; landedAt = env.now(); return; }
    launch(landed => { env.fly(top, Math.round(clamp(350 + far * 4, 450, 900)), landed); });
  };
  const to = (stop: number) => {
    const top = Math.round(stop * env.max());
    const dist = Math.abs(top - Math.min(env.pos(), env.max())) / Math.max(1, env.max());
    const last = stop >= 1;
    // (the first leg is the longest there is to fly; Home and End from the far side are cut, like the nav's far jumps)
    if (env.reduced || dist > 0.6) launch(landed => { env.cut(top, landed); }, last ? settle : undefined);
    else launch(landed => { env.fly(top, flightMs(dist), landed); }, last ? settle : undefined);
  };
  const go = (dir: 1 | -1, stamp: number) => {
    if (during(stamp) || !env.ready()) return;
    const stop = stopFrom(progress(), dir);
    if (stop != null) to(stop);
    // at the last stop, with more of it to rest on than before (the form grew, the window changed): the rest of the way
    else if (dir > 0 && base() - env.pos() > 1) { flying = true; settle(); }
  };
  /** in the part that is scrolled by hand */
  const inTail = (dir: number) => !flying && end() - base() > 1 && env.pos() >= base() - 1 && (dir > 0 || env.pos() > base() + 1);
  const tailBy = (px: number) => { env.jump(clamp(env.pos() + px, base(), end())); };

  return {
    wheel: e => {
      // pinch-zoom (which arrives as ctrl+wheel) and sideways scrolling are the browser's
      if (e.ctrlKey || !env.ready() || env.typing() || Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.deltaY === 0) return false;
      const fresh = e.timeStamp - lastWheel >= QUIET_MS;
      lastWheel = e.timeStamp;
      const dir = e.deltaY > 0 ? 1 : -1;
      if (inTail(dir)) {
        tailBy(e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 600 : 1));
        return true;
      }
      // one gesture, one section: the rest of the stream (a trackpad coasting, a wheel still spinning) is ignored,
      // during the flight and after it
      if (fresh) go(dir, e.timeStamp);
      return true;
    },
    key: (e, onControl) => {
      if (!env.ready() || env.typing() || e.altKey || e.ctrlKey || e.metaKey) return false;
      if (e.key === 'Home' || e.key === 'End') {
        const end = e.key === 'Home' ? 0 : 1;
        if (!during(e.timeStamp) && !e.repeat && Math.abs(progress() - end) > NEAR) to(end);
        return true;
      }
      const dir = keyDir(e, onControl);
      if (!dir) return false;
      if (inTail(dir)) { tailBy(dir * (e.key.startsWith('Arrow') ? 60 : 240)); return true; }
      if (!e.repeat) go(dir, e.timeStamp); // (a key held down is one press)
      return true;
    },
    touchStart: e => {
      // (a second finger is a pinch: the browser's. While a field has the focus the page is the visitor's to move:
      // the keyboard is up and they may need to see around it)
      touch = e.touches === 1 ? { x: e.x, y: e.y, at: e.y, done: false, free: !env.ready() || env.typing() } : null;
    },
    touchMove: e => {
      if (!touch || e.touches !== 1) { touch = null; return false; }
      if (touch.free) return false;
      const by = touch.at - e.y; // (a finger moving up scrolls down)
      touch.at = e.y;
      if (by !== 0 && inTail(by > 0 ? 1 : -1)) {
        tailBy(by);
        touch.done = true; // (a touch that scrolled this part by hand does not also start a flight)
        return true;
      }
      const dy = touch.y - e.y, dx = touch.x - e.x;
      if (!touch.done && Math.abs(dy) >= SWIPE_PX && Math.abs(dy) > Math.abs(dx)) {
        touch.done = true; // one swipe, one section, however far the finger goes on
        go(dy > 0 ? 1 : -1, e.timeStamp);
      }
      return true;
    },
    touchEnd: () => { touch = null; },
    rest: () => { if (!flying) parked = stopAt(progress()); },
    resized: () => {
      if (flying || parked == null) return;
      env.jump(Math.round(parked * env.max()));
    },
    flying: () => flying,
    release: () => { flight++; flying = false; },
  };
}
