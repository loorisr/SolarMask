// Direct and diffuse solar radiation reaching a window (or any tilted plane) through a solar mask.
//
//   direct   sunbeam x cosine of incidence x what the mask lets through in the direction of the sun
//   diffuse  sky light, Hay-Davies model: a bright part around the sun, treated like the beam, and an
//            even part from the rest of the sky, weighted by the share of sky the plane really sees
//
// Light reflected by the ground and by buildings is not included. Irradiance in W/m2, energy in kWh/m2.

import { sunPosition } from './solar.js';
import * as M from './mask.js';

const RAD = Math.PI / 180;
const SOLAR_CONSTANT = 1361;
const TURBIDITY = 3; // Linke turbidity of clean, temperate air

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

const open = new Float64Array(M.CODES).fill(1);
const total = (shares, passes) => shares.reduce((s, v, k) => s + v * passes[k], 0);

/**
 * Energy per day of the year in kWh/m2: direct and diffuse behind the mask, `openDirect` and
 * `openDiffuse` without any obstacle, `unseen` the extra if directions not photographed were open sky.
 */
export function yearEnergy({ grid, sun, irradiance, plane, passesOn }) {
  const out = Object.fromEntries(['direct', 'diffuse', 'openDirect', 'openDiffuse', 'unseen'].map((k) => [k, new Float32Array(sun.days)]));
  const shares = skyShares(grid, plane), openShare = total(shares, open), k = M.SLOT / 60 / 1000;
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
      if (unseen > 0) {
        const more = onPlane(dni, dhi, az, el, d, plane, cell === M.UNSEEN ? unseen : 0, shares[M.UNSEEN] * unseen);
        out.unseen[d] += (more.direct + more.diffuse) * k;
      }
    }
  }
  return out;
}

/** Irradiance through one local day, every `step` minutes: [{minutes, direct, diffuse, free}]. */
export function dayProfile({ grid, date, day, place, plane, weather, passes, step = 10 }) {
  const shares = skyShares(grid, plane), share = total(shares, passes), openShare = total(shares, open);
  const kb = weather ? monthlyFactor(weather.direct, day) : 1, kd = weather ? monthlyFactor(weather.diffuse, day) : 1;
  const out = [];
  for (let minutes = 0; minutes <= 1440; minutes += step) {
    const p = sunPosition(new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, minutes), place.lat, place.lon);
    const c = clearSky(p.el, day);
    const at = (through, sky) => (p.el > 0 ? onPlane(c.dni * kb, c.dhi * kd, p.az, p.el, day, plane, through, sky) : { direct: 0, diffuse: 0 });
    const got = at(p.el > 0 ? passes[M.cellAt(grid, p.az, p.el)] : 0, share), free = at(1, openShare);
    out.push({ minutes, ...got, free: free.direct + free.diffuse });
  }
  return out;
}

/** Sums of daily values per calendar month. */
export function perMonth(values, year) {
  const start = Date.UTC(year, 0, 1), out = new Array(12).fill(0);
  values.forEach((v, d) => { out[new Date(start + d * 86400000).getUTCMonth()] += v; });
  return out;
}
