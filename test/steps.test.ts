import { describe, it, expect } from 'vitest';
import { STOPS, StepEnv, createStepper, flightMs, stopAt, stopFrom } from '../src/journey/steps';

/** a page 10000 px long, a stepper on it, and a record of what the stepper asked for */
const page = (start = 0) => {
  const w = {
    ready: true, typing: false, reduced: false, pos: start, max: 10000, tail: 0, rise: 0,
    flights: [] as { top: number; ms: number; landed: () => void }[],
    cuts: [] as { top: number; landed: () => void }[],
  };
  const env: StepEnv = {
    ready: () => w.ready, typing: () => w.typing, pos: () => w.pos, max: () => w.max, tail: () => w.tail, rise: () => w.rise,
    jump: top => { w.pos = top; },
    fly: (top, ms, landed) => { w.flights.push({ top, ms, landed }); latest = { top, landed }; },
    cut: (top, landed) => { w.cuts.push({ top, landed }); latest = { top, landed }; },
    get reduced() { return w.reduced; },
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

  it('gives each leg a flight time by its length', () => {
    expect(flightMs(0.565)).toBe(6020); // galaxy to the services
    expect(flightMs(0.195)).toBe(3060); // services to the work
    expect(flightMs(0.24)).toBe(3420); // work to the contact form
    expect(flightMs(0.03)).toBe(1740);
    expect(flightMs(1)).toBe(6500);
  });
});

describe('a wheel or trackpad', () => {
  it('flies one section for one gesture, however long the trackpad coasts', () => {
    const { w, coast, land, wait } = page();
    const taken = coast(120, 1500);
    expect(taken.every(Boolean)).toBe(true); // the page never scrolls by itself
    expect(w.flights).toHaveLength(1);
    expect(w.flights[0]).toMatchObject({ top: 5650, ms: 6020 });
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
    expect(contact.w.flights[0]).toMatchObject({ top: 10000, ms: 1740 });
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
  it('rests on the page\'s final picture: as far past the journey\'s end as keeps the whole form in view', () => {
    const { w, stepper, wheel, wait, land } = page(7600);
    wheel(100);
    w.tail = 136; w.rise = 136; // (known once the contact column is on screen: a laptop-sized window)
    land();
    expect(stepper.flying()).toBe(true); // still coming in
    expect(w.flights[1]).toMatchObject({ top: 10136, ms: 894 });
    land();
    expect(stepper.flying()).toBe(false);
    // nothing further down; one gesture up flies straight back to the work
    wait(300);
    wheel(100);
    expect(w.flights).toHaveLength(2);
    wait(300);
    wheel(-100);
    expect(w.flights[2].top).toBe(7600);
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

describe('a window that changes size', () => {
  it('goes back to the stop the page was resting at', () => {
    const { w, stepper } = page(5650);
    stepper.rest();
    w.max = 8000; // (the journey is as long as the window is tall)
    stepper.resized();
    expect(w.pos).toBe(4520);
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
