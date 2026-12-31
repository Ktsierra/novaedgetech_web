/**
 * Getting the 3D scenes ready (building them, uploading textures, compiling shaders) shares the page with whatever is
 * moving on it, and nothing on it may stutter. So that work is cut into small pieces, and this gate decides when each
 * of them runs:
 *
 * - only while the page is at rest: open, and not on its way to another section. While the galaxy forms behind the
 *   loader, and during a flight, there is none of it at all. `still()`
 * - a few milliseconds of it after each frame, so the next frame is on time. `turn()` is asked for before a piece for
 *   the processor, `gpu()` before one for the graphics card
 * - and a flight does not start while a piece is under way. `idle()`
 *
 * Every scene asks the same gate, so they queue instead of piling up.
 */

export interface GateEnv {
  now: () => number;
  /** resolves once a frame has been painted (or straight away when none are being shown) */
  frame: () => Promise<void>;
  /** whether frames are being shown at all: a background tab shows none */
  shown: () => boolean;
  /** told about every piece of work once it has run: its name, when it started, how long it took (the load report) */
  note?: (tag: string, at: number, ms: number, gpu: boolean) => void;
}

export interface Gate {
  /**
   * Between small pieces of work: carries on while this frame's share lasts, otherwise waits for the next frame.
   * `tag` names the piece that follows (for the load report). `first` is for what is on screen while the page loads:
   * it jumps the queue, and does not wait for the page to be at rest.
   */
  turn: (tag?: string, first?: boolean) => Promise<void>;
  /** Before a piece of work for the graphics card: it gets a frame that nothing else has used much of. */
  gpu: (tag?: string) => Promise<void>;
  /** Runs `work`, a piece that takes longer than this frame (it waits for the graphics card): until it is over the gate is not `idle`. */
  piece: <V>(work: () => Promise<V>) => Promise<V>;
  /** Whether the page is at rest: pieces only run while it is. */
  still: (on: boolean) => void;
  /** Whether no piece is under way: with the page no longer `still`, none will start either. */
  idle: () => boolean;
  /** Whether there are pieces waiting or running. */
  working: () => boolean;
}

/** work per frame, in ms: a 60 Hz frame is 16.7 ms, and drawing the page needs its part of it */
const BUDGET = 6;

interface Waiter { part: number; tag: string; gpu: boolean; first: boolean; go: () => void }

export function createGate(env: GateEnv): Gate {
  let opened = -Infinity; // when this frame's share began
  let wait = 0; // how long a frame takes to come round, smoothed
  let serving = false, calm = true, pieces = 0;
  const lanes: Waiter[][] = [[], []];
  // A device whose frames are slow to come round anyway (`wait` well over a 30 fps frame) isn't going to look
  // smooth, and getting ready would take for ever at a few ms a frame: its share grows with the wait
  const budget = () => Math.max(BUDGET, wait - 25);
  const open = async () => {
    const asked = env.now();
    await env.frame();
    opened = env.now();
    wait += (opened - asked - wait) * 0.25;
  };
  // (a background tab shows nothing that could stutter)
  const free = () => calm || !env.shown();
  const next = () => lanes[0].shift() ?? (free() ? lanes[1].shift() : undefined);
  // requests are served in order (the first lane before the other); each one continues in the current frame
  // while `part` of its share is unused
  const serve = async () => {
    serving = true;
    while (lanes[0].length || lanes[1].length) {
      const w = next();
      if (!w) { await env.frame(); continue; }
      if (env.now() - opened >= budget() * w.part) {
        await open();
        // the page may have set off meanwhile: back to the head of the line
        if (!w.first && !free()) { lanes[1].unshift(w); continue; }
      }
      const began = env.now();
      w.go();
      // the next request is only looked at once this one's piece has had its chance to run (a few microtasks on:
      // awaits nest), so the time that piece takes counts against the share
      for (let i = 0; i < 8; i++) await Promise.resolve();
      env.note?.(w.tag, began, env.now() - began, w.gpu);
    }
    serving = false;
  };
  const ask = (part: number, tag: string, gpu: boolean, first = false) => new Promise<void>(go => {
    lanes[first ? 0 : 1].push({ part, tag, gpu, first, go });
    if (!serving) void serve();
  });
  return {
    turn: (tag = '', first = false) => ask(1, tag, false, first),
    gpu: (tag = '') => ask(0.4, tag, true),
    piece: async work => {
      pieces++;
      try { return await work(); } finally { pieces--; }
    },
    still: on => { calm = on; },
    idle: () => pieces === 0,
    working: () => pieces > 0 || lanes[1].length > 0,
  };
}

/** a task of its own, as soon as possible (timers are clamped, and throttled in background tabs) */
export const soon = (fn: () => void) => {
  if (typeof MessageChannel !== 'function') { setTimeout(fn, 0); return; }
  const ch = new MessageChannel();
  ch.port1.onmessage = () => { ch.port1.close(); fn(); };
  ch.port2.postMessage(0);
};

const shown = () => typeof document !== 'undefined' && document.visibilityState === 'visible' && typeof requestAnimationFrame === 'function';

const frame = () => new Promise<void>(resolve => {
  let fallback = 0;
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    clearTimeout(fallback);
    resolve();
  };
  // a background tab draws no frames: nothing to wait for (or protect), so setup runs at full speed there
  if (!shown()) { soon(go); return; }
  // just after the frame is painted, which leaves the rest of the interval before the next one
  requestAnimationFrame(() => { soon(go); });
  // frames can stop while we wait (the tab gets hidden)
  fallback = window.setTimeout(go, 150);
});

type Note = NonNullable<GateEnv['note']>;
let listener: Note | null = null;
/** For the load report (?loadreport): hear about every piece of setup work as it finishes. */
export const record = (fn: Note | null) => { listener = fn; };

const gate = createGate({ now: () => performance.now(), frame, shown, note: (tag, at, ms, gpu) => { listener?.(tag, at, ms, gpu); } });
export const { turn, gpu, piece, still, idle, working } = gate;

/**
 * For long loops: check `due()` every so often and `await rest()` when it is, so each piece of the loop only
 * runs for a few milliseconds.
 */
export const pacer = (tag = '', ms = 4, first = false) => {
  let mark = performance.now();
  return {
    due: () => performance.now() - mark >= ms,
    rest: async () => { await turn(tag, first); mark = performance.now(); },
  };
};
