/**
 * Reading a model of the NovaEdge kit (desk.ts), and how finely a layer over the page is drawn.
 *
 * The models are .glbz: a binary glTF (meshopt), gzipped here because not every host compresses that type on its way
 * out, and it halves them.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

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

/** `ready`: waited for once the file is here, before the work of reading it */
export const loadModel = async (url: string, ready?: () => Promise<void>): Promise<Model> => {
  const data = await unpack(url);
  await ready?.();
  const { scene: root, animations } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(data, '');
  eachMesh(root, (mesh, m) => {
    if (m.transparent) m.depthWrite = false;
    if (m.name === 'glass') mesh.renderOrder = 2;
  });
  return animated(root, animations);
};

/** pixels per CSS pixel for a layer this big: sharp where that is cheap, never more than `total` in all */
export const layerRatio = (w: number, h: number, most: number, total = 3.2e6) => Math.min(devicePixelRatio || 1, most, Math.sqrt(total / Math.max(1, w * h)));

/**
 * Told about every frame a layer draws: asks for fewer pixels while they run long (down to half), and for more
 * again once there is room. Changes are rare, so the resolution never visibly bounces, and only made while the page is
 * at `rest`: a change of size costs a frame or two.
 */
export const adaptive = (apply: (quality: number) => void) => {
  let last = -1, mean = 16.7, changed = 0, quality = 1;
  return (now: number, rest: boolean) => {
    const dt = last < 0 ? 16.7 : now - last;
    last = now;
    if (dt > 250) return; // the layer has just come back on screen
    mean += (dt - mean) * 0.08;
    if (!rest || now - changed < 1500) return;
    const next = mean > 26 ? Math.max(0.5, quality * 0.8) : mean < 18.5 ? Math.min(1, quality * 1.1) : quality;
    if (next === quality) return;
    changed = now + (next > quality ? 4500 : 0);
    quality = next;
    apply(quality);
  };
};
