import { EARTH_FRAME, EarthView, createEarth } from './earth';
import { SurfaceView, createSurface } from './surface';
import { SunView, createSun } from './sun';
import type { SpaceView } from './space';
import type { DeskView } from './desk';
import { SPACE_FROM, SPACE_TO } from './legs';
import { bands, loaderStatuses, terminalCode } from './journeyText';
import type { LoadTrace } from './loadreport';
import { CUT_MS, createStepper, stepsFrom } from './steps';
import { FORM_MS, OPEN_MS, PREROLL, introClock } from './intro';
import { gpu, idle, pacer, record, still, turn, working } from './schedule';
import { compilesInBackground, setRhythm, softwareRendered, webglPossible } from './warmup';

export interface JourneyOptions {
  skipIntro?: boolean;
  galaxyDensity?: number;
  armCount?: number;
  /** total scroll length of the journey, in vh */
  journeyLength?: number;
  /** one scroll gesture flies to the next section (steps.ts); by default on, unless the address says ?steps=off */
  steps?: boolean;
}

/** below this width the layouts stack (planet above services, 2-col work grid) */
export const MOBILE_BREAKPOINT = 760;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const seg = (p: number, a: number, b: number) => clamp((p - a) / (b - a), 0, 1);
const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const easeIO = (t: number) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
// gentler tails than easeIO: keeps responding to scroll near the start and end of a move
const sstep = (t: number) => t * t * (3 - 2 * t);
/** quadratic ease-in over the first k of a leg, then linear (speed and position both continuous at k) */
const easeInLin = (t: number, k = 0.2) => t < k ? (t * t) / (2 * k) / (1 - k / 2) : (t - k / 2) / (1 - k / 2);
const bell = (p: number, c: number, w: number) => Math.exp(-((p - c) / w) * ((p - c) / w));
const rnd = Math.random;
type V3 = [number, number, number];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3) => Math.sqrt(dot(a, a));
const norm = (a: V3): V3 => scale(a, 1 / (len(a) || 1));
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** look-at basis for a y-up camera */
const camBasis = (c: V3, l: V3) => {
  const fw = norm(sub(l, c)), rt = norm(cross(fw, [0, 1, 0])), up = cross(rt, fw);
  return { fw, rt, up };
};
const TAU = Math.PI * 2;

type SpriteKey = 'w' | 'b' | 'c' | 'v' | 'a';
interface GalaxyStar { r: number; th: number; k: SpriteKey; sz: number; tw: number; tws: number; sx: number; sy: number; d: number }
interface Nebula { r: number; th: number; rad: number; img: HTMLCanvasElement; a: number }
interface FarStar { x: number; y: number; sz: number; a: number; tw: number; tws: number }
interface Stage { el: HTMLElement; seen: boolean; in0: number; in1: number; out0: number; out1: number; maxZ: number; drift: number; enterFrom: number; ey: number }

const mkCanvas = (size: number) => {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
};

// pre-rendered glow sprites (no per-frame gradient allocation)
const mkGlow = (size: number, stops: [number, string][]) => {
  const c = mkCanvas(size);
  const x = c.getContext('2d');
  if (!x) return c;
  const g = x.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => { g.addColorStop(o, col); });
  x.fillStyle = g;
  x.fillRect(0, 0, size, size);
  return c;
};
const sprite = (color: string, inner: string) => mkGlow(64, [[0, inner], [0.18, color], [1, 'rgba(0,0,0,0)']]);

/**
 * Drives the whole scroll journey: loader, canvas galaxy → solar system → planet,
 * stage zooms, threshold reveals, typed terminal, HUD and custom cursor.
 * Everything is queried from `root` by data attributes. Returns a cleanup function.
 */
export function runJourney(root: HTMLElement, opts: JourneyOptions = {}): () => void {
  const q = (s: string) => root.querySelector<HTMLElement>(s);
  const qa = (s: string) => [...root.querySelectorAll<HTMLElement>(s)];
  const mm = (s: string) => typeof window.matchMedia === 'function' && window.matchMedia(s).matches;
  const reduced = mm('(prefers-reduced-motion: reduce)');
  const skip = (opts.skipIntro ?? false) || reduced;
  let dead = false;
  let finished = false; // the loader has gone and the page is in use
  let skyDirty = false; // the galaxy canvas was wiped (a resize) and has to be drawn again, even while it is held still
  let raf = 0;
  const timers: number[] = [];
  const cleanups: (() => void)[] = [];
  const listen = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) => {
    addEventListener(type, fn);
    cleanups.push(() => { removeEventListener(type, fn); });
  };

  const track = q('[data-track]');
  if (track) track.style.height = String(clamp(opts.journeyLength ?? 1100, 500, 1600)) + 'vh';

  // ---------- canvas: bloomy galaxy ----------
  const cv = q('[data-gal]') as HTMLCanvasElement | null;
  const ctx = cv?.getContext('2d') ?? null;
  const planetStage = q('[data-stage="planet"]');
  let W = innerWidth, H = innerHeight, scrollMax = 1;
  const handoff = q('[data-handoff]'); // the lit window that becomes the laptop's screen
  // where the planet rests on screen (fraction of viewport) and its resting radius
  let AX = 0.63, AY = 0.5, Rend = 1;
  // 3D Earth (WebGL); the CSS planet stays as the fallback until it is ready
  let surface: SurfaceView | null = null, surfaceOn = false;
  let sun3d: SunView | null = null;
  // the modelled scenes, each taken into use only while it is out of sight: nothing changes in front of the visitor
  let space: SpaceView | null = null, spaceOn = false;
  let desk: DeskView | null = null, deskOn = false;
  let earth: EarthView | null = null, earthOn = false, earthLocked = false, earthPx = 0;
  // (a little sharper than it needs to be in orbit, for the dive: changing its size on the way there showed as a jump)
  const EARTH_SHARP = 1.25;
  const earthSize = () => Math.min(3072, 2 * Rend * EARTH_FRAME * Math.min(devicePixelRatio || 1, 1.5) * EARTH_SHARP);
  const syncEarthSize = () => {
    if (!earth) return;
    earthLocked = false; // (a new size needs a new picture)
    const px = earthSize();
    if (Math.abs(px - earthPx) > 1) { earthPx = px; earth.setSize(px); }
  };
  const sizeScenes = () => {
    syncEarthSize();
    surface?.setSize(W, surfH());
    sun3d?.setSize(W, H);
    space?.setSize(W, H);
    desk?.setSize(W, H);
  };
  const planetDef = { el: planetStage, seen: false, in0: 0.30, in1: 0.36, out0: 0.60, out1: 0.67, maxZ: 10, drift: 1.08, enterFrom: 1, ey: 0 };
  // journey progress is measured against the LARGE viewport (toolbars hidden), so mobile browsers showing their
  // toolbar on a scroll-up doesn't shift progress backwards (it read as a scene starting to exit)
  const lvh = document.createElement('div');
  lvh.style.cssText = 'position:fixed;top:0;left:0;width:0;height:100vh;height:100lvh;visibility:hidden;pointer-events:none';
  root.appendChild(lvh);
  cleanups.push(() => { lvh.remove(); });
  // the city canvas is sized to the large viewport too (see .j-surface3d): mobile toolbars showing / hiding
  // then never resize it, which used to wipe the river's reflection buffers for a frame (a flicker)
  const surfH = () => lvh.offsetHeight || innerHeight;
  // when the contact column is taller than the screen (phones), the page gets that much extra length after the
  // journey and the extra scroll slides the column up. The column never scrolls on its own: an inner scroll box
  // captured swipes and had to be scrolled all the way back before the page would move
  const tail = q('[data-tail]'), deskCol = q('.j-desk-col'), laptop = q('.j-laptop');
  let tailPx = 0, tailRise = 0; // (tailRise: how much of it leaves the whole laptop in view)
  const scrollRange = () => Math.max(1, document.documentElement.scrollHeight - (lvh.offsetHeight || innerHeight) - tailPx);
  const measure = () => {
    W = innerWidth; H = innerHeight;
    if (cv && ctx) {
      const DPR = Math.min(devicePixelRatio || 1, 1.5);
      cv.width = W * DPR; cv.height = H * DPR;
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      skyDirty = true;
    }
    scrollMax = scrollRange();
    const mobile = W < MOBILE_BREAKPOINT;
    AX = mobile ? 0.5 : 0.63;
    AY = mobile ? 0.22 : 0.5;
    // keep in sync with .j-pwrap sizes in Journey.css
    Rend = mobile ? Math.min(0.23 * W, 0.11 * H) : Math.min(0.28 * Math.min(W, H), 0.21 * W);
    sizeScenes();
    if (planetStage) planetStage.style.transformOrigin = `${String(AX * 100)}% ${String(AY * 100)}%`;
    const cue = q('[data-cue]');
    if (cue) cue.style.display = H < 650 || mobile ? 'none' : 'flex';
    if (handoff) { handoff.style.width = String(W) + 'px'; handoff.style.height = String(H) + 'px'; }
    // slow zoom while parked in orbit; kept small so the services column never crops off-screen
    planetDef.drift = mobile ? 1.04 : 1.08;
  };
  measure();
  listen('resize', measure);
  timers.push(window.setTimeout(measure, 300));

  const SPR: Record<SpriteKey, HTMLCanvasElement> = {
    w: sprite('rgba(200,215,255,0.55)', 'rgba(255,255,255,1)'),
    b: sprite('rgba(110,150,255,0.5)', 'rgba(235,242,255,1)'),
    c: sprite('rgba(0,229,255,0.5)', 'rgba(220,255,255,1)'),
    v: sprite('rgba(150,110,255,0.5)', 'rgba(240,232,255,1)'),
    a: sprite('rgba(255,190,120,0.55)', 'rgba(255,244,225,1)'),
  };
  const KEYS: SpriteKey[] = ['w', 'w', 'b', 'b', 'c', 'v', 'a'];
  // phones get fewer sprites; the galaxy is also physically smaller there
  const N = Math.round(clamp(opts.galaxyDensity ?? 1100, 300, 4000) * (W < MOBILE_BREAKPOINT ? 0.65 : 1));
  const ARMS = clamp(opts.armCount ?? 6, 2, 6);
  const gauss = () => (rnd() + rnd() + rnd() - 1.5) / 1.5;
  const maxR = Math.max(W, H) * 0.46;
  const P: GalaxyStar[] = [], NEB: Nebula[] = [], FAR: FarStar[] = [];
  const armTh = (arm: number, r: number) => arm * TAU / ARMS + (r / maxR) * 3.1;
  const SPINE_KEYS: SpriteKey[] = ['b', 'b', 'c', 'w', 'v'];
  // dense bulge + sparse field + arms: a tight bright spine inside a softer envelope that widens outward
  for (let i = 0; i < N; i++) {
    const u = rnd();
    let r: number, th: number, spine = false;
    if (u < 0.22) { r = Math.abs(gauss()) * maxR * 0.17; th = rnd() * TAU; }
    else if (u < 0.28) { r = Math.pow(rnd(), 1.1) * maxR; th = rnd() * TAU; }
    else if (u < 0.48) { spine = true; r = (0.12 + 0.88 * Math.pow(rnd(), 1.2)) * maxR; th = armTh(i % ARMS, r) + gauss() * (0.07 + 0.08 * (r / maxR)); }
    else { r = Math.pow(rnd(), 1.35) * maxR; th = armTh(i % ARMS, r) + gauss() * (0.2 + 0.22 * (r / maxR)); }
    const core = r < maxR * 0.18;
    P.push({
      r, th,
      k: core ? 'a' : spine ? SPINE_KEYS[Math.floor(rnd() * SPINE_KEYS.length)] : KEYS[Math.floor(rnd() * KEYS.length)],
      sz: (0.5 + rnd() * 1.6) * (core ? 1.55 : spine ? 1.2 : 1) * (1 - 0.3 * (r / maxR)),
      tw: rnd() * TAU, tws: 0.6 + rnd() * 2.2,
      sx: (rnd() - 0.5) * W * 1.7, sy: (rnd() - 0.5) * H * 1.7,
      d: rnd() * 0.5,
    });
  }
  // gas: what makes it read as a galaxy rather than a star field
  const NEBC = ['rgba(80,110,255,', 'rgba(0,229,255,', 'rgba(160,110,255,', 'rgba(255,170,110,'];
  const glow = (c: string, a: number) => mkGlow(128, [[0, c + String(a) + ')'], [0.45, c + String(a * 0.45) + ')'], [1, c + '0)']]);
  // a few huge, faint clouds over the disc
  for (let i = 0; i < 9; i++) {
    const r = (0.15 + rnd() * 0.6) * maxR;
    NEB.push({ r, th: armTh(i % ARMS, r) + gauss() * 0.3, rad: 120 + rnd() * 180, img: glow(NEBC[i % 4], 0.05), a: 1 });
  }
  const GAS: Nebula[] = [];
  const ARM_GAS = ['rgba(150,175,255,', 'rgba(120,160,255,', 'rgba(170,190,255,', 'rgba(110,190,255,'];
  const gasImgs = ARM_GAS.map(c => glow(c, 0.13));
  const hiiImg = glow('rgba(255,110,170,', 0.16); // pink star-forming knots
  for (let a = 0; a < ARMS; a++) {
    // continuous glowing lane along each arm
    for (let j = 0; j < 22; j++) {
      const r = (0.12 + j * 0.04 + rnd() * 0.02) * maxR;
      const fade = 1 - 0.55 * (r / maxR); // arms brightest near the bulge, thinning out
      GAS.push({ r, th: armTh(a, r) + gauss() * 0.04, rad: (30 + rnd() * 26) * (0.8 + 0.7 * (r / maxR)), img: gasImgs[(a + j) % gasImgs.length], a: (0.75 + rnd() * 0.4) * fade });
    }
    for (let j = 0; j < 2; j++) {
      const r = (0.3 + rnd() * 0.55) * maxR;
      GAS.push({ r, th: armTh(a, r) + gauss() * 0.05, rad: 16 + rnd() * 22, img: hiiImg, a: 1 });
    }
  }
  // The gas is drawn small and enlarged. Flying in, its clouds grow to the size of the screen and lie a hundred deep:
  // drawn as large as they show, that was more pixels than everything else in the picture together
  const GAS_SCALE = 0.25, gasCv = document.createElement('canvas'), gg = gasCv.getContext('2d');
  const coreImg = mkGlow(512, [[0, 'rgba(255,244,222,0.95)'], [0.2, 'rgba(255,214,160,0.4)'], [0.55, 'rgba(140,150,255,0.12)'], [1, 'rgba(0,0,0,0)']]);
  const flareImg = mkGlow(256, [[0, 'rgba(255,250,240,0.6)'], [0.4, 'rgba(0,229,255,0.15)'], [1, 'rgba(0,0,0,0)']]);
  // ---- diffuse disc: the unresolved-star haze that makes it read as a real galaxy ----
  // built once offscreen; dust lanes are cut OUT of this glow (destination-out), so they can
  // only dim haze, never punch dark holes over stars or empty space
  const ROT = 0.00042; // the spiral pattern turns rigidly so every layer stays aligned
  let discRot = 0;
  // The galaxy's own clock (what its twinkling reads) and how fast it is turning (1 = as designed). Both can come to
  // rest while the scenes are made ready: see `busy` in the main loop
  let skyT = 0, spin = 1;
  const DISC_R = maxR * 1.05;
  const disc = mkCanvas(1024);
  let discReady = false, discAt = 0;
  // Built a few milliseconds at a time while the first frames are already running (`inTurns`), so the page
  // doesn't start with a long pause. It is ready well before the galaxy has formed enough to show it; on a very
  // slow device it fades in from whenever it is finished. Without an intro it is built in one go, as before
  const buildDisc = async (inTurns: boolean) => {
    const S = 512, k = (S / 2) / DISC_R;
    const lo = mkCanvas(S), lg = lo.getContext('2d');
    const og = disc.getContext('2d');
    // each batch of dots goes on a scratch layer that is then added to the disc: the browser rasterises a canvas
    // when it is read, so this keeps that work in small pieces too (adding layers gives the same pixels)
    const batch = mkCanvas(S), bg = batch.getContext('2d');
    if (!lg || !og || !bg) return;
    lg.translate(S / 2, S / 2);
    lg.globalCompositeOperation = 'lighter';
    bg.translate(S / 2, S / 2);
    bg.globalCompositeOperation = 'lighter';
    const flush = () => {
      lg.drawImage(batch, -S / 2, -S / 2);
      bg.clearRect(-S / 2, -S / 2, S, S);
    };
    const pace = pacer('haze', 4, true); // first in line: the galaxy is what's on screen
    const HAZE = W < MOBILE_BREAKPOINT ? 18000 : 30000;
    for (let i = 0; i < HAZE; i++) {
      if (inTurns && (i & 127) === 0 && pace.due()) {
        flush();
        await pace.rest();
        if (dead) return;
      }
      const u = rnd();
      let r: number, th: number, col: string;
      let patch = 1;
      if (u < 0.3) { r = Math.abs(gauss()) * maxR * 0.3; th = rnd() * TAU; col = '255,210,150'; }
      else if (u < 0.55) { r = Math.pow(rnd(), 0.8) * maxR * 0.95; th = rnd() * TAU; col = '175,180,215'; }
      else {
        r = (0.1 + 0.9 * Math.pow(rnd(), 1.15)) * maxR;
        th = armTh(i % ARMS, r) + gauss() * (0.2 + 0.24 * (r / maxR));
        col = r < maxR * 0.28 ? '240,215,190' : '165,190,255';
        // star clouds: brightness clumps along each arm
        patch = 0.45 + 0.55 * Math.abs(Math.sin(r * 0.031 + (i % ARMS) * 1.7) * Math.sin(r * 0.013 + th * 2.1));
      }
      const fade = 1 - 0.65 * (r / maxR);
      bg.fillStyle = 'rgba(' + col + ',' + ((0.028 + 0.05 * fade) * patch).toFixed(3) + ')';
      const sz = 0.8 + rnd() * 0.9;
      bg.fillRect(Math.cos(th) * r * k, Math.sin(th) * r * k, sz, sz);
    }
    flush();
    if (inTurns) {
      await turn('haze:dust', true);
      if (dead) return;
    }
    // soft dust lanes along the inner edge of each arm, as overlapping streaks
    lg.globalCompositeOperation = 'destination-out';
    const dustDot = mkGlow(64, [[0, 'rgba(0,0,0,0.5)'], [0.6, 'rgba(0,0,0,0.18)'], [1, 'rgba(0,0,0,0)']]);
    for (let a = 0; a < ARMS; a++) {
      for (let j = 0; j < 70; j++) {
        const r = (0.14 + j * 0.0115) * maxR;
        const th = armTh(a, r) - 0.09 - 0.05 * (r / maxR) + gauss() * 0.015;
        const rad = (2.2 + rnd() * 2.6) * (0.8 + 0.6 * (r / maxR));
        lg.globalAlpha = 0.5 + rnd() * 0.3;
        lg.drawImage(dustDot, Math.cos(th) * r * k - rad, Math.sin(th) * r * k - rad, rad * 2, rad * 2);
      }
    }
    lg.globalAlpha = 1;
    // final: wide glow (from a tiny copy, upscaled = cheap blur) + the finer haze on top
    const tiny = mkCanvas(96), tg = tiny.getContext('2d');
    if (tg) tg.drawImage(lo, 0, 0, 96, 96);
    og.globalCompositeOperation = 'lighter';
    og.imageSmoothingQuality = 'high';
    og.globalAlpha = 1; og.drawImage(tiny, 0, 0, 1024, 1024);
    og.globalAlpha = 0.6; og.drawImage(lo, 0, 0, 1024, 1024);
    discReady = true;
    discAt = inTurns ? skyT : -1e9;
  };
  // stars of the arm we're flying through (unit cube, streamed toward the camera during the approach)
  const LOCAL = Array.from({ length: W < MOBILE_BREAKPOINT ? 140 : 240 }, () => ({
    x: (rnd() - 0.5) * 2.4, y: (rnd() - 0.5) * 1.6, z: rnd(), a: 0.4 + rnd() * 0.6,
    c: rnd() < 0.7 ? '#dbe4ff' : rnd() < 0.5 ? '#9fd8ff' : '#ffd9a8',
  }));
  const sunState = { x: 0, y: 0, r: 0, a: 0 };
  // the solar system's camera, as last worked out: the modelled scene shares it
  let spaceCam: { cam: V3; look: V3; offX: number; offY: number } = { cam: [0, 0, 1], look: [0, 0, 0], offX: 0, offY: 0 };
  const sunImg = mkGlow(512, [[0, 'rgba(255,255,255,1)'], [0.14, 'rgba(255,246,230,0.98)'], [0.3, 'rgba(255,210,150,0.5)'], [0.6, 'rgba(255,170,110,0.14)'], [1, 'rgba(0,0,0,0)']]);
  // camera focus: a point ON an arm we dive toward (rotates with the disc)
  const fr = maxR * 0.55;
  let fTh = (fr / maxR) * 3.1;
  // solar system in world units: sun at the origin, orbits in the XZ plane (layout tuned so the sun
  // ends upper-left of Earth once the camera parks)
  const SYS_FOV = 50 * Math.PI / 180, SYS_DA = 13, SUN_R = 1.0, EARTH_R = 0.45, EARTH_ORBIT = 10;
  const EARTH_TH = 80 * Math.PI / 180;
  const EARTH_POS: V3 = [Math.cos(EARTH_TH) * EARTH_ORBIT, 0, Math.sin(EARTH_TH) * EARTH_ORBIT];
  const EARTH_TANGENT: V3 = [-Math.sin(EARTH_TH), 0, Math.cos(EARTH_TH)];
  const planetGlow = (c: string, rim: string) => mkGlow(64, [[0, c], [0.38, rim], [0.5, 'rgba(0,0,0,0.0)'], [1, 'rgba(0,0,0,0)']]);
  const PLANETS = [
    { r: 4.2, size: 0.22, th: rnd() * TAU, w: 0.0016, earth: false, img: planetGlow('rgba(255,190,140,1)', 'rgba(150,80,40,0.9)') },
    { r: EARTH_ORBIT, size: EARTH_R, th: EARTH_TH, w: 0, earth: true, img: planetGlow('#fff', '#fff') },
    { r: 16, size: 0.85, th: rnd() * TAU, w: 0.0005, earth: false, img: planetGlow('rgba(220,190,255,1)', 'rgba(110,90,170,0.9)') },
    { r: 23, size: 0.6, th: rnd() * TAU, w: 0.0003, earth: false, img: planetGlow('rgba(170,225,255,1)', 'rgba(70,120,160,0.9)') },
  ];
  let frameC = 0;
  for (let i = 0; i < 340; i++) FAR.push({ x: rnd() * W, y: rnd() * H, sz: 0.4 + rnd() * 0.9, a: 0.12 + rnd() * 0.3, tw: rnd() * TAU, tws: 0.3 + rnd() * 1.4 });

  let mx = 0, my = 0, smx = 0, smy = 0, ssy = scrollY;
  listen('mousemove', e => { mx = e.clientX / W - 0.5; my = e.clientY / H - 0.5; });

  // ---------- loader ----------
  const loader = q('[data-loader]'), counter = q('[data-count]'), statusEl = q('[data-status0]');
  let stI = 1;
  const stInt = window.setInterval(() => { if (statusEl) statusEl.textContent = '> ' + loaderStatuses[stI++ % loaderStatuses.length] + '_'; }, 260);
  if (!skip) document.body.style.overflow = 'hidden';
  // the stars start at t0, on the opening's own clock: ms since they started to move (intro.ts)
  const t0 = performance.now() + (skip ? -99999 : PREROLL);
  let introMs = NaN;
  still(false); // (nothing but the galaxy to begin with: the scenes come once the page is open and at rest)
  // where the opening has got to, for anything that wants to know from outside (the load checks do)
  root.dataset.intro = 'forming';
  let movedAt = -1e9;
  // ?loadreport keeps a record of how the page got ready (every piece of setup, every frame) and shows it once
  // everything is, to copy and send in: how it really went on that device
  const query = new URLSearchParams(location.search);
  const trace: LoadTrace | null = query.has('loadreport') ? { start: performance.now(), opened: 0, pieces: [], frames: [], scenes: [] } : null;
  if (trace) {
    record((tag, at, ms, onGpu) => { trace.pieces.push([tag, at, ms, onGpu]); });
    cleanups.push(() => { record(null); });
  }
  // ...and the report goes on to say how each flight to the next section ran: its frames, and the ones that came late
  let reportBox: { remove: () => void; add: (line: string) => void } | null = null;
  const flightNotes: string[] = []; // (flights that were over before the report was up)
  let flightFrames: number[] | null = null, flightNo = 0;
  const flown = (frames: number[]) => {
    const nth = ++flightNo;
    void import('./loadreport').then(m => {
      const note = m.describeFlight(frames, nth);
      if (dead || !note) return;
      if (reportBox) reportBox.add(note);
      else flightNotes.push(note);
    });
  };

  // ---------- scramble ----------
  const CH = '!<>-_\\/[]{}=+*^?#';
  const scramble = (el: HTMLElement, dur = 650) => {
    const fin = el.dataset.txt ?? (el.dataset.txt = el.textContent ?? '');
    const st = performance.now();
    const tick = () => {
      if (dead) return;
      const p2 = clamp((performance.now() - st) / dur, 0, 1);
      const n = Math.floor(p2 * fin.length);
      let out = fin.slice(0, n);
      for (let i = n; i < fin.length; i++) out += fin[i] === ' ' ? ' ' : CH[Math.floor(rnd() * CH.length)];
      el.textContent = out;
      if (p2 < 1) requestAnimationFrame(tick);
    };
    tick();
  };
  // letters glitch through code glyphs and lock in left to right
  const morph = (el: HTMLElement, to: string, dur = 1400) => {
    const st = performance.now();
    el.classList.add('j-morphing');
    const tick = () => {
      if (dead) return;
      const k = clamp((performance.now() - st) / dur, 0, 1);
      let out = '';
      for (let i = 0; i < to.length; i++) {
        const lock = 0.35 + 0.65 * ((i + 1) / to.length); // staggered lock-in points
        out += k >= lock ? to[i] : CH[Math.floor(rnd() * CH.length)];
      }
      el.textContent = out;
      if (k < 1) requestAnimationFrame(tick);
      else { el.dataset.txt = to; el.classList.remove('j-morphing'); }
    };
    tick();
  };
  // an element scrambles itself, or a nested [data-scr] child (keeps sibling accents intact)
  const scrTarget = (el: HTMLElement) => el.dataset.scr != null ? el : el.querySelector<HTMLElement>('[data-scr]');

  const heroEls = qa('[data-hero]');
  const hud = q('[data-hud]');
  const nav = q('[data-nav]');
  const finish = () => {
    finished = true;
    root.dataset.intro = 'done';
    if (trace) trace.opened = performance.now();
    clearInterval(stInt);
    if (statusEl) statusEl.textContent = '> deployed. scroll to travel.';
    if (loader) {
      loader.style.opacity = '0';
      loader.style.pointerEvents = 'none';
      timers.push(window.setTimeout(() => { loader.style.display = 'none'; }, 600));
    }
    document.body.style.overflow = '';
    heroEls.forEach((el, i) => {
      timers.push(window.setTimeout(() => {
        el.style.opacity = '1';
        if (el.dataset.cue == null) el.style.transform = 'none';
        const t = scrTarget(el);
        if (t) scramble(t, 650 + i * 110);
        // NOVA -> NEXT: once the brand name has typed in, hold a beat, then glitch the tail into the tagline
        if (t?.dataset.morphTo) {
          const tail = t, to = t.dataset.morphTo;
          if (reduced) { tail.dataset.txt = to; tail.textContent = to; }
          else timers.push(window.setTimeout(() => { morph(tail, to); }, 650 + i * 110 + 900)); // 0.9s pause on NOVA
        }
      }, 90 * i));
    });
    if (nav) { nav.style.opacity = '1'; nav.style.transform = 'none'; }
    // the pictures further on were left for later: fetched and unpacked now, not in front of whoever gets there
    root.querySelectorAll<HTMLImageElement>('img[loading="lazy"]').forEach(img => {
      img.loading = 'eager';
      if (typeof img.decode === 'function') void img.decode().catch(() => undefined);
    });
  };

  // ---------- stages ----------
  const stg = (name: string) => q('[data-stage="' + name + '"]');
  const hero = stg('hero'), hLines = qa('[data-hline]');
  const pwrap = q('[data-pwrap]'), halo = q('.j-planet-glow');
  const earthCv = q('[data-earth]') as HTMLCanvasElement | null;
  const surfaceStage = stg('surface'), deskStage = stg('desk');
  const sunCv = q('[data-sun3d]') as HTMLCanvasElement | null;
  const surfCv = q('[data-surface3d]') as HTMLCanvasElement | null;
  const spaceCv = q('[data-space]') as HTMLCanvasElement | null;
  const deskCv = q('[data-desk3d]') as HTMLCanvasElement | null;
  // ---------- the 3D scenes ----------
  // The page opens without them. They are made one after the other, in the order the journey gets to them, in small
  // steps while the page is at rest (schedule.ts); their files download meanwhile. Whatever sets off waits for the ones on its
  // way (`clear`), so nothing is made, resized or swapped in front of the visitor. One that fails leaves the page's
  // own fallback in its place.
  // `patience`: the longest a visitor is kept waiting for one that is not ready (a slow device, a slow connection), in ms
  interface Scene { name: string; from: number; to: number; patience: number; over: boolean }
  const scenes: Scene[] = [];
  let open = () => { /* set below */ };
  const opening = new Promise<void>(resolve => { open = resolve; }); // (the galaxy has formed, over an open page)
  let line: Promise<void> = opening;
  /** `from` to `to` is the part of the journey it is seen in. `make` may fetch what it needs at once; the work has to wait for `after` */
  const prepare = <T extends { dispose: () => void }>(name: string, from: number, to: number, patience: number, make: ((after: Promise<unknown>) => Promise<T>) | null, adopt: (v: T) => string | undefined) => {
    const scene: Scene = { name, from, to, patience, over: false }, after = line;
    scenes.push(scene);
    line = (async () => {
      let said = make ? 'ready' : 'not used here';
      try {
        const v = make ? await make(after) : null;
        if (v) {
          await gpu('adopt'); // (it is taken into use, and resized if the window has changed since)
          if (dead) v.dispose(); else said = adopt(v) ?? said;
        }
      } catch (e) {
        said = 'left out: ' + (e instanceof Error ? e.message : String(e));
        // (visitors get the fallback and no word of it; whoever is working on the scenes should hear why)
        if (import.meta.env.DEV && import.meta.env.MODE !== 'test') console.warn('a scene fell back:', name, e);
      }
      await after;
      scene.over = true;
      trace?.scenes.push([name, performance.now(), said]);
    })();
  };
  // They start a moment later, and only if this run is still wanted. In development React mounts, unmounts and mounts
  // again in one go: the run it threw away must not start building on the canvases the next one uses (disposing it
  // took their WebGL contexts down with it)
  void Promise.resolve().then(() => {
    if (dead) return;
    void buildDisc(!skip);
    // (each is made at the size it will be shown at, so its buffers exist before it's ever on screen)
    prepare('sun', 0.1, 0.66, 4000, sunCv && (after => createSun(sunCv, W, H, after)), v => { sun3d = v; v.setSize(W, H); return v.about; });
    prepare('Earth', 0.28, 0.67, 4000, earthCv && (after => createEarth(earthCv, earthPx = earthSize(), after)), v => {
      earth = v;
      if (geo) v.setTarget(geo.lat, geo.lon);
      syncEarthSize();
      return v.about;
    });
    // (the two scenes with modelled parts are too much for a processor to draw)
    const modelled = (canvas: HTMLCanvasElement | null) => canvas && webglPossible(true) && !(sunCv && softwareRendered(sunCv)) ? canvas : null;
    // (this one and the desk have a plainer version that looks finished: less of a wait for them)
    prepare('solar system', SPACE_FROM, SPACE_TO, 1500, async after => {
      await after;
      const canvas = modelled(spaceCv);
      if (!canvas) throw new Error('no graphics card');
      return (await import('./space')).createSpace(canvas, W, H, EARTH_POS);
    }, v => { space = v; v.setSize(W, H); return v.about; });
    prepare('city', 0.6, 0.915, 4000, surfCv && (after => createSurface(surfCv, W, surfH(), after)), v => {
      surface = v; v.setSize(W, surfH());
      // until (or without) IP geolocation, estimate the visitor's longitude from their clock's UTC offset
      const g = geo ?? { lat: 30, lon: -new Date().getTimezoneOffset() / 4 };
      v.setLocation(g.lat, g.lon);
      return v.about;
    });
    prepare('desk', 0.889, 1, 1500, async after => {
      await after;
      const canvas = modelled(deskCv);
      if (!canvas) throw new Error('no graphics card');
      return (await import('./desk')).createDesk(canvas, W, H);
    }, v => { desk = v; v.setSize(W, H); return v.about; });
    if (trace) {
      let up = false;
      const show = () => {
        if (up || dead) return;
        up = true;
        void import('./loadreport').then(m => {
          if (dead) return;
          reportBox = m.showLoadReport(trace);
          cleanups.push(reportBox.remove);
          flightNotes.forEach(reportBox.add);
        });
      };
      void line.then(show);
      void opening.then(() => { timers.push(window.setTimeout(show, 25000)); });
    }
  });

  // ---------- clear to go ----------
  let waiting = 0, departing = false;
  const hudStatus = q('[data-hudstatus]');
  let band = -1;
  /**
   * Calls `go` once every scene between two points of the journey is ready, and no work is under way: what moves then
   * has the graphics card to itself. Usually that is now. `stay`: the page does not move, it is only being shown.
   */
  const clear = (a: number, b: number, go: () => void, stay = false) => {
    cancelAnimationFrame(waiting);
    const asked = performance.now(), from = Math.min(a, b), to = Math.max(a, b);
    let told = false;
    const look = () => {
      waiting = 0;
      if (dead) return;
      const late = performance.now() - asked, ready = scenes.every(s => s.over || s.to < from || s.from > to || late > s.patience);
      if (ready && !stay) { departing = true; still(false); }
      if (!ready || (!stay && !idle())) {
        if (!told && late > 250 && hudStatus) { told = true; hudStatus.textContent = 'PLOTTING THE COURSE'; }
        waiting = requestAnimationFrame(look);
        return;
      }
      if (told) band = -1; // (the status line goes back to saying where we are)
      go();
      departing = false;
    };
    look();
  };

  // visitor's approximate location (Vercel IP geolocation via /api/geo): the globe turns to it before the dive
  let geo: { lat: number; lon: number } | null = null;
  const coordsEl = q('[data-coords]');
  const ctrl = new AbortController();
  cleanups.push(() => { ctrl.abort(); });
  fetch('/api/geo', { signal: ctrl.signal })
    .then(r => r.ok && (r.headers.get('content-type') ?? '').includes('json') ? r.json() as Promise<{ lat?: unknown; lon?: unknown; city?: unknown }> : null)
    .then(g => {
      if (!g || typeof g.lat !== 'number' || typeof g.lon !== 'number') return;
      geo = { lat: g.lat, lon: g.lon };
      earth?.setTarget(geo.lat, geo.lon);
      surface?.setLocation(geo.lat, geo.lon);
      if (coordsEl) {
        const fmt = (v: number) => (v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + '°';
        const place = typeof g.city === 'string' && g.city ? g.city.toUpperCase() : 'YOUR ORBIT';
        coordsEl.textContent = `LAT ${fmt(geo.lat)} ✦ LON ${fmt(geo.lon)} ✦ ${place} · EARTH`;
      }
    })
    .catch(() => { /* local dev or no geo headers: keep the default framing */ });
  const stageDefs: (Omit<Stage, 'el'> & { el: HTMLElement | null })[] = [
    planetDef,
    // the 3D descent carries the motion now, so the stage itself barely scales on the way in
    // exit is the 3D fly-up to the tower window, so the stage itself doesn't zoom; it's hidden behind the desk by then
    { el: surfaceStage, seen: false, in0: 0.62, in1: 0.665, out0: 0.90, out1: 0.915, maxZ: 1, drift: 1.0, enterFrom: 1.08, ey: 0 },
    // the desk room fades in underneath the full-screen window panel, then the panel shrinks onto the laptop screen
    { el: deskStage, seen: false, in0: 0.889, in1: 0.896, out0: 2, out1: 3, maxZ: 1, drift: 1.0, enterFrom: 1, ey: 0 },
  ];
  const stages = stageDefs.filter((s): s is Stage => s.el !== null);
  const seen = (el: HTMLElement | null) => stages.some(s => s.el === el && s.seen);
  stages.forEach(s => { s.el.style.willChange = 'transform,opacity'; });
  // p-threshold reveals
  const ats = qa('[data-at]').map(el => ({ el, at: parseFloat(el.dataset.at ?? '0'), done: false }));
  const formEl = q('[data-form]');
  let formShown = false;

  // nav → scroll targets
  // nearby chapters: eased scroll. Far jumps: fade to black, cut, fade back (no fast-forward strobe).
  // "Take the journey" (data-go-play): plays the journey to its target at a watchable pace.
  const veil = q('[data-veil]');
  const maxScroll = scrollRange;
  let anim = 0, warpT = 0;
  const stopAnim = () => {
    if (anim) { cancelAnimationFrame(anim); anim = 0; }
    if (waiting) { cancelAnimationFrame(waiting); waiting = 0; departing = false; band = -1; }
  };
  const along = () => clamp(scrollY / maxScroll(), 0, 1);
  const animateTo = (top: number, ms: number) => {
    stopAnim();
    clear(along(), top / maxScroll(), () => {
      const from = scrollY, t0s = performance.now();
      const step = (t: number) => {
        const k = clamp((t - t0s) / ms, 0, 1);
        scrollTo(0, from + (top - from) * sstep(k));
        anim = k < 1 ? requestAnimationFrame(step) : 0;
      };
      anim = requestAnimationFrame(step);
    });
  };
  // A step's flight (steps.ts) takes the page along a path of its own. The picture follows it exactly: the catch-up
  // glide that softens a hand on the wheel would only hold this back (the path is smooth already), most of all at
  // the start, when the visitor has just scrolled and is waiting for something to move.
  const flyAlong = (path: (k: number) => number, ms: number, landed: () => void, to: number) => {
    stopAnim();
    clear(along(), clamp(to / maxScroll(), 0, 1), () => {
      const t0s = performance.now(), behind = ssy - scrollY; // (a glide still under way is run out, not cut off)
      const step = (t: number) => {
        const at = Math.max(0, t - t0s), k = Math.min(1, at / ms);
        const top = path(k);
        scrollTo(0, top);
        ssy = top + behind * Math.exp(-at / 175);
        if (k < 1) anim = requestAnimationFrame(step);
        else { anim = 0; landed(); }
      };
      anim = requestAnimationFrame(step);
    });
  };
  const warpTo = (top: number) => {
    stopAnim();
    clearTimeout(warpT);
    if (!veil) { scrollTo(0, top); ssy = top; return; }
    // cut only once the veil is fully opaque (transitionend), with a timeout in case it never fires
    let cut = false;
    const doCut = () => {
      if (cut || dead) return;
      cut = true;
      veil.removeEventListener('transitionend', doCut);
      scrollTo(0, top);
      ssy = top; // skip the catch-up glide while covered
      const there = clamp(top / maxScroll(), 0, 1);
      timers.push(window.setTimeout(() => { clear(there, there, () => { veil.style.opacity = '0'; }, true); }, 140));
    };
    veil.addEventListener('transitionend', doCut);
    warpT = window.setTimeout(doCut, 900);
    veil.style.opacity = '1';
  };
  cleanups.push(() => { stopAnim(); clearTimeout(warpT); });
  // A scroll gesture flies to the next section instead of scrolling the page (steps.ts decides, this does).
  // ?steps=off in the address leaves the page to be scrolled by hand
  const focused = () => document.activeElement as HTMLElement | null;
  const stepping = stepsFrom(query.get('steps'));
  const stepper = (opts.steps ?? stepping.on) ? createStepper({
    ready: () => finished,
    typing: () => { const el = focused(); return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable); },
    zoomed: () => ((window as { visualViewport?: { scale: number } | null }).visualViewport?.scale ?? 1) > 1.02,
    pos: () => scrollY,
    max: maxScroll,
    tail: () => tailPx,
    rise: () => tailRise,
    jump: top => { scrollTo(0, top); },
    fly: flyAlong,
    cut: (top, landed) => { warpTo(top); timers.push(window.setTimeout(landed, CUT_MS)); },
    reduced,
    pace: stepping.pace,
    now: () => performance.now(),
  }) : null;
  if (stepper) {
    // (not passive: cancelling the event is what keeps the page from scrolling by itself)
    const onWheel = (e: WheelEvent) => {
      // the load report is a box of its own to scroll
      if (e.target instanceof Element && e.target.closest('[data-loadreport]')) return;
      if (stepper.wheel(e)) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const el = focused();
      if (stepper.key(e, !!el && /^(BUTTON|A)$/.test(el.tagName))) e.preventDefault();
    };
    const resized = () => { stepper.resized(); ssy = scrollY; };
    // a finger: every move of a swipe has to be cancelled from the first one on (once the browser has started to
    // scroll, its moves can no longer be), and browsers only allow that from a listener that is not passive
    const finger = (e: TouchEvent) => {
      const t = e.touches.item(0);
      return { x: t ? t.clientX : 0, y: t ? t.clientY : 0, touches: e.touches.length, timeStamp: e.timeStamp };
    };
    const onTouchStart = (e: TouchEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-loadreport]')) stepper.touchEnd();
      else stepper.touchStart(finger(e));
    };
    const onTouchMove = (e: TouchEvent) => { if (stepper.touchMove(finger(e)) && e.cancelable) e.preventDefault(); };
    const onTouchEnd = () => { stepper.touchEnd(); };
    addEventListener('wheel', onWheel, { passive: false });
    addEventListener('keydown', onKey);
    addEventListener('resize', resized); // (after `measure`, which has the journey's new length by now)
    addEventListener('touchstart', onTouchStart, { passive: true });
    addEventListener('touchmove', onTouchMove, { passive: false });
    addEventListener('touchend', onTouchEnd);
    addEventListener('touchcancel', onTouchEnd);
    cleanups.push(() => {
      removeEventListener('wheel', onWheel);
      removeEventListener('keydown', onKey);
      removeEventListener('resize', resized);
      removeEventListener('touchstart', onTouchStart);
      removeEventListener('touchmove', onTouchMove);
      removeEventListener('touchend', onTouchEnd);
      removeEventListener('touchcancel', onTouchEnd);
    });
  }
  // any manual input takes control back from an auto-scroll (not from a step's flight: that one is locked in)
  const userTakesOver = () => { if (!stepper?.flying()) stopAnim(); };
  listen('wheel', userTakesOver);
  listen('touchstart', userTakesOver);
  listen('keydown', userTakesOver);
  qa('[data-go]').forEach(a => {
    const onClick = (e: MouseEvent) => {
      e.preventDefault();
      stepper?.release(); // a link is a deliberate change of course
      const p2 = parseFloat(a.dataset.go ?? '0') || 0;
      const top = p2 * maxScroll();
      const dist = Math.abs(p2 - scrollY / maxScroll());
      if (reduced) { warpTo(top); return; }
      // ~20s for the full trip: slow enough to watch every chapter, any input takes over
      if (a.dataset.goPlay != null) animateTo(top, Math.max(3000, dist * 21000));
      else if (dist <= 0.26) animateTo(top, 900 + dist * 4500);
      else warpTo(top);
    };
    a.addEventListener('click', onClick);
    cleanups.push(() => { a.removeEventListener('click', onClick); });
  });

  // custom cursor (fine pointers only)
  const fine = mm('(pointer:fine)');
  const c1 = q('[data-cur1]'), c2 = q('[data-cur2]');
  let cx = -100, cy = -100, rx = -100, ry = -100, sc = 1, tSc = 1;
  if (fine) {
    listen('mousemove', e => { cx = e.clientX; cy = e.clientY; });
    listen('mouseover', e => {
      const t = e.target as Element | null;
      tSc = t?.closest('a,button,[data-hov]') ? 2.1 : 1;
    });
  } else {
    if (c1) c1.style.display = 'none';
    if (c2) c2.style.display = 'none';
  }

  // HUD
  const hudScale = q('[data-hudscale]'), hudBar = q('[data-hudbar]');
  // the clouds on the way down: soft shapes, so they are drawn small, once
  const clouds = q('[data-clouds]') as HTMLCanvasElement | null, cloudCtx = clouds?.getContext('2d');
  if (clouds && cloudCtx) {
    clouds.width = 320; clouds.height = 960;
    // where each one is and how far it reaches, as shares of the picture
    for (const [x, y, rx, ry, c, a] of [[0.12, 0.6, 0.44, 0.07, '200,230,245', 0.45], [0.8, 0.58, 0.46, 0.07, '180,215,235', 0.4], [0.45, 0.54, 0.38, 0.06, '215,240,250', 0.5],
      [0.68, 0.5, 0.5, 0.08, '188,222,238', 0.45], [0.22, 0.46, 0.42, 0.07, '205,232,244', 0.5]] as const) {
      const soft = cloudCtx.createRadialGradient(0, 0, 0, 0, 0, 1);
      soft.addColorStop(0, `rgba(${c},${String(a)})`);
      soft.addColorStop(1, `rgba(${c},0)`);
      cloudCtx.setTransform(rx * clouds.width, 0, 0, ry * clouds.height, x * clouds.width, y * clouds.height);
      cloudCtx.fillStyle = soft;
      cloudCtx.fillRect(-1, -1, 2, 2);
    }
  }
  // window -> laptop hand-off
  const handoffDark = q('[data-handoff-dark]');
  const screenEl = q('.j-screen'), laptopBase = q('.j-laptop-base'), deskSurf = q('[data-desk-surface]');
  const surfContent = q('.j-surface-content');
  // (the form says so: JourneyContact.tsx)
  const onSent = () => { desk?.sent(performance.now()); };
  root.addEventListener('journey:sent', onSent);
  cleanups.push(() => { root.removeEventListener('journey:sent', onSent); });
  let dayVar = '', hudShown = '', handoffCorner = '';
  /** the 3D version of a scene takes over: it fades in if anyone is looking, and then the fallback under it goes */
  const takeOver = (el: HTMLElement, name: string) => {
    el.classList.add(name);
    timers.push(window.setTimeout(() => { el.classList.add('is-settled'); }, 1000));
  };
  let skyHidden = false;

  // typed terminal
  const codeEl = q('[data-code]');
  let codeN = -1;
  if (codeEl) codeEl.textContent = '';

  // ---------- main loop ----------
  let lastNow = 0;
  const gaps: number[] = []; // the time between the frames of the opening
  let held = false, drewAtRest = false; // the formed galaxy has been drawn at rest, and is being left alone
  // While it is, the picture as a whole drifts closer, very slowly. The browser does that on its own, whatever the page
  // and the graphics card are busy with
  let drift: Animation | null = null;
  const setDrift = (on: boolean) => {
    if (on === !!drift || !cv || typeof cv.animate !== 'function') return;
    const now = getComputedStyle(cv).transform, from = now === 'none' ? 'scale(1)' : now;
    drift?.cancel();
    drift = on ? cv.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.035)' }], { duration: 9000, easing: 'cubic-bezier(.3,0,.6,1)', fill: 'forwards' }) : null;
    if (!on) cv.animate([{ transform: from }, { transform: 'scale(1)' }], { duration: 900, easing: 'ease-in-out' });
  };
  const loop = (now: number) => {
    if (dead) return;
    // frame-rate independent smoothing (≈0.09/frame at 60fps) so slow frames don't feel like scroll lag
    const gap = lastNow ? now - lastNow : 1000 / 60;
    const dt = Math.min(0.1, gap / 1000);
    lastNow = now;
    ssy += (scrollY - ssy) * (1 - Math.exp(-dt * 5.7));
    if (!held) { smx += (mx - smx) * 0.05; smy += (my - smy) * 0.05; }
    if ((frameC++ % 60) === 0) scrollMax = scrollRange();
    stepper?.rest();
    const p = clamp(ssy / scrollMax, 0, 1);
    if (trace && stepper) {
      if (stepper.flying() && anim) (flightFrames ??= []).push(performance.now(), p);
      else if (flightFrames && !stepper.flying()) { flown(flightFrames); flightFrames = null; }
    }
    // the opening: the counter, the page, and the galaxy going on to form behind it (intro.ts)
    introMs = introClock(introMs, now - t0, gap);
    const form = skip ? 1 : clamp(introMs / FORM_MS, 0, 1), percent = Math.round(clamp(introMs / OPEN_MS, 0, 1) * 100);
    if (counter && !finished) counter.textContent = String(percent).padStart(3, '0');
    if (!finished) gaps.push(gap);
    if (introMs >= OPEN_MS && !finished) {
      setRhythm([...gaps].sort((x, y) => x - y)[gaps.length >> 1]); // (how fast this display is: what the scenes may cost depends on it)
      finish();
    }
    if (form >= 1 && finished) open();
    // The scenes are only worked on while the page is at rest. (A flight counts for as long as it lasts, by whether there
    // is one and not by when it last moved the page: with frames far apart that was long enough ago to look like rest)
    if (anim || Math.abs(scrollY - ssy) > 0.5) movedAt = now;
    const rest = finished && form >= 1 && !departing && now - movedAt > 150;
    still(rest);
    // Some browsers compile shaders on the same line that the galaxy is drawn on, and it would stop and start for as long
    // as that takes. There it is brought to rest first (`spin`), and left alone until the work is done
    const busy = rest && p < 0.02 && !compilesInBackground() && working();
    spin += clamp((busy ? 0 : 1) - spin, -dt * 3, dt / 0.9);
    if (trace) trace.frames.push(performance.now(), finished ? 1 : 0, p);

    // The formed galaxy, at rest: left exactly as it is. Not redrawn (unless a resize has wiped it), and its clock
    // stopped, so nothing jumps when it carries on.
    const wasHeld = held;
    held = busy && spin === 0 && drewAtRest && !skyDirty;
    setDrift(busy && spin === 0);
    // (from the city on there is always something solid in front of it)
    const covered = p > 0.7;
    if (covered !== skyHidden) {
      skyHidden = covered;
      if (cv) cv.style.visibility = covered ? 'hidden' : '';
      if (covered) sun3d?.render(now, 0, 0, 0, 0);
    }
    if (!held && !covered) {
      // (its clock moves a frame at a time: not by however long a wait or a slow frame took)
      skyT += wasHeld ? 1000 / 60 : Math.min(gap, 100);
      if (ctx) drawSky(ctx, p, form, skyT);
      skyDirty = false;
      drewAtRest = form >= 1 && spin === 0;
    }

    // --- the modelled scenes: swapped in while out of sight ---
    if (space && !spaceOn && (p < SPACE_FROM || p > SPACE_TO)) spaceOn = true;
    if (spaceOn) space?.render({ p, now, ...spaceCam });
    if (desk && !deskOn && p < 0.86) { deskOn = true; root.classList.add('journey--desk3d'); }

    // --- hero out ---
    if (hero) {
      const hp = seg(p, 0, 0.075);
      hero.style.opacity = String(1 - hp);
      hero.style.display = hp >= 1 ? 'none' : 'flex';
      hero.style.pointerEvents = hp > 0.4 ? 'none' : '';
      hLines.forEach((l, i) => { l.style.transform = 'translateY(' + (-hp * (90 + i * 60)).toFixed(1) + 'px)'; });
    }

    // --- stages ---
    // (a stage is put in place a little before it can be seen, which is when the browser gets its text and pictures
    // ready; the 3D scenes in it are only drawn while it can be)
    for (const s of stages) {
      const active = p > s.in0 - 0.02 && p < s.out1 + 0.02;
      s.el.style.display = active ? 'block' : 'none';
      s.seen = active && p > s.in0 && p < s.out1;
      if (!active) continue;
      const enter = easeIO(seg(p, s.in0, s.in1));
      const hold = seg(p, s.in1, s.out0);
      const exit = easeIO(seg(p, s.out0, s.out1));
      const scale = Math.exp(Math.log(s.enterFrom) * (1 - enter)) * Math.exp(Math.log(s.drift) * hold) * Math.exp(Math.log(s.maxZ) * exit);
      const op = enter * (1 - seg(p, s.out0 + (s.out1 - s.out0) * 0.35, s.out1));
      const ey = (1 - enter) * s.ey * H;
      s.el.style.opacity = op.toFixed(3);
      s.el.style.transform = 'translate(' + (smx * 14).toFixed(1) + 'px,' + (smy * 10 + ey).toFixed(1) + 'px) scale(' + scale.toFixed(4) + ')';
      s.el.style.pointerEvents = op > 0.85 ? 'auto' : 'none';
    }

    // --- 3D surface: swap in as soon as it's ready, render only while visible ---
    if (surface && surfaceStage) {
      const active = seen(surfaceStage) && p < 0.893; // (from there on the lit window covers all of it, then the desk)
      // usually ready long before this scene; if not (reload mid-journey), CSS fades it in over the fallback
      if (!surfaceOn) { surfaceOn = true; takeOver(surfaceStage, 'is-3d'); }
      // aim eases onto the tower window over the last stretch of the valley flight, then the dolly takes over
      if (active) {
        // travel eases in: started linearly, the forward speed jumped ~5x in one frame at p = 0.70 (a lurch)
        surface.render(now, seg(p, 0.615, 0.73), easeInLin(seg(p, 0.70, 0.835)), smx, smy, seg(p, 0.775, 0.865), seg(p, 0.835, 0.892), rest);
        // a daytime sky deepens the copy shade (see .j-surface-shade::after)
        const dl = surface.daylight().toFixed(2);
        if (dl !== dayVar) { dayVar = dl; surfaceStage.style.setProperty('--j-day', dl); }
      }
    }

    // Earth's halo goes as the dive begins: grown to the size of the screen it is only one more layer over it
    if (halo) {
      const left = 1 - seg(p, 0.605, 0.63);
      halo.style.visibility = left > 0 ? '' : 'hidden';
      halo.style.opacity = left.toFixed(3);
    }

    // --- 3D Earth: swap in as soon as it's ready, render only while the planet is on screen ---
    if (earth && pwrap) {
      // usually ready during the intro, so the swap is invisible; on a reload mid-journey CSS fades it in
      if (!earthOn) { earthOn = true; takeOver(pwrap, 'is-earth'); }
      // It locks onto the visitor's location just before the dive, so the zoom lands on it. Locked, it stands still, and
      // the city needs the graphics card from here on: the last picture of it does for the rest of the way
      const lock = sstep(seg(p, 0.545, 0.615));
      if (seen(planetStage) && (lock < 1 || !earthLocked)) {
        earth.render(now, lock, p);
        earthLocked = lock >= 1;
      }
    }

    // --- p reveals ---
    for (const a of ats) {
      if (!a.done && p >= a.at) {
        a.done = true;
        a.el.style.opacity = '1';
        a.el.style.transform = 'none';
        const t = scrTarget(a.el);
        if (t) scramble(t);
      }
    }

    // --- typed terminal + form ---
    if (codeEl) {
      const tp = seg(p, 0.935, 0.968);
      const n = Math.floor(tp * terminalCode.length);
      if (n !== codeN) { codeN = n; codeEl.textContent = terminalCode.slice(0, n) + (n > 0 && n < terminalCode.length ? '▌' : ''); }
      if (!formShown && tp >= 1 && formEl) { formShown = true; formEl.style.opacity = '1'; formEl.style.transform = 'none'; }
    }

    // --- atmosphere descent + window iris ---
    if (clouds) {
      const thick = bell(p, 0.645, 0.036) * 0.85;
      clouds.style.visibility = thick > 0.002 ? 'visible' : 'hidden';
      clouds.style.opacity = thick.toFixed(3);
      if (thick > 0.002) clouds.style.transform = 'translate(' + (Math.sin(now * 0.0004) * 30).toFixed(1) + 'px,' + (72 - 190 * seg(p, 0.585, 0.71)).toFixed(1) + 'vh)';
    }

    // --- surface -> desk: the cards leave, the camera flies up to a lit window, the window becomes the laptop screen ---
    if (surfContent) surfContent.style.opacity = (1 - seg(p, 0.83, 0.855)).toFixed(3);
    if (handoff && screenEl) {
      const a = seg(p, 0.884, 0.892) * (1 - seg(p, 0.936, 0.946));
      handoff.style.display = a > 0.001 ? 'block' : 'none';
      if (a > 0.001) {
        const m = sstep(seg(p, 0.895, 0.935));
        const r = screenEl.getBoundingClientRect();
        // (moved and scaled as a picture: changing its actual size had it laid out and painted again in every frame)
        const kx = r.width / W, ky = r.height / H, round = deskOn ? 6 : 14;
        handoff.style.transform = `translate(${(r.left * m).toFixed(2)}px,${(r.top * m).toFixed(2)}px) scale(${(1 + (kx - 1) * m).toFixed(5)},${(1 + (ky - 1) * m).toFixed(5)})`;
        const corner = m > 0 ? `${(round / kx).toFixed(0)}px / ${(round / ky).toFixed(0)}px` : '0';
        if (corner !== handoffCorner) handoff.style.borderRadius = handoffCorner = corner;
        handoff.style.opacity = a.toFixed(3);
        if (handoffDark) handoffDark.style.opacity = m.toFixed(3);
      }
    }
    // contact column overflow -> page scroll past the end of the journey (see tailPx)
    let hudA = 1;
    if (deskCol && tail && deskStage && deskStage.style.display === 'block') {
      // never slide the laptop (the form) up under the header: on short phones the last footer lines can stay below
      const navBottom = nav ? nav.getBoundingClientRect().bottom : 0;
      // ...unless the screen is too short for the whole laptop: then the bottom of the form (send button) wins
      const over = laptop ? clamp(deskCol.scrollHeight - deskCol.clientHeight, 0, Math.max(laptop.offsetTop - navBottom - 10,
        laptop.offsetTop + laptop.offsetHeight + 16 - deskCol.clientHeight)) : Math.max(0, deskCol.scrollHeight - deskCol.clientHeight);
      if (Math.abs(over - tailPx) > 2) { tailPx = over; tail.style.height = String(over) + 'px'; scrollMax = scrollRange(); }
      tailRise = laptop ? clamp(laptop.offsetTop - navBottom - 10, 0, tailPx) : tailPx;
      deskCol.scrollTop = clamp(scrollY - scrollMax, 0, tailPx);
      // footer still taller than what is left (short phones): the HUD fades out over it as the column slides up
      if (deskCol.scrollHeight - deskCol.clientHeight > tailPx + 2 && tailPx > 0) hudA = 1 - clamp(deskCol.scrollTop / Math.min(60, tailPx), 0, 1);
    }
    if (deskOn) hudA *= 1 - seg(p, 0.925, 0.95); // (the modelled desk has things where the status line is)
    if (hud && finished && hudA.toFixed(3) !== hudShown) hud.style.opacity = hudShown = hudA.toFixed(3);
    if (deskOn && screenEl && deskStage && seen(deskStage)) {
      const s = screenEl.getBoundingClientRect(), st = deskStage.getBoundingClientRect();
      desk?.render(now, { x: s.left - st.left, y: s.top - st.top, w: s.width, h: s.height }, rest);
    } else if (deskSurf && laptopBase && deskStage && deskStage.style.display === 'block') {
      // the flat desk's surface starts right under the laptop wherever the layout puts it
      deskSurf.style.top = (laptopBase.getBoundingClientRect().bottom - deskStage.getBoundingClientRect().top - 3).toFixed(1) + 'px';
    }

    // --- HUD ---
    let b = 0;
    while (b < bands.length - 1 && p > bands[b].to) b++;
    if (b !== band) {
      band = b;
      if (hudScale) { hudScale.dataset.txt = bands[b].scale; hudScale.textContent = bands[b].scale; scramble(hudScale, 500); }
      if (hudStatus) { hudStatus.dataset.txt = bands[b].status; hudStatus.textContent = bands[b].status; scramble(hudStatus, 500); }
    }
    if (hudBar) hudBar.style.width = (p * 100).toFixed(1) + '%';

    // --- cursor ---
    if (fine && c1 && c2) {
      rx += (cx - rx) * 0.16; ry += (cy - ry) * 0.16; sc += (tSc - sc) * 0.15;
      c1.style.transform = 'translate(' + String(cx - 3) + 'px,' + String(cy - 3) + 'px)';
      c2.style.transform = 'translate(' + String(rx - 18) + 'px,' + String(ry - 18) + 'px) scale(' + sc.toFixed(3) + ')';
    }
    raf = requestAnimationFrame(loop);
  };

  // galaxy → solar system → planet, all on one continuous camera
  const drawSky = (g: CanvasRenderingContext2D, p: number, form: number, now: number) => {
    g.clearRect(0, 0, W, H);
    // camera dives toward a point ON an arm, not the core
    const Z = Math.exp(Math.log(16) * easeIO(seg(p, 0.045, 0.31)));
    const gA = 1 - seg(p, 0.25, 0.32);
    const viewX = W / 2 + smx * 26, viewY = H * 0.52 + smy * 16;
    const turned = ROT * spin;
    fTh += turned;
    discRot += turned;
    const fwx = viewX + Math.cos(fTh) * fr, fwy = viewY + Math.sin(fTh) * fr * 0.58;
    const mixF = easeIO(seg(p, 0.05, 0.24));
    const fx = viewX + (fwx - viewX) * mixF, fy = viewY + (fwy - viewY) * mixF;
    const farA = 1 - seg(p, 0.82, 0.90);
    if (farA > 0.01) {
      g.globalCompositeOperation = 'source-over';
      g.fillStyle = '#C9D6FF';
      for (const s of FAR) {
        g.globalAlpha = farA * s.a * (0.5 + 0.5 * Math.sin(s.tw + now * 0.001 * s.tws));
        g.fillRect(s.x, s.y - p * 60 * s.sz, s.sz, s.sz);
      }
    }
    if (gA > 0.005 && form > 0.02) {
      g.globalCompositeOperation = 'lighter';
      const fe = ease(clamp((form - 0.2) / 0.8, 0, 1));
      // clouds turn at the same rate as the stars so gas and dust stay on their arms
      const clouds = (list: Nebula[], alpha: number) => {
        for (const nb of list) {
          nb.th += turned;
          const wx = viewX + Math.cos(nb.th) * nb.r, wy = viewY + Math.sin(nb.th) * nb.r * 0.58;
          const x = viewX + (wx - fx) * Z, y = viewY + (wy - fy) * Z;
          const rad = nb.rad * (0.6 + Z * 0.5), ry = rad * 0.72; // flattened with the disc
          if (x < -rad || x > W + rad || y < -ry || y > H + ry) continue;
          if (!gg) continue;
          gg.globalAlpha = Math.min(1, alpha * nb.a);
          gg.drawImage(nb.img, x - rad, y - ry, rad * 2, ry * 2);
        }
      };
      // diffuse disc first, squashed into the same tilted ellipse as the stars
      if (discReady) {
        const cx0 = viewX + (viewX - fx) * Z, cy0 = viewY + (viewY - fy) * Z;
        g.save();
        g.globalAlpha = gA * fe / (1 + (Z - 1) * 0.18) * sstep(clamp((now - discAt) / 500, 0, 1));
        g.translate(cx0, cy0);
        g.scale(Z, Z * 0.58);
        g.rotate(discRot);
        g.drawImage(disc, -DISC_R, -DISC_R, DISC_R * 2, DISC_R * 2);
        g.restore();
      }
      if (gg) {
        const gw = Math.ceil(W * GAS_SCALE), gh = Math.ceil(H * GAS_SCALE);
        if (gasCv.width !== gw || gasCv.height !== gh) { gasCv.width = gw; gasCv.height = gh; }
        gg.setTransform(1, 0, 0, 1, 0, 0);
        gg.clearRect(0, 0, gw, gh);
        gg.setTransform(GAS_SCALE, 0, 0, GAS_SCALE, 0, 0);
        gg.globalCompositeOperation = 'lighter';
        clouds(NEB, gA * fe * 0.7);
        clouds(GAS, gA * fe * 0.6);
        g.globalAlpha = 1;
        g.drawImage(gasCv, 0, 0, gw / GAS_SCALE, gh / GAS_SCALE);
      }
      if (fe > 0.01) {
        const cwx = viewX + (viewX - fx) * Z, cwy = viewY + (viewY - fy) * Z;
        const coreR = maxR * 0.42 * (0.5 + Z * 0.4);
        g.globalAlpha = gA * fe;
        g.drawImage(coreImg, cwx - coreR, cwy - coreR * 0.62, coreR * 2, coreR * 1.24);
        g.globalAlpha = gA * fe * 0.8;
        g.drawImage(flareImg, cwx - coreR * 1.9, cwy - coreR * 0.17, coreR * 3.8, coreR * 0.34);
      }
      for (const pt of P) {
        pt.th += turned;
        const f = ease(clamp((form - pt.d) / 0.5, 0, 1));
        const wx0 = viewX + Math.cos(pt.th) * pt.r, wy0 = viewY + Math.sin(pt.th) * pt.r * 0.58;
        const tx = viewX + (wx0 - fx) * Z, ty2 = viewY + (wy0 - fy) * Z;
        const x0 = pt.sx + W / 2, y0 = pt.sy + H / 2;
        const x = x0 + (tx - x0) * f, y = y0 + (ty2 - y0) * f;
        if (x < -50 || x > W + 50 || y < -50 || y > H + 50) continue;
        const a = gA * (0.5 + 0.5 * Math.abs(Math.sin(pt.tw + now * 0.001 * pt.tws))) * (0.12 + 0.88 * f);
        if (a < 0.02) continue;
        g.globalAlpha = a;
        const s = Math.min(34, pt.sz * (4 + Z * 1.1));
        g.drawImage(SPR[pt.k], x - s / 2, y - s / 2, s, s);
      }
      g.globalCompositeOperation = 'source-over';
    }
    // ---- the solar system as one 3D scene seen through one perspective camera ----
    // approach: the arm's star resolves into a sun with planets on their orbits; then the camera flies to
    // Earth (which grows by perspective while the sun slides away by parallax) and parks where the
    // services layout expects it (AX/AY, radius Rend)
    // (gone early in the dive to the city: it is out of the corner by then, and the layers there are deep enough)
    const sunVis = seg(p, 0.10, 0.18) * (1 - seg(p, 0.585, 0.62));
    // while parked in orbit the planet keeps creeping closer, so every scroll tick shows movement
    const orbitGrow = 1 + (W < MOBILE_BREAKPOINT ? 0.12 : 0.04) * seg(p, 0.46, 0.60);
    const sunX0 = viewX + (fwx - fx) * Z, sunY0 = viewY + (fwy - fy) * Z;
    if (p < 0.7) {
      const f = H / 2 / Math.tan(SYS_FOV / 2);
      const a = sstep(seg(p, 0.14, 0.36)); // approach the system
      const b = sstep(seg(p, 0.36, 0.47)); // fly to Earth
      const lookK = sstep(seg(p, 0.355, 0.43)); // turn toward Earth a little ahead of the dolly
      if (a < 1) for (const pl of PLANETS) pl.th += pl.w; // planets drift until we commit to Earth
      // approach camera: log-distance zoom, sweeping down from above the plane to a low angle
      const el = (38 - 30 * a) * Math.PI / 180;
      const dA = Math.exp(Math.log(700) + (Math.log(SYS_DA) - Math.log(700)) * a);
      const CA: V3 = [0, dA * Math.sin(el), dA * Math.cos(el)];
      // fly-to-Earth: from the end of the approach to a stand-off where Earth's radius projects to Rend
      const dEnd = f * EARTH_R / Rend;
      const elE = 8 * Math.PI / 180;
      const CAe: V3 = [0, SYS_DA * Math.sin(elE), SYS_DA * Math.cos(elE)];
      const d0v = norm(sub(CAe, EARTH_POS)), d0 = len(sub(CAe, EARTH_POS));
      // parking direction: tuned so the sun slides just past the top-left corner (clear of the logo and the
      // services copy), leaving its corona lighting the corner and the globe from that side
      const vEnd = norm(add(add(d0v, [0, 0.4, 0]), scale(EARTH_TANGENT, 0.2)));
      const dirB = norm(add(scale(d0v, 1 - b), scale(vEnd, b)));
      const dB = Math.exp(Math.log(d0) + (Math.log(dEnd) - Math.log(d0)) * b);
      const cam: V3 = b > 0 ? add(EARTH_POS, scale(dirB, dB)) : CA;
      const look: V3 = scale(EARTH_POS, lookK);
      // screen offset: start aligned to the galaxy star, end with Earth on its services anchor
      const starK = 1 - seg(p, 0.24, 0.34);
      const offX = (sunX0 - W / 2) * starK + (W * AX - W / 2) * lookK;
      const offY = (sunY0 - H / 2) * starK + (H * AY - H / 2) * lookK;
      const basis = camBasis(cam, look);
      const project = (P: V3): [number, number, number] => {
        const d = sub(P, cam), z = dot(d, basis.fw);
        return [W / 2 + offX + f * dot(d, basis.rt) / z, H / 2 + offY - f * dot(d, basis.up) / z, z];
      };
      spaceCam = { cam, look, offX, offY };
      const [sx2, sy2, sz] = project([0, 0, 0]);
      const sr = sz > 0.05 ? f * SUN_R / sz : 0;
      g.globalCompositeOperation = 'lighter';
      // orbits + the other planets
      const oA = seg(p, 0.18, 0.28) * (1 - seg(p, 0.47, 0.56));
      if (oA > 0.01) {
        g.lineWidth = 1;
        for (const pl of PLANETS) {
          g.strokeStyle = pl.earth ? 'rgba(0,229,255,0.55)' : 'rgba(150,190,255,0.28)';
          g.globalAlpha = oA * (pl.earth ? 0.9 : 0.6);
          g.beginPath();
          let pen = false;
          for (let i = 0; i <= 128; i++) {
            const t = i / 128 * TAU;
            const [x, y, z] = project([Math.cos(t) * pl.r, 0, Math.sin(t) * pl.r]);
            if (z < 0.3) { pen = false; continue; }
            if (pen) g.lineTo(x, y); else { g.moveTo(x, y); pen = true; }
          }
          g.stroke();
          if (pl.earth || spaceOn) continue; // Earth itself is the DOM/WebGL planet, the others are space.ts's
          const [x, y, z] = project([Math.cos(pl.th) * pl.r, 0, Math.sin(pl.th) * pl.r]);
          if (z < 0.3) continue;
          const pr = Math.max(1.2, f * pl.size / z) * 2.2;
          g.globalAlpha = oA;
          g.drawImage(pl.img, x - pr, y - pr, pr * 2, pr * 2);
        }
      }
      // the arm's stars stream past outward from the star as we close in, so the approach keeps its speed
      const ap = seg(p, 0.1, 0.36);
      if (ap > 0 && ap < 1) {
        const fly = ap * 1.7, vis = Math.sin(Math.PI * ap);
        g.lineCap = 'round';
        for (const ls of LOCAL) {
          const z = 1 - ((ls.z + fly) % 1); // 1 = far, ~0 = passing the camera
          if (z < 0.04) continue;
          const z2 = z + 0.012; // short trails, not warp streaks
          const k = Math.min(W, H) * 0.32;
          const x1 = sx2 + ls.x / z * k, y1 = sy2 + ls.y / z * k, x0 = sx2 + ls.x / z2 * k, y0 = sy2 + ls.y / z2 * k;
          if (x1 < -20 || x1 > W + 20 || y1 < -20 || y1 > H + 20) continue;
          g.globalAlpha = vis * Math.min(1, (1 - z) * 2.2) * ls.a;
          g.strokeStyle = ls.c;
          g.lineWidth = Math.min(2.4, 0.5 + 0.6 / z);
          g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        }
      }
      if (sunVis > 0.01 && sr > 0) {
        if (sun3d) {
          sunState.x = sx2; sunState.y = sy2; sunState.r = sr; sunState.a = sunVis;
        } else {
          // fallback: the soft canvas glow (its bright core is ~a fifth of the sprite radius)
          const gr = sr * 5;
          g.globalAlpha = sunVis;
          g.drawImage(sunImg, sx2 - gr, sy2 - gr, gr * 2, gr * 2);
        }
      } else sunState.a = 0;
      g.globalCompositeOperation = 'source-over';
      // the SAME DOM/WebGL Earth, placed by the camera
      if (pwrap) {
        const [ex, ey, ez] = project(EARTH_POS);
        const er = ez > 0.05 ? f * EARTH_R / ez : 0;
        pwrap.style.transform = 'translate(-50%,-50%) translate(' + (ex - W * AX).toFixed(1) + 'px,' + (ey - H * AY).toFixed(1) + 'px) scale(' + (er / Rend * orbitGrow).toFixed(4) + ')';
      }
    } else sunState.a = 0;
    g.globalAlpha = 1;
    sun3d?.render(now, sunState.x, sunState.y, sunState.r, sunState.a);
  };

  raf = requestAnimationFrame(loop);

  return () => {
    dead = true;
    still(true); // (whatever is still queued must not wait on a page nobody is looking at any more)
    cancelAnimationFrame(waiting);
    delete root.dataset.intro;
    cancelAnimationFrame(raf);
    clearInterval(stInt);
    timers.forEach(t => { clearTimeout(t); });
    cleanups.forEach(fn => { fn(); });
    earth?.dispose();
    surface?.dispose();
    sun3d?.dispose();
    space?.dispose();
    desk?.dispose();
    root.classList.remove('journey--desk3d');
    document.body.style.overflow = '';
  };
}
