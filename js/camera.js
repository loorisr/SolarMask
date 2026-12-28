// Geometry between photo pixels and directions in the sky.
//
// World frame: x east, y north, z up. A pose is {yaw, pitch, roll} in degrees:
//   yaw   true heading of the optical axis, clockwise from north
//   pitch elevation of the optical axis, up positive
//   roll  clockwise tilt of the camera as seen from behind it
// A lens is {type, hfov} with hfov the angle covered by the image width. Types:
//   flat    ordinary photo (pinhole projection)
//   pano    phone panorama (cylinder with a vertical axis); pitch is the elevation of the middle row
//   sphere  photo sphere or equirectangular panorama; pitch as for pano

import { mod360, angleDiff } from './solar.js';

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const FULL_FRAME_DIAGONAL = 43.2666;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export function direction(az, el) {
  const a = az * RAD, e = el * RAD;
  return [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)];
}

/** Focal length in pixels for an image of the given width. */
export function focalPx(lens, width) {
  return lens.type === 'flat' ? width / 2 / Math.tan((lens.hfov / 2) * RAD) : width / (lens.hfov * RAD);
}

/**
 * Horizontal field of view of a normal photo from its 35 mm equivalent focal length.
 * The equivalence is defined on the diagonal of the uncropped frame. Phone sensors are 4:3, so 16:9 or
 * square photos are crops of a 4:3 frame; a 3:2 photo comes from a real camera and is used as is.
 */
export function hfovFrom35mm(f35, width, height) {
  const long = Math.max(width, height), short = Math.min(width, height), ratio = long / short;
  const diagonal = ratio > 1.45 && ratio < 1.55 ? Math.hypot(width, height) : 1.25 * Math.max(long, (short * 4) / 3);
  const f = (f35 / FULL_FRAME_DIAGONAL) * diagonal;
  return 2 * Math.atan(width / 2 / f) * DEG;
}

/** Sweep angle of a phone panorama shot in portrait with the given 35 mm equivalent lens. */
export function panoHfovFrom35mm(f35, width, height) {
  const f = (height * f35) / (FULL_FRAME_DIAGONAL * 0.8); // the image height is the long side of a 4:3 sensor
  return Math.min(360, (width / f) * DEG);
}

/** Orthonormal camera axes in world coordinates. */
export function axes({ yaw, pitch, roll }) {
  const y = yaw * RAD, p = pitch * RAD, r = roll * RAD;
  const f = [Math.sin(y) * Math.cos(p), Math.cos(y) * Math.cos(p), Math.sin(p)];
  const r0 = [Math.cos(y), -Math.sin(y), 0];
  const u0 = [-Math.sin(y) * Math.sin(p), -Math.cos(y) * Math.sin(p), Math.cos(p)];
  return {
    f,
    r: r0.map((v, i) => Math.cos(r) * v - Math.sin(r) * u0[i]),
    u: r0.map((v, i) => Math.sin(r) * v + Math.cos(r) * u0[i]),
  };
}

/** Pose from a forward and an up vector (they need not be perfectly orthogonal). */
export function poseFromAxes(forward, up) {
  const f = norm(forward);
  const r = norm(cross(f, up));
  const u = cross(r, f);
  const yaw = Math.atan2(f[0], f[1]);
  const r0 = [Math.cos(yaw), -Math.sin(yaw), 0];
  const u0 = cross(r0, f);
  return {
    yaw: mod360(yaw * DEG),
    pitch: Math.asin(Math.max(-1, Math.min(1, f[2]))) * DEG,
    roll: Math.atan2(-dot(r, u0), dot(r, r0)) * DEG,
  };
}

/** Build a projector for a photo of width x height pixels. */
export function projector(pose, lens, width, height) {
  const F = focalPx(lens, width);
  const cx = width / 2, cy = height / 2;
  const cosR = Math.cos(pose.roll * RAD), sinR = Math.sin(pose.roll * RAD);

  if (lens.type !== 'flat') {
    const rows = lens.type === 'pano'
      ? { of: (el) => F * Math.tan(el * RAD), el: (y) => Math.atan(y / F) * DEG }
      : { of: (el) => F * el * RAD, el: (y) => Math.max(-90, Math.min(90, (y / F) * DEG)) };
    const horizon = rows.of(pose.pitch); // pixels between image centre and horizon
    return {
      toSky(px, py) {
        const dx = px - cx, dy = cy - py;
        const x = dx * cosR + dy * sinR, y = -dx * sinR + dy * cosR;
        return { az: mod360(pose.yaw + (x / F) * DEG), el: rows.el(y + horizon) };
      },
      toPixel(az, el) {
        if (Math.abs(el) > 89) return null;
        const x = angleDiff(az, pose.yaw) * RAD * F;
        const y = rows.of(el) - horizon;
        return { x: cx + x * cosR - y * sinR, y: cy - (x * sinR + y * cosR), off: Math.abs(angleDiff(az, pose.yaw)) };
      },
    };
  }

  const { f, r, u } = axes(pose);
  return {
    toSky(px, py) {
      const a = (px - cx) / F, b = (cy - py) / F;
      const d = norm([f[0] + a * r[0] + b * u[0], f[1] + a * r[1] + b * u[1], f[2] + a * r[2] + b * u[2]]);
      return { az: mod360(Math.atan2(d[0], d[1]) * DEG), el: Math.asin(d[2]) * DEG };
    },
    /** Pixel for a direction, or null behind the camera. `off` = degrees from the optical axis. */
    toPixel(az, el) {
      const d = direction(az, el);
      const depth = dot(d, f);
      if (depth < 0.02) return null;
      return { x: cx + (F * dot(d, r)) / depth, y: cy - (F * dot(d, u)) / depth, off: Math.acos(Math.min(1, depth)) * DEG };
    },
  };
}

/**
 * Pose that puts the direction (az, el) under pixel (px, py), keeping the roll.
 * With el == null only the heading changes.
 */
export function aimPixel(pose, lens, width, height, px, py, az, el = null) {
  let pitch = pose.pitch;
  if (el != null) {
    const elevationAt = (p) => projector({ yaw: 0, pitch: p, roll: pose.roll }, lens, width, height).toSky(px, py).el;
    let lo = -80, hi = 80;
    // Elevation of a pixel grows with pitch over the useful range; look near the current pose first.
    if (elevationAt(pose.pitch - 25) < el && elevationAt(pose.pitch + 25) > el) {
      lo = pose.pitch - 25; hi = pose.pitch + 25;
    }
    for (let i = 0; i < 40; i++) {
      pitch = (lo + hi) / 2;
      if (elevationAt(pitch) < el) lo = pitch; else hi = pitch;
    }
  }
  const at = projector({ yaw: 0, pitch, roll: pose.roll }, lens, width, height).toSky(px, py);
  return { yaw: mod360(az - at.az), pitch, roll: pose.roll };
}

/** Pitch and roll from a vector (right, up, forward) in camera axes known to be vertical in the world. */
export function levelFromVertical(v) {
  const n = norm(v[1] < 0 ? v.map((c) => -c) : v);
  return { pitch: Math.asin(n[2]) * DEG, roll: Math.atan2(-n[0], n[1]) * DEG };
}

/**
 * Pitch and roll from two traced lines that are vertical in reality (window frame, building corners).
 * Each line is [x1, y1, x2, y2] in pixels. Returns null when the lines cannot define a vertical.
 */
export function levelFromLines(lineA, lineB, lens, width, height) {
  if (lens.type !== 'flat') return null;
  const F = focalPx(lens, width);
  const plane = ([x1, y1, x2, y2]) => norm(cross(
    [x1 - width / 2, height / 2 - y1, F], [x2 - width / 2, height / 2 - y2, F]));
  const v = cross(plane(lineA), plane(lineB));
  if (Math.hypot(...v) < 0.03) return null; // nearly the same line
  const level = levelFromVertical(v);
  return Math.abs(level.pitch) > 75 || Math.abs(level.roll) > 60 ? null : level;
}

/** Same as levelFromLines for a single line: only the roll can be recovered; pitch is kept. */
export function rollFromLine([x1, y1, x2, y2], pose, lens, width, height) {
  const F = focalPx(lens, width);
  const n = norm(cross([x1 - width / 2, height / 2 - y1, F], [x2 - width / 2, height / 2 - y2, F]));
  let best = pose.roll, bestErr = Infinity;
  for (let roll = -45; roll <= 45; roll += 0.05) {
    const v = [-Math.sin(roll * RAD) * Math.cos(pose.pitch * RAD), Math.cos(roll * RAD) * Math.cos(pose.pitch * RAD), Math.sin(pose.pitch * RAD)];
    const err = Math.abs(dot(n, v));
    if (err < bestErr) { bestErr = err; best = roll; }
  }
  return best;
}
