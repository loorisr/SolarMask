// Estimate the camera tilt from the picture itself. Building edges, window frames and lamp posts are
// vertical in reality, so the pitch and roll that explain most near-vertical edges are the right ones.

import { focalPx } from './camera.js';

const RAD = Math.PI / 180;

/** Returns {pitch, roll, confidence 0..1} for a normal photo, or null when there is nothing to go on. */
export function estimateLevel(rgba, w, h, lens) {
  if (lens.type === 'pano') return null;
  const F = focalPx(lens, w);
  const grey = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) grey[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];

  // Points where the brightness changes sideways, located between pixels, with the edge slope there.
  const gx = new Float32Array(w * h), slope = new Float32Array(w * h), sub = new Float32Array(w * h).fill(-1);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      gx[i] = grey[i + 1 - w] + 2 * grey[i + 1] + grey[i + 1 + w] - grey[i - 1 - w] - 2 * grey[i - 1] - grey[i - 1 + w];
      const gy = grey[i + w - 1] + 2 * grey[i + w] + grey[i + w + 1] - grey[i - w - 1] - 2 * grey[i - w] - grey[i - w + 1];
      slope[i] = gx[i] ? -gy / gx[i] : 9; // sideways pixels per row
    }
  }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      const m = Math.abs(gx[i]), l = Math.abs(gx[i - 1]), r = Math.abs(gx[i + 1]);
      if (m < 60 || m < l || m <= r || Math.abs(slope[i]) > 0.75) continue;
      sub[i] = x + (0.5 * (l - r)) / (l - 2 * m + r || 1);
    }
  }

  // Follow each edge downwards and fit a straight line x = a + b y through it.
  const edges = [];
  const minLength = Math.max(10, h * 0.03);
  for (let start = 0; start < w * h; start++) {
    if (sub[start] < 0) continue;
    let i = start, n = 0, sy = 0, sx = 0, syy = 0, sxy = 0, sxx = 0;
    const sign = Math.sign(gx[start]), y0 = (start / w) | 0;
    let y = y0, drift = slope[start];
    for (;;) {
      const x = sub[i], t = y - y0;
      n++; sy += t; sx += x; syy += t * t; sxy += t * x; sxx += x * x;
      sub[i] = -1;
      if (++y >= h - 1) break;
      const guess = Math.round(x + drift);
      let next = -1, gap = 1.3;
      for (let c = Math.max(1, guess - 1); c <= Math.min(w - 2, guess + 1); c++) {
        const j = y * w + c;
        if (sub[j] < 0 || Math.sign(gx[j]) !== sign) continue;
        const d = Math.abs(sub[j] - x - drift);
        if (d < gap) { gap = d; next = j; }
      }
      if (next < 0) break;
      drift = 0.85 * drift + 0.15 * (sub[next] - x);
      i = next;
    }
    if (n < minLength) continue;
    const det = n * syy - sy * sy;
    const b = (n * sxy - sy * sx) / det, a = (sx - b * sy) / n;
    const residual = Math.sqrt(Math.max(0, (sxx - a * sx - b * sxy) / n));
    if (residual > 0.8) continue;
    // Plane through the camera centre and the line: its normal in (right, up, forward) axes.
    const p = [a - w / 2, h / 2 - y0, F], q = [a + b * n - w / 2, h / 2 - y0 - n, F];
    const c = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    const l = Math.hypot(...c);
    edges.push([c[0] / l, c[1] / l, c[2] / l, n]);
  }
  if (edges.length < 6) return null;
  edges.sort((p, q) => q[3] - p[3]);
  const sample = edges.slice(0, 1500);
  const totalLength = sample.reduce((s, e) => s + e[3], 0);

  const score = (pitch, roll, sigma) => {
    const p = pitch * RAD, r = roll * RAD;
    const vx = -Math.sin(r) * Math.cos(p), vy = Math.cos(r) * Math.cos(p), vz = Math.sin(p);
    const k = 1 / (sigma * RAD) ** 2;
    let s = 0;
    for (const e of sample) {
      const d = e[0] * vx + e[1] * vy + e[2] * vz;
      const q = d * d * k;
      if (q < 6) s += e[3] * Math.exp(-q);
    }
    // People roughly hold phones level: a mild preference that only matters when edges are ambiguous.
    return s * Math.exp(-((roll / 25) ** 2) - ((pitch / 70) ** 2));
  };

  let best = { s: -1, pitch: 0, roll: 0 };
  for (let pitch = -45; pitch <= 60; pitch += 2.5) {
    for (let roll = -20; roll <= 20; roll += 1.25) {
      const s = score(pitch, roll, 1.2);
      if (s > best.s) best = { s, pitch, roll };
    }
  }
  for (const [span, sigma] of [[1, 0.8], [0.4, 0.4], [0.15, 0.3], [0.05, 0.3]]) {
    const c = { s: -1, pitch: best.pitch, roll: best.roll };
    for (let i = -3; i <= 3; i++) {
      for (let j = -3; j <= 3; j++) {
        const s = score(c.pitch + i * span, c.roll + j * span / 2, sigma);
        if (s > best.s || (i === -3 && j === -3)) best = { s, pitch: c.pitch + i * span, roll: c.roll + (j * span) / 2 };
      }
    }
  }
  // Confident when enough edge length agrees within half a degree.
  let agree = 0;
  const p = best.pitch * RAD, r = best.roll * RAD;
  for (const e of sample) {
    const d = -e[0] * Math.sin(r) * Math.cos(p) + e[1] * Math.cos(r) * Math.cos(p) + e[2] * Math.sin(p);
    if (Math.abs(d) < 0.5 * RAD) agree += e[3];
  }
  const confidence = Math.min(1, agree / totalLength / 0.5) * Math.min(1, agree / (4 * h));
  return { pitch: best.pitch, roll: best.roll, confidence };
}
