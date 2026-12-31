import { describe, it, expect } from 'vitest';
import { createGate, gpu, turn } from '../src/journey/schedule';

/** a gate on a hand-cranked clock: frames only come when the test says so */
const rig = () => {
  let t = 0, visible = true;
  const waiting: (() => void)[] = [];
  const notes: [string, number, number, boolean][] = [];
  const gate = createGate({
    now: () => t,
    frame: () => new Promise<void>(res => { waiting.push(res); }),
    shown: () => visible,
    note: (tag, at, ms, onGpu) => { notes.push([tag, at, ms, onGpu]); },
  });
  const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
  return {
    gate, settle, notes,
    spend: (ms: number) => { t += ms; },
    hide: () => { visible = false; },
    /** the next frame is painted `after` ms from now (everything waiting for a frame hears of it) */
    frame: async (after = 0) => { t += after; waiting.splice(0).forEach(go => { go(); }); await settle(); },
  };
};

describe('getting ready, a little after each frame', () => {
  it('runs pieces while the frame\'s share lasts, then waits for the next frame', async () => {
    const { gate, spend, frame, settle } = rig();
    let done = 0;
    void (async () => {
      for (let i = 0; i < 4; i++) { await gate.turn(); done++; spend(2.5); }
    })();
    await settle();
    expect(done).toBe(0); // nothing before the first frame is painted
    await frame();
    expect(done).toBe(3); // the third piece started with 5 of the 6 ms used
    await frame();
    expect(done).toBe(4);
  });

  it('gives a piece for the graphics card a frame that nothing else has used much of', async () => {
    const { gate, spend, frame, settle } = rig();
    const ran: string[] = [];
    void (async () => { await gate.turn(); ran.push('small'); spend(3); await gate.gpu(); ran.push('card'); spend(30); await gate.turn(); ran.push('after'); })();
    await settle();
    await frame();
    expect(ran).toEqual(['small']);
    await frame();
    expect(ran).toEqual(['small', 'card']); // and what follows it waits too: the share is spent
    await frame();
    expect(ran).toEqual(['small', 'card', 'after']);
  });

  it('serves requests in order, what is on screen ahead of the rest', async () => {
    const { gate, frame, settle } = rig();
    const ran: string[] = [];
    void gate.turn().then(() => { ran.push('a'); });
    void gate.turn().then(() => { ran.push('b'); });
    void gate.turn('', true).then(() => { ran.push('urgent'); });
    await settle();
    await frame();
    expect(ran).toEqual(['a', 'urgent', 'b']); // `a` was already being served when `urgent` arrived
  });

  it('counts concurrent callers against the same share', async () => {
    const { gate, spend, frame, settle } = rig();
    let pieces = 0;
    const worker = async () => { for (let i = 0; i < 3; i++) { await gate.turn(); pieces++; spend(4); } };
    void worker(); void worker(); void worker();
    await settle();
    await frame();
    expect(pieces).toBe(2); // 4 + 4 ms, whoever they belong to
    await frame();
    expect(pieces).toBe(4);
  });

  it('grows the share when frames are slow to come round', async () => {
    const { gate, spend, frame, settle } = rig();
    let done = 0;
    void (async () => { for (;;) { await gate.turn(); done++; spend(20); } })();
    await settle();
    for (let i = 0; i < 20; i++) await frame(120); // a device that needs 120 ms per frame
    const before = done;
    await frame(120);
    expect(done - before).toBeGreaterThan(2); // well over the 6 ms it would get on a fast device
  });

  it('keeps going without frames (a background tab, a test environment)', async () => {
    await turn();
    await turn('', true);
    await gpu();
    expect(true).toBe(true);
  });

  it('reports each piece with its name, its time and who it was for', async () => {
    const { gate, spend, frame, settle, notes } = rig();
    void (async () => { await gate.turn('build'); spend(3); await gate.gpu('upload'); spend(7); })();
    await settle();
    await frame(16);
    await frame(16);
    expect(notes).toEqual([['build', 16, 3, false], ['upload', 35, 7, true]]); // (16 + 3 ms of building, then 16 to the next frame)
  });
});

describe('while the page is on the move', () => {
  it('does nothing at all, however long that takes, except for what is on screen', async () => {
    const { gate, frame, settle } = rig();
    gate.still(false);
    const ran: string[] = [];
    void gate.turn().then(() => { ran.push('processor'); });
    void gate.gpu().then(() => { ran.push('card'); });
    void gate.turn('', true).then(() => { ran.push('galaxy'); });
    await settle();
    for (let i = 0; i < 100; i++) await frame(100); // 10 s
    expect(ran).toEqual(['galaxy']);
    expect(gate.working()).toBe(true);
    gate.still(true); // (landed)
    for (let i = 0; i < 3; i++) await frame(16);
    expect(ran).toEqual(['galaxy', 'processor', 'card']);
    expect(gate.working()).toBe(false);
  });

  it('does not start a piece if the page set off while it queued, and keeps the order', async () => {
    const { gate, spend, frame, settle } = rig();
    const ran: string[] = [];
    void (async () => { await gate.turn(); ran.push('a'); spend(10); gate.still(false); })();
    void (async () => { await gate.gpu(); ran.push('b'); })();
    void (async () => { await gate.turn(); ran.push('c'); })();
    await settle();
    for (let i = 0; i < 4; i++) await frame(16);
    expect(ran).toEqual(['a']);
    gate.still(true);
    for (let i = 0; i < 3; i++) await frame(16);
    expect(ran).toEqual(['a', 'b', 'c']);
  });

  it('goes ahead in a background tab, which shows nothing that could stutter', async () => {
    const { gate, frame, settle, hide } = rig();
    gate.still(false);
    let ran = false;
    void (async () => { await gate.gpu(); ran = true; })();
    await settle();
    await frame(16);
    expect(ran).toBe(false);
    hide();
    for (let i = 0; i < 3; i++) await frame(16);
    expect(ran).toBe(true);
  });

  it('says when nothing is under way any more, so a flight can start', async () => {
    const { gate, frame, settle } = rig();
    expect(gate.idle()).toBe(true);
    let cardDone = () => { /* set below */ };
    void (async () => {
      for (let i = 0; i < 2; i++) { await gate.gpu(); await gate.piece(() => new Promise<void>(res => { cardDone = res; })); }
    })();
    await settle();
    await frame(16);
    expect(gate.idle()).toBe(false); // the card is busy with the first step
    gate.still(false); // (someone wants to set off)
    cardDone();
    await settle();
    for (let i = 0; i < 5; i++) await frame(16);
    expect(gate.idle()).toBe(true); // and the second one does not start
    expect(gate.working()).toBe(true);
  });

  it('counts a piece that fails as over', async () => {
    const { gate } = rig();
    await expect(gate.piece(() => Promise.reject(new Error('context lost')))).rejects.toThrow('context lost');
    expect(gate.idle()).toBe(true);
  });
});
