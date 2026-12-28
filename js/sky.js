// Sky detection on small RGBA images. No machine learning: smooth, bright or blue regions seed a
// colour model, every pixel is classified with it, and the result is cleaned with a few facts about
// skies (clouds float, buildings do not). The user can always correct the result with the brush.

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const ramp = (x, a, b) => clamp01((x - a) / (b - a));

/** Separable box blur with radius r on one float channel. */
function blur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) { s += src[y * w + k]; n++; }
      tmp[y * w + x] = s / n;
    }
  }
  for (let y = 0; y < h; y++) {
    const a = Math.max(0, y - r), b = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = a; k <= b; k++) s += tmp[k * w + x];
      out[y * w + x] = s / (b - a + 1);
    }
  }
  return out;
}

/** Label 4-connected regions. `same(i, j)` tells whether neighbours i and j belong together. */
function components(w, h, inside, same) {
  const labels = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  let count = 0;
  for (let s = 0; s < w * h; s++) {
    if (labels[s] >= 0 || !inside(s)) continue;
    let top = 0;
    stack[top++] = s;
    labels[s] = count;
    while (top) {
      const i = stack[--top], x = i % w;
      const tryPush = (j) => {
        if (labels[j] < 0 && inside(j) && same(i, j)) { labels[j] = count; stack[top++] = j; }
      };
      if (x > 0) tryPush(i - 1);
      if (x < w - 1) tryPush(i + 1);
      if (i >= w) tryPush(i - w);
      if (i < w * (h - 1)) tryPush(i + w);
    }
    count++;
  }
  return { labels, count };
}

function channels(rgba, w, h) {
  const n = w * h;
  const raw = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) raw[c][i] = rgba[i * 4 + c];
  return raw.map((ch) => blur(ch, w, h, 1));
}

/** Detect the sky. Returns a Uint8Array of w x h: 1 = sky, 0 = obstacle (see PIXEL in mask.js). */
export function detectSky(rgba, w, h) {
  const n = w * h;
  const [R, G, B] = channels(rgba, w, h);
  const luma = new Float32Array(n), grad = new Float32Array(n);
  for (let i = 0; i < n; i++) luma[i] = 0.299 * R[i] + 0.587 * G[i] + 0.114 * B[i];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const l = x ? i - 1 : i, r = x < w - 1 ? i + 1 : i, u = y ? i - w : i, d = y < h - 1 ? i + w : i;
      let g = 0;
      for (const C of [R, G, B]) g = Math.max(g, Math.abs(C[r] - C[l]) + Math.abs(C[d] - C[u]));
      grad[i] = g;
    }
  }
  const texture = blur(grad, w, h, 3);
  const sorted = Float32Array.from(luma).sort();
  const white = Math.max(60, sorted[Math.floor(n * 0.98)]);

  // How much a colour looks like sky: blue, or as bright as the brightest things and neutral.
  const looksLikeSky = (r, g, b) => {
    const l = 0.299 * r + 0.587 * g + 0.114 * b, max = Math.max(r, g, b, 1);
    const blue = ramp((b - r) / max, 0.04, 0.22) * ramp((b - g) / max, -0.06, 0.02) * ramp(l / white, 0.12, 0.35);
    const pale = ramp(l / white, 0.62, 0.88) * (1 - ramp((max - Math.min(r, g, b)) / max, 0.12, 0.3)) * ramp(b - r, -30, -8);
    return Math.max(blue, pale);
  };

  // 1. Smooth regions, scored as candidate skies.
  const smooth = components(w, h, (i) => grad[i] < 12,
    (i, j) => Math.abs(R[i] - R[j]) + Math.abs(G[i] - G[j]) + Math.abs(B[i] - B[j]) < 7);
  const stat = Array.from({ length: smooth.count }, () => ({ a: 0, r: 0, g: 0, b: 0, y: 0 }));
  for (let i = 0; i < n; i++) {
    const s = stat[smooth.labels[i]];
    if (!s) continue;
    s.a++; s.r += R[i]; s.g += G[i]; s.b += B[i]; s.y += (i / w) | 0;
  }
  let best = 0;
  for (const s of stat) {
    s.look = looksLikeSky(s.r / s.a, s.g / s.a, s.b / s.a);
    const height = 1 - s.y / s.a / h;
    s.score = s.look * (0.25 + 0.75 * height) * ramp(s.a / n, 0, 0.02);
    best = Math.max(best, s.score);
  }
  const mask = new Uint8Array(n);
  if (best < 0.08) return mask;
  const seed = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const s = stat[smooth.labels[i]];
    if (s && s.score > 0.45 * best && s.a > n * 0.002) seed[i] = 1;
  }

  // 2. Colour histograms of seeds and of the rest, then a per-pixel vote. Two rounds.
  const Q = 24, bin = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const q = (v) => Math.min(Q - 1, (v * Q / 256) | 0);
    bin[i] = (q(R[i]) * Q + q(G[i])) * Q + q(B[i]);
  }
  let current = seed;
  const post = new Float32Array(n);
  for (let round = 0; round < 2; round++) {
    const hs = new Float32Array(Q ** 3), ho = new Float32Array(Q ** 3);
    for (let i = 0; i < n; i++) (current[i] ? hs : ho)[bin[i]]++;
    for (const H of [hs, ho]) smoothHistogram(H, Q);
    for (let i = 0; i < n; i++) {
      const s = hs[bin[i]] + 0.05, o = ho[bin[i]] + 0.05;
      const colour = s / (s + o);
      const look = looksLikeSky(R[i], G[i], B[i]);
      const calm = 1 - ramp(texture[i], 14, 45);
      post[i] = 0.55 * colour + 0.25 * look + 0.2 * calm;
    }
    const even = blur(post, w, h, 1);
    const next = new Uint8Array(n);
    for (let i = 0; i < n; i++) next[i] = even[i] > 0.6 ? 1 : 0;
    current = next;
  }

  return tidy(current, seed, post, w, h);
}

function smoothHistogram(H, Q) {
  const step = [1, Q, Q * Q];
  for (const s of step) {
    const src = Float32Array.from(H);
    for (let i = 0; i < H.length; i++) {
      const c = Math.floor(i / s) % Q;
      H[i] = 0.5 * src[i] + 0.25 * (c ? src[i - s] : 0) + 0.25 * (c < Q - 1 ? src[i + s] : 0);
    }
  }
}

/** Remove specks, keep sky regions backed by seeds or by a very confident colour match, and fill obstacles that float in the sky. */
function tidy(mask, seed, post, w, h) {
  const n = w * h;
  const sky = components(w, h, (i) => mask[i] === 1, () => true);
  const area = new Int32Array(sky.count), seeded = new Int32Array(sky.count), sure = new Float32Array(sky.count);
  const low = new Int32Array(sky.count); // bottom row of each region
  for (let i = 0; i < n; i++) {
    const c = sky.labels[i];
    if (c >= 0) { area[c]++; seeded[c] += seed[i]; sure[c] += post[i]; low[c] = (i / w) | 0; }
  }
  const backed = (c) => seeded[c] > area[c] * 0.25 && area[c] > n * 0.0004;
  let lowest = 0;
  for (let i = 0; i < n; i++) if (sky.labels[i] >= 0 && backed(sky.labels[i])) lowest = (i / w) | 0;
  for (let i = 0; i < n; i++) {
    const c = sky.labels[i];
    if (c < 0) continue;
    // Small gaps, as between branches; pale spots below the clear sky are walls and windows.
    const gap = sure[c] > area[c] * 0.72 && area[c] > n * 0.00006 && low[c] <= lowest;
    if (!backed(c) && !gap) mask[i] = 0;
  }
  const solid = components(w, h, (i) => mask[i] === 0, () => true);
  const size = new Int32Array(solid.count), grounded = new Uint8Array(solid.count);
  for (let i = 0; i < n; i++) {
    const c = solid.labels[i];
    if (c < 0) continue;
    size[c]++;
    const x = i % w, y = (i / w) | 0;
    if (y === h - 1 || y === 0 || x === 0 || x === w - 1) grounded[c] = 1;
  }
  for (let i = 0; i < n; i++) {
    const c = solid.labels[i];
    if (c >= 0 && (!grounded[c] || size[c] < n * 0.0002)) mask[i] = 1;
  }
  return mask;
}

/**
 * Pixels connected to (x, y) with a similar colour. `tolerance` is 1..100.
 * Compares with both the neighbour and the tapped colour, so gradients are followed but edges stop it.
 */
export function growRegion(rgba, w, h, x, y, tolerance) {
  const [R, G, B] = channels(rgba, w, h);
  const start = Math.round(y) * w + Math.round(x);
  const dist = (i, j) => Math.max(Math.abs(R[i] - R[j]), Math.abs(G[i] - G[j]), Math.abs(B[i] - B[j]));
  const step = 1.5 + tolerance * 0.2, reach = 8 + tolerance * 1.6;
  const out = new Uint8Array(w * h);
  const stack = [start];
  out[start] = 1;
  while (stack.length) {
    const i = stack.pop(), cx = i % w;
    for (const j of [cx ? i - 1 : -1, cx < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= w * h || out[j] || dist(i, j) > step || dist(start, j) > reach) continue;
      out[j] = 1;
      stack.push(j);
    }
  }
  return out;
}
