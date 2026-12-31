/**
 * How the city is drawn. Nothing here is a picture: walls, windows, rooms, roads and the light on them are worked
 * out per pixel, so the whole city costs no download.
 *
 * Colours are tuned as display values and turned into linear light at the very end (`toLin`), because the bloom
 * and output passes work in linear. `keep` is how much of a light still shows through the haze.
 */
import { BANK, CELL, DECK, DRIVE, DRIVE_HALF, FLAT, PLAZA, RAMP_IN, RAMP_OUT, RIVER_W, STOREY } from './cityplan';

const f = (n: number) => n.toFixed(4);

/** the exact sRGB curve (the output pass encodes with it; a plain 2.2 power crushed the darkest night tones) */
const TO_LINEAR = /* glsl */ `
  vec3 srgbToLinear(vec3 c) { c = max(c, 0.0); return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }`;

const NOISE = /* glsl */ `
  float h1(float n) { return fract(sin(n * 91.345) * 47453.5453); }
  float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), k = fract(p);
    k = k * k * (3.0 - 2.0 * k);
    return mix(mix(h2(i), h2(i + vec2(1, 0)), k.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), k.x), k.y);
  }`;

/** `pathGlsl` is the river's centre line, `float pathX(float z)`: the same curve the plan uses */
export const common = (pathGlsl: string) => /* glsl */ `
  uniform float uTime; uniform float uNight; uniform vec3 uCam; uniform vec3 uTower;
  uniform vec3 uFogCol; uniform float uFogNear; uniform float uFogFar;
  uniform vec3 uKeyDir; uniform vec3 uKey; uniform vec3 uSky; uniform vec3 uGnd; uniform vec3 uSkyRefl;
  ${NOISE}
  ${pathGlsl}
  ${TO_LINEAR}
  vec3 toLin(vec3 c) { return min(srgbToLinear(c), vec3(12.0)); } // capped: no half-float overflow
  float fogK(vec3 w) { return smoothstep(uFogNear * 0.35, uFogFar, distance(w, uCam)); }
  // the air is lit from below by the streets, so far things sink into a glow and not into one flat colour
  vec3 air(vec3 c, vec3 w, float keep) {
    vec3 haze = uFogCol + uNight * vec3(0.075, 0.05, 0.032) * exp(-max(w.y, 0.0) / 26.0);
    return mix(c, haze, fogK(w) * (1.0 - keep));
  }
  vec3 daylight(vec3 n) { return mix(uGnd, uSky, n.y * 0.5 + 0.5) + uKey * max(dot(n, uKeyDir), 0.0); }
  // what glass, paint and wet tar mirror: by night the glow over the streets and the lit windows across the way,
  // out of focus; by day the sky
  vec3 mirrored(vec3 r) {
    vec3 night = mix(vec3(0.03, 0.06, 0.09), vec3(0.012, 0.022, 0.042), smoothstep(-0.05, 0.5, r.y))
      + vec3(0.13, 0.095, 0.065) * exp(-abs(r.y + 0.04) * 8.0);
    vec2 q = vec2(atan(r.x, r.z) * 16.0, r.y * 30.0), k = fract(q);
    float w = h2(floor(q));
    float pane = smoothstep(0.0, 0.35, k.x) * smoothstep(1.0, 0.65, k.x) * smoothstep(0.0, 0.35, k.y) * smoothstep(1.0, 0.65, k.y);
    night += mix(vec3(0.5, 0.36, 0.2), vec3(0.3, 0.4, 0.48), step(0.5, fract(w * 9.0)))
      * step(0.76, w) * pane * (1.0 - smoothstep(0.15, 0.6, r.y)) * 0.55;
    vec3 day = mix(uSkyRefl * 0.55, uSkyRefl * 1.1, smoothstep(-0.2, 0.6, r.y));
    return mix(day, night, uNight);
  }`;

// ---------- buildings ----------

export const buildingVertex = /* glsl */ `
  attribute vec3 aPos; attribute vec3 aSize; attribute vec3 aInfo;
  varying vec3 vL; varying vec3 vN; varying vec3 vW; flat varying vec3 vS; flat varying vec3 vI;
  void main() {
    vL = position * aSize; vN = normal; vS = aSize; vI = aInfo;
    vW = aPos + vL + vec3(0.0, aSize.y * 0.5, 0.0);
    gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
  }`;

/**
 * The lit window the journey flies into: its centre above the tower's foot, half its width and height, and the
 * tower's own storey and bay (the window with its frame takes up two of each).
 */
export interface TowerWindow { y: number; w: number; h: number; storey: number; bay: number }

export const buildingFragment = (shared: string, win: TowerWindow) => /* glsl */ `
  ${shared}
  uniform float uRooms;
  varying vec3 vL; varying vec3 vN; varying vec3 vW; flat varying vec3 vS; flat varying vec3 vI;

  // A room behind the glass: the line of sight goes on inside until it meets a wall, the floor or the ceiling.
  // q: where it enters, in units from the room's lower corner. r: its direction, z pointing in
  vec3 roomAt(vec2 q, vec3 r, vec3 dim, float id, vec3 tint, float office) {
    r = mix(r, vec3(0.0001), step(abs(r), vec3(0.0001)));
    vec3 tt = (step(vec3(0.0), r) * dim - vec3(q, 0.0)) / r;
    float t = min(tt.x, min(tt.y, tt.z));
    vec3 p = vec3(q, 0.0) + r * t, c;
    if (t == tt.y) {
      if (r.y > 0.0) { // offices have rows of light panels in the ceiling
        vec2 k = fract(p.xz / vec2(1.1, 0.9));
        c = vec3(0.42) + 0.62 * office * step(0.3, k.x) * step(k.x, 0.62) * step(0.18, k.y) * step(k.y, 0.8);
      } else c = vec3(0.22, 0.19, 0.16);
    } else if (t == tt.z) { // the back wall: a door, and in some rooms a picture
      vec2 w = p.xy / dim.xy;
      float k = h1(id + 4.0);
      float door = step(k * 0.6, w.x) * step(w.x, k * 0.6 + 0.16) * step(w.y, 0.72);
      float picture = step(0.55, k) * step(0.45, w.y) * step(w.y, 0.75) * step(0.7 - 0.3 * k, w.x) * step(w.x, 0.95 - 0.3 * k);
      c = mix(vec3(0.62), vec3(0.5, 0.44, 0.38), h1(id + 2.0)) * (1.0 - 0.55 * door - 0.35 * picture);
    } else c = vec3(0.46, 0.44, 0.42);
    // brightest under its own lamp
    vec3 l = vec3(dim.x * 0.5, dim.y * 0.92, dim.z * 0.45) - p;
    c *= 0.35 + 1.25 / (1.0 + dot(l, l) * 0.55);
    // desks, cupboards, a plant: whatever stands at the window is dark against the room
    float place = q.x * 1.9 + id * 7.0, kind = h1(floor(place) + floor(id * 3.0));
    float top = 0.1 + (kind < 0.45 ? 0.0 : kind < 0.85 ? 0.2 : 0.34) * step(0.08, fract(place))
      + (kind > 0.94 ? 0.22 * smoothstep(0.24, 0.1, abs(fract(place) - 0.5)) : 0.0);
    c *= mix(0.3, 1.0, smoothstep(top - 0.02, top + 0.05, q.y / dim.y));
    return c * tint * (1.0 - 0.25 * p.z / dim.z);
  }

  void main() {
    vec3 N = normalize(vN), V = normalize(vW - uCam);
    // the hashes amplify any interpolation wobble into per-pixel noise: keep their inputs exact
    float s = floor(vI.x * 4096.0 + 0.5) / 4096.0, kind = vI.y;
    float k1 = fract(s * 7.31), k2 = fract(s * 13.7), k3 = fract(s * 3.17), k4 = fract(s * 23.9);
    bool hub = kind > 1.5, sideways = abs(N.x) > 0.5;
    float storey = hub ? ${f(win.storey)} : ${f(STOREY)}, base = hub ? uTower.y : 0.0, v = vW.y - base;
    float u = sideways ? vL.z : vL.x, wide = sideways ? vS.z : vS.x, along = sideways ? vW.z : vW.x;
    float face = dot(floor(N + 0.5), vec3(3.0, 0.0, 7.0)) + 11.0;
    // four ways to build: 0 a glass office, 1 stone with windows set in, 2 long ribbons of glass, 3 homes with balconies
    float style = hub ? 0.0 : k1 < 0.36 ? 0.0 : k1 < 0.6 ? 1.0 : k1 < 0.77 ? 2.0 : 3.0;
    float bay = hub ? ${f(win.bay)} : style < 0.5 ? 1.25 : style < 1.5 ? 1.2 : style < 2.5 ? 1.5 : 2.1;
    float cw = wide / max(1.0, floor(wide / bay + 0.5)); // (a whole number of windows on every wall)
    // (derivatives have to be taken outside the branches below)
    vec2 cell = vec2((u + wide * 0.5) / cw, v / storey), aa = fwidth(vec2(u / cw, v / storey));
    float pu = fwidth(u), pv = fwidth(vW.y);

    vec3 wall = hub ? vec3(0.13, 0.15, 0.18)
      : style < 0.5 ? mix(vec3(0.12, 0.135, 0.155), vec3(0.15, 0.125, 0.105), step(0.6, k4))
      : k4 < 0.3 ? vec3(0.27, 0.255, 0.235) : k4 < 0.55 ? vec3(0.2, 0.2, 0.205) : k4 < 0.75 ? vec3(0.24, 0.165, 0.13) : vec3(0.33, 0.32, 0.3);
    wall *= 0.85 + 0.3 * k2;
    // by night: lamplight from the street, fading up the wall, and the glow of the sky
    vec3 street = vec3(1.9, 1.18, 0.68) * exp(-vW.y / 5.5) * (0.62 + 0.38 * cos(along * 0.8378)) + vec3(0.42, 0.28, 0.18) * exp(-vW.y / 20.0);
    vec3 night = vec3(0.27, 0.36, 0.47) * (0.65 + 0.35 * abs(N.z)) * (0.8 + 0.35 * smoothstep(0.0, 60.0, vW.y));
    vec3 day = daylight(N), col, em = vec3(0.0);
    float keep = 0.0;

    if (N.y > 0.5) {
      // ---- roofs: gravel inside a coping; now and then a pool, a landing pad or a lit terrace ----
      vec2 e = vS.xz * 0.5 - abs(vL.xz);
      float rim = min(e.x, e.y), pr = fwidth(rim);
      vec3 gravel = mix(vec3(0.1, 0.1, 0.105), vec3(0.17, 0.165, 0.155), k3) * (0.8 + 0.35 * vnoise(vW.xz * 1.7) + 0.12 * step(0.94, fract(vW.x / 1.9)));
      col = mix(gravel, wall * 1.1, 1.0 - smoothstep(0.3, 0.3 + pr, rim)) * (day + uNight * vec3(0.26, 0.31, 0.38));
      if (kind < 0.5) {
        float big = step(5.0, min(vS.x, vS.z));
        if (k2 > 0.86 && vS.y < 30.0) {
          vec2 b = abs(vL.xz - vec2(0.6, -0.4)) - vec2(2.0, 1.1);
          float edge = max(b.x, b.y), pool = 1.0 - smoothstep(0.0, 0.08 + pr, edge);
          em += big * pool * vec3(0.06, 0.46, 0.55) * (0.75 + 0.25 * vnoise(vW.xz * 2.2 + uTime * 0.5)) * (0.25 + 0.75 * uNight);
          em += big * (1.0 - pool) * uNight * vec3(0.24, 0.15, 0.08) * exp(-max(edge, 0.0) * 1.3);
        } else if (k2 < 0.1 && vI.z > 30.0) {
          em += big * vec3(0.25, 0.21, 0.1) * smoothstep(0.1 + pr, 0.1, abs(length(vL.xz) - 1.9));
        } else if (k3 > 0.72) {
          em += uNight * vec3(0.3, 0.19, 0.1) * exp(-rim * 1.1) * smoothstep(0.25, 0.4, rim) * (0.6 + 0.4 * cos(along * 2.0));
        }
      }
    } else if (kind > 0.5 && kind < 1.5) {
      // ---- plant rooms and units: louvres ----
      float louvre = smoothstep(0.35, 0.65, abs(fract(vL.y / 0.22) - 0.5) * 2.0) * (1.0 - smoothstep(0.1, 0.3, pv));
      col = vec3(0.15, 0.155, 0.165) * (0.7 + 0.5 * louvre) * (day + uNight * night * 1.1);
    } else {
      vec2 id = floor(cell), k = fract(cell);
      float facing = clamp(-dot(V, N), 0.0, 1.0), below = vI.z - vW.y;
      vec3 bounce = reflect(V, N), inward = vec3(sideways ? V.z : V.x, V.y, max(facing, 0.02));
      float grime = 0.82 + 0.3 * vnoise(vec2(along * 0.45 + s * 90.0, vW.y * 0.09)) + 0.06 * vnoise(vec2(along, vW.y) * 3.0);
      vec3 light = day + uNight * (night + street);
      col = wall * grime * light;
      col *= 1.0 - 0.22 * smoothstep(0.1 + aa.y, 0.04, k.y) * (1.0 - smoothstep(0.25, 0.6, aa.y)); // the shadow line at each floor
      col *= mix(0.6, 1.0, smoothstep(0.0, 1.6, vW.y));

      // ---- the windows: left, right, sill and head of the opening within its bay ----
      float home = step(2.5, style), office = style < 0.5 || (style > 1.5 && style < 2.5) ? 1.0 : 0.0, plain = h1(id.x * 1.7 + s * 50.0);
      vec4 op = style < 0.5 ? vec4(0.035, 0.965, 0.17, 0.985) : style < 1.5 ? vec4(0.2, 0.8, 0.22, 0.84)
        : style < 2.5 ? vec4(0.012, 0.988, 0.36, 0.92) : plain < 0.3 ? vec4(0.32, 0.68, 0.3, 0.84) : vec4(0.06, 0.94, 0.12, 0.88);
      float shops = hub ? 0.0 : 1.0 - step(2.0 * storey, v), under = step(v, vI.z - base - 0.12);
      float wx = smoothstep(op.x - aa.x, op.x + aa.x, k.x) - smoothstep(op.y - aa.x, op.y + aa.x, k.x);
      float wy = smoothstep(op.z - aa.y, op.z + aa.y, k.y) - smoothstep(op.w - aa.y, op.w + aa.y, k.y);
      float open = clamp(wx * wy, 0.0, 1.0) * (1.0 - shops) * under;
      // windows too small to draw one by one become an even glow instead of shimmering
      float far = smoothstep(0.3, 0.75, max(aa.x, aa.y));

      // ---- who is still in: offices go dark a floor at a time, homes one by one ----
      float span = office > 0.5 ? 3.0 : 1.0; // (an office is three windows wide)
      vec2 room = vec2(floor(id.x / span), id.y);
      float floorK = h1(id.y * 3.7 + s * 77.0 + face);
      float share = home > 0.5 ? 0.4 : office < 0.5 ? 0.3 : floorK < 0.16 ? 0.85 : floorK < 0.6 ? 0.1 : 0.26;
      share = hub ? (floorK < 0.22 ? 0.85 : 0.3) : share * (0.8 + 0.6 * k3);
      float r2 = h2(room * 1.7 + s * 17.0 + face), r3 = h2(room * 3.1 + s + face);
      bool lit = h2(room + vec2(s * 41.3, face)) <= share;
      const vec3 WARM = vec3(1.0, 0.7, 0.42), SOFT = vec3(1.0, 0.84, 0.64), COOL = vec3(0.8, 0.92, 1.0);
      vec3 tint = office < 0.5 ? mix(WARM, SOFT, r2) : k3 < 0.5 ? mix(SOFT, vec3(1.0), r2 * 0.6) : mix(COOL, SOFT, step(0.75, r2));
      if (home > 0.5 && r2 > 0.93) tint = vec3(0.4, 0.5, 0.62); // someone watching television
      float power = (0.55 + 0.45 * r3) * mix(0.3, 1.0, uNight);
      // the shops at street level are three units wide
      float unit = floor((u + wide * 0.5) / 3.0), x = fract((u + wide * 0.5) / 3.0);
      vec3 white = mix(vec3(1.0, 0.78, 0.52), vec3(0.86, 0.95, 1.0), step(0.7, h1(unit + s * 9.0)));
      // what can be seen of the room, where it is close enough to have one: worked out once, for a shop or a window
      float near = shops > 0.5 ? step(pv, 0.35) : lit ? uRooms * (1.0 - smoothstep(0.1, 0.24, max(aa.x, aa.y))) : 0.0;
      vec3 seen = vec3(0.0);
      if (near > 0.0) {
        bool shop = shops > 0.5;
        vec2 enter = shop ? vec2(x * 3.0, v) : vec2((cell.x - room.x * span) * cw, k.y * storey);
        vec3 dim = shop ? vec3(3.0, 2.5, 3.0) : vec3(span * cw, storey, home > 0.5 ? 2.0 : 3.4);
        seen = roomAt(enter, inward, dim, shop ? unit * 7.0 + s * 20.0 : r2 * 91.0 + r3 * 13.0, shop ? white : tint, shop ? 1.0 : 1.0 - home);
      }

      vec3 inside = vec3(0.016, 0.022, 0.032) * (0.6 + 0.8 * r3);
      if (lit) {
        inside = tint * power * mix(0.48, 0.78, smoothstep(0.1, 0.9, k.y));
        vec3 view = seen * power * 1.75;
        if (r3 < 0.3) { // a blind, part of the way down
          float drop = 1.0 - (0.25 + 0.6 * fract(r3 * 17.0));
          view = mix(view, tint * power * (0.42 + 0.1 * step(0.5, fract(k.y * 14.0))), smoothstep(drop - 0.01, drop + 0.01, k.y));
        }
        view /= 1.0 + max(max(view.r, max(view.g, view.b)) - 0.55, 0.0) * 0.85; // (bright, but never a glare under bloom)
        inside = mix(inside, view, near);
        keep = 0.35 * open;
      }
      float shine = 0.05 + 0.7 * pow(1.0 - facing, 4.0) + (style < 0.5 ? 0.09 : 0.0);
      shine = mix(max(shine, 0.55), shine, uNight);
      vec3 sky = mirrored(bounce), pane = inside * (1.0 - shine) + sky * shine * (lit ? 0.8 : 1.0);
      pane *= 1.0 - 0.5 * smoothstep(op.w - 0.09, op.w, k.y) * step(0.5, style); // the head of the opening throws a shadow
      pane *= 1.0 - 0.75 * home * smoothstep(0.02 + aa.x, 0.02, abs(k.x - 0.5)); // a bar down the middle
      vec3 front = mix(col, pane, open);
      if (home > 0.5 && plain >= 0.3 && shops < 0.5) { // a balcony: a pale slab, and a glass rail that catches the light
        float rail = smoothstep(0.42 + aa.y, 0.42, k.y) * step(0.1, k.y) * under, slab = smoothstep(0.1 + aa.y, 0.1, k.y) * under;
        front = mix(front, front * 0.62 + sky * 0.25, rail * 0.75);
        front = mix(front, wall * 1.5 * (light + uNight * night * 0.3), slab);
      }
      vec3 avg = mix(col, sky * 0.4 + vec3(0.012, 0.018, 0.026), 0.35) + (home > 0.5 ? WARM : k3 < 0.5 ? SOFT : COOL) * share * 0.3 * power;
      col = mix(front, avg, far * (1.0 - shops) * under);

      if (shops > 0.5) {
        // ---- street level: shops and lobbies you can see into, a sign over some of the doors ----
        float trading = step(0.3, h1(unit * 3.3 + s * 31.0 + face)), glass = step(0.06, x) * step(x, 0.94) * step(0.25, v) * step(v, 2.3);
        vec3 shop = near > 0.0 ? seen * 1.7 : white * 0.5;
        col = mix(col, mix(vec3(0.02, 0.026, 0.034) + sky * 0.2, shop * mix(0.35, 1.0, uNight), trading), glass);
        vec3 hue = h1(unit * 2.3 + s * 4.0) < 0.5 ? vec3(1.0, 0.86, 0.66) : h1(unit + s * 8.0) < 0.45 ? vec3(0.1, 0.8, 0.95)
          : h1(unit + s * 6.0) < 0.5 ? vec3(1.0, 0.3, 0.22) : vec3(0.9, 0.95, 1.0);
        float letters = step(0.32, h1(floor(x * 26.0) + unit * 9.0 + s * 3.0)), signed_ = step(0.45, h1(unit * 5.1 + s * 13.0)) * trading;
        em += hue * signed_ * step(abs(x - 0.5), 0.3) * smoothstep(0.17 + pv, 0.17, abs(v - 2.68))
          * mix(0.5, letters, 1.0 - smoothstep(0.05, 0.2, pu)) * (0.25 + 0.65 * uNight);
        keep = 0.3;
      }

      if (hub) {
        // ---- the tower: its crown and corners lit in the brand's cyan ----
        em += vec3(0.0, 0.62, 0.72) * exp(-max(below, 0.0) / 5.5) * 0.75 * (0.35 + 0.65 * uNight) * (1.0 - open * 0.6);
        em += vec3(0.05, 0.75, 0.9) * smoothstep(0.09 + pu, 0.09, wide * 0.5 - abs(u)) * 0.55 * smoothstep(4.0, 30.0, v);
        if (N.z > 0.5) { // the frame round the window we are flying to, lit by it
          vec2 q = abs(vec2(u, v - ${f(win.y)}));
          float frame = max(q.x - ${f(win.bay)}, q.y - ${f(win.storey)}), hole = max(q.x - ${f(win.w)}, q.y - ${f(win.h)});
          if (frame < 0.0) { col = vec3(0.05, 0.07, 0.085); em = vec3(0.04, 0.2, 0.26) * exp(-max(hole, 0.0) * 9.0); }
          else em += vec3(0.02, 0.12, 0.16) * exp(-frame * 1.2);
        }
      } else if (vI.z > 38.0 && k2 > 0.55) {
        // ---- a few other tall ones are washed with light from the parapet down ----
        em += (k3 < 0.5 ? vec3(1.0, 0.8, 0.55) : k3 < 0.85 ? vec3(0.1, 0.72, 0.86) : vec3(0.8, 0.3, 0.6))
          * exp(-max(below, 0.0) / 3.2) * 0.42 * uNight * (1.0 - open * 0.7);
      }
    }
    float glow = max(em.r, max(em.g, em.b));
    gl_FragColor = vec4(toLin(air(col + em, vW, clamp(keep + glow * 0.6, 0.0, 0.5))), 1.0);
  }`;

// ---------- the ground ----------

export const groundVertex = /* glsl */ `
  varying vec3 vW;
  void main() { vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;

/** roads with their markings, pavements, the light under every lamp, and the forecourt of the tower */
export const groundFragment = (shared: string, riverEnd: number) => /* glsl */ `
  ${shared}
  varying vec3 vW;
  // a line of the given half width, never thinner than a pixel
  float line(float d, float half_, float px) { return smoothstep(half_ + px, half_, d); }
  void main() {
    float dx = abs(vW.x - pathX(vW.z)), river = step(${f(riverEnd - 3)}, vW.z);
    if ((dx < ${f(RIVER_W + 0.6)} && river > 0.5) || dx > ${f(FLAT + 9)}) discard;
    float px = max(fwidth(vW.x), fwidth(vW.z)), fine = 1.0 - smoothstep(0.12, 0.5, px), mid = 1.0 - smoothstep(1.2, 4.0, px);
    // m: from the middle of the nearest street running each way
    vec2 m = (fract(vW.xz / ${f(CELL)} + 0.5) - 0.5) * ${f(CELL)};
    float ax = abs(m.x), az = abs(m.y), d = abs(dx - ${f(DRIVE)}), out_ = distance(vW.xz, uTower.xz);
    float bank = river * step(dx, ${f(BANK)}), plaza = 1.0 - smoothstep(${f(PLAZA - 1)}, ${f(PLAZA)}, out_), town = (1.0 - bank) * (1.0 - plaza);
    float street = max(step(ax, 1.5), step(az, 1.5)) * town, drive = bank * step(d, ${f(DRIVE_HALF)}), road = max(street, drive);

    vec3 paving = vec3(0.155, 0.152, 0.148) * (1.0 - 0.3 * fine * max(step(0.95, fract(vW.x / 0.8)), step(0.95, fract(vW.z / 0.8))));
    vec3 col = mix(paving, vec3(0.075, 0.078, 0.085), road) * (0.85 + 0.3 * mix(0.5, vnoise(vW.xz * 5.0), fine) * (0.7 + 0.6 * vnoise(vW.xz * 0.35)));
    // centre lines, crossings, the edges of the drive
    float paint = street * mid * (step(2.4, az) * line(ax, 0.05, px) * step(0.45, fract(vW.z / 1.6)) + step(2.4, ax) * line(az, 0.05, px) * step(0.45, fract(vW.x / 1.6)));
    paint += street * fine * (step(ax, 1.4) * step(1.55, az) * step(az, 2.2) * step(0.5, fract(vW.x * 1.7)) + step(az, 1.4) * step(1.55, ax) * step(ax, 2.2) * step(0.5, fract(vW.z * 1.7)));
    paint += drive * mid * (line(d, 0.05, px) * step(0.45, fract(vW.z / 2.2)) + 0.5 * line(abs(d - 1.9), 0.04, px));
    col = mix(col, vec3(0.3), clamp(paint, 0.0, 1.0) * 0.7);
    // the kerbs
    col *= 1.0 + 0.25 * bank * line(abs(d - 2.12), 0.1, px) - 0.3 * (1.0 - road) * town * smoothstep(1.75 + px, 1.6, min(ax, az));

    // ---- lamplight: a pool under each lamp (cityplan.ts puts the lamps in the same places) ----
    vec2 k = vW.xz / 7.5, at = (fract(k) - 0.5) * 7.5, side = mod(floor(k), 2.0) * 2.8 - 1.4;
    float pool = exp(-(at.x * at.x + (m.y - side.x) * (m.y - side.x)) / 4.2) + exp(-(at.y * at.y + (m.x - side.y) * (m.x - side.y)) / 4.2);
    pool = mix(0.42 * (exp(-az * az / 5.0) + exp(-ax * ax / 5.0)), pool, mid) * town;
    float z9 = (fract(vW.z / 9.0) - 0.5) * 9.0;
    float drivePool = bank * mix(0.5, 0.18 + exp(-(z9 * z9 * 0.8 + (dx - 16.4) * (dx - 16.4)) / 7.0), mid);
    vec3 lamp = mix(vec3(1.0, 0.66, 0.36), vec3(1.0, 0.8, 0.58), h2(floor(vW.xz / 60.0))), up = vec3(0.0, 1.0, 0.0), day = daylight(up);
    col *= day + uNight * (vec3(0.2, 0.24, 0.3) + lamp * (pool * 7.4 + 0.7) + vec3(1.0, 0.84, 0.64) * drivePool * 4.0);
    // wet patches on the tar carry the lights
    vec3 V = normalize(vW - uCam);
    float wet = road * smoothstep(0.5, 0.75, vnoise(vW.xz * 0.22 + 7.0));
    col += uNight * wet * fine * mirrored(reflect(V, up)) * 0.5 * pow(1.0 - abs(V.y), 2.0);

    if (plaza > 0.0) { // big slabs, faint rings, and two lines of light that lead to the door
      vec2 t = vW.xz - uTower.xz;
      float ring = line(abs(fract(out_ / 4.0) - 0.5) * 4.0, 0.06, px), lead = line(abs(abs(t.x) - 3.2), 0.07, px) * step(8.0, t.y);
      col = mix(col, vec3(0.11, 0.115, 0.125) * (day + uNight * vec3(0.5, 0.55, 0.62))
        + uNight * (vec3(0.09, 0.08, 0.07) * exp(-abs(out_ - 13.0) / 9.0) + vec3(0.0, 0.5, 0.6) * (lead * 0.9 + ring * 0.12)), plaza);
    }
    // the last blocks run out into the foothills
    col = mix(col, vec3(0.03, 0.045, 0.065), smoothstep(${f(FLAT - 6)}, ${f(FLAT + 8)}, dx));
    gl_FragColor = vec4(toLin(air(col, vW, 0.0)), 1.0);
  }`;

// ---------- quays, bridges, lamp posts and trees ----------

/** with TREES each copy stands at aAt: x, z, size, turn */
export const solidVertex = /* glsl */ `
  attribute vec3 aCol; attribute vec3 aEm;
  varying vec3 vC; varying vec3 vE; varying vec3 vN; varying vec3 vW;
  #ifdef TREES
    attribute vec4 aAt;
  #endif
  void main() {
    vC = aCol; vE = aEm; vN = normal; vW = position;
    #ifdef TREES
      float c = cos(aAt.w), s = sin(aAt.w);
      mat3 turn = mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c);
      vN = turn * normal;
      vW = turn * position * aAt.z + vec3(aAt.x, 0.0, aAt.y);
    #endif
    gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
  }`;

export const solidFragment = (shared: string) => /* glsl */ `
  ${shared}
  varying vec3 vC; varying vec3 vE; varying vec3 vN; varying vec3 vW;
  void main() {
    vec3 N = normalize(vN);
    float z9 = (fract(vW.z / 9.0) - 0.5) * 9.0, pool = 0.25 + 0.95 * exp(-z9 * z9 / 6.0);
    vec3 lamp = vec3(1.0, 0.84, 0.62) * pool * (0.9 * max(N.y, 0.0) + 0.45) * smoothstep(4.4, 3.0, vW.y) + vec3(0.3, 0.225, 0.144) * exp(-vW.y / 3.0);
    vec3 col = vC * (daylight(N) + uNight * (vec3(0.2, 0.26, 0.34) + lamp * 1.7)) + vE * (0.22 + 0.78 * uNight);
    gl_FragColor = vec4(toLin(air(col, vW, 0.45 * step(0.1, max(vE.r, max(vE.g, vE.b))))), 1.0);
  }`;

// ---------- traffic ----------

/** what each part of a car is (the `aPart` attribute) */
export const PAINT = 0, GLASS = 1, HEADLIGHT = 2, TAILLIGHT = 3, TYRE = 4, HUB = 5;

/**
 * Where a car is right now. aLine: which way its lane runs, where it lies, and its two ends; aMot: speed, start,
 * height and kind of lane (cityplan.ts). `on` shrinks it away where its road ends.
 */
const drive = (riverEnd: number) => /* glsl */ `
  attribute vec4 aLine; attribute vec4 aMot;
  float deckY(float dx) { return ${f(DECK)} * (1.0 - smoothstep(${f(RAMP_IN)}, ${f(RAMP_OUT)}, dx)); }
  void place(out vec3 p, out vec3 fwd, out float on) {
    float s = aLine.z + mod(aMot.y + uTime * aMot.x, aLine.w - aLine.z), way = sign(aMot.x);
    p = aLine.x < 0.5 ? vec3(s, aMot.z, aLine.y) : vec3(aLine.y, aMot.z, s);
    fwd = aLine.x < 0.5 ? vec3(way, 0.0, 0.0) : vec3(0.0, 0.0, way);
    if (aMot.w > 1.5) { // a drive follows the river
      p.x = pathX(p.z) + aLine.y;
      fwd = normalize(vec3((pathX(p.z + 0.5) - pathX(p.z - 0.5)) * way, 0.0, way));
    }
    float dx = abs(p.x - pathX(p.z));
    on = smoothstep(0.0, 3.0, s - aLine.z) * smoothstep(0.0, 3.0, aLine.w - s);
    if (aMot.w > 0.5 && aMot.w < 1.5) { // over the bridge
      float y0 = deckY(dx), y1 = deckY(abs(p.x + way - pathX(p.z)));
      p.y += y0 + 0.02;
      fwd = normalize(vec3(way, y1 - y0, 0.0));
    } else if (aMot.w < 0.5) on *= clamp(smoothstep(18.6, 20.5, dx) + step(p.z, ${f(riverEnd - 9)}), 0.0, 1.0);
    if (aMot.w < 1.5) on *= smoothstep(${f(PLAZA)}, ${f(PLAZA + 2)}, distance(p.xz, uTower.xz)) * (1.0 - smoothstep(${f(FLAT - 6)}, ${f(FLAT)}, dx));
  }`;

export const carVertex = (shared: string, riverEnd: number) => /* glsl */ `
  ${shared} ${drive(riverEnd)}
  attribute vec3 aPaint; attribute float aPart;
  varying vec3 vN; varying vec3 vW; varying vec3 vL; flat varying float vK; flat varying vec3 vP;
  void main() {
    vec3 p, fwd; float on;
    place(p, fwd, on);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), fwd)), up = cross(fwd, right);
    vL = position; vK = aPart; vP = aPaint;
    vN = right * normal.x + up * normal.y + fwd * normal.z;
    vW = p + (right * position.x + up * position.y + fwd * position.z) * on;
    gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
  }`;

export const carFragment = (shared: string) => /* glsl */ `
  ${shared}
  varying vec3 vN; varying vec3 vW; varying vec3 vL; flat varying float vK; flat varying vec3 vP;
  void main() {
    vec3 N = normalize(vN), V = normalize(vW - uCam), col, em = vec3(0.0);
    float z9 = (fract(vW.z / 9.0) - 0.5) * 9.0, pool = 0.35 + 0.9 * exp(-z9 * z9 / 7.0), up = max(N.y, 0.0);
    float shine = 0.06 + 0.6 * pow(1.0 - clamp(-dot(V, N), 0.0, 1.0), 4.0);
    vec3 light = daylight(N) + uNight * (vec3(0.2, 0.26, 0.34) + vec3(1.0, 0.82, 0.6) * pool * (0.25 + 0.9 * up)), sky = mirrored(reflect(V, N));
    if (vK < 0.5) {
      col = vP * light;
      if (abs(vL.x) > 0.45) { // the flanks: the gaps round the doors, and a darker sill
        col *= 1.0 - 0.45 * smoothstep(0.02, 0.0, min(abs(vL.z - 0.12), abs(vL.z + 0.42))) * step(vL.y, 0.54);
        col *= mix(0.35, 1.0, smoothstep(0.14, 0.24, vL.y));
      }
      col += sky * shine * 1.2;
    } else if (vK < 1.5) col = vec3(0.012, 0.016, 0.022) + sky * (shine + 0.16) + uNight * vec3(0.1, 0.075, 0.05) * pool * up;
    else if (vK < 2.5) { col = vec3(0.4); em = vec3(1.5, 1.42, 1.28) * (0.3 + 0.7 * uNight); }
    else if (vK < 3.5) { col = vec3(0.12, 0.01, 0.01); em = vec3(1.15, 0.06, 0.035) * (0.3 + 0.7 * uNight); }
    else col = (vK < 4.5 ? vec3(0.03) : vec3(0.34, 0.35, 0.37)) * light;
    gl_FragColor = vec4(toLin(air(col + em, vW, 0.4 * step(0.1, em.r))), 1.0);
  }`;

/** the light a car throws on the road: white ahead of it, red behind */
export const beamVertex = (shared: string, riverEnd: number) => /* glsl */ `
  ${shared} ${drive(riverEnd)}
  varying vec2 vQ; varying float vB; varying vec3 vW;
  void main() {
    vec3 p, fwd; float on;
    place(p, fwd, on);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), fwd));
    vQ = position.xz;
    vB = aMot.w > 0.5 && aMot.w < 1.5 ? 0.3 : 1.0; // (a bridge passes close to the camera)
    vW = p + (right * position.x + fwd * position.z) * on + vec3(0.0, 0.03, 0.0);
    gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
  }`;

export const beamFragment = (shared: string) => /* glsl */ `
  ${shared}
  varying vec2 vQ; varying float vB; varying vec3 vW;
  void main() {
    float d = abs(vQ.y) - 1.1;
    vec3 c;
    if (vQ.y > 0.0) {
      float w = 0.42 + d * 0.13, x = abs(abs(vQ.x) - 0.27 - d * 0.03);
      c = vec3(1.0, 0.92, 0.78) * exp(-x * x / (w * w) * 1.6) * smoothstep(0.0, 0.7, d) * exp(-d * 0.42) * 0.3;
    } else c = vec3(1.0, 0.07, 0.04) * exp(-vQ.x * vQ.x * 3.0) * exp(-d * 1.5) * 0.22;
    gl_FragColor = vec4(c * step(0.0, d) * vB * uNight * (1.0 - fogK(vW)), 1.0);
  }`;

// ---------- lights too small to have a shape ----------

/**
 * From afar a car is only its lights: white if it is coming, red if it is going. A light smaller than a pixel
 * still rasterises at full brightness, so rows of distant ones add up into a blinding blob under bloom: each is
 * given only its true share of a pixel's light.
 */
export const haloVertex = (shared: string, riverEnd: number) => /* glsl */ `
  ${shared} ${drive(riverEnd)}
  uniform float uScale;
  varying vec3 vCol; varying float vA; varying vec3 vW;
  void main() {
    vec3 p, fwd; float on;
    place(p, fwd, on);
    float c = dot(fwd, normalize(uCam - p)), coming = step(0.0, c);
    vW = p + vec3(0.0, 0.38, 0.0) + fwd * (coming * 2.0 - 1.0) * 1.2;
    vCol = mix(vec3(0.95, 0.05, 0.03), vec3(1.0, 0.9, 0.74), coming);
    vec4 mv = viewMatrix * vec4(vW, 1.0);
    float px = uScale * 1.25 / max(1.0, -mv.z);
    vA = on * (0.12 + 0.88 * pow(abs(c), 1.5)) * 0.42 * uNight * min(1.0, px * px / 6.0);
    gl_PointSize = vA > 0.004 ? clamp(px, 2.0, 40.0) : 0.0;
    gl_Position = projectionMatrix * mv;
  }`;

/** street lamps. aPost: 1 for the ones on the drives, whose posts can be seen */
export const lampVertex = (shared: string) => /* glsl */ `
  ${shared}
  attribute float aPost; uniform float uScale;
  varying vec3 vCol; varying float vA; varying vec3 vW;
  void main() {
    vW = position;
    vec4 mv = viewMatrix * vec4(position, 1.0);
    float px = uScale * mix(0.7, 1.5, aPost) / max(1.0, -mv.z);
    vCol = mix(mix(vec3(1.0, 0.52, 0.2), vec3(1.0, 0.72, 0.42), h2(floor(position.xz / 60.0))), vec3(1.0, 0.8, 0.55), aPost);
    vA = uNight * mix(0.55, 0.4, aPost) * min(1.0, px * px / 5.0);
    gl_PointSize = clamp(px, 2.0, 46.0);
    gl_Position = projectionMatrix * mv;
  }`;

export const pointFragment = (shared: string) => /* glsl */ `
  ${shared}
  varying vec3 vCol; varying float vA; varying vec3 vW;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    gl_FragColor = vec4(vCol * exp(-d * d * 7.0) * smoothstep(1.0, 0.6, d) * vA * (1.0 - 0.75 * fogK(vW)), 1.0);
  }`;

// ---------- the network: thin lines from the tower to the rooftops, light running along them ----------

export const linkVertex = /* glsl */ `
  attribute vec3 aLink; varying vec3 vK; varying vec3 vW;
  void main() { vK = aLink; vW = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`;

/** aLink: how far along (0..1), the line's length, its own offset */
export const linkFragment = (shared: string) => /* glsl */ `
  ${shared}
  varying vec3 vK; varying vec3 vW;
  void main() {
    float run = pow(fract(vK.x * vK.y / 90.0 - uTime * 0.28 + vK.z), 9.0);
    gl_FragColor = vec4(vec3(0.02, 0.42, 0.52) * (0.1 + 0.95 * run) * (0.25 + 0.75 * uNight) * (1.0 - 0.8 * fogK(vW)), 1.0);
  }`;

// ---------- the river ----------

export const riverVertex = /* glsl */ `
  uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vW;
  void main() {
    vUv = textureMatrix * vec4(position, 1.0);
    vW = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

export const riverFragment = /* glsl */ `
  uniform sampler2D tDiffuse; uniform float uTime; uniform float uNight; uniform vec3 uCam; uniform vec3 uSkyRefl;
  uniform vec3 uFogCol; uniform float uFogNear; uniform float uFogFar;
  varying vec4 vUv; varying vec3 vW;
  ${NOISE}
  ${TO_LINEAR}
  void main() {
    vec2 q = vW.xz;
    float d = distance(vW, uCam), calm = 1.0 / (1.0 + d * 0.012);
    // a slow swell, and short ripples that fade with distance
    vec2 w = 0.5 * vec2(
      sin(q.y * 0.55 - uTime * 0.7 + 1.8 * vnoise(q * 0.16 + uTime * 0.05)),
      sin(q.y * 0.9 + q.x * 0.25 - uTime * 1.1 + 2.4 * vnoise(q * 0.21 - uTime * 0.04)));
    w += (vec2(vnoise(q * vec2(1.6, 3.4) + uTime * vec2(0.3, 0.9)), vnoise(q * vec2(1.4, 3.9) - uTime * vec2(0.2, 1.1) + 5.0)) - 0.5)
      * 1.3 * smoothstep(90.0, 15.0, d);
    vec4 p = vUv;
    p.xy += w * vec2(0.0022, 0.0035) * p.w * calm;
    // lights stretch toward you on moving water: a long, soft vertical smear
    vec3 refl = vec3(0.0);
    float sum = 0.0;
    for (int i = -4; i <= 4; i++) {
      float k = float(i), g = exp(-k * k * 0.11);
      vec4 at = p;
      at.xy += vec2(sin(k * 1.7 + w.x * 3.0) * 0.0011, k * 0.0085) * p.w * calm;
      refl += texture2DProj(tDiffuse, at).rgb * g;
      sum += g;
    }
    // the reflection is linear light already; the tuned (display-value) colours are converted to match
    float graze = 1.0 - abs(normalize(uCam - vW).y);
    vec3 deep = mix(vec3(0.05, 0.13, 0.16) + uSkyRefl * 0.1, vec3(0.02, 0.062, 0.08) * (0.75 + 0.5 * vnoise(q * vec2(0.35, 0.12) + uTime * 0.08)), uNight);
    vec3 c = srgbToLinear(deep) + refl / sum * (0.5 + 0.45 * pow(graze, 3.0));
    gl_FragColor = vec4(mix(c, srgbToLinear(uFogCol), smoothstep(uFogNear, uFogFar, d) * 0.9), 1.0);
  }`;

