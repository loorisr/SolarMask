import test from 'node:test';
import assert from 'node:assert/strict';
import { readExif, levelFromGravity, timeFromName } from '../js/exif.js';
import { cameraAxes, PoseTracker } from '../js/sensors.js';
import { axes, poseFromAxes, projector } from '../js/camera.js';
import { angleDiff } from '../js/solar.js';
import { exifBlock } from './exif-writer.mjs';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b}, got ${a}`);
const buffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);

/** What an iPhone's accelerometer reads for a pose; portrait or landscape (device top to the left). */
export function gravityFor(pose, portrait) {
  const { f, r, u } = axes(pose), down = (v) => -v[2];
  return portrait ? [down(r), down(u), -down(f)] : [down(u), -down(r), -down(f)];
}

test('position, heading, focal length and time are read', () => {
  const m = readExif(buffer(Buffer.concat([Buffer.from([0xff, 0xd8]), exifBlock({
    lat: -33.8568, lon: 151.2153, heading: 123.4, headingRef: 'M', focal35: 26, takenAt: '2026:06:21 14:30:00', elevationAngle: 12.5,
  })])));
  near(m.lat, -33.8568, 1e-5); near(m.lon, 151.2153, 1e-5); near(m.heading, 123.4, 0.01);
  assert.equal(m.headingRef, 'M'); assert.equal(m.focal35, 26); near(m.elevationAngle, 12.5, 1e-4);
  assert.equal(m.takenAt.toISOString(), '2026-06-21T13:30:00.000Z');
  assert.equal(m.gravity, null);
});

test('files without metadata give nulls', () => {
  const m = readExif(new Uint8Array(200).buffer);
  assert.ok(Object.values(m).every((v) => v === null));
});

test('iPhone gravity vector gives pitch and roll in portrait and landscape', () => {
  for (const pose of [{ yaw: 10, pitch: 0, roll: 0 }, { yaw: 10, pitch: 25, roll: -6 }, { yaw: 10, pitch: -30, roll: 12 }]) {
    for (const portrait of [true, false]) {
      const { gravity } = readExif(buffer(exifBlock({ gravity: gravityFor(pose, portrait), takenAt: '2026:06:21 14:30:00' })));
      const got = levelFromGravity(gravity, portrait ? 3 : 4, portrait ? 4 : 3);
      near(got.pitch, pose.pitch, 0.01); near(got.roll, pose.roll, 0.01);
      const flipped = levelFromGravity(portrait ? [-gravity[0], -gravity[1], gravity[2]] : [-gravity[0], -gravity[1], gravity[2]], portrait ? 3 : 4, portrait ? 4 : 3);
      near(flipped.pitch, pose.pitch, 0.01); near(flipped.roll, pose.roll, 0.01); // phone held the other way up
    }
  }
});

test('gravity signs match real iPhone files', () => {
  // Vectors published for an iPhone 8 Plus held upright and an iPhone 16 Pro Max aimed down at something.
  near(levelFromGravity([0.0043, -1.0046, -0.0202], 3024, 4032).pitch, -1.2, 0.1);
  near(levelFromGravity([0.0024, -0.5096, -0.8553], 6048, 8064).pitch, -59.2, 0.1);
});

test('panorama metadata gives field of view, heading and horizon', () => {
  const xmp = '<rdf GPano:ProjectionType="equirectangular" GPano:PoseHeadingDegrees="210.5" GPano:FullPanoWidthPixels="8000" '
    + 'GPano:FullPanoHeightPixels="4000" GPano:CroppedAreaImageWidthPixels="4000" GPano:CroppedAreaImageHeightPixels="1000" GPano:CroppedAreaTopPixels="1300"/>';
  const { pano } = readExif(buffer(Buffer.from(xmp)));
  assert.deepEqual([pano.type, pano.hfov, pano.heading], ['sphere', 180, 210.5]);
  near(pano.pitch, 9, 1e-9);
  near(projector({ yaw: 0, pitch: 9, roll: 0 }, pano, 4000, 1000).toPixel(0, 0).y, 700, 1e-6); // row 2000 of 4000 is the horizon
});

test('capture time from file names', () => {
  assert.equal(timeFromName('PXL_20260621_101530123.jpg').toISOString(), '2026-06-21T10:15:30.000Z');
  assert.equal(+timeFromName('IMG_20260621_121530.jpg'), +new Date(2026, 5, 21, 12, 15, 30));
  assert.equal(timeFromName('IMG_0051.HEIC'), null);
});

test('sensor angles become camera poses', () => {
  const pose = (...a) => { const { forward, up } = cameraAxes(...a); return poseFromAxes(forward, up); };
  let p = pose(0, 90, 0, 0); // upright in portrait, screen facing south: the camera looks north
  near(angleDiff(p.yaw, 0), 0, 1e-6); near(p.pitch, 0, 1e-6); near(p.roll, 0, 1e-6);
  p = pose(270, 110, 0, 0); // looking east, tilted back by 20 degrees
  near(p.yaw, 90, 1e-6); near(p.pitch, 20, 1e-6);
  p = pose(90, 0, -90, 90); // landscape, top of the phone to the left
  near(p.pitch, 0, 1e-6); near(p.roll, 0, 1e-6);
  p = pose(90, 0, -110, 90);
  near(Math.abs(p.pitch), 20, 1e-6);
});

test('tracker: Android absolute heading, iOS compass offset, and no compass', () => {
  const android = new PoseTracker();
  android.add({ alpha: 200, beta: 95, gamma: 0, absolute: true }, 0, 0);
  near(android.pose().yaw, 160, 1e-6); near(android.pose().pitch, 5, 1e-6);
  const ios = new PoseTracker();
  for (let i = 0; i < 200; i++) ios.add({ alpha: 30, beta: 95, gamma: 0, webkitCompassHeading: 160, webkitCompassAccuracy: 10 }, 0, i * 16);
  near(ios.pose().yaw, 160, 1e-6);
  const blind = new PoseTracker();
  blind.add({ alpha: 30, beta: 95, gamma: 0, absolute: false }, 0, 0);
  assert.equal(blind.pose().yaw, null); near(blind.pose().pitch, 5, 1e-6);
});
