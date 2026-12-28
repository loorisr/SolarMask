// The solar mask: what each direction of the sky is made of, and what that means for the sun.

import { projector } from './camera.js';
import { sunPosition } from './solar.js';

export const UNSEEN = 0, SKY = 1, OBSTACLE = 2;
export const STEP = 0.5; // degrees per cell
export const COLS = 360 / STEP, ROWS = 90 / STEP;

/**
 * Merge photos into one azimuth x elevation grid (row 0 = horizon, column 0 = north).
 * Where photos overlap, the one seeing that direction closest to its centre wins.
 * Each photo: {pose, lens, width, height, mask} with mask of width x height, 1 = sky.
 */
export function buildGrid(photos) {
  const grid = new Uint8Array(COLS * ROWS);
  const off = new Float32Array(COLS * ROWS).fill(Infinity);
  for (const p of photos) {
    const proj = projector(p.pose, p.lens, p.width, p.height);
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const q = proj.toPixel((c + 0.5) * STEP, (r + 0.5) * STEP);
        if (!q || q.x < 0 || q.y < 0 || q.x >= p.width || q.y >= p.height) continue;
        const i = r * COLS + c;
        if (q.off >= off[i]) continue;
        off[i] = q.off;
        grid[i] = p.mask[(q.y | 0) * p.width + (q.x | 0)] ? SKY : OBSTACLE;
      }
    }
  }
  return grid;
}

export function cellAt(grid, az, el) {
  const r = Math.min(ROWS - 1, Math.floor(el / STEP)), c = Math.floor(az / STEP) % COLS;
  return grid[r * COLS + c];
}

/**
 * Lower and upper limit of the visible sky for each azimuth (one entry per whole degree).
 * Picks the elevation band that best matches the column; a fully blocked azimuth gives lower = upper = 90.
 */
export function limits(grid, unseenIsSky) {
  const out = [];
  for (let az = 0; az < 360; az++) {
    const c = Math.round(az / STEP) % COLS;
    let best = 0, lower = 90, upper = 90, sum = 0, start = 0;
    for (let r = 0; r < ROWS; r++) {
      const v = grid[r * COLS + c];
      sum += v === SKY || (v === UNSEEN && unseenIsSky) ? 1 : -1;
      if (sum <= 0) { sum = 0; start = r + 1; }
      else if (sum > best) { best = sum; lower = start * STEP; upper = (r + 1) * STEP; }
    }
    out.push({ az, lower, upper });
  }
  return out;
}

export const NIGHT = 0, SUN = 1, BLOCKED = 2, NOT_SEEN = 3;
export const SLOT = 5; // minutes
export const SLOTS = 1440 / SLOT;

/** Sun azimuth/elevation for every 5 min of local clock time over a year. */
export function yearSun(lat, lon, year) {
  const days = Math.round((Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000);
  const az = new Float32Array(days * SLOTS), el = new Float32Array(days * SLOTS);
  for (let d = 0; d < days; d++) {
    for (let s = 0; s < SLOTS; s++) {
      const p = sunPosition(new Date(year, 0, 1 + d, 0, (s + 0.5) * SLOT), lat, lon);
      az[d * SLOTS + s] = p.az;
      el[d * SLOTS + s] = p.el;
    }
  }
  return { year, days, az, el };
}

const stateOf = (cell, unseenIsSky) =>
  cell === SKY ? SUN : cell === OBSTACLE ? BLOCKED : unseenIsSky ? SUN : NOT_SEEN;

/** State of every slot of the year, and per-day hours: possible, sun, and spent in unphotographed sky. */
export function analyseYear(grid, sun, unseenIsSky) {
  const states = new Uint8Array(sun.az.length);
  const possible = new Float32Array(sun.days), direct = new Float32Array(sun.days), unseen = new Float32Array(sun.days);
  for (let i = 0; i < states.length; i++) {
    if (sun.el[i] <= 0) continue;
    const d = (i / SLOTS) | 0, cell = cellAt(grid, sun.az[i], sun.el[i]);
    states[i] = stateOf(cell, unseenIsSky);
    possible[d] += SLOT / 60;
    if (states[i] === SUN) direct[d] += SLOT / 60;
    if (cell === UNSEEN) unseen[d] += SLOT / 60;
  }
  // `unknown` is what stays undecided: nothing once the user says unseen directions are sky.
  return { ...sun, states, possible, direct, unseen, unknown: unseenIsSky ? new Float32Array(sun.days) : unseen };
}

/** Average hours per day for each month. */
export function monthly(analysis) {
  return Array.from({ length: 12 }, (_, m) => {
    const first = Math.round((Date.UTC(analysis.year, m, 1) - Date.UTC(analysis.year, 0, 1)) / 86400000);
    const n = new Date(Date.UTC(analysis.year, m + 1, 0)).getUTCDate();
    const mean = (a) => { let s = 0; for (let d = first; d < first + n; d++) s += a[d]; return s / n; };
    return { month: m, possible: mean(analysis.possible), direct: mean(analysis.direct), unseen: mean(analysis.unknown) };
  });
}

/** Minute by minute for one local day: sunrise, sunset and the intervals of direct sun. */
export function analyseDay(grid, day, lat, lon, unseenIsSky) {
  const intervals = [];
  let open = null, rise = null, set = null;
  for (let m = 0; m <= 1440; m++) {
    const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m);
    const p = sunPosition(t, lat, lon);
    const up = p.el > 0;
    if (up) { rise ??= t; set = t; }
    const lit = up && m < 1440 && stateOf(cellAt(grid, p.az, p.el), unseenIsSky) === SUN;
    if (lit) open ??= t;
    else if (open) { intervals.push({ from: open, to: t }); open = null; }
  }
  // Ignore gaps and flashes under three minutes: they come from pixel noise along edges.
  const merged = [];
  for (const i of intervals) {
    const last = merged.at(-1);
    if (last && i.from - last.to < 180000) last.to = i.to; else merged.push({ ...i });
  }
  const kept = merged.filter((i) => i.to - i.from >= 180000);
  return { rise, set, intervals: kept, minutes: kept.reduce((s, i) => s + (i.to - i.from) / 60000, 0) };
}
