/**
 * What the two scenes built from modelled parts share (space.ts, desk.ts): reading a model, the look of its
 * materials, and drawing with a glow onto a transparent layer over the page.
 *
 * The models are the NovaEdge kit's, as .glbz: a binary glTF (meshopt), gzipped here because not every host
 * compresses that type on its way out, and it halves them.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { net } from './schedule';

export type Lit = THREE.MeshStandardMaterial;

/** every mesh under `root` with its material (the kit gives each mesh one) */
export const eachMesh = (root: THREE.Object3D, fn: (mesh: THREE.Mesh, material: Lit) => void) => {
  root.traverse(o => { if (o instanceof THREE.Mesh) fn(o as THREE.Mesh, (o as THREE.Mesh).material as Lit); });
};

export interface Model {
  root: THREE.Object3D;
  clips: THREE.AnimationClip[];
  /** plays its own small movements (null for a still one) */
  mixer: THREE.AnimationMixer | null;
}

const unpack = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error('model unavailable: ' + url);
  return new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
};

/** glass is clear face on and catches the light at its edges */
const asGlass = (m: Lit) => {
  m.onBeforeCompile = s => {
    s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', `
      float rimK = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.5);
      diffuseColor.a = mix(0.07, 0.62, rimK);
      outgoingLight = outgoingLight * 1.4 + vec3(0.05, 0.21, 0.26) * rimK;
      #include <opaque_fragment>`);
  };
  m.envMapIntensity = 1.6;
};

const animated = (root: THREE.Object3D, clips: THREE.AnimationClip[]): Model => {
  const mixer = clips.length ? new THREE.AnimationMixer(root) : null;
  for (const clip of clips) mixer?.clipAction(clip).play();
  mixer?.setTime(0);
  return { root, clips, mixer };
};

/** sets how bright a model's own lights are, by the name of their material: one material lights many parts */
export const setLights = (root: THREE.Object3D, others: number, named: Record<string, number> = {}) => {
  eachMesh(root, (_mesh, m) => { if (m.emissive.getHex()) m.emissiveIntensity = named[m.name] ?? others; });
};

/** another one of the same, sharing its shapes and materials */
export const twin = (m: Model) => animated(m.root.clone(), m.clips);

export const loadModel = async (url: string): Promise<Model> => {
  const data = await net(unpack(url));
  const { scene: root, animations } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(data, '');
  eachMesh(root, (mesh, m) => {
    // (the kit's lights are black, with a colour of their own: nothing to reflect)
    if (m.emissive.getHex() && !m.color.getHex()) m.envMapIntensity = 0;
    if (m.transparent) m.depthWrite = false;
    if (m.name === 'glass') { asGlass(m); mesh.renderOrder = 2; }
  });
  return animated(root, animations);
};

/** for the reflections in metal and glass: a dark room with a few glowing cards in it */
export interface Card { at: [number, number, number]; w: number; h: number; colour: string; k: number }
export const makeReflections = (renderer: THREE.WebGLRenderer, dark: THREE.Color, cards: Card[]) => {
  const room = new THREE.Scene(), pmrem = new THREE.PMREMGenerator(renderer);
  room.background = dark;
  for (const c of cards) {
    const card = new THREE.Mesh(new THREE.PlaneGeometry(c.w, c.h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c.colour).multiplyScalar(c.k), side: THREE.DoubleSide }));
    card.position.set(...c.at);
    card.lookAt(0, 0, 0);
    room.add(card);
  }
  const { texture } = pmrem.fromScene(room, 0.04);
  pmrem.dispose();
  eachMesh(room, (mesh, m) => { mesh.geometry.dispose(); m.dispose(); });
  return texture;
};

export interface Glow {
  render: (scene: THREE.Scene, cam: THREE.Camera) => void;
  setSize: (w: number, h: number) => void;
  dispose: () => void;
}

/**
 * Draws a scene onto a transparent canvas with bloom. (three's own bloom pass fills the canvas; here the glow is
 * laid over the page like light, not like a grey veil.) The renderer must be set to linear output: the last step
 * encodes the colours itself.
 */
export const createGlow = (renderer: THREE.WebGLRenderer, strength: number): Glow => {
  // smooth edges cost memory (some 50 MB a sample on a big window), and dense pixels need less of it
  const samples = devicePixelRatio > 1 ? 2 : 4;
  const LEVELS = 4, buffer = { type: THREE.HalfFloatType, format: THREE.RGBAFormat };
  const main = new THREE.WebGLRenderTarget(2, 2, { ...buffer, samples });
  const chain = Array.from({ length: LEVELS }, () => [0, 1].map(() => new THREE.WebGLRenderTarget(2, 2, buffer)));
  const material = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) => new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'varying vec2 vUv; ' + fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  });
  const bright = material(`uniform sampler2D t;
    void main() {
      vec4 c = texture2D(t, vUv);
      gl_FragColor = vec4(min(c.rgb, vec3(4.0)) * smoothstep(0.62, 1.0, max(c.r, max(c.g, c.b))), 1.0);
    }`, { t: { value: null } });
  const blur = material(`uniform sampler2D t; uniform vec2 d;
    void main() {
      vec3 s = vec3(0.0); float k = 0.0;
      for (int i = -6; i <= 6; i++) { float w = exp(-float(i * i) / 14.0); s += texture2D(t, vUv + d * float(i)).rgb * w; k += w; }
      gl_FragColor = vec4(s / k, 1.0);
    }`, { t: { value: null }, d: { value: new THREE.Vector2() } });
  const compose = material(`uniform sampler2D t, b0, b1, b2, b3; uniform float k;
    vec3 encode(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
    // brighter than the screen can show: rolled off, keeping its colour
    vec3 roll(vec3 c) {
      float m = max(max(c.r, max(c.g, c.b)), 1e-5);
      return c * (m > 0.8 ? 0.8 + 0.2 * (1.0 - exp(-(m - 0.8) / 0.2)) : m) / m;
    }
    void main() {
      vec4 c = texture2D(t, vUv);
      float a = clamp(c.a, 0.0, 1.0);
      vec3 g = (texture2D(b0, vUv).rgb * 0.34 + texture2D(b1, vUv).rgb * 0.3 + texture2D(b2, vUv).rgb * 0.24 + texture2D(b3, vUv).rgb * 0.18) * k;
      vec3 body = a > 0.001 ? encode(roll(max(c.rgb / a, 0.0) + g * 0.6)) * a : vec3(0.0);
      vec3 halo = pow(max(roll(g), vec3(0.0)), vec3(0.72)) * (1.0 - a);
      // (never brighter than its own coverage: Chrome and Safari draw garbage where a see-through pixel is)
      gl_FragColor = vec4(min(body + halo, vec3(1.0)), clamp(a + max(halo.r, max(halo.g, halo.b)), 0.0, 1.0));
    }`, { t: { value: main.texture }, k: { value: strength }, ...Object.fromEntries(chain.map(([a], i) => ['b' + String(i), { value: a.texture }])) });
  const quad = new FullScreenQuad(bright);
  const pass = (m: THREE.ShaderMaterial, from: THREE.Texture | null, to: THREE.WebGLRenderTarget | null) => {
    if (from) m.uniforms.t.value = from;
    quad.material = m;
    renderer.setRenderTarget(to);
    quad.render(renderer);
  };
  return {
    render: (scene, cam) => {
      renderer.setRenderTarget(main);
      renderer.clear();
      renderer.render(scene, cam);
      const step = blur.uniforms.d.value as THREE.Vector2;
      let from = main.texture;
      chain.forEach(([a, b], i) => {
        // half the size each time: the bright parts first, then blurred across and down
        step.set(0, 0);
        pass(i ? blur : bright, from, a);
        step.set(1.2 / a.width, 0);
        pass(blur, a.texture, b);
        step.set(0, 1.2 / a.height);
        pass(blur, b.texture, a);
        from = a.texture;
      });
      pass(compose, null, null);
    },
    setSize: (w, h) => {
      main.setSize(w, h);
      chain.forEach((pair, i) => { pair.forEach(t => { t.setSize(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1))); }); });
    },
    dispose: () => {
      main.dispose();
      chain.flat().forEach(t => { t.dispose(); });
      [bright, blur, compose].forEach(m => { m.dispose(); });
      quad.dispose();
    },
  };
};

/** pixels per CSS pixel for a layer this big: sharp where that is cheap, never more than ~3 million in all */
export const layerRatio = (w: number, h: number, most: number) => Math.min(devicePixelRatio || 1, most, Math.sqrt(3.2e6 / Math.max(1, w * h)));

/**
 * Told about every frame a layer draws: asks for fewer pixels while they run long (down to half), and for more
 * again once there is room. Changes are rare, so the resolution never visibly bounces.
 */
export const adaptive = (apply: (quality: number) => void) => {
  let last = -1, mean = 16.7, changed = 0, quality = 1;
  return (now: number) => {
    const dt = last < 0 ? 16.7 : now - last;
    last = now;
    if (dt > 250) return; // the layer has just come back on screen
    mean += (dt - mean) * 0.08;
    if (now - changed < 1500) return;
    const next = mean > 26 ? Math.max(0.5, quality * 0.8) : mean < 18.5 ? Math.min(1, quality * 1.1) : quality;
    if (next === quality) return;
    changed = now + (next > quality ? 4500 : 0);
    quality = next;
    apply(quality);
  };
};
