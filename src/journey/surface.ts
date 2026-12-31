import moonUrl from '../assets/earth/moon_1024.jpg';
import { subPoints, skyPosition } from './astro';
import { buildCity, cityHelpers } from './city';
import { pacer, turn } from './schedule';
import { Picture, fetchPicture, setPicture, uploadPicture } from './textures';
import { cardStep, fitQuality, frameCost, inTime, makeRenderer, verdict, warmUp, webglPossible } from './warmup';

/**
 * What a frame of the city may take, in ms, of the 16.7 there are at 60 a second. While it is on screen it is most of what is.
 */
const FRAME_MS = 9;

export interface SurfaceView {
  /** what a frame of it cost here and how finely it is drawn because of that, in words (for the load report) */
  about: string;
  setSize: (w: number, h: number) => void;
  /**
   * descent 0..1: from high above the clouds down to cruising height, pitching up to the horizon.
   * travel 0..1: flying forward along the valley while the work is on screen.
   * aim 0..1: easing the view onto the lit window in the tower ahead (starts while still flying the valley).
   * dolly 0..1: flying up to that window until it fills the view.
   * rest: the page is not moving.
   */
  render: (now: number, descent: number, travel: number, mx: number, my: number, aim?: number, dolly?: number, rest?: boolean) => void;
  /** where the visitor is: the sky (sun, moon, day/twilight/night) follows their real local time */
  setLocation: (lat: number, lon: number) => void;
  /** 0 at night / twilight .. 1 in full daylight (the page uses it to keep copy legible over a bright sky) */
  daylight: () => number;
  dispose: () => void;
}

const smooth = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// ---------- deterministic value noise ----------
const hash = (x: number, y: number) => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const vnoise = (x: number, y: number) => {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
};
const fbm = (x: number, y: number, oct = 5) => {
  let s = 0, amp = 0.5, f = 1;
  for (let i = 0; i < oct; i++) { s += amp * vnoise(x * f, y * f); f *= 2.03; amp *= 0.5; }
  return s;
};

/** the river the camera flies down meanders gently (keep PATH_GLSL in sync) */
const pathX = (z: number) => Math.sin(z * 0.009) * 22 + Math.sin(z * 0.023 + 1.3) * 6;
const PATH_GLSL = 'float pathX(float z) { return sin(z * 0.009) * 22.0 + sin(z * 0.023 + 1.3) * 6.0; }';
/** the river ends in a basin in front of the tower */
const RIVER_END = -108;
/** flat city floor with the river cut into it; mountains rise past the city limits either side of the river */
export const heightAt = (x: number, z: number) => {
  const dx = Math.abs(x - pathX(z));
  // mountains on the SIDES only, rising just past the city limits (~150 m off the river) and lower toward the
  // back, so the valley stays open ahead to clear sky for the sun, moon and twilight
  const mask = smooth((dx - 150) / 110) * (1 - 0.5 * smooth((-z - 60) / 260));
  // the city floor is exactly flat: no noise to work out there (a third of the mesh, and under the camera's
  // path, which asks every frame)
  if (mask === 0) return 0;
  const ridge = 1 - Math.abs(fbm(x * 0.011 + 7.1, z * 0.011 - 3.4) * 2 - 1);
  const base = fbm(x * 0.006, z * 0.006, 4);
  const mountains = Math.pow(ridge * 0.75 + base * 0.6, 2.2) * 85;
  // (the river is NOT cut into this coarse mesh: its triangles never matched the water's curve. The water and
  // its quay walls sit on the flat floor, built along the same curve - see city.ts)
  return mountains * mask;
};

const hasWebGL = (canvas: HTMLCanvasElement) => {
  try {
    const gl = canvas.getContext('webgl2');
    // (a context a previous run lost on purpose when it was disposed is of no use: hot reload, in development)
    return !!gl && !gl.isContextLost();
  } catch {
    return false;
  }
};

/**
 * The surface of the Earth the journey dived into: a city along a river (see city.ts), mountains around it, a sky
 * dome, stars and the moon. The sky follows the visitor's real local time: sun and moon at their true altitude and
 * bearing, blending night -> twilight -> a hazy, high-altitude day by the sun's height.
 * three is loaded lazily.
 *
 * `warmW` x `warmH` is the size it will be shown at (CSS pixels): it is warmed up at that size, so its render
 * targets are allocated before it is ever on screen. The work starts once `after` is over.
 */
export async function createSurface(canvas: HTMLCanvasElement, warmW: number, warmH: number, after: Promise<unknown>): Promise<SurfaceView> {
  if (!webglPossible(true) || !hasWebGL(canvas)) throw new Error('WebGL2 unavailable');
  await after;
  // All the code this scene needs is asked for at once, the city's helpers included
  const helpers = cityHelpers();
  void helpers.catch(() => undefined); // (reported by buildCity)
  const [THREE, { EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }] = await Promise.all([
    import('three'),
    import('three/examples/jsm/postprocessing/EffectComposer.js'),
    import('three/examples/jsm/postprocessing/RenderPass.js'),
    import('three/examples/jsm/postprocessing/UnrealBloomPass.js'),
    import('three/examples/jsm/postprocessing/OutputPass.js'),
  ]);
  // the one picture here (the Moon) downloads meanwhile. The scene does not wait for it: see where it is used
  const moonPending = fetchPicture(moonUrl);
  void moonPending.catch(() => undefined); // (dealt with where the Moon is made)
  // The scene is built in small pieces that take turns with the page's frames (schedule.ts): `turn()` between pieces.
  // None of it touches the graphics card: that part comes last
  await turn('city:sky');

  const fog = new THREE.Fog(0x0b3a52, 90, 680); // reaches far enough for the mountains to stay readable
  const scene = new THREE.Scene();
  scene.fog = fog;
  // far enough that the fogged valley floor reaches the horizon (at 1400 m it stopped ~3 degrees short of it)
  const cam = new THREE.PerspectiveCamera(58, 1, 0.5, 6000);

  // sun / moon directions in the scene (updated from the visitor's sky); start with the classic dusk framing
  // SUN is the true direction (lighting, moon phase); SUN_SKY / MOON are where they're drawn: high bodies are
  // eased down into the top of the frame, since the camera looks at the horizon and would never show them
  const SUN = new THREE.Vector3(0.38, 0.05, -1).normalize();
  const SUN_SKY = SUN.clone();
  const MOON = new THREE.Vector3(-0.55, 0.3, -1).normalize();
  const skyHor = new THREE.Vector3(), skyMid = new THREE.Vector3(), skyZen = new THREE.Vector3();

  // ---------- sky ----------
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { uSun: { value: SUN_SKY }, uHorizon: { value: skyHor }, uMid: { value: skyMid }, uZenith: { value: skyZen }, uGlow: { value: 1 }, uDay: { value: 0 }, uCity: { value: 1 }, uFogSky: { value: new THREE.Color() } },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 uSun; uniform vec3 uHorizon; uniform vec3 uMid; uniform vec3 uZenith; uniform float uGlow; uniform float uDay; uniform float uCity; uniform vec3 uFogSky; varying vec3 vDir;
      vec3 srgbToLinear(vec3 c) { c = max(c, 0.0); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
      void main(){
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 c = mix(uHorizon, uMid, smoothstep(0.0, 0.18, h));
        c = mix(c, uZenith, smoothstep(0.15, 0.6, h));
        float s = max(dot(d, uSun), 0.0);
        // warm horizon glow toward the sun (twilight), halo + disc whenever it's up
        c += vec3(1.0, 0.5, 0.3) * pow(s, 3.0) * 0.4 * uGlow * (1.0 - smoothstep(0.0, 0.45, h));
        float up = smoothstep(-0.03, 0.01, uSun.y);
        c += vec3(1.0, 0.8, 0.6) * pow(s, 90.0) * 0.8 * up;
        c += vec3(1.0, 0.95, 0.85) * smoothstep(0.9993, 0.9997, s) * up;
        // the city's glow on the low sky at night, which the skyline stands against
        c += vec3(0.05, 0.17, 0.225) * uCity * exp(-max(h, 0.0) * 4.6) * smoothstep(-0.05, 0.0, h);
        // daytime: a white-hot disc with a wide glare
        c += vec3(1.0, 0.96, 0.88) * (pow(s, 24.0) * 0.45 + pow(s, 400.0) * 0.9) * uDay * up;
        // softened horizon: a haze band fades the sky into the fogged ground's colour, and a far, low line of hazy
        // hills runs all the way round, so the ground never meets the sky on a ruler-straight edge
        c = mix(uFogSky, c, smoothstep(-0.01, 0.09, h));
        float az = atan(d.x, d.z);
        float ridge = 0.016 + 0.012 * sin(az * 3.0 + 1.3) + 0.008 * sin(az * 7.0 + 0.4) + 0.004 * sin(az * 17.0 + 2.1)
                    + 0.002 * sin(az * 41.0 + 0.7);
        float hill = smoothstep(ridge + 0.003, ridge - 0.003, h);
        // hazy at the base (exactly the ground's colour there, so no seam), darker toward the soft crest
        c = mix(c, uFogSky * mix(1.0, 0.9, smoothstep(0.0, ridge, h)), hill * step(0.0, h));
        gl_FragColor = vec4(srgbToLinear(c), 1.0); // tuned as display values; the passes work in linear
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 48, 24), skyMat);
  // the backdrop: drawn first and never depth-tested, so ground farther than the dome's radius still covers it
  skyMat.depthTest = false;
  sky.renderOrder = -1;
  scene.add(sky);

  // ---------- stars ----------
  const STARS = 1200;
  const sp = new Float32Array(STARS * 3);
  for (let i = 0; i < STARS; i++) {
    const th = Math.random() * Math.PI * 2, y = 0.08 + Math.random() * 0.92, r = Math.sqrt(1 - y * y);
    sp[i * 3] = Math.cos(th) * r * 900; sp[i * 3 + 1] = y * 900; sp[i * 3 + 2] = Math.sin(th) * r * 900;
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3));
  const starMat = new THREE.PointsMaterial({ color: 0xc9d6ff, size: 1.3, sizeAttenuation: false, transparent: true, opacity: 0.7, fog: false, depthWrite: false });
  const stars = new THREE.Points(starGeo, starMat);
  scene.add(stars);
  await turn('city:terrain mesh');

  // ---------- terrain ----------
  const mobile = innerWidth < 760;
  const SIZE = 800, SEG = mobile ? 170 : 240; // lighter mesh on phones
  const terrGeo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG);
  await turn('city:terrain turn');
  terrGeo.rotateX(-Math.PI / 2);
  const pos = terrGeo.attributes.position as InstanceType<typeof THREE.BufferAttribute>;
  const cols = new Float32Array(pos.count * 3);
  const low = new THREE.Color(0x0f1c2b), high = new THREE.Color(0x2b4a6b), snow = new THREE.Color(0x8aa4c0), tmp = new THREE.Color();
  const pace = pacer('city:terrain heights');
  for (let i = 0; i < pos.count; i++) {
    if ((i & 255) === 0 && pace.due()) await pace.rest(); // ~58k vertices of noise: a few milliseconds at a time
    const x = pos.getX(i), z = pos.getZ(i) - 100; // terrain extends mostly ahead of the start
    const h = heightAt(x, z);
    pos.setXYZ(i, x, h, z);
    tmp.copy(low).lerp(high, smooth(h / 40));
    tmp.lerp(snow, smooth((h - 70) / 30) * 0.75); // snowy peaks catch the moon
    cols[i * 3] = tmp.r; cols[i * 3 + 1] = tmp.g; cols[i * 3 + 2] = tmp.b;
  }
  terrGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  await turn('city:terrain normals');
  terrGeo.computeVertexNormals();
  await turn('city:ground');
  const terrMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  // the night glow (set in updateSky) climbs with altitude, up the slopes
  terrMat.onBeforeCompile = sh => {
    sh.vertexShader = 'varying float vTerrY;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vTerrY = position.y;');
    sh.fragmentShader = 'varying float vTerrY;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\n  totalEmissiveRadiance *= 0.75 + smoothstep(4.0, 70.0, vTerrY);');
  };
  const terrain = new THREE.Mesh(terrGeo, terrMat);
  scene.add(terrain);
  // the valley floor carries on to the horizon (the terrain mesh ends ~500 m out; past it you saw the dark
  // underside of the sky dome): a big flat apron just under the city floor that fades into the fog
  const apronGeo = new THREE.PlaneGeometry(12000, 12000);
  apronGeo.rotateX(-Math.PI / 2);
  const apron = new THREE.Mesh(apronGeo, new THREE.MeshStandardMaterial({ color: 0x070e18, roughness: 1, metalness: 0 }));
  apron.position.y = -0.6;
  scene.add(apron);

  const dotCv = document.createElement('canvas');
  dotCv.width = dotCv.height = 32;
  const dg = dotCv.getContext('2d');
  if (dg) {
    const gr = dg.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, 'rgba(255,255,255,0.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    dg.fillStyle = gr; dg.fillRect(0, 0, 32, 32);
  }
  const dotTex = new THREE.CanvasTexture(dotCv);

  // red aviation beacons on a few peaks
  const bp: number[] = [];
  for (let i = 0; i < 160 && bp.length < 14 * 3; i++) {
    const z = -420 + Math.random() * 560, x = pathX(z) + (Math.random() < 0.5 ? -1 : 1) * (190 + Math.random() * 80);
    const h = heightAt(x, z);
    if (h > 26) bp.push(x, h + 2.5, z);
  }
  const beaconGeo = new THREE.BufferGeometry();
  beaconGeo.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3));
  const beaconMat = new THREE.PointsMaterial({ size: 3, map: dotTex, color: 0xff5f57, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const beacons = new THREE.Points(beaconGeo, beaconMat);
  scene.add(beacons);

  // the same Moon that orbited the globe, hanging over the far ridges (sunlit side gives it a phase). Its
  // texture is blank until the picture has arrived (an unlit disc, if the city were on screen that early), and
  // the picture goes onto the graphics card whenever it does: with the others, or in a step of its own
  const moonTex = new THREE.Texture();
  moonTex.colorSpace = THREE.SRGBColorSpace;
  const moonAt = { pic: null as Picture | null, up: false, gone: false };
  await turn('city:moon, tower');
  // lit by the REAL sun direction (even below the horizon), so its phase is tonight's; paler by day
  const moonMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: { map: { value: moonTex }, uSun: { value: SUN }, uFade: { value: 1 } },
    vertexShader: 'varying vec3 vN; varying vec2 vUv; void main(){ vUv = uv; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D map; uniform vec3 uSun; uniform float uFade; varying vec3 vN; varying vec2 vUv;
      void main(){
        float lit = smoothstep(-0.06, 0.14, dot(normalize(vN), uSun));
        vec3 col = texture2D(map, vUv).rgb * (0.02 + 0.72 * lit); // kept under the bloom threshold: a halo, not a flare
        gl_FragColor = vec4(col, uFade * (0.35 + 0.65 * lit));
        #include <colorspace_fragment>
      }`,
  });
  const moon = new THREE.Mesh(new THREE.SphereGeometry(16, 48, 32), moonMat);
  scene.add(moon);
  // (without its picture there is no Moon tonight)
  void moonPending.then(pic => { moonAt.pic = pic; }, () => { moon.visible = false; });

  // ---------- the city, and the tower at the end of the valley: the journey ends inside one of its windows ----------
  const TW = 16, TH = 64, TD = 16, TZ = -135;
  const TX = pathX(TZ), TY = heightAt(TX, TZ) - 1;
  // the window takes two bays and two storeys of the tower's glass, frame included
  const win = { y: TH * 15 / 44, w: 1.3, h: 1.15, storey: TH / 44, bay: TW / 10 };
  const city = await buildCity(THREE, { pathX, pathGlsl: PATH_GLSL, riverEnd: RIVER_END, tower: { x: TX, z: TZ, base: TY, top: TY + TH }, win, mobile, fog }, helpers);
  city.objects.forEach(ob => { scene.add(ob); });
  await turn('city:lights');

  bp.push(...city.beacons);
  beaconGeo.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3));
  // the window is lit with the same gradient as the DOM hand-off panel (.j-handoff), so the swap is invisible
  const paneCv = document.createElement('canvas');
  paneCv.width = paneCv.height = 128;
  const pg = paneCv.getContext('2d');
  if (pg) {
    const gr = pg.createRadialGradient(64, 64, 0, 64, 64, 96);
    gr.addColorStop(0, '#3fa9cc'); gr.addColorStop(0.45, '#1b6a87'); gr.addColorStop(1, '#0e3a4e');
    pg.fillStyle = gr; pg.fillRect(0, 0, 128, 128);
  }
  const paneTex = new THREE.CanvasTexture(paneCv);
  paneTex.colorSpace = THREE.SRGBColorSpace;
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(win.w * 2, win.h * 2), new THREE.MeshBasicMaterial({ map: paneTex }));
  const WIN = new THREE.Vector3(TX, TY + win.y, TZ + TD / 2); // its centre, on the front (+z) face
  pane.position.set(WIN.x, WIN.y, WIN.z + 0.03);
  scene.add(pane);
  const WIN_STAND = new THREE.Vector3(WIN.x, WIN.y, WIN.z + 1.0); // close enough that the window overfills the view

  // ---------- light ----------
  const sunLight = new THREE.DirectionalLight(0xffb27a, 1.5);
  sunLight.position.copy(SUN).multiplyScalar(100);
  const hemi = new THREE.HemisphereLight(0x3d6fa8, 0x04080f, 0.55);
  scene.add(sunLight, hemi);

  // ---- from here on it is the graphics card's work (warmup.ts) ----
  const renderer = await makeRenderer('city', () => {
    const r = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false }); // MSAA lives in the composer
    r.outputColorSpace = THREE.SRGBColorSpace;
    return r;
  });
  // post: multisampled render (smooth edges) -> bloom (lights actually glow) -> sRGB output
  const rt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: mobile ? 0 : 2 });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, cam));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.75, 0.5, 0.82);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // ---------- the visitor's sky ----------
  // palettes: night (moonlit), twilight (blue hour: deep blue overhead, a magenta / amber band at the horizon), day (hazy, high-altitude: darker than a
  // real noon sky so it stays in the site's palette). Sky colours are raw shader values, the rest three Colors.
  const V = (r: number, g: number, b: number) => new THREE.Vector3(r, g, b);
  const PAL = {
    hor: [V(0.001, 0.012, 0.026), V(0.3, 0.16, 0.26), V(0.5, 0.68, 0.84)],
    mid: [V(0.008, 0.035, 0.07), V(0.08, 0.12, 0.3), V(0.24, 0.45, 0.72)],
    zen: [V(0.005, 0.009, 0.026), V(0.025, 0.04, 0.13), V(0.1, 0.25, 0.55)],
  };
  const C = (hex: number) => new THREE.Color(hex);
  const FOG = [C(0x07202e), C(0x2b3356), C(0x80add6)];
  const KEY = [C(0x8fa8e0), C(0xffb27a), C(0xffe4c0)];
  const HEMI_SKY = [C(0x2c4f80), C(0x3d6fa8), C(0x9cc0e0)], HEMI_GND = [C(0x02050b), C(0x04080f), C(0x1a2128)];
  const mix3 = <T extends { copy: (v: T) => T; lerp: (v: T, k: number) => T }>(out: T, p: T[], twi: number, day: number) =>
    out.copy(p[0]).lerp(p[1], twi).lerp(p[2], day);
  let loc: { lat: number; lon: number } | null = null, skyAt = -1e9, day = 0, twi = 1, starK = 1, aspect = 1;
  const keyDir = new THREE.Vector3(), nightDir = new THREE.Vector3();
  const keyCol = new THREE.Color(), hemiSky = new THREE.Color(), hemiGnd = new THREE.Color();
  /** scene direction for an altitude / bearing (degrees) relative to the way the valley runs */
  const toScene = (alt: number, rel: number, out: InstanceType<typeof THREE.Vector3>) => {
    const e = alt * Math.PI / 180, r = rel * Math.PI / 180;
    return out.set(Math.sin(r) * Math.cos(e), Math.sin(e), -Math.cos(r) * Math.cos(e));
  };
  const updateSky = () => {
    if (!loc) return;
    const sub = subPoints(Date.now());
    const sun = skyPosition(loc.lat, loc.lon, sub.sun), mo = skyPosition(loc.lat, loc.lon, sub.moon);
    // the valley always faces the equator (south in the northern hemisphere), like looking at the sun's daily arc.
    // Drawn positions are a compressed sky map so anything above the horizon stays in frame: the full 360° of
    // bearing fits the view (facing south: east / morning left, midday centre, west / evening right; facing
    // north it's the real mirror image) and 0..90° of altitude maps onto the band up to the top of the frame.
    // Lighting and the moon's phase use the TRUE directions.
    const face = loc.lat >= 0 ? 180 : 0;
    const rel = (az: number) => ((az - face + 540) % 360) - 180;
    const hfov = 2 * Math.atan(Math.tan(29 * Math.PI / 180) * aspect) * 180 / Math.PI;
    const k = hfov * 0.5 * 0.85 / 180;
    // lifts low bodies clear of the valley ridges (18° -> ~10°, 60° -> ~20°), real below the horizon
    const shownAlt = (alt: number) => alt <= 0 ? alt : 22 * Math.pow(Math.sin(alt * Math.PI / 180), 0.7);
    toScene(sun.alt, rel(sun.az), SUN);
    toScene(shownAlt(sun.alt), rel(sun.az) * k, SUN_SKY);
    toScene(shownAlt(mo.alt), rel(mo.az) * k, MOON);
    twi = smooth((sun.alt + 16) / 16); // 0 below -16° (night) .. 1 at sunrise / sunset
    day = smooth((sun.alt - 2) / 14); // 0 at 2° .. 1 above 16°
    starK = (1 - smooth((sun.alt + 8) / 10)) * 0.55; // city light pollution
    mix3(skyHor, PAL.hor, twi, day); mix3(skyMid, PAL.mid, twi, day); mix3(skyZen, PAL.zen, twi, day);
    mix3(fog.color, FOG, twi, day);
    (skyMat.uniforms.uFogSky.value as InstanceType<typeof THREE.Color>).copy(fog.color).convertLinearToSRGB();
    skyMat.uniforms.uGlow.value = twi * (1 - day) * 1.4 + day * 0.25;
    // key light: the sun from twilight on, the moon at night (dimmer, bluish, scaled by how far it's up)
    const moonUp = smooth(mo.alt / 12);
    nightDir.copy(moonUp > 0 ? MOON : toScene(50, 0, nightDir));
    keyDir.copy(nightDir).lerp(SUN, smooth((sun.alt + 10) / 8));
    keyDir.y = Math.max(keyDir.y, 0.06);
    sunLight.position.copy(keyDir.normalize()).multiplyScalar(100);
    mix3(sunLight.color, KEY, twi, day);
    sunLight.intensity = lerp(lerp(0.15 + 0.35 * moonUp, 1.5, twi), 3.0, day); // a strong warm sun: sunlit vs shaded faces
    mix3(hemi.color, HEMI_SKY, twi, day); mix3(hemi.groundColor, HEMI_GND, twi, day);
    hemi.intensity = lerp(lerp(0.42, 0.55, twi), 0.9, day);
    // a trace of the city's glow up the slopes; the ridgelines read mostly as silhouettes against the lit sky
    terrMat.emissive.setRGB(0.007, 0.024, 0.036).multiplyScalar(1 - day);
    skyMat.uniforms.uDay.value = day;
    bloom.strength = lerp(0.68, 0.42, day);
    skyMat.uniforms.uCity.value = 1 - day;
    keyCol.copy(sunLight.color).multiplyScalar(sunLight.intensity);
    hemiSky.copy(hemi.color).multiplyScalar(hemi.intensity); hemiGnd.copy(hemi.groundColor).multiplyScalar(hemi.intensity);
    // twilight sits between day and night instead of counting as full night
    city.setLight(keyDir, keyCol, hemiSky, hemiGnd, (1 - day) * (1 - 0.3 * twi), skyMid);
    moonMat.uniforms.uFade.value = (1 - 0.55 * day) * smooth((mo.alt + 2) / 4);
  };

  // sky, stars and moon are "at infinity": centre them on whichever camera is drawing, including the river's
  // mirrored reflection camera (centred on the main camera, the reflected sun slid around as you scrolled)
  const atInfinity = (ob: InstanceType<typeof THREE.Object3D>, offset?: InstanceType<typeof THREE.Vector3>, dist = 0) => {
    ob.frustumCulled = false; // culling runs before this hook, against the previous camera's position
    ob.onBeforeRender = (_r, _s, c) => {
      ob.position.copy(c.position);
      if (offset) ob.position.addScaledVector(offset, dist);
      ob.updateMatrixWorld();
    };
  };
  atInfinity(sky); atInfinity(stars); atInfinity(moon, MOON, 620);

  const look = new THREE.Vector3(), cruisePos = new THREE.Vector3(), cruiseDir = new THREE.Vector3(), winDir = new THREE.Vector3();
  let t0 = -1;
  // ---------- adaptive resolution ----------
  // the city is GPU-heavy: how many pixels this card can take is measured before it is first shown (`tune`, below). If
  // frames run long all the same, render fewer (down to ~half) rather than pinning the GPU; creep back up while there's
  // headroom. Changes are rate-limited so it never oscillates visibly, and only made while the page is at rest:
  // each one costs a frame or two, which showed as a jump in the middle of a flight.
  let vw = warmW, vh = warmH, sized = false, quality = mobile ? 0.85 : 1, ema = 16.7, lastFrame = -1, lastAdjust = 0, longRun = 0, tier = 0;
  const applySize = () => {
    const full = Math.min(devicePixelRatio || 1, mobile ? 1.5 : 1.25);
    const dpr = Math.max(0.5, full * quality);
    renderer.setPixelRatio(dpr);
    renderer.setSize(vw, vh, false);
    composer.setPixelRatio(dpr);
    composer.setSize(vw, vh);
    // (bloom keeps its own half-res chain: feeding it a smaller copy made thin neon pop in and out = strobing)
    city.setSize(vw * dpr, vh * dpr, vw * full, vh * full);
  };
  const adapt = (now: number, rest: boolean) => {
    const dt = lastFrame < 0 ? 16.7 : now - lastFrame;
    lastFrame = now;
    // one long gap is the scene coming back on screen (or a hidden tab); a run of them is a struggling GPU
    if (dt > 250 && ++longRun < 3) return;
    if (dt <= 250) longRun = 0;
    ema += (Math.min(dt, 400) - ema) * 0.08;
    if (!rest || now - lastAdjust < 1500) return;
    if (ema > 26 && quality > 0.5) { quality = Math.max(0.5, quality * (ema > 60 ? 0.7 : 0.82)); lastAdjust = now; applySize(); }
    // still struggling at the lowest resolution (weak integrated GPUs): shed the expensive passes, for good
    else if (ema > 30 && quality <= 0.5 && tier < 2) {
      tier++; lastAdjust = now;
      if (tier === 1) city.simplify();
      else bloom.enabled = false;
    }
    // stepping back up waits longer, so the resolution can't bounce up and down
    else if (ema < 18.5 && quality < 1) { quality = Math.min(1, quality * 1.1); lastAdjust = now + 6000; applySize(); }
  };
  /** everything a frame needs before it is drawn: the camera's pose, the sky, the animated uniforms */
  const pose = (now: number, descent: number, travel: number, mx: number, my: number, aim = 0, dolly = 0) => {
    if (t0 < 0) t0 = now;
    const t = (now - t0) / 1000;
    const d = smooth(descent);
    // drop from high above the clouds to cruising height, pitching from straight down to the horizon
    const z = 150 - travel * 190 - d * 30;
    const y = lerp(230, 13, Math.pow(d, 0.85)) + heightAt(pathX(z), z);
    // levels out on the way down (an establishing look across the city and sky), then on into the river canyon
    const pitch = lerp(-1.42, -0.1, smooth((descent - 0.12) / 0.66));
    const a = smooth(aim), dl = smooth(dolly);
    // mouse parallax and drift fade out as the camera commits to the window
    const free = 1 - a;
    const yaw = (-mx * 0.12 + Math.sin(t * 0.15) * 0.02) * free;
    cam.position.set(pathX(z) + mx * 4 * free, y - my * 2 * free, z);
    look.set(
      cam.position.x + Math.sin(yaw) * Math.cos(pitch),
      cam.position.y + Math.sin(pitch),
      cam.position.z - Math.cos(yaw) * Math.cos(pitch),
    );
    // blend view DIRECTIONS (not look points: the window is ~60 units away, so lerping points
    // swings the view almost all the way in the first few percent), then dolly up to the window
    if (a > 0 || dl > 0) {
      cruisePos.copy(cam.position);
      cam.position.lerpVectors(cruisePos, WIN_STAND, dl);
      cruiseDir.copy(look).sub(cruisePos).normalize();
      winDir.copy(WIN).sub(cam.position).normalize();
      cruiseDir.lerp(winDir, Math.max(a, dl)).normalize();
      look.copy(cam.position).add(cruiseDir);
    }
    cam.lookAt(look);

    if (now - skyAt > 10000) { skyAt = now; updateSky(); } // the sky moves ~0.25°/min

    starMat.opacity = 0.75 * smooth((descent - 0.4) / 0.6) * starK;
    city.update(t, cam.position);
    beaconMat.opacity = 0.3 + 0.7 * Math.pow(0.5 + 0.5 * Math.sin(t * 3.2), 3); // a soft pulse (hard blinks flash under bloom)
  };
  const view: SurfaceView = {
    about: '',
    setSize: (w: number, h: number) => {
      // resizing a canvas (even to the same size) clears it: only when something really changed
      if (sized && w === vw && h === vh) return;
      sized = true;
      vw = w; vh = h;
      applySize();
      cam.aspect = aspect = w / Math.max(1, h);
      cam.updateProjectionMatrix();
      skyAt = -1e9; // re-frame the sun / moon for the new field of view
    },
    setLocation: (lat: number, lon: number) => { loc = { lat, lon }; skyAt = -1e9; },
    daylight: () => day,
    render: (now: number, descent: number, travel: number, mx: number, my: number, aim = 0, dolly = 0, rest = false) => {
      adapt(now, rest);
      pose(now, descent, travel, mx, my, aim, dolly);
      composer.render();
    },
    dispose: () => {
      moonAt.gone = true;
      [terrGeo, apronGeo, starGeo, beaconGeo, sky.geometry, moon.geometry, pane.geometry].forEach(g => { g.dispose(); });
      [terrMat, apron.material, skyMat, starMat, beaconMat, moonMat, pane.material].forEach(m => { m.dispose(); });
      city.dispose();
      [dotTex, moonTex, paneTex].forEach(tx => { tx.dispose(); });
      composer.dispose(); rt.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
  // warm-up (warmup.ts), in a mid-descent pose: shaders compiled for the buffers they
  // really draw into, textures uploaded, each object drawn once into small buffers. Then the hidden frame at the
  // real viewport size, so the render targets are allocated before the city is ever on screen
  const putMoon = () => {
    if (!moonAt.pic || moonAt.up || moonAt.gone) return;
    moonAt.up = true;
    setPicture(moonTex, moonAt.pic);
    uploadPicture(renderer, moonTex, moonAt.pic);
  };
  await warmUp('city', renderer, scene, cam, {
    small: () => {
      renderer.setSize(96, 60, false);
      composer.setSize(96, 60);
      city.setSize(96, 60, 96, 60);
      pose(performance.now(), 0.8, 0.5, 0, 0);
    },
    frame: () => { composer.render(); },
    uploads: [
      putMoon,
      () => { [paneTex, dotTex].forEach(tx => { renderer.initTexture(tx); }); },
    ],
    target: rt,
    real: () => { view.setSize(warmW, warmH); view.render(performance.now(), 0.8, 0.5, 0, 0); },
    tune: async () => {
      // by the dearest of a few places along the way: over the roofs, between the buildings, close to the tower
      let cost = 0;
      for (const [travel, aim, dolly] of [[0.5, 0, 0], [1, 0, 0], [1, 1, 0.7]]) {
        pose(performance.now(), 1, travel, 0, 0, aim, dolly);
        cost = Math.max(cost, await frameCost(renderer, () => { composer.render(); }));
      }
      const fit = fitQuality(cost, inTime(FRAME_MS));
      view.about = verdict(cost, fit ?? 0.5, fit === null ? ', without its extras' : '');
      if (fit === 1) return;
      quality = Math.max(0.5, quality * (fit ?? 0.5));
      if (fit === null) { tier = 1; city.simplify(); }
      applySize();
      composer.render();
    },
  });
  t0 = -1;
  // (the Moon's picture was not here in time for that: onto the card when it is, the next time the page holds still)
  if (!moonAt.up) void moonPending.then(() => cardStep('city:moon', renderer, putMoon)).catch(() => undefined);
  return view;
}
