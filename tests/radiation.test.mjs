import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../js/mask.js';
import * as R from '../js/radiation.js';
import { weatherFactors } from '../js/weather.js';

const reference = JSON.parse(readFileSync(new URL('./reference.json', import.meta.url)));
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b}, got ${a}`);
const sum = (a) => a.reduce((s, v) => s + v, 0);
const PARIS = { lat: 48.9, lon: 2.4 };
const filled = (code) => new Uint8Array(M.COLS * M.ROWS).fill(code);
const sun = M.yearSun(PARIS.lat, PARIS.lon, 2026);
const clear = R.yearIrradiance(sun, null);
const year = (grid, { facing = 180, tilt = 90, irradiance = clear, ...options } = {}) =>
  R.yearEnergy({ grid, sun, irradiance, plane: { facing, tilt }, passesOn: (d) => M.transmission(d, PARIS.lat, options) });

test('direct and diffuse on a tilted plane agree with pvlib (Hay-Davies)', () => {
  for (const [dni, dhi, az, el, day, tilt, facing, direct, diffuse] of reference.transposition) {
    const share = (1 + Math.cos((tilt * Math.PI) / 180)) / 2;
    const got = R.onPlane(dni, dhi, az, el, day, { tilt, facing }, 1, share);
    near(got.direct, direct, 0.01); near(got.diffuse, diffuse, 0.01);
  }
});

test('share of sky seen by a plane', () => {
  near(sum(R.skyShares(filled(M.SKY), { tilt: 90, facing: 130 })), 0.5, 1e-3);
  near(sum(R.skyShares(filled(M.SKY), { tilt: 0, facing: 0 })), 1, 1e-3);
  const half = filled(M.SKY);
  for (let i = 0; i < half.length; i++) if (i % M.COLS >= M.COLS / 2) half[i] = M.OBSTACLE; // west half blocked
  near(R.skyShares(half, { tilt: 90, facing: 180 })[M.SKY], 0.25, 1e-3);
});

test('clear-sky irradiance is realistic', () => {
  const noon = R.clearSky(60, 172);
  near(noon.dni, 900, 50); near(noon.dhi, 105, 15);
  assert.deepEqual(R.clearSky(-1, 0), { dni: 0, dhi: 0 });
});

test('average weather restores the measured yearly radiation', () => {
  const w = weatherFactors(reference.power, PARIS.lat, PARIS.lon), irradiance = R.yearIrradiance(sun, w);
  const p = reference.power.properties.parameter, kwh = (a) => sum(a) * M.SLOT / 60000;
  near(kwh(irradiance.dni), p.ALLSKY_SFC_SW_DNI.ANN * 365.25, 15); near(kwh(irradiance.dhi), p.ALLSKY_SFC_SW_DIFF.ANN * 365.25, 8);
  assert.throws(() => weatherFactors({ properties: { parameter: {} } }, 0, 0), /No radiation data/);
});

test('obstacles, glass and orientation change the energy as they should', () => {
  const open = year(filled(M.SKY)), blocked = year(filled(M.OBSTACLE)), glass = year(filled(M.GLASS), { glass: 0.6 });
  assert.equal(sum(blocked.direct) + sum(blocked.diffuse), 0);
  near(sum(open.direct), sum(open.openDirect), 1e-3); near(sum(open.diffuse), sum(open.openDiffuse), 1e-3);
  near(sum(glass.direct) / sum(open.direct), 0.6, 1e-3); near(sum(glass.diffuse) / sum(open.diffuse), 0.6, 1e-3);
  const north = year(filled(M.SKY), { facing: 0 });
  assert.ok(sum(north.direct) < 0.12 * sum(open.direct));
  near(sum(year(filled(M.SKY), { facing: 90 }).direct) / sum(year(filled(M.SKY), { facing: 270 }).direct), 1, 0.03);
});

test('unseen directions: nothing by default, their potential reported, all of it when opened', () => {
  const open = year(filled(M.SKY)), closed = year(filled(M.UNSEEN)), opened = year(filled(M.UNSEEN), { unseenIsSky: true });
  assert.equal(sum(closed.direct), 0);
  near(sum(closed.unseen), sum(open.direct) + sum(open.diffuse), 0.5);
  near(sum(opened.direct), sum(open.direct), 1e-3); assert.equal(sum(opened.unseen), 0);
});

test('day profile adds up to the day in the yearly table', () => {
  const day = 100, date = new Date(2026, 0, 1 + day), plane = { facing: 200, tilt: 90 };
  const passes = M.transmission(day, PARIS.lat), e = year(filled(M.SKY), plane);
  const p = R.dayProfile({ grid: filled(M.SKY), date, day, place: PARIS, plane, weather: null, passes });
  near(sum(p.map((q) => q.direct)) / 6000, e.direct[day], 0.03); near(sum(p.map((q) => q.diffuse)) / 6000, e.diffuse[day], 0.02);
});

test('deciduous trees follow the seasons of each hemisphere', () => {
  const at = (day, lat) => M.transmission(day, lat)[M.TREE];
  near(at(15, 48), M.TREE_BARE, 1e-9); near(at(195, 48), M.TREE_IN_LEAF, 1e-9); near(at(364, 48), M.TREE_BARE, 1e-9);
  near(at(15, -34), M.TREE_IN_LEAF, 1e-9); near(at(195, -34), M.TREE_BARE, 1e-9);
  for (let d = 1; d < 366; d++) for (const lat of [48, -34]) near(at(d, lat), at(d - 1, lat), 0.012, `jump on day ${d}`);
});

test('filtered sun is counted apart from direct sun', () => {
  const glass = M.analyseYear(filled(M.GLASS), sun, (d) => M.transmission(d, PARIS.lat, { glass: 0.7 }));
  assert.equal(sum(glass.direct), 0); near(sum(glass.filtered), sum(glass.possible), 1e-2);
  const day = M.analyseDay(filled(M.GLASS), new Date(2026, 5, 21), PARIS.lat, PARIS.lon, M.transmission(171, PARIS.lat));
  assert.equal(day.minutes, 0); assert.equal(day.filtered.length, 1); assert.ok(day.filteredMinutes > 900);
  const tree = M.analyseYear(filled(M.TREE), sun, (d) => M.transmission(d, PARIS.lat));
  assert.equal(tree.filtered[195], 0); assert.ok(tree.filtered[15] > 8);
});

// ---------------------------------------------------------------- reflected light

const ring = (height) => filled(M.SKY).map((_, i) => ((Math.floor(i / M.COLS) + 0.5) * M.STEP < height ? M.OBSTACLE : M.SKY));
const CLOSED = [0, 1, 0, 0.7, 0.4], HALF = { ground: 0.2, facades: 0.3 };

test('ground reflection in the open is albedo x global radiation x view of the ground', () => {
  for (const [tilt, share] of [[90, 0.5], [60, 0.25], [0, 0]]) {
    const view = R.surroundings(filled(M.SKY), { tilt, facing: 180 });
    near(R.reflected(700, 120, 200, 40, view, CLOSED, HALF), 0.2 * share * (700 * Math.sin(40 * Math.PI / 180) + 120), 1e-6);
  }
});

test('surroundings shade the ground as much as they hide the sky', () => {
  for (const h of [0, 30, 60]) {
    near(R.surroundings(ring(h), { tilt: 90, facing: 45 }).openness[M.SKY], 1 - Math.sin(h * Math.PI / 180) ** 2, 1e-3);
  }
  const unseen = R.surroundings(filled(M.UNSEEN), { tilt: 90, facing: 0 });
  near(unseen.openness[M.SKY], 1, 1e-9);
});

test('light from the buildings matches a cell by cell sum', () => {
  const grid = ring(35), plane = { tilt: 90, facing: 20 }, view = R.surroundings(grid, plane), [dni, dhi, az, el] = [600, 90, 190.5, 33];
  let sum = 0;
  for (let r = 0; r < M.ROWS; r++) for (let c = 0; c < M.COLS; c++) {
    const a = (c + 0.5) * M.STEP, e = (r + 0.5) * M.STEP, cos = R.incidence(a, e, plane);
    if (cos <= 0 || grid[r * M.COLS + c] !== M.OBSTACLE) continue;
    const wall = dhi / 2 + dni * Math.max(0, R.incidence(az, el, { tilt: 90, facing: a + 180 }));
    sum += wall * cos * Math.cos(e * Math.PI / 180) * (M.STEP * Math.PI / 180) ** 2 / Math.PI;
  }
  const open = 1 - Math.sin(35 * Math.PI / 180) ** 2;
  near(R.reflected(dni, dhi, az, el, view, CLOSED, { ground: 0, facades: 0.3 }), 0.3 * open * sum, 0.05);
});

test('sunlit buildings help a north window more than a south one, and glass reflects less', () => {
  const run = (grid, facing) => sum(R.yearEnergy({ grid, sun, irradiance: clear, plane: { facing, tilt: 90 }, passesOn: () => CLOSED, albedo: { ground: 0, facades: 0.2 } }).reflected);
  assert.ok(run(ring(30), 0) > 1.5 * run(ring(30), 180));
  const glass = ring(30).map((v) => (v === M.OBSTACLE ? M.GLASS : v));
  assert.ok(run(glass, 0) < 0.5 * run(ring(30), 0));
});

test('no albedo, no reflected light', () => {
  const e = year(ring(30));
  assert.equal(sum(e.reflected), 0); assert.equal(sum(e.openReflected), 0);
});
