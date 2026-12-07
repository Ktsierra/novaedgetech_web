import { describe, it, expect } from 'vitest';
import { STOPS, StepEnv, createStepper, flightMs, glide, progressAt, shown, stepsFrom, stopAt, stopFrom } from '../src/journey/steps';

interface Flight { path: (k: number) => number; ms: number; landed: () => void; from: number; readonly top: number }
/** where a flight has the page, frame by frame (240 of them), from `k0` of its time to `k1` */
const frames = (f: Flight, k0 = 0, k1 = 1) => Array.from({ length: Math.round((k1 - k0) * 240) + 1 }, (_, i) => f.path(Math.min(1, k0 + i / 240)));
/** the share of a flight's time it spends between two scroll positions */
const timeBetween = (f: Flight, a: number, b: number) => frames(f).filter(x => x >= Math.min(a, b) && x < Math.max(a, b)).length / 241;

/** a page 10000 px long, a stepper on it, and a record of what the stepper asked for */
const page = (start = 0) => {
  const w = {
    ready: true, typing: false, zoomed: false, reduced: false, pos: start, max: 10000, tail: 0, rise: 0, pace: undefined as number | undefined,
    flights: [] as Flight[],
    cuts: [] as { top: number; landed: () => void }[],
  };
  const env: StepEnv = {
    ready: () => w.ready, typing: () => w.typing, zoomed: () => w.zoomed, pos: () => w.pos, max: () => w.max, tail: () => w.tail, rise: () => w.rise,
    jump: top => { w.pos = top; },
    fly: (path, ms, landed) => {
      // (where a flight ends is only settled when it gets there: its destination can move on the way)
      const f = { path, ms, landed, from: w.pos, get top() { return path(1); } };
      w.flights.push(f);
      latest = f;
    },
    cut: (top, landed) => { w.cuts.push({ top, landed }); latest = { top, landed }; },
    get reduced() { return w.reduced; },
    get pace() { return w.pace; },
    now: () => now,
  };
  let now = 1000;
  let latest: { top: number; landed: () => void } | null = null;
  const stepper = createStepper(env);
  const wheel = (deltaY: number, more: Partial<{ deltaX: number; deltaMode: number; ctrlKey: boolean }> = {}) =>
    stepper.wheel({ deltaX: 0, deltaMode: 0, ctrlKey: false, deltaY, timeStamp: now, ...more });
  return {
    w, stepper, wheel,
    /** time passes */
    wait: (ms: number) => { now += ms; },
    /** a trackpad flick: events every 16 ms that die away over `ms` */
    coast: (deltaY: number, ms = 1500) => {
      const taken: boolean[] = [];
      for (let t = 0; t < ms; t += 16) { taken.push(wheel(deltaY * (1 - t / ms) || Math.sign(deltaY))); now += 16; }
      return taken;
    },
    /** the last flight (or cut) arrives */
    land: () => {
      const f = latest;
      if (f) { w.pos = f.top; f.landed(); }
    },
    key: (key: string, more: Partial<{ shiftKey: boolean; repeat: boolean; ctrlKey: boolean; onControl: boolean }> = {}) =>
      stepper.key({ key, shiftKey: more.shiftKey ?? false, repeat: more.repeat ?? false, altKey: false, ctrlKey: more.ctrlKey ?? false, metaKey: false, timeStamp: now }, more.onControl ?? false),
    /** one finger dragged from y0 to y1 in 8 px moves; says whether every move was taken from the browser */
    swipe: (y0: number, y1: number, x1 = 100) => {
      stepper.touchStart({ x: 100, y: y0, touches: 1, timeStamp: now });
      const taken: boolean[] = [];
      const n = Math.max(1, Math.ceil(Math.abs(y1 - y0) / 8));
      for (let i = 1; i <= n; i++) taken.push(stepper.touchMove({ x: 100 + (x1 - 100) * i / n, y: y0 + (y1 - y0) * i / n, touches: 1, timeStamp: now }));
      stepper.touchEnd();
      return taken;
    },
  };
};

describe('the stops', () => {
  it('are the nav\'s sections, and the end of the journey (the footer comes in after the nav\'s contact stop)', () => {
    expect(STOPS).toEqual([0, 0.565, 0.76, 1]);
  });

  it('finds the next one from anywhere, in either direction', () => {
    expect(stopFrom(0, 1)).toBe(0.565);
    expect(stopFrom(0.3, 1)).toBe(0.565);
    expect(stopFrom(0.3, -1)).toBe(0);
    expect(stopFrom(0.565, 1)).toBe(0.76);
    expect(stopFrom(0.57, 1)).toBe(0.76); // (near enough to the services to count as there)
    expect(stopFrom(0.97, 1)).toBe(1); // the nav's contact stop: one more step shows the footer
    expect(stopFrom(1, 1)).toBeNull();
    expect(stopFrom(0, -1)).toBeNull();
    expect(stopFrom(1, -1)).toBe(0.76);
  });

  it('knows when the page is resting at one', () => {
    expect(stopAt(0.565)).toBe(0.565);
    expect(stopAt(0.57)).toBe(0.565);
    expect(stopAt(0.3)).toBeNull();
  });

});

describe('the address', () => {
  it('leaves it on, at the designed pace, when it says nothing', () => {
    expect(stepsFrom(null)).toEqual({ on: true, pace: 1 });
    expect(stepsFrom('')).toEqual({ on: true, pace: 1 }); // (?steps, as it was asked for before it was the default)
    expect(stepsFrom('yes')).toEqual({ on: true, pace: 1 });
  });

  it('turns it off, for a page that scrolls by hand', () => {
    for (const v of ['off', 'OFF', ' off ', '0', 'no', 'false']) expect(stepsFrom(v)).toEqual({ on: false, pace: 1 });
  });

  it('sets the pace, within reason', () => {
    expect(stepsFrom('1.5')).toEqual({ on: true, pace: 1.5 });
    expect(stepsFrom('0.8')).toEqual({ on: true, pace: 0.8 });
    expect(stepsFrom('0.01')).toEqual({ on: true, pace: 0.4 });
    expect(stepsFrom('50')).toEqual({ on: true, pace: 3 });
    expect(stepsFrom('-2')).toEqual({ on: true, pace: 1 });
  });
});

describe('the pace of a flight', () => {
  it('measures the journey by how much the picture changes along it, there and back', () => {
    expect(shown(0)).toBe(0);
    expect(shown(1)).toBeCloseTo(1, 10);
    for (let p = 0; p < 1.2; p += 0.001) {
      expect(shown(p + 0.001)).toBeGreaterThan(shown(p));
      expect(progressAt(shown(p))).toBeCloseTo(p, 9);
    }
    // deep space is a small part of the picture's journey; the dive into the city a big one
    expect(shown(0.37) - shown(0.21)).toBeLessThan(0.16 * 0.6);
    expect(shown(0.72) - shown(0.6)).toBeGreaterThan(0.12 * 1.5);
  });

  it('is off the mark at once, keeps an even pace and lands softly', () => {
    expect(glide(0)).toBe(0);
    expect(glide(1)).toBe(1);
    for (let k = 0; k < 1; k += 0.01) expect(glide(k + 0.01)).toBeGreaterThan(glide(k));
    expect(glide(0.05)).toBeGreaterThan(0.01); // moving within a twentieth of the flight
    expect(glide(0.9)).toBeGreaterThan(0.98); // the last tenth is the last 2% of the way
    // no lurch: the speed never changes by much from one moment to the next
    let was = 0;
    for (let k = 0.005; k <= 1; k += 0.005) {
      const speed = (glide(k) - glide(k - 0.005)) / 0.005;
      expect(Math.abs(speed - was)).toBeLessThan(0.06);
      was = speed;
    }
  });

  it('gives each leg a flight time by how much of the picture it goes through', () => {
    const leg = (a: number, b: number) => flightMs(shown(b) - shown(a));
    expect(leg(0, 0.565)).toBeGreaterThan(4500); // galaxy to the services
    expect(leg(0, 0.565)).toBeLessThan(5800);
    expect(leg(0.565, 0.76)).toBeGreaterThan(3500); // services to the work
    expect(leg(0.565, 0.76)).toBeLessThan(4500);
    expect(leg(0.76, 1)).toBeGreaterThan(3800); // work to the contact form
    expect(leg(0.76, 1)).toBeLessThan(5000);
    expect(flightMs(0)).toBe(1200);
    expect(flightMs(5)).toBe(7000);
  });

  it('flies every leg, either way, in one smooth move from where the page is to the stop', () => {
    for (const [start, key] of [[0, 'ArrowDown'], [5650, 'ArrowDown'], [7600, 'ArrowDown'], [10000, 'ArrowUp'], [7600, 'ArrowUp'], [5650, 'ArrowUp'], [3000, 'ArrowDown']] as const) {
      const { w, key: press } = page(start);
      press(key);
      const f = w.flights[0], at = frames(f), dir = Math.sign(f.top - start);
      expect(at[0]).toBe(start);
      expect(at[at.length - 1]).toBe(f.top);
      for (let i = 1; i < at.length; i++) {
        expect((at[i] - at[i - 1]) * dir).toBeGreaterThanOrEqual(0); // never back
        expect(Math.abs(at[i] - at[i - 1])).toBeLessThan(Math.abs(f.top - start) * 0.03); // never a jump
      }
      expect(Math.abs(at[12] - start)).toBeGreaterThan(1); // under way in a twentieth of its time
    }
  });

  it('takes its time where the picture changes most, and moves on where little does', () => {
    const { w, key } = page(0);
    key('ArrowDown');
    const f = w.flights[0];
    // the galaxy zooming in, against the same length of deep space after it
    expect(timeBetween(f, 1100, 1900)).toBeGreaterThan(timeBetween(f, 2400, 3200) * 1.6);
    // ...and Earth flying in, against the same
    expect(timeBetween(f, 3700, 4400)).toBeGreaterThan(timeBetween(f, 2500, 3200) * 1.6);
    // nothing much happens for the first 3.5% of the next leg: it is past that in a seventh of its time
    const next = page(5650);
    next.key('ArrowDown');
    expect(timeBetween(next.w.flights[0], 5650, 6000)).toBeLessThan(0.15);
  });

  it('can be made longer or shorter from the address (?steps=1.5)', () => {
    const usual = page(0), slower = page(0);
    slower.w.pace = 1.5;
    usual.key('ArrowDown');
    slower.key('ArrowDown');
    expect(slower.w.flights[0].ms).toBe(Math.round(usual.w.flights[0].ms * 1.5));
  });
});

describe('a wheel or trackpad', () => {
  it('flies one section for one gesture, however long the trackpad coasts', () => {
    const { w, coast, land, wait } = page();
    const taken = coast(120, 1500);
    expect(taken.every(Boolean)).toBe(true); // the page never scrolls by itself
    expect(w.flights).toHaveLength(1);
    expect(w.flights[0]).toMatchObject({ top: 5650, ms: flightMs(shown(0.565)) });
    // the same stream still coasting when the flight lands (a short leg can be over first) starts nothing
    land();
    coast(40, 600);
    expect(w.flights).toHaveLength(1);
    // the next gesture, after a pause, does
    wait(250);
    coast(120, 800);
    expect(w.flights).toHaveLength(2);
    expect(w.flights[1].top).toBe(7600);
  });

  it('ignores everything until the flight has landed', () => {
    const { w, wheel, wait, land } = page();
    wheel(100);
    for (let i = 0; i < 5; i++) { wait(400); expect(wheel(100)).toBe(true); expect(wheel(-100)).toBe(true); wait(400); }
    expect(w.flights).toHaveLength(1);
    land();
    wait(400);
    wheel(-100);
    expect(w.flights).toHaveLength(2);
    expect(w.flights[1].top).toBe(0);
  });

  it('takes a new scroll made in the last moments of a landing, when the picture is all but there', () => {
    const { w, stepper, wheel, wait } = page();
    wheel(100);
    const f = w.flights[0];
    // most of the way: still locked
    w.pos = frames(f, 0, 0.7).pop() ?? 0;
    wait(3000);
    wheel(100);
    expect(w.flights).toHaveLength(1);
    // crawling in over the last few px
    const end = frames(f, 0.7, 0.97);
    w.pos = end.pop() ?? 0;
    expect(5650 - w.pos).toBeLessThan(120);
    expect(5650 - w.pos).toBeGreaterThan(0);
    wait(300);
    // (a scroll made before that, which the page only gets to now, is still not a new request)
    expect(stepper.wheel({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, timeStamp: 3500 })).toBe(true);
    expect(w.flights).toHaveLength(1);
    wait(300);
    wheel(100);
    expect(w.flights).toHaveLength(2);
    expect(w.flights[1].top).toBe(7600);
    expect(w.flights[1].path(0)).toBe(w.pos); // from where the first had got to
    // the flight it took over from cannot unlock this one
    f.landed();
    expect(stepper.flying()).toBe(true);
  });

  it('judges a scroll by when it was made: one made in flight but delivered after landing is still ignored', () => {
    const { w, stepper, wait, land } = page();
    stepper.wheel({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, timeStamp: 1000 });
    wait(6020);
    land(); // (the page was busy: it only now gets to what the visitor did three seconds ago)
    expect(stepper.wheel({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, timeStamp: 4000 })).toBe(true);
    expect(stepper.key({ key: 'ArrowDown', shiftKey: false, repeat: false, altKey: false, ctrlKey: false, metaKey: false, timeStamp: 4500 }, false)).toBe(true);
    expect(w.flights).toHaveLength(1);
    wait(300);
    expect(stepper.wheel({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, timeStamp: 1000 + 6020 + 300 })).toBe(true);
    expect(w.flights).toHaveLength(2);
  });

  it('goes nowhere past either end, and still keeps the page from scrolling', () => {
    const top = page(0);
    expect(top.wheel(-100)).toBe(true);
    expect(top.w.flights).toHaveLength(0);
    const end = page(10000);
    expect(end.wheel(100)).toBe(true);
    expect(end.w.flights).toHaveLength(0);
  });

  it('steps from wherever the page is (a reload, a nav link, find-in-page)', () => {
    const between = page(3000);
    between.wheel(100);
    expect(between.w.flights[0].top).toBe(5650);
    const contact = page(9700); // the nav's contact link
    contact.wheel(100);
    expect(contact.w.flights[0].top).toBe(10000);
    expect(contact.w.flights[0].ms).toBeLessThan(1600); // (a short hop)
  });

  it('leaves the browser its own: zoom, sideways scrolling, a form field in use, a page still loading', () => {
    const { w, wheel } = page();
    expect(wheel(100, { ctrlKey: true })).toBe(false);
    expect(wheel(10, { deltaX: 80 })).toBe(false);
    w.typing = true;
    expect(wheel(100)).toBe(false);
    w.typing = false;
    w.ready = false;
    expect(wheel(100)).toBe(false);
    expect(w.flights).toHaveLength(0);
  });

  it('cuts instead of flying for visitors who asked for less motion, still one section a gesture', () => {
    const { w, coast, land, wait } = page();
    w.reduced = true;
    coast(120, 1500); // (the cut is over long before the trackpad stops coasting)
    expect(w.flights).toHaveLength(0);
    expect(w.cuts).toHaveLength(1);
    expect(w.cuts[0].top).toBe(5650);
    land();
    coast(60, 700);
    expect(w.cuts).toHaveLength(1);
    wait(250);
    coast(120, 300);
    expect(w.cuts).toHaveLength(2);
  });
});

describe('the keyboard', () => {
  it('steps with the scrolling keys', () => {
    const { w, key, land } = page();
    for (const k of ['ArrowDown', 'PageDown', ' ']) { expect(key(k)).toBe(true); land(); }
    expect(w.flights.map(f => f.top)).toEqual([5650, 7600, 10000]);
    for (const [k, more] of [['ArrowUp', {}], ['PageUp', {}], [' ', { shiftKey: true }]] as const) { expect(key(k, more)).toBe(true); land(); }
    expect(w.flights.slice(3).map(f => f.top)).toEqual([7600, 5650, 0]);
  });

  it('treats a key held down as one press', () => {
    const { w, key, land } = page();
    key('ArrowDown');
    land();
    for (let i = 0; i < 20; i++) expect(key('ArrowDown', { repeat: true })).toBe(true);
    expect(w.flights).toHaveLength(1);
  });

  it('leaves typing, shortcuts and a focused button alone', () => {
    const { w, key } = page();
    expect(key('a')).toBe(false);
    expect(key('ArrowDown', { ctrlKey: true })).toBe(false);
    expect(key(' ', { onControl: true })).toBe(false); // Space presses the button
    expect(key('ArrowDown', { onControl: true })).toBe(true);
    w.typing = true;
    expect(key(' ')).toBe(false);
    expect(key('ArrowUp')).toBe(false);
    expect(w.flights).toHaveLength(1);
  });

  it('cuts to either end with Home and End when that is too far to fly', () => {
    const { w, key, land } = page();
    expect(key('End')).toBe(true);
    expect(w.cuts[0].top).toBe(10000);
    land();
    expect(key('End')).toBe(true); // already there
    expect(w.cuts).toHaveLength(1);
    key('Home');
    expect(w.cuts[1].top).toBe(0);
    const near = page(7600);
    near.key('End');
    expect(near.w.flights[0].top).toBe(10000); // (a short way: a flight)
  });
});

describe('the last stop', () => {
  it('rests on the page\'s final picture, as far past the journey\'s end as keeps the whole form in view, in one move', () => {
    const { w, stepper, wheel, wait, land } = page(7600);
    wheel(100);
    const f = w.flights[0];
    const before = frames(f, 0, 0.45);
    // how far the contact column can slide up is only known once it is on screen, part of the way there
    // (a laptop-sized window)
    w.tail = 136; w.rise = 136;
    const after = frames(f, 0.45, 1);
    expect(after[after.length - 1]).toBe(10136);
    // the flight takes that in without a jump, and without stopping at the journey's end on the way
    const at = [...before, ...after.slice(1)];
    for (let i = 1; i < at.length; i++) {
      expect(at[i]).toBeGreaterThanOrEqual(at[i - 1]);
      expect(at[i] - at[i - 1]).toBeLessThan(60);
    }
    const stillMoving = at.filter(x => x > 9990 && x < 10130);
    expect(stillMoving.length).toBeGreaterThan(8);
    for (let i = 1; i < stillMoving.length; i++) expect(stillMoving[i]).toBeGreaterThan(stillMoving[i - 1]);
    land();
    expect(w.pos).toBe(10136);
    expect(stepper.flying()).toBe(false);
    expect(w.flights).toHaveLength(1);
    // nothing further down; one gesture up flies straight back to the work
    wait(300);
    wheel(100);
    expect(w.flights).toHaveLength(1);
    wait(300);
    wheel(-100);
    expect(w.flights[1].top).toBe(7600);
    expect(w.flights[1].path(0)).toBe(10136);
  });

  it('knows where that is from the start, the second time round', () => {
    const { w, wheel } = page(7600);
    w.tail = 136; w.rise = 136; // (measured on an earlier visit to the contact form)
    wheel(100);
    expect(w.flights[0].top).toBe(10136);
    const at = frames(w.flights[0]);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeLessThan(60);
  });

  it('comes the rest of the way after landing when the column was measured too late to take in', () => {
    const { w, stepper, wheel, land } = page(7600);
    wheel(100);
    frames(w.flights[0], 0, 0.9);
    w.tail = 136; w.rise = 136;
    const end = frames(w.flights[0], 0.9, 1);
    expect(end[end.length - 1]).toBe(10000); // (no lurch in the last moments of the flight)
    land();
    expect(stepper.flying()).toBe(true); // still coming in
    expect(w.flights[1].top).toBe(10136);
    expect(w.flights[1].ms).toBe(894);
    land();
    expect(stepper.flying()).toBe(false);
  });

  it('comes the rest of the way when there is more of it than before (the form grew)', () => {
    const { w, wheel, wait } = page(10136);
    w.tail = 209; w.rise = 209;
    wait(300);
    wheel(100);
    expect(w.flights[0].top).toBe(10209);
  });

  it('jumps there after a cut, for visitors who asked for less motion', () => {
    const { w, stepper, wheel, land } = page(7600);
    w.reduced = true;
    wheel(100);
    w.tail = 136; w.rise = 136;
    land();
    expect(w.pos).toBe(10136);
    expect(stepper.flying()).toBe(false);
  });

  it('on a very short screen stops where the form is whole, and leaves the rest to be scrolled by hand', () => {
    const { w, wheel, wait, land } = page(7600);
    wheel(100);
    w.tail = 200; w.rise = 50;
    land();
    land();
    expect(w.pos).toBe(10050);
    wait(300);
    wheel(80);
    expect(w.pos).toBe(10130);
    wheel(500);
    expect(w.pos).toBe(10200);
    for (let i = 0; i < 10; i++) wheel(-60);
    expect(w.pos).toBe(10050);
    expect(w.flights).toHaveLength(2);
    wait(300);
    wheel(-60);
    expect(w.flights[2].top).toBe(7600);
  });
});

describe('the last stretch, past the journey\'s end (the footer on a short screen)', () => {
  it('scrolls by hand, between the end of the journey and its own', () => {
    const { w, wheel, wait } = page(10000);
    w.tail = 120;
    expect(wheel(50)).toBe(true);
    expect(w.pos).toBe(10050);
    wheel(500);
    expect(w.pos).toBe(10120);
    wheel(3, { deltaMode: 1 }); // (a mouse that reports lines)
    expect(w.pos).toBe(10120);
    wheel(-60);
    expect(w.pos).toBe(10060);
    // scrolling back up stops at the journey's end: the rest of that gesture does not fly off
    for (let i = 0; i < 20; i++) wheel(-40);
    expect(w.pos).toBe(10000);
    expect(w.flights).toHaveLength(0);
    // a new gesture from there does
    wait(250);
    wheel(-40);
    expect(w.flights[0].top).toBe(7600);
  });

  it('scrolls by key too', () => {
    const { w, key } = page(10000);
    w.tail = 120;
    key('ArrowDown');
    expect(w.pos).toBe(10060);
    key('PageDown');
    expect(w.pos).toBe(10120);
    key('ArrowUp');
    key('ArrowUp');
    expect(w.pos).toBe(10000);
    key('ArrowUp');
    expect(w.flights[0].top).toBe(7600);
  });
});

describe('a page the visitor has zoomed in on', () => {
  it('is theirs to move around: a finger, the wheel and the keys are left to the browser until it is back to size', () => {
    const { w, wheel, key, swipe } = page(5650);
    w.zoomed = true;
    expect(swipe(600, 200).some(Boolean)).toBe(false);
    expect(wheel(100)).toBe(false);
    expect(key('ArrowDown')).toBe(false);
    expect(key(' ')).toBe(false);
    expect(w.flights).toHaveLength(0);
    w.zoomed = false;
    expect(swipe(600, 200).every(Boolean)).toBe(true);
    expect(w.flights).toHaveLength(1);
  });
});

describe('a window that changes size', () => {
  it('goes back to the stop the page was resting at', () => {
    const { w, stepper } = page(5650);
    stepper.rest();
    w.max = 8000; // (the journey is as long as the window is tall)
    stepper.resized();
    expect(w.pos).toBe(4520);
  });

  it('in flight, the flight goes on to where the stop is now', () => {
    const { w, key } = page(0);
    key('ArrowDown');
    const f = w.flights[0];
    frames(f, 0, 0.5);
    w.max = 8000;
    const rest = frames(f, 0.5, 1);
    expect(rest[rest.length - 1]).toBe(4520);
    for (let i = 1; i < rest.length; i++) expect(Math.abs(rest[i] - rest[i - 1])).toBeLessThan(60);
  });

  it('leaves a page between stops, or in flight, where it is', () => {
    const between = page(3000);
    between.stepper.rest();
    between.w.max = 8000;
    between.stepper.resized();
    expect(between.w.pos).toBe(3000);
    const flying = page(0);
    flying.stepper.rest();
    flying.wheel(100);
    flying.w.pos = 2000;
    flying.stepper.rest();
    flying.w.max = 8000;
    flying.stepper.resized();
    expect(flying.w.pos).toBe(2000);
  });
});

describe('a nav link during a flight', () => {
  it('takes over, and the flight it called off cannot unlock a later one', () => {
    const { w, stepper, wheel, wait } = page();
    wheel(100);
    const first = w.flights[0];
    expect(stepper.flying()).toBe(true);
    stepper.release();
    expect(stepper.flying()).toBe(false);
    w.pos = 7600; // where the link went
    wait(300);
    wheel(100);
    expect(w.flights[1].top).toBe(10000);
    first.landed();
    expect(stepper.flying()).toBe(true);
  });
});

describe('a finger', () => {
  it('flies one section for one swipe, however far it drags', () => {
    const { w, swipe, land } = page();
    const taken = swipe(600, 200);
    expect(taken.every(Boolean)).toBe(true);
    expect(w.flights).toHaveLength(1);
    expect(w.flights[0].top).toBe(5650);
    land();
    swipe(200, 600); // dragging down goes back
    expect(w.flights[1].top).toBe(0);
  });

  it('needs a real swipe: a tap that wobbles, or a sideways drag, starts nothing', () => {
    const { w, swipe } = page();
    swipe(400, 384);
    swipe(400, 360, 300);
    expect(w.flights).toHaveLength(0);
  });

  it('leaves a pinch, and a form in use, to the browser', () => {
    const { w, stepper, swipe } = page();
    stepper.touchStart({ x: 100, y: 500, touches: 2, timeStamp: 0 });
    expect(stepper.touchMove({ x: 100, y: 300, touches: 2, timeStamp: 0 })).toBe(false);
    stepper.touchEnd();
    // a second finger joining a swipe ends it
    stepper.touchStart({ x: 100, y: 500, touches: 1, timeStamp: 0 });
    expect(stepper.touchMove({ x: 100, y: 490, touches: 1, timeStamp: 0 })).toBe(true);
    expect(stepper.touchMove({ x: 100, y: 300, touches: 2, timeStamp: 0 })).toBe(false);
    stepper.touchEnd();
    w.typing = true;
    expect(swipe(600, 200).some(Boolean)).toBe(false);
    expect(w.flights).toHaveLength(0);
  });

  it('drags the last stretch by hand, and a drag that did so does not also fly off', () => {
    const { w, swipe } = page(10000);
    w.tail = 120;
    swipe(600, 540);
    expect(w.pos).toBe(10060);
    swipe(300, 700); // all the way back up and on
    expect(w.pos).toBe(10000);
    expect(w.flights).toHaveLength(0);
    swipe(300, 400);
    expect(w.flights[0].top).toBe(7600);
  });
});
