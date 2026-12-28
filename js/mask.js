// The solar mask: what each direction of the sky is made of, and what that means for the sun.

import { projector } from './camera.js';
import { sunPosition } from './solar.js';

// What a direction is made of. GLASS stands for anything see-through; TREE for a tree that loses its leaves.
export const UNSEEN = 0, SKY = 1, OBSTACLE = 2, GLASS = 3, TREE = 4, CODES = 5;
// The same materials as stored in photo masks, and the way from one to the other.
export const PIXEL = { solid: 0, sky: 1, glass: 2, tree: 3 };
const CELL_OF_PIXEL = [OBSTACLE, SKY, GLASS, TREE];

// Sunlight through the crown of a deciduous street tree: measured 1-5 % in leaf and 40-52 % bare
// (Konarska et al. 2014, Theoretical and Applied Climatology).
export const TREE_IN_LEAF = 0.04, TREE_BARE = 0.45;

/** Share of leaves on a deciduous tree, 0 to 1, for a day of the year (0-365). Temperate climate. */
export function foliage(day, lat) {
  const d = lat >= 0 ? day : (day + 182.6) % 365.25;
  const grow = (d - 95) / 40, fall = (d - 288) / 40; // early April to mid May, mid October to late November
  return Math.max(0, Math.min(1, grow)) - Math.max(0, Math.min(1, fall));
}

/** What each cell code lets through on a given day, from 0 to 1. */
export function transmission(day, lat, { unseenIsSky = false, glass = 0.7 } = {}) {
  const leaf = foliage(day, lat);
  return [unseenIsSky ? 1 : 0, 1, 0, glass, TREE_BARE + (TREE_IN_LEAF - TREE_BARE) * leaf];
}
export const STEP = 0.5; // degrees per cell
export const COLS = 360 / STEP, ROWS = 90 / STEP;

/**
 * Merge photos into one azimuth x elevation grid (row 0 = horizon, column 0 = north).
 * Where photos overlap, the one seeing that direction closest to its centre wins.
 * Each photo: {pose, lens, width, height, mask} with mask of width x height holding PIXEL codes.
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
        grid[i] = CELL_OF_PIXEL[p.mask[(q.y | 0) * p.width + (q.x | 0)]];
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
 * `passes` is the transmission per cell code: what lets less than half through counts as an obstacle.
 */
export function limits(grid, passes) {
  const out = [];
  for (let az = 0; az < 360; az++) {
    const c = Math.round(az / STEP) % COLS;
    let best = 0, lower = 90, upper = 90, sum = 0, start = 0;
    for (let r = 0; r < ROWS; r++) {
      sum += 2 * passes[grid[r * COLS + c]] - 1;
      if (sum <= 0) { sum = 0; start = r + 1; }
      else if (sum > best) { best = sum; lower = start * STEP; upper = (r + 1) * STEP; }
    }
    out.push({ az, lower, upper });
  }
  return out;
}

export const NIGHT = 0, SUN = 1, BLOCKED = 2, NOT_SEEN = 3, FILTERED = 4;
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

/** What the sun is doing behind a cell: shining, filtered by glass or branches, blocked, or unknown. */
export function stateOf(cell, passes) {
  if (cell === UNSEEN) return passes[UNSEEN] ? SUN : NOT_SEEN;
  return passes[cell] >= 0.9 ? SUN : passes[cell] >= 0.1 ? FILTERED : BLOCKED;
}

/**
 * State of every slot of the year, and hours per day: possible, direct, filtered, `unseen` in directions
 * without a photo, and `unknown`, the part of those that stays undecided.
 * `passesOn(day)` gives the transmission per cell code on a day of the year.
 */
export function analyseYear(grid, sun, passesOn) {
  const states = new Uint8Array(sun.az.length);
  const [possible, direct, filtered, unseen, unknown] = Array.from({ length: 5 }, () => new Float32Array(sun.days));
  for (let d = 0; d < sun.days; d++) {
    const passes = passesOn(d);
    for (let i = d * SLOTS; i < (d + 1) * SLOTS; i++) {
      if (sun.el[i] <= 0) continue;
      const cell = cellAt(grid, sun.az[i], sun.el[i]);
      states[i] = stateOf(cell, passes);
      possible[d] += SLOT / 60;
      if (states[i] === SUN) direct[d] += SLOT / 60;
      if (states[i] === FILTERED) filtered[d] += SLOT / 60;
      if (states[i] === NOT_SEEN) unknown[d] += SLOT / 60;
      if (cell === UNSEEN) unseen[d] += SLOT / 60;
    }
  }
  return { ...sun, states, possible, direct, filtered, unseen, unknown };
}

/** Average hours per day for each month. */
export function monthly(analysis) {
  return Array.from({ length: 12 }, (_, m) => {
    const first = Math.round((Date.UTC(analysis.year, m, 1) - Date.UTC(analysis.year, 0, 1)) / 86400000);
    const n = new Date(Date.UTC(analysis.year, m + 1, 0)).getUTCDate();
    const mean = (a) => { let s = 0; for (let d = first; d < first + n; d++) s += a[d]; return s / n; };
    return { month: m, possible: mean(analysis.possible), direct: mean(analysis.direct), filtered: mean(analysis.filtered), unseen: mean(analysis.unknown) };
  });
}

/** Minute by minute for one local day: sunrise, sunset and the intervals of direct and of filtered sun. */
export function analyseDay(grid, day, lat, lon, passes) {
  const runs = { [SUN]: [], [FILTERED]: [] };
  let rise = null, set = null, current = NIGHT, since = null;
  for (let m = 0; m <= 1440; m++) {
    const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m);
    const p = sunPosition(t, lat, lon);
    if (p.el > 0) { rise ??= t; set = t; }
    const now = p.el > 0 && m < 1440 ? stateOf(cellAt(grid, p.az, p.el), passes) : NIGHT;
    if (now === current) continue;
    runs[current]?.push({ from: since, to: t });
    current = now; since = t;
  }
  // Ignore gaps and flashes under three minutes: they come from pixel noise along edges.
  const tidy = (list) => {
    const merged = [];
    for (const i of list) {
      const last = merged.at(-1);
      if (last && i.from - last.to < 180000) last.to = i.to; else merged.push({ ...i });
    }
    return merged.filter((i) => i.to - i.from >= 180000);
  };
  const minutes = (list) => list.reduce((s, i) => s + (i.to - i.from) / 60000, 0);
  const intervals = tidy(runs[SUN]), filtered = tidy(runs[FILTERED]);
  return { rise, set, intervals, minutes: minutes(intervals), filtered, filteredMinutes: minutes(filtered) };
}
