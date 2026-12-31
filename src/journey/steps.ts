/**
 * The journey, taken a section at a time.
 *
 * The page is one long scroll, and the engine turns the scroll position into the journey (engine.ts). A scroll
 * gesture does not scroll the page: it starts a flight to the next section, at the flight's own pace, and further
 * scrolling is ignored until it is all but there. Three gestures take a visitor from the galaxy to the contact
 * form, where scrolling it by hand takes about ten screens.
 *
 * This is how the site works unless the address says otherwise (`stepsFrom`): `?steps=off` leaves the page to be
 * scrolled by hand, as it was before.
 *
 * Underneath, nothing changes: a flight is the page being scrolled for the visitor, so the nav links, the scenes
 * and everything else that follows the scroll position work as they did.
 *
 * A flight is paced by the picture, not by the scroll: the journey was laid out for a hand on the wheel, and along
 * it the picture changes very unevenly (see `CHANGE`). Scrolled at an even pace it sits still, then a whole scene
 * goes by in half a second. So a flight moves quickly where little changes and takes its time where a lot does.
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

/**
 * How much the picture changes for a step of scroll, along the journey (1 is about the average). Measured: the
 * journey was recorded frame by frame at an even pace, and this is how much one frame differed from the next,
 * evened out and rounded. The peaks are the galaxy zooming in, the fly-in to Earth, the dive through the clouds
 * into the city and the window that becomes the laptop screen; the troughs are deep space and the stretches where
 * a section sits still for its text.
 */
const CHANGE: readonly (readonly [number, number])[] = [
  [0, 1.3], [0.04, 0.6], [0.06, 0.45], [0.09, 0.5], // the opening words leave
  [0.12, 1.3], [0.14, 2], [0.16, 2], [0.18, 0.9], [0.2, 0.6], // the galaxy zooms in
  [0.37, 0.6], [0.39, 1], [0.4, 1.9], [0.425, 2], [0.435, 0.7], [0.46, 0.45], // deep space, then Earth flies in
  [0.59, 0.45], [0.605, 1.6], [0.62, 3.2], [0.635, 2.8], [0.65, 1.9], // in orbit for the services, then the dive
  [0.71, 2.2], [0.73, 1.7], [0.79, 1.6], [0.83, 2.1], // the city, and the work
  [0.85, 3], [0.885, 3.2], [0.895, 1.6], [0.915, 1.4], [0.935, 0.35], [1, 0.35], // up to the window, which becomes the laptop
];
/** ...and past the journey's end, where the contact column slides up (per journey length of scroll, as above) */
const CHANGE_TAIL = 1.6;
// how much has changed by each of those points
const SUM: number[] = [0];
for (let i = 1; i < CHANGE.length; i++) SUM.push(SUM[i - 1] + (CHANGE[i][0] - CHANGE[i - 1][0]) * (CHANGE[i][1] + CHANGE[i - 1][1]) / 2);
const WHOLE = SUM[SUM.length - 1];

/**
 * How much of the journey's picture has gone by at progress `p`: 0 at the top, 1 at the journey's end, more past
 * it (where `p` goes on counting the scroll in journey lengths).
 */
export const shown = (p: number): number => {
  if (p <= 0) return 0;
  if (p >= 1) return 1 + (p - 1) * CHANGE_TAIL / WHOLE;
  let i = 1;
  while (CHANGE[i][0] < p) i++;
  const [p0, c0] = CHANGE[i - 1], [p1, c1] = CHANGE[i];
  const u = p - p0;
  return (SUM[i - 1] + c0 * u + (c1 - c0) / (p1 - p0) * u * u / 2) / WHOLE;
};

/** ...and the other way round: the progress by which that much of it has gone by */
export const progressAt = (s: number): number => {
  if (s <= 0) return 0;
  if (s >= 1) return 1 + (s - 1) * WHOLE / CHANGE_TAIL;
  const sum = s * WHOLE;
  let i = 1;
  while (SUM[i] < sum) i++;
  const [p0, c0] = CHANGE[i - 1], [p1, c1] = CHANGE[i];
  const slope = (c1 - c0) / (p1 - p0), d = sum - SUM[i - 1];
  return p0 + (Math.abs(slope) < 1e-9 ? d / c0 : (Math.sqrt(Math.max(0, c0 * c0 + 2 * slope * d)) - c0) / slope);
};

/** the share of a flight's time spent picking up speed, and coming to rest */
const UP = 0.14, DOWN = 0.5;
/**
 * How far along a flight is, for 0..1 of its time: off the mark at once (the visitor has just scrolled), an even
 * pace, then a long, soft landing.
 */
export const glide = (k: number): number => {
  const all = UP / 2 + (1 - UP - DOWN) + DOWN / 2;
  if (k <= 0) return 0;
  if (k >= 1) return 1;
  if (k < UP) return k * k / (2 * UP) / all;
  if (k <= 1 - DOWN) return (UP / 2 + k - UP) / all;
  const u = (k - (1 - DOWN)) / DOWN;
  return (UP / 2 + 1 - UP - DOWN + DOWN * (u / 2 + Math.sin(Math.PI * u) / (2 * Math.PI))) / all;
};
const sstep = (k: number) => { const t = clamp(k, 0, 1); return t * t * (3 - 2 * t); };

/**
 * What the address says about all this (its `steps` parameter). Nothing: on, at the pace it was designed for.
 * `?steps=off` (or 0, no, false): off, and the page scrolls by hand. `?steps=1.5`: on, with flights half as long
 * again (0.8: a fifth shorter), to try a pace.
 */
export const stepsFrom = (value: string | null): { on: boolean; pace: number } => {
  const v = (value ?? '').trim().toLowerCase();
  if (v === 'off' || v === 'no' || v === 'false' || v === '0') return { on: false, pace: 1 };
  const n = parseFloat(v);
  return { on: true, pace: Number.isFinite(n) && n > 0 ? clamp(n, 0.4, 3) : 1 };
};

/** how long a flight takes, by how much of the picture it goes through: long enough to watch, short enough to wait for */
export const flightMs = (change: number) => Math.round(clamp(1200 + change * 10000, 1200, 7000));
/** a destination that moves this late in a flight is left for after the landing: there is no room to ease it in */
const LATE = 0.85;

export interface StepEnv {
  /** the loader has gone and the page is in use */
  ready: () => boolean;
  /** a form field has the focus: its keys and its scrolling are its own */
  typing: () => boolean;
  /**
   * The visitor has zoomed in with two fingers: a finger, the wheel and the keys are how they move around the
   * enlarged page, so those are left alone until it is back to its own size.
   */
  zoomed?: () => boolean;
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
  /**
   * Flies along `path` in `ms` and says when it has landed. `path` says where the page is scrolled to, in px, for
   * 0..1 of that time, and `to` is where it is headed as far as is known now. It may take off a moment later (what it
   * will fly past has to be ready).
   */
  fly: (path: (k: number) => number, ms: number, landed: () => void, to: number) => void;
  /** goes there behind the veil (no flight: reduced motion, or too far to fly) and says when the veil is off again */
  cut: (top: number, landed: () => void) => void;
  /** the visitor asked for less motion: every step is a cut */
  reduced: boolean;
  /** how much longer than designed the flights take (1: as designed; see `stepsFrom`) */
  pace?: number;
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
  // The last moments of a landing are a crawl (the picture is all but there): a new scroll made then is not made to
  // wait for it, and the next flight takes off from where this one has got to
  let nearAt = Infinity;
  const during = (stamp: number) => (flying && !(stamp > 0 && stamp >= nearAt)) || (stamp > 0 && stamp < landedAt); // (0: an event with no time on it)
  let lastWheel = -Infinity;
  let parked: number | null = null;
  let touch: { x: number; y: number; at: number; done: boolean; free: boolean } | null = null;

  /** the page is the visitor's own to move just now */
  const theirs = () => env.typing() || (env.zoomed?.() ?? false);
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
    nearAt = Infinity;
    move(() => {
      if (id !== flight) return;
      if (then) { then(); return; }
      flying = false;
      landedAt = env.now();
    });
  };
  /**
   * What is left to the last stop's resting place once a flight is in. Normally nothing: the flight ends there
   * (see `to`). This is for a column that grew afterwards, or too late in the flight for it to follow.
   */
  const settle = () => {
    const from = env.pos(), top = base(), far = top - from;
    if (far <= 1) { flying = false; landedAt = env.now(); return; }
    if (env.reduced) { env.jump(top); flying = false; landedAt = env.now(); return; }
    launch(landed => { env.fly(k => from + far * sstep(k), Math.round(clamp(350 + far * 4, 450, 900)), landed, top); });
  };
  const to = (stop: number) => {
    const last = stop >= 1;
    const from = env.pos(), max = Math.max(1, env.max());
    // (the last stop rests past the journey's end, as far as is known of that by now: see `base`)
    const dest = () => last ? Math.round(base()) : Math.round(stop * env.max());
    const top = dest();
    const dist = Math.abs(Math.min(top, max) - Math.min(from, max)) / max;
    // (the first leg is the longest there is to fly; Home and End from the far side are cut, like the nav's far jumps)
    if (env.reduced || dist > 0.6) { launch(landed => { env.cut(Math.round(stop * max), landed); }, last ? settle : undefined); return; }
    const s0 = shown(from / max), s1 = shown(top / max), p0 = from / max, p1 = top / max;
    // The destination can move during the flight: how far the contact column can slide up is only known once it
    // is on screen, half way there (and a window can change size). Each move is eased in from when it was seen,
    // on top of the flight, so the page still comes to rest once, where it should.
    let aim = top;
    const moves: { by: number; at: number }[] = [];
    const path = (k: number) => {
      const now = dest();
      if (Math.abs(now - aim) > 1 && k <= LATE) { moves.push({ by: now - aim, at: k }); aim = now; }
      const along = k <= 0 ? 0 : k >= 1 || p1 === p0 ? 1 : (progressAt(s0 + (s1 - s0) * glide(k)) - p0) / (p1 - p0);
      let x = from + (top - from) * along;
      for (const m of moves) x += m.by * sstep((k - m.at) / (1 - m.at));
      if (nearAt === Infinity && k > 0.5 && Math.abs(aim - x) <= NEAR * max) nearAt = env.now();
      return x;
    };
    launch(landed => { env.fly(path, Math.round(flightMs(Math.abs(s1 - s0)) * (env.pace ?? 1)), landed, top); }, last ? settle : undefined);
  };
  const go = (dir: 1 | -1, stamp: number) => {
    if (during(stamp) || !env.ready()) return;
    const stop = stopFrom(progress(), dir);
    if (stop != null) to(stop);
    // at the last stop, with more of it to rest on than before (the form grew, the window changed): the rest of the way
    else if (!flying && dir > 0 && base() - env.pos() > 1) { flying = true; settle(); }
  };
  /** in the part that is scrolled by hand */
  const inTail = (dir: number) => !flying && end() - base() > 1 && env.pos() >= base() - 1 && (dir > 0 || env.pos() > base() + 1);
  const tailBy = (px: number) => { env.jump(clamp(env.pos() + px, base(), end())); };

  return {
    wheel: e => {
      // pinch-zoom (which arrives as ctrl+wheel) and sideways scrolling are the browser's
      if (e.ctrlKey || !env.ready() || theirs() || Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.deltaY === 0) return false;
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
      if (!env.ready() || theirs() || e.altKey || e.ctrlKey || e.metaKey) return false;
      if (e.key === 'Home' || e.key === 'End') {
        const end = e.key === 'Home' ? 0 : 1;
        if (!flying && !during(e.timeStamp) && !e.repeat && Math.abs(progress() - end) > NEAR) to(end);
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
      // the keyboard is up and they may need to see around it. And so it is while they have it zoomed in)
      touch = e.touches === 1 ? { x: e.x, y: e.y, at: e.y, done: false, free: !env.ready() || theirs() } : null;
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
