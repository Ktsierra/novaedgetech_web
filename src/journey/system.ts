import sunUrl from '../assets/space/sun.webp';
import shellUrl from '../assets/space/shell.webp';
import emberUrl from '../assets/space/ember.webp';
import frostUrl from '../assets/space/frost.webp';
import ringedUrl from '../assets/space/ringed.webp';
import rocksUrl from '../assets/space/asteroids.webp';
import rocksBUrl from '../assets/space/asteroids-b.webp';
import probeUrl from '../assets/space/probe.webp';

/**
 * The solar system between the galaxy and Earth: a half-built shell round the sun, its open side to the visitor,
 * planets on their orbits, asteroids and a probe.
 *
 * They are pictures of modelled things, each drawn where the engine's camera sees it and as large as it is from
 * there. The flight past them is over in three seconds and comes at them from one side, so nobody gets to see that
 * they are flat. As models they took the graphics card's compiler longer than Earth did, in some browsers with the
 * page waiting for it, and that before the first scroll.
 */
type V3 = [number, number, number];
/** where a point of the solar system is on screen: x, y and how far away it is */
type Project = (at: V3) => [number, number, number];

/** in units of the sun's radius: where the middle of a thing is, and how wide its picture is */
interface Thing { img: HTMLImageElement; at: V3; span: number; light?: boolean }

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const seg = (p: number, a: number, b: number) => clamp((p - a) / (b - a), 0, 1);
const sstep = (t: number) => t * t * (3 - 2 * t);

export interface System {
  /** `f`: how many pixels a thing of size 1 measures at distance 1. `sun`: how much of the sun shows (0..1) */
  draw: (g: CanvasRenderingContext2D, p: number, now: number, f: number, project: Project, sun: number, w: number, h: number) => void;
}

export function createSystem(): System {
  const thing = (src: string, span: number, at: V3, light = false): Thing => {
    const img = new Image();
    img.decoding = 'async';
    img.fetchPriority = 'low';
    img.src = src;
    // (unpacked ahead of time, not in the first frame that shows it)
    if (typeof img.decode === 'function') void img.decode().catch(() => undefined);
    return { img, at, span, light };
  };
  const sun = thing(sunUrl, 8, [0, 0, 0], true), shell = thing(shellUrl, 5.246, [0, 0, 0]), ember = thing(emberUrl, 1.16, [0, 0, 0]);
  const others = [
    ember, thing(frostUrl, 3.9, [-15, 0, -17.4]), thing(ringedUrl, 17.789, [25, 1.5, -31]),
    thing(rocksUrl, 5.049, [-6.6, 3.1, 15.5]), thing(rocksBUrl, 7.312, [9.4, 3.4, 9.2]), thing(probeUrl, 1.558, [2.6, 2.9, 15.6]),
  ];
  return {
    draw: (g, p, now, f, project, sunShown, w, h) => {
      const th = 3.5 + now * 0.00002;
      ember.at = [Math.cos(th) * 4.2, 0, Math.sin(th) * 4.2];
      // they come out of the distance, and are gone by the time the camera rests at Earth. The sun stays longer: its
      // light is in the corner of the services
      const born = sstep(seg(p, 0.165, 0.25)), left = 1 - seg(p, 0.46, 0.5);
      const put = ({ img, at, span, light }: Thing, alpha: number, k = 1) => {
        const [x, y, z] = project(at), size = f * span * k / z;
        if (z < 0.8 || size < 1 || alpha < 0.004 || !img.naturalWidth || x + size / 2 < 0 || x - size / 2 > w || y + size / 2 < 0 || y - size / 2 > h) return;
        g.globalCompositeOperation = light ? 'lighter' : 'source-over';
        g.globalAlpha = alpha * seg(z, 0.8, 2.5); // (one that the camera passes close by fades out of its way)
        g.drawImage(img, x - size / 2, y - size / 2, size, size);
      };
      const near = project([0, 0, 0])[2], far = others.map(t => ({ t, z: project(t.at)[2] })).sort((a, b) => b.z - a.z);
      if (left > 0) for (const { t, z } of far) if (z >= near) put(t, left, born);
      put(sun, sunShown);
      // (it draws in as the camera turns to Earth, so no edge of it is left in the corner of the services)
      put(shell, left, born * (1 - 0.42 * sstep(seg(p, 0.43, 0.5))));
      if (left > 0) for (const { t, z } of far) if (z < near) put(t, left, born);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
    },
  };
}
