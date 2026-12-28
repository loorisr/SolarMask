// A synthetic street seen from a window, defined directly in azimuth/elevation so that the exact
// solar mask is known. Used by the tests and to draw the demo photo.
import { projector } from '../js/camera.js';

/** Buildings as {from, to, top} in degrees; between them a hazy hill at 4 degrees. */
export const BUILDINGS = [
  { from: 118, to: 142, top: 31, rgb: [186, 150, 118] },
  { from: 142, to: 151, top: 17, rgb: [150, 92, 70] },
  { from: 158, to: 171, top: 12, rgb: [205, 196, 180] },
  { from: 178, to: 199, top: 23, rgb: [168, 160, 150] },
  { from: 199, to: 214, top: 14, rgb: [142, 84, 66] },
  { from: 226, to: 262, top: 38, rgb: [196, 172, 134] },
];
export const FRAME = { left: 108, right: 256, top: 58 }; // the window frame, as seen from the camera

export function sceneIsSky(az, el) {
  if (az < FRAME.left || az > FRAME.right || el > FRAME.top) return false;
  for (const b of BUILDINGS) if (az >= b.from && az < b.to && el < b.top) return false;
  return el >= 4;
}

function colour(az, el, noise) {
  if (az < FRAME.left || az > FRAME.right || el > FRAME.top) return [62, 56, 52].map((v) => v + noise * 3);
  for (const b of BUILDINGS) {
    if (az < b.from || az >= b.to || el >= b.top) continue;
    const u = (((az - b.from) / 3) % 1 + 1) % 1, v = (((b.top - el) / 4.2) % 1 + 1) % 1;
    const windowPane = u > 0.3 && u < 0.72 && v > 0.3 && v < 0.75 && el < b.top - 1;
    const shade = b.top - el < 0.6 ? 0.8 : 1;
    return (windowPane ? [58, 68, 80] : b.rgb).map((c) => c * shade + noise * 8);
  }
  if (el < 4) return el < -3 ? [92 + noise * 14, 104 + noise * 16, 72 + noise * 10] : [116 + noise * 6, 132 + noise * 6, 120 + noise * 6];
  const t = Math.min(1, el / 60);
  return [196 - 110 * t, 218 - 76 * t, 238 - 20 * t].map((c) => c + noise * 2);
}

/** Render to RGBA through any camera; `samples` x `samples` anti-aliasing. */
export function renderScene(pose, lens, width, height, samples = 2) {
  const proj = projector(pose, lens, width, height);
  const out = new Uint8ClampedArray(width * height * 4);
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0];
      for (let a = 0; a < samples; a++) {
        for (let b = 0; b < samples; b++) {
          const s = proj.toSky(x + (a + 0.5) / samples, y + (b + 0.5) / samples);
          const c = colour(s.az, s.el, random());
          for (let k = 0; k < 3; k++) sum[k] += c[k];
        }
      }
      const i = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) out[i + k] = sum[k] / samples ** 2;
      out[i + 3] = 255;
    }
  }
  return out;
}
