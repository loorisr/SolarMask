// Direct, diffuse and reflected solar radiation reaching a window (or any tilted plane) through a solar mask.
//
//   direct   sunbeam x cosine of incidence x what the mask lets through in the direction of the sun
//   diffuse  sky light, Hay-Davies model: a bright part around the sun, treated like the beam, and an
//            even part from the rest of the sky, weighted by the share of sky the plane really sees
//
//   reflected  light sent back by the ground and by whatever hides the sky. A rough estimate: photos
//            show neither how the ground is lit nor how bright the buildings are
//
// Irradiance in W/m2, energy in kWh/m2.

import { sunPosition } from './solar.js';
import * as M from './mask.js';

const RAD = Math.PI / 180;
const SOLAR_CONSTANT = 1361;
const TURBIDITY = 3; // Linke turbidity of clean, temperate air
const NO_ALBEDO = { ground: 0, facades: 0 };

/** Radiation outside the atmosphere on a plane facing the sun, for a day of the year (0-365). */
export const extraterrestrial = (day) => SOLAR_CONSTANT * (1 + 0.033 * Math.cos(((day + 1) / 365.25) * 2 * Math.PI));

/** Clear-sky direct normal and diffuse horizontal irradiance at sea level (ESRA model). */
export function clearSky(el, day) {
  if (el <= 0) return { dni: 0, dhi: 0 };
  const T = TURBIDITY, s = Math.sin(el * RAD), I0 = extraterrestrial(day);
  const m = 1 / (s + 0.50572 * (el + 6.07995) ** -1.6364);
  const rayleigh = m > 20 ? 1 / (10.4 + 0.718 * m)
    : 1 / (6.6296 + m * (1.7513 + m * (-0.1202 + m * (0.0065 - 0.00013 * m))));
  const dni = I0 * Math.exp(-0.8662 * T * m * rayleigh);
  const zenithDiffuse = -0.015843 + 0.030543 * T + 0.0003797 * T * T;
  let a0 = 0.26463 - 0.061581 * T + 0.0031408 * T * T;
  if (a0 * zenithDiffuse < 0.002) a0 = 0.002 / zenithDiffuse;
  const a1 = 2.0402 + 0.018945 * T - 0.011161 * T * T;
  const a2 = -1.3025 + 0.039231 * T + 0.0085079 * T * T;
  return { dni, dhi: Math.max(0, I0 * zenithDiffuse * (a0 + a1 * s + a2 * s * s)) };
}

/** Cosine of the angle between a direction and the outward normal of a plane (tilt 90 = vertical). */
export function incidence(az, el, plane) {
  return Math.sin(el * RAD) * Math.cos(plane.tilt * RAD)
    + Math.cos(el * RAD) * Math.sin(plane.tilt * RAD) * Math.cos((az - plane.facing) * RAD);
}

/**
 * Share of an even sky that reaches the plane from each kind of mask cell, indexed by cell code.
 * The shares add up to the unobstructed value: 0.5 for a vertical plane, 1 for a horizontal one.
 */
export function skyShares(grid, plane) {
  const shares = new Float64Array(M.CODES);
  const da = M.STEP * RAD;
  for (let r = 0; r < M.ROWS; r++) {
    const el = (r + 0.5) * M.STEP, area = Math.cos(el * RAD) * da * da / Math.PI;
    for (let c = 0; c < M.COLS; c++) {
      const cos = incidence((c + 0.5) * M.STEP, el, plane);
      if (cos > 0) shares[grid[r * M.COLS + c]] += cos * area;
    }
  }
  return shares;
}

/** Monthly correction factors at a day of the year, joined smoothly from mid-month to mid-month. */
export function monthlyFactor(factors, day) {
  const x = (day / 365.25) * 12 - 0.5, i = Math.floor(x), f = x - i;
  return factors[(i + 12) % 12] * (1 - f) + factors[(i + 1) % 12] * f;
}

/** Direct normal and diffuse horizontal irradiance for each slot of the year; weather is optional. */
export function yearIrradiance(sun, weather) {
  const dni = new Float32Array(sun.az.length), dhi = new Float32Array(sun.az.length);
  for (let d = 0; d < sun.days; d++) {
    const kb = weather ? monthlyFactor(weather.direct, d) : 1, kd = weather ? monthlyFactor(weather.diffuse, d) : 1;
    for (let i = d * M.SLOTS; i < (d + 1) * M.SLOTS; i++) {
      if (sun.el[i] <= 0) continue;
      const c = clearSky(sun.el[i], d);
      dni[i] = c.dni * kb; dhi[i] = c.dhi * kd;
    }
  }
  return { dni, dhi };
}

/**
 * Irradiance on the plane for one sun position. `through` is what the mask lets through towards the sun,
 * `skyShare` the share of even sky light reaching the plane. Returns {direct, diffuse}.
 */
export function onPlane(dni, dhi, az, el, day, plane, through, skyShare) {
  const cos = Math.max(0, incidence(az, el, plane));
  const circumsolar = Math.min(1, dni / extraterrestrial(day));
  const ratio = cos / Math.max(0.087, Math.sin(el * RAD));
  return {
    direct: dni * cos * through,
    diffuse: dhi * (circumsolar * ratio * through + (1 - circumsolar) * skyShare),
  };
}

const REFLECTORS = [M.OBSTACLE, M.GLASS, M.TREE];

/**
 * What the plane sees that can reflect light, for `reflected`:
 *   ground     share of its view taken by the ground
 *   openness   how open the surroundings are, by cell code: weight of the photographed sky dome in front
 *              of the plane, as seen from flat ground. Directions above the photos count as sky.
 *   shares     share of its view taken by each kind of cell above the horizon
 *   lit        by cell code and whole degree of sun azimuth, the same share weighted by how squarely
 *              the sun strikes those obstacles, taken as walls turned towards the window
 */
export function surroundings(grid, plane) {
  const openness = new Float64Array(M.CODES), shares = skyShares(grid, plane);
  let mix = Float64Array.from(openness, (_, k) => (k === M.SKY ? 1 : 0)), weight = 0;
  const byAzimuth = Array.from({ length: M.CODES }, () => new Float64Array(360));
  for (let r = M.ROWS - 1; r >= 0; r--) {
    const el = (r + 0.5) * M.STEP, row = new Float64Array(M.CODES);
    let seen = 0;
    for (let c = 0; c < M.COLS; c++) {
      const az = (c + 0.5) * M.STEP, cos = incidence(az, el, plane), code = grid[r * M.COLS + c];
      if (cos <= 0 || code === M.UNSEEN) continue;
      row[code]++; seen++;
      byAzimuth[code][Math.floor(az)] += cos * Math.cos(el * RAD) * (M.STEP * RAD) ** 2 / Math.PI;
    }
    if (seen) mix = row.map((v) => v / seen);
    const w = Math.sin(el * RAD) * Math.cos(el * RAD);
    weight += w;
    for (let k = 0; k < M.CODES; k++) openness[k] += mix[k] * w;
  }
  const lit = byAzimuth.map((list, code) => {
    const out = new Float64Array(360);
    if (!REFLECTORS.includes(code)) return out;
    list.forEach((share, az) => {
      if (share) for (let s = 0; s < 360; s++) out[s] += share * Math.max(0, -Math.cos((s - az) * RAD));
    });
    return out;
  });
  return { ground: (1 - Math.cos(plane.tilt * RAD)) / 2, openness: openness.map((v) => v / weight), shares, lit };
}

/**
 * Irradiance reflected onto the plane. `albedo` = {ground, facades}, from 0 to 1. The surroundings shade
 * each other: what reaches them is reduced by how much sky the mask leaves open. One reflection only.
 */
export function reflected(dni, dhi, az, el, view, passes, albedo) {
  const s = Math.floor(az) % 360;
  let sky = 0, beam = 0;
  for (const k of REFLECTORS) { sky += (1 - passes[k]) * view.shares[k]; beam += (1 - passes[k]) * view.lit[k][s]; }
  const ground = view.ground * (dni * Math.sin(el * RAD) + dhi);
  const facades = dni * Math.cos(el * RAD) * beam + (dhi / 2) * sky;
  return total(view.openness, passes) * (albedo.ground * ground + albedo.facades * facades);
}

const openGround = (dni, dhi, el, view, albedo) => albedo.ground * view.ground * (dni * Math.sin(el * RAD) + dhi);

const open = new Float64Array(M.CODES).fill(1);
const total = (shares, passes) => shares.reduce((s, v, k) => s + v * passes[k], 0);

/**
 * Energy per day of the year in kWh/m2: direct, diffuse and reflected behind the mask, `open...` the same
 * without any obstacle, `unseen` the extra direct and diffuse if directions not photographed were open sky.
 */
export function yearEnergy({ grid, sun, irradiance, plane, passesOn, albedo = NO_ALBEDO }) {
  const out = Object.fromEntries(['direct', 'diffuse', 'reflected', 'openDirect', 'openDiffuse', 'openReflected', 'unseen'].map((k) => [k, new Float32Array(sun.days)]));
  const view = surroundings(grid, plane), shares = view.shares, openShare = total(shares, open), k = M.SLOT / 60 / 1000;
  for (let d = 0; d < sun.days; d++) {
    const passes = passesOn(d), share = total(shares, passes);
    const unseen = 1 - passes[M.UNSEEN];
    for (let i = d * M.SLOTS; i < (d + 1) * M.SLOTS; i++) {
      if (sun.el[i] <= 0) continue;
      const cell = M.cellAt(grid, sun.az[i], sun.el[i]);
      const [dni, dhi, az, el] = [irradiance.dni[i], irradiance.dhi[i], sun.az[i], sun.el[i]];
      const got = onPlane(dni, dhi, az, el, d, plane, passes[cell], share);
      const free = onPlane(dni, dhi, az, el, d, plane, 1, openShare);
      out.direct[d] += got.direct * k; out.diffuse[d] += got.diffuse * k;
      out.openDirect[d] += free.direct * k; out.openDiffuse[d] += free.diffuse * k;
      out.reflected[d] += reflected(dni, dhi, az, el, view, passes, albedo) * k;
      out.openReflected[d] += openGround(dni, dhi, el, view, albedo) * k;
      if (unseen > 0) {
        const more = onPlane(dni, dhi, az, el, d, plane, cell === M.UNSEEN ? unseen : 0, shares[M.UNSEEN] * unseen);
        out.unseen[d] += (more.direct + more.diffuse) * k;
      }
    }
  }
  return out;
}

/** Irradiance through one local day, every `step` minutes: [{minutes, direct, diffuse, reflected, free}]. */
export function dayProfile({ grid, date, day, place, plane, weather, passes, albedo = NO_ALBEDO, step = 10 }) {
  const view = surroundings(grid, plane), shares = view.shares, share = total(shares, passes), openShare = total(shares, open);
  const kb = weather ? monthlyFactor(weather.direct, day) : 1, kd = weather ? monthlyFactor(weather.diffuse, day) : 1;
  const out = [];
  for (let minutes = 0; minutes <= 1440; minutes += step) {
    const p = sunPosition(new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, minutes), place.lat, place.lon);
    const c = clearSky(p.el, day);
    const at = (through, sky) => (p.el > 0 ? onPlane(c.dni * kb, c.dhi * kd, p.az, p.el, day, plane, through, sky) : { direct: 0, diffuse: 0 });
    const got = at(p.el > 0 ? passes[M.cellAt(grid, p.az, p.el)] : 0, share), free = at(1, openShare);
    const back = p.el > 0 ? reflected(c.dni * kb, c.dhi * kd, p.az, p.el, view, passes, albedo) : 0;
    const openBack = p.el > 0 ? openGround(c.dni * kb, c.dhi * kd, p.el, view, albedo) : 0;
    out.push({ minutes, ...got, reflected: back, free: free.direct + free.diffuse + openBack });
  }
  return out;
}

/** Sums of daily values per calendar month. */
export function perMonth(values, year) {
  const start = Date.UTC(year, 0, 1), out = new Array(12).fill(0);
  values.forEach((v, d) => { out[new Date(start + d * 86400000).getUTCMonth()] += v; });
  return out;
}
