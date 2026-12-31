import type * as T from 'three';
import { gpu, piece, soon } from './schedule';

/**
 * Everything a 3D scene asks of the graphics card before it is first shown goes through this file: creating its
 * renderer, compiling its shader programs, uploading its textures, drawing every object once, and one hidden frame at
 * its real size. All of it runs in small steps, a frame each, while the page is at rest (schedule.ts).
 *
 * The page never stands still for the card: a step ends when the card says that it is done with it, and until then the
 * page goes on drawing (`finished`).
 */

/** the cheap question first: does this browser have WebGL at all (the real test creates a context) */
export const webglPossible = (v2only = false) =>
  typeof WebGL2RenderingContext !== 'undefined' || (!v2only && typeof WebGLRenderingContext !== 'undefined');

const isLight = (ob: T.Object3D) => (ob as Partial<T.Light>).isLight === true;
const isDrawn = (ob: T.Object3D) => {
  const o = ob as Partial<T.Mesh & T.Points & T.Sprite & T.Line>;
  return o.isMesh === true || o.isPoints === true || o.isSprite === true || o.isLine === true;
};
const materialsOf = (ob: T.Object3D): T.Material[] => {
  const m = (ob as Partial<T.Mesh>).material;
  return m ? (Array.isArray(m) ? m : [m]) : [];
};
const holdsLight = (ob: T.Object3D) => {
  let found = false;
  ob.traverse(o => { if (isLight(o)) found = true; });
  return found;
};

/**
 * The graphics card's name, as far as the browser will say. Chrome and Safari answer with a placeholder unless
 * asked through an extension; Firefox answers directly (and warns in the console about that extension).
 */
export const rendererName = (gl: WebGLRenderingContext | WebGL2RenderingContext) => {
  const plain = String(gl.getParameter(gl.RENDERER));
  if (!/^webkit webgl$/i.test(plain)) return plain;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : plain;
};

const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;
/**
 * Whether this canvas's WebGL is drawn by the processor instead of a graphics card (no usable card: some virtual
 * machines and remote desktops, page-speed test tools). Asks the canvas for its context, as its scene is about to.
 */
export const softwareRendered = (canvas: HTMLCanvasElement) => {
  try {
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    return !!gl && SOFTWARE.test(rendererName(gl));
  } catch {
    return false;
  }
};

/**
 * Resolves once the graphics card is done with everything it has been given so far. A WebGL call returning only means
 * the work was queued: what is still queued holds up the frames that follow, so nothing more is added until this
 * says so. It asks now and then instead of waiting for an answer, which would hold the page up as well.
 */
const finished = async (renderer: T.WebGLRenderer) => {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  // (WebGL1 has no way to ask)
  const sync = typeof (gl as Partial<WebGL2RenderingContext>).fenceSync === 'function' ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
  if (!sync) return;
  gl.flush();
  const began = performance.now();
  for (;;) {
    // (the answer only ever changes between two tasks)
    const quick = performance.now() - began < 4;
    await new Promise<void>(resolve => { if (quick) soon(resolve); else setTimeout(resolve, 4); });
    if (gl.isContextLost() || gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.SIGNALED || performance.now() - began > 8000) break;
  }
  gl.deleteSync(sync);
};

/**
 * How long the card takes over one frame of a scene, in ms. After the frame has been drawn once: the first one also
 * pays for its buffers.
 */
export const frameCost = async (renderer: T.WebGLRenderer, draw: () => void) => {
  const time = async (frames: number) => {
    const began = performance.now();
    for (let i = 0; i < frames; i++) draw();
    await finished(renderer);
    return (performance.now() - began) / frames;
  };
  await finished(renderer);
  const one = await time(1);
  return one > 12 ? one : time(3); // (a slow card has made its point)
};

/**
 * How finely a layer can be drawn (0.5..1, a share of its size each way) for a frame to take the card no longer than
 * `most` ms, when at quality 1 it takes `cost`. Null when even the coarsest would take twice that: such a layer is
 * better left out.
 */
export const fitQuality = (cost: number, most: number): number | null => {
  if (cost <= most) return 1;
  const quality = Math.sqrt(most / cost);
  return quality >= 0.5 ? quality : cost * 0.25 <= most * 2 ? 0.5 : null;
};

let share = 1;
/** Tells how long a frame is on this display, in ms: the budgets below are for 60 a second, and shrink with it down to half. */
export const setRhythm = (frame: number) => { share = Math.min(1, Math.max(0.5, frame / (1000 / 60))); };
/** what is left on this display of a budget meant for 60 frames a second */
export const inTime = (ms: number) => ms * share;

/** what was found out about a scene, in words (for the load report) */
export const verdict = (cost: number, quality: number, more = '') => `${cost.toFixed(1)} ms a frame, drawn at ${String(Math.round(quality * 100))}% of its size${more}`;

/**
 * One step of work for the graphics card: waits for its turn, does the work, and with `drew` waits until the card is
 * done with it.
 */
type Step = (tag: string, work: () => void, drew?: boolean) => Promise<void>;
const stepper = (renderer: T.WebGLRenderer): Step => async (tag, work, drew = false) => {
  await gpu(tag);
  await piece(async () => {
    work();
    if (drew) await finished(renderer);
  });
};

/** One small step for the graphics card on its own, outside a scene's warm-up: for a picture that arrived after it. */
export const cardStep = (tag: string, renderer: T.WebGLRenderer, work: () => void) => stepper(renderer)(tag, work, true);

let background = false;
/** Whether this browser compiles shaders in the background, as far as is known (from the first scene on). */
export const compilesInBackground = () => background;

/**
 * Creates a scene's renderer: work for the graphics card like the rest (three sets the context up and asks it
 * what it can do). `create` should also make every call that configures the context.
 */
export const makeRenderer = async (tag: string, create: () => T.WebGLRenderer) => {
  await gpu(tag + ':renderer');
  const renderer = create();
  // the error check reads each program's logs back from the GPU on first use: several blocking round trips per
  // program. Kept while developing, where a broken shader should say so
  renderer.debug.checkShaderErrors = import.meta.env.DEV;
  background = renderer.extensions.has('KHR_parallel_shader_compile');
  return renderer;
};

/**
 * Hands the GPU every shader program a frame needs without using any of them yet, and returns their materials.
 *
 * `drawFrame` is the scene's real frame (for the city: its whole post-processing chain). It runs once with every
 * draw swapped for a compile, so each program is built for the buffer it will really be drawn into: three keys
 * programs by output colour space, and compiling the city against the canvas built programs that its render
 * targets never used. The real ones were then linked in one long freeze, in the first frame.
 */
async function issuePrograms(step: Step, tag: string, renderer: T.WebGLRenderer, scene: T.Scene, cam: T.Camera, drawFrame: () => void, target: T.WebGLRenderTarget | null) {
  const mats = new Set<T.Material>();
  const compile = (ob: T.Object3D, camera: T.Camera, within?: T.Scene) => { renderer.compile(ob, camera, within).forEach(m => mats.add(m)); };
  // One object at a time: writing out a program's source is work for the page too. And where nothing is compiled in the
  // background, each one's programs are seen through before the next: a long line of them could not be interrupted
  let n = 0;
  for (const part of scene.children) {
    if (holdsLight(part)) continue; // compile() would count its lights twice; the pass below covers it
    await step(`${tag}:programs ${String(++n)}`, () => {
      renderer.setRenderTarget(target);
      try { compile(part, cam, scene); } finally { renderer.setRenderTarget(null); }
    }, !background);
  }
  await step(tag + ':programs', () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- put back exactly as it was, a few lines down
    const draw = renderer.render;
    renderer.render = (ob, camera) => { compile(ob, camera); };
    try { drawFrame(); } finally { renderer.render = draw; }
  }, !background);
  return mats;
}

/** Waits for the programs that compile in the background, instead of letting each one's first draw block on it. */
async function whenCompiled(renderer: T.WebGLRenderer, mats: Set<T.Material>) {
  if (!background) return; // (seen through as they were issued)
  // (bounded: a program that never reports ready must not hold the scene back; its first draw just waits instead)
  const limit = performance.now() + 8000;
  const compiled = () => {
    for (const m of mats) {
      const program = (renderer.properties.get(m) as { currentProgram?: { isReady: () => boolean } }).currentProgram;
      if (program && !program.isReady()) return false;
    }
    return true;
  };
  while (!compiled() && performance.now() < limit) await new Promise(resolve => { setTimeout(resolve, 20); });
}

/**
 * The first draw of an object still costs something: the first use of its program, its buffers going to the card, and
 * whatever the graphics driver sets up behind that. This draws the scene one program at a time, a step each.
 * Everything is put back afterwards.
 */
async function drawInStages(step: Step, tag: string, renderer: T.WebGLRenderer, scene: T.Scene, drawFrame: () => void) {
  const parts: { ob: T.Object3D; culled: boolean }[] = [];
  scene.traverse(ob => { if (ob.visible && isDrawn(ob)) parts.push({ ob, culled: ob.frustumCulled }); });
  // hidden, then shown one by one; drawn wherever the camera happens to point
  for (const p of parts) { p.ob.visible = false; p.ob.frustumCulled = false; }
  // (many materials share a program: a model's parts differ in colour, not in how they are drawn)
  const programOf = (m: T.Material): unknown => (renderer.properties.get(m) as { currentProgram?: unknown }).currentProgram ?? m;
  try {
    await step(tag + ':draw nothing', drawFrame, true); // the frame's own passes, with nothing in the scene
    const seen = new Set<unknown>();
    let n = 0;
    for (const p of parts) {
      p.ob.visible = true;
      const mats = materialsOf(p.ob), programs = mats.map(programOf);
      if (programs.every(m => seen.has(m))) continue; // nothing new to link: it rides along with the next draw
      programs.forEach(m => seen.add(m));
      await step(`${tag}:draw ${String(++n)} ${mats[0].type}`, drawFrame, true);
    }
  } finally {
    for (const p of parts) { p.ob.visible = true; p.ob.frustumCulled = p.culled; }
  }
}

export interface WarmUp {
  /** sizes the scene's buffers small, for the staged draws */
  small: () => void;
  /** draws the scene's real frame into whatever size is set */
  frame: () => void;
  /** texture uploads, a step each */
  uploads?: (() => void)[];
  /** what the scene itself is drawn into, when that isn't the canvas */
  target?: T.WebGLRenderTarget | null;
  /** sizes the scene for the page and draws its first real frame, hidden */
  real: () => void;
  /** last, with that frame drawn: finds out what this card can take (`frameCost`), and acts on it */
  tune?: () => Promise<void>;
}

/**
 * Gets a scene onto the card: programs compiled, textures uploaded, every object drawn once into small buffers, then
 * the hidden frame at the size the page will show it at, so nothing is left for the first frame that shows the scene.
 * If any of the earlier steps fails, that last frame does all of it in one go.
 */
export async function warmUp(tag: string, renderer: T.WebGLRenderer, scene: T.Scene, cam: T.Camera, w: WarmUp) {
  const step = stepper(renderer);
  try {
    await step(tag + ':size', w.small);
    const mats = await issuePrograms(step, tag, renderer, scene, cam, w.frame, w.target ?? null);
    let n = 0;
    for (const upload of w.uploads ?? []) await step(`${tag}:upload ${String(++n)}`, upload, true);
    await whenCompiled(renderer, mats);
    await drawInStages(step, tag, renderer, scene, w.frame);
  } catch { /* the hidden frame below covers whatever is left */ }
  await step(tag + ':frame', w.real, true);
  if (w.tune) {
    const { tune } = w;
    await gpu(tag + ':tune');
    await piece(tune);
  }
}
