// Run with: node --test "tests/*.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sunPosition, angleDiff, bearing } from '../js/solar.js';
import { declination } from '../js/geomag.js';
import * as cam from '../js/camera.js';
import { detectSky } from '../js/sky.js';
import { estimateLevel } from '../js/level.js';
import * as mask from '../js/mask.js';
import { renderScene, sceneIsSky } from './scene.mjs';

const reference = JSON.parse(readFileSync(new URL('./reference.json', import.meta.url)));
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b}, got ${a}`);
const nearAngle = (a, b, tol, msg) => assert.ok(Math.abs(angleDiff(a, b)) <= tol, `${msg ?? ''} expected ${b}, got ${a}`);

test('sun position agrees with the NREL SPA reference (pvlib)', () => {
  for (const [t, lat, lon, az, el] of reference.sun) {
    const p = sunPosition(new Date(t), lat, lon);
    near(p.el, el, 0.03, `${t} elevation`);
    near(angleDiff(p.az, az) * Math.cos((el * Math.PI) / 180), 0, 0.03, `${t} azimuth`);
  }
});

test('magnetic declination agrees with the official WMM2025 test values', () => {
  for (const [year, lat, lon, expected] of reference.declination) {
    const date = new Date(Date.UTC(Math.floor(year), Math.round((year % 1) * 12), 1));
    nearAngle(declination(lat, lon, date), expected, 0.02, `${year} ${lat},${lon}`);
  }
});

test('bearing between landmarks', () => {
  const b = bearing({ lat: 48.8584, lon: 2.2945 }, { lat: 48.8867, lon: 2.3431 }); // Eiffel Tower to Sacré-Coeur
  near(b.az, 48.5, 0.3);
  near(b.distance, 4740, 30);
});

const POSES = [{ yaw: 0, pitch: 0, roll: 0 }, { yaw: 200, pitch: 18, roll: -4 }, { yaw: 355, pitch: -12, roll: 9 }];
const LENSES = [{ type: 'flat', hfov: 68 }, { type: 'pano', hfov: 170 }, { type: 'sphere', hfov: 200 }];

test('pixels and directions round-trip for photos and panoramas', () => {
  for (const pose of POSES) {
    for (const lens of LENSES) {
      const p = cam.projector(pose, lens, 800, 600);
      for (const [x, y] of [[400, 300], [10, 20], [790, 100], [350, 590]]) {
        const s = p.toSky(x, y), q = p.toPixel(s.az, s.el);
        near(q.x, x, 1e-6); near(q.y, y, 1e-6);
      }
    }
  }
});

test('orientation conventions: right is clockwise, up is up, clockwise roll lifts the left of the scene', () => {
  const level = cam.projector({ yaw: 90, pitch: 0, roll: 0 }, LENSES[0], 800, 600);
  assert.ok(level.toSky(700, 300).az > 90);
  assert.ok(level.toSky(400, 100).el > 0);
  const rolled = cam.projector({ yaw: 90, pitch: 0, roll: 10 }, LENSES[0], 800, 600);
  assert.ok(rolled.toSky(700, 300).el < 0); // camera turned clockwise: its right side points down
});

test('axes and pose are inverse of each other', () => {
  for (const pose of POSES) {
    const { f, u } = cam.axes(pose), back = cam.poseFromAxes(f, u);
    nearAngle(back.yaw, pose.yaw, 1e-6); near(back.pitch, pose.pitch, 1e-6); near(back.roll, pose.roll, 1e-6);
  }
});

test('aiming a pixel at a known direction', () => {
  for (const pose of POSES) {
    for (const lens of LENSES) {
      const s = cam.projector(pose, lens, 800, 600).toSky(620, 140);
      const start = { yaw: pose.yaw + 25, pitch: pose.pitch - 7, roll: pose.roll };
      const got = cam.aimPixel(start, lens, 800, 600, 620, 140, s.az, s.el);
      nearAngle(got.yaw, pose.yaw, 1e-3); near(got.pitch, pose.pitch, 1e-3);
      const headingOnly = cam.aimPixel({ ...pose, yaw: 0 }, lens, 800, 600, 620, 140, s.az);
      nearAngle(headingOnly.yaw, pose.yaw, 1e-6); near(headingOnly.pitch, pose.pitch, 1e-9);
    }
  }
});

test('levelling from two traced verticals', () => {
  for (const pose of POSES) {
    const lens = LENSES[0], p = cam.projector(pose, lens, 800, 600);
    const line = (az) => { const a = p.toPixel(az, pose.pitch - 10), b = p.toPixel(az, pose.pitch + 12); return [a.x, a.y, b.x, b.y]; };
    const got = cam.levelFromLines(line(pose.yaw - 20), line(pose.yaw + 17), lens, 800, 600);
    near(got.pitch, pose.pitch, 1e-6); near(got.roll, pose.roll, 1e-6);
    near(cam.rollFromLine(line(pose.yaw + 5), pose, lens, 800, 600), pose.roll, 0.1);
  }
});

test('field of view from a 35 mm equivalent focal length', () => {
  near(cam.hfovFrom35mm(26, 4032, 3024), 67.3, 0.2);
  near(cam.hfovFrom35mm(26, 3024, 4032), 53.0, 0.3);
});

const W = 640, H = 480;
const shots = [
  { pose: { yaw: 146, pitch: 20, roll: 2 }, lens: { type: 'flat', hfov: 67.3 } },
  { pose: { yaw: 190, pitch: 25, roll: -3 }, lens: { type: 'flat', hfov: 67.3 } },
  { pose: { yaw: 236, pitch: 18, roll: 1 }, lens: { type: 'flat', hfov: 67.3 } },
].map((s) => ({ ...s, rgba: renderScene(s.pose, s.lens, W, H) }));

test('tilt is recovered from the vertical edges of the picture', () => {
  for (const s of shots) {
    const got = estimateLevel(s.rgba, W, H, s.lens);
    assert.ok(got && got.confidence > 0.3, `confidence ${got?.confidence}`);
    near(got.pitch, s.pose.pitch, 1, 'pitch'); near(got.roll, s.pose.roll, 0.6, 'roll');
  }
});

const CLOSED = mask.transmission(0, 48);
const photos = shots.map((s) => ({ ...s, width: W, height: H, mask: detectSky(s.rgba, W, H) }));
const grid = mask.buildGrid(photos);

test('three photos reproduce the known mask', () => {
  let seen = 0, wrong = 0;
  for (let az = 100.25; az < 270; az += 0.5) {
    for (let el = 0.25; el < 40; el += 0.5) {
      const cell = mask.cellAt(grid, az, el);
      if (cell === mask.UNSEEN) continue;
      seen++;
      if ((cell === mask.SKY) !== sceneIsSky(az, el)) wrong++;
    }
  }
  assert.ok(seen > 20000, `cells seen: ${seen}`);
  assert.ok(wrong / seen < 0.015, `wrong cells: ${((100 * wrong) / seen).toFixed(2)} %`);
});

test('limits follow rooftops and the window frame', () => {
  const l = mask.limits(grid, CLOSED);
  near(l[130].lower, 31, 1); near(l[165].lower, 12, 1); near(l[190].lower, 23, 1); near(l[154].lower, 4, 1);
  assert.deepEqual([l[0].lower, l[0].upper], [90, 90]);
  assert.equal(mask.limits(grid, mask.transmission(0, 48, { unseenIsSky: true }))[0].lower, 0);
});

test('hours of sun match the ones computed from the exact scene', () => {
  const lat = 48.8566, lon = 2.3522;
  const exact = new Uint8Array(mask.COLS * mask.ROWS);
  for (let r = 0; r < mask.ROWS; r++) for (let c = 0; c < mask.COLS; c++) {
    exact[r * mask.COLS + c] = sceneIsSky((c + 0.5) * mask.STEP, (r + 0.5) * mask.STEP) ? mask.SKY : mask.OBSTACLE;
  }
  const sun = mask.yearSun(lat, lon, 2026);
  const got = mask.monthly(mask.analyseYear(grid, sun, () => CLOSED));
  const want = mask.monthly(mask.analyseYear(exact, sun, () => CLOSED));
  for (const m of [0, 1, 2, 8, 9, 10, 11]) near(got[m].direct, want[m].direct, 0.25, `month ${m + 1}`);
  near(got[5].possible, 16.1, 0.15, 'June daylight in Paris');
  near(got[11].possible, 8.3, 0.15, 'December daylight in Paris');
  const day = mask.analyseDay(grid, new Date(2026, 11, 21), lat, lon, CLOSED);
  assert.ok(day.intervals.length >= 1 && day.minutes > 60);
});
