import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * Draws a scene with bloom, and encodes the result for the screen: four small programs in all.
 *
 * `solid` is for a scene that fills its canvas (the city). Otherwise the canvas is a see-through layer over the page
 * (the desk), and the glow is laid over the page like light, not like a grey veil. The renderer must be set to linear
 * output: the last step encodes the colours itself.
 */
export interface Glow {
  render: (scene: THREE.Scene, cam: THREE.Camera) => void;
  setSize: (w: number, h: number) => void;
  /** how much of it there is */
  strength: (k: number) => void;
  dispose: () => void;
  /** what the scene itself is drawn into */
  target: THREE.WebGLRenderTarget;
}

export const createGlow = (renderer: THREE.WebGLRenderer, strength: number, { solid = false, samples = devicePixelRatio > 1 ? 2 : 4 } = {}): Glow => {
  // how much of each size of blur goes into it: half the size of the picture, a quarter, an eighth...
  const SHARES = solid ? [0.55, 0.55, 0.6, 0.65] : [0.34, 0.3, 0.24, 0.18];
  const buffer = { type: THREE.HalfFloatType, format: THREE.RGBAFormat };
  const main = new THREE.WebGLRenderTarget(2, 2, { ...buffer, samples });
  const chain = SHARES.map(() => [0, 1].map(() => new THREE.WebGLRenderTarget(2, 2, { ...buffer, depthBuffer: false })));
  const material = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) => new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'varying vec2 vUv; ' + fragmentShader, uniforms, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  });
  const bright = material(`uniform sampler2D t;
    void main() {
      vec4 c = texture2D(t, vUv);
      gl_FragColor = vec4(min(c.rgb, vec3(${solid ? '12.0' : '4.0'})) * ${solid ? 'smoothstep(0.78, 0.9, dot(c.rgb, vec3(0.299, 0.587, 0.114)))' : 'smoothstep(0.62, 1.0, max(c.r, max(c.g, c.b)))'}, 1.0);
    }`, { t: { value: null } });
  // seven samples, each between two pixels where that takes in both; with `d` 0 it is a plain copy
  const blur = material(`uniform sampler2D t; uniform vec2 d;
    void main() {
      vec3 s = texture2D(t, vUv).rgb * 0.16;
      s += (texture2D(t, vUv + d * 1.45).rgb + texture2D(t, vUv - d * 1.45).rgb) * 0.25;
      s += (texture2D(t, vUv + d * 3.4).rgb + texture2D(t, vUv - d * 3.4).rgb) * 0.125;
      s += (texture2D(t, vUv + d * 5.4).rgb + texture2D(t, vUv - d * 5.4).rgb) * 0.045;
      gl_FragColor = vec4(s, 1.0);
    }`, { t: { value: null }, d: { value: new THREE.Vector2() } });
  const sum = SHARES.map((k, i) => `texture2D(b${String(i)}, vUv).rgb * ${k.toFixed(2)}`).join(' + ');
  const compose = material(`uniform sampler2D t, b0, b1, b2, b3; uniform float k;
    vec3 encode(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
    ${solid ? `void main() { gl_FragColor = vec4(encode(texture2D(t, vUv).rgb + (${sum}) * k), 1.0); }` : `
    // brighter than the screen can show: rolled off, keeping its colour
    vec3 roll(vec3 c) {
      float m = max(max(c.r, max(c.g, c.b)), 1e-5);
      return c * (m > 0.8 ? 0.8 + 0.2 * (1.0 - exp(-(m - 0.8) / 0.2)) : m) / m;
    }
    void main() {
      vec4 c = texture2D(t, vUv);
      float a = clamp(c.a, 0.0, 1.0);
      vec3 g = (${sum}) * k;
      vec3 body = a > 0.001 ? encode(roll(max(c.rgb / a, 0.0) + g * 0.6)) * a : vec3(0.0);
      vec3 halo = pow(max(roll(g), vec3(0.0)), vec3(0.72)) * (1.0 - a);
      // (never brighter than its own coverage: Chrome and Safari draw garbage where a see-through pixel is)
      gl_FragColor = vec4(min(body + halo, vec3(1.0)), clamp(a + max(halo.r, max(halo.g, halo.b)), 0.0, 1.0));
    }`}`, { t: { value: main.texture }, k: { value: strength }, ...Object.fromEntries(chain.map(([a], i) => ['b' + String(i), { value: a.texture }])) });
  const quad = new FullScreenQuad(bright);
  const pass = (m: THREE.ShaderMaterial, from: THREE.Texture | null, to: THREE.WebGLRenderTarget | null) => {
    if (from) m.uniforms.t.value = from;
    quad.material = m;
    renderer.setRenderTarget(to);
    quad.render(renderer);
  };
  return {
    target: main,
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
        step.set(1 / a.width, 0);
        pass(blur, a.texture, b);
        step.set(0, 1 / a.height);
        pass(blur, b.texture, a);
        from = a.texture;
      });
      pass(compose, null, null);
    },
    strength: k => { compose.uniforms.k.value = k; },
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
