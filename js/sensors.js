// Camera pose from the phone's orientation events.

import { poseFromAxes } from './camera.js';
import { mod360, angleDiff } from './solar.js';

const RAD = Math.PI / 180, DEG = 180 / Math.PI;

/**
 * Forward and up vectors of the rear camera image, from W3C alpha/beta/gamma (degrees) and the
 * screen rotation. Frame: x east, y north, z up when alpha is absolute.
 */
export function cameraAxes(alpha, beta, gamma, screenAngle) {
  const a = alpha * RAD, b = beta * RAD, g = gamma * RAD;
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cg = Math.cos(g), sg = Math.sin(g);
  // Columns of Rz(alpha) Rx(beta) Ry(gamma): device axes in the world.
  const x = [ca * cg - sa * sb * sg, sa * cg + ca * sb * sg, -cb * sg];
  const y = [-sa * cb, ca * cb, sb];
  const z = [ca * sg + sa * sb * cg, sa * sg - ca * sb * cg, cb * cg];
  const s = Math.sin(screenAngle * RAD), c = Math.cos(screenAngle * RAD);
  return { forward: z.map((v) => -v), up: y.map((v, i) => c * v + s * x[i]), top: y };
}

const heading = (v) => mod360(Math.atan2(v[0], v[1]) * DEG);

/** Smooths orientation events into a pose {yaw, pitch, roll}; yaw is magnetic and null without a compass. */
export class PoseTracker {
  constructor() { this.forward = null; this.up = null; this.offset = null; this.accuracy = null; this.time = 0; }

  add(event, screenAngle, now = performance.now()) {
    if (event.beta == null || event.gamma == null) return;
    const { forward, up, top } = cameraAxes(event.alpha ?? 0, event.beta, event.gamma, screenAngle);
    if (event.webkitCompassHeading != null && event.webkitCompassHeading >= 0) {
      // iOS: alpha starts anywhere, so track its offset from the compass. The compass gives the heading
      // of the phone's top, or of the rear camera when the phone is held upright in portrait.
      const reference = Math.abs(top[2]) < Math.abs(forward[2]) + 0.05 || Math.abs(top[2]) < 0.5 ? top : forward;
      if (Math.hypot(reference[0], reference[1]) > 0.5) {
        const offset = angleDiff(event.webkitCompassHeading, heading(reference));
        const k = this.offset == null ? 1 : 0.05;
        this.offset = angleDiff((this.offset ?? 0) + k * angleDiff(offset, this.offset ?? 0), 0);
      }
      this.accuracy = event.webkitCompassAccuracy;
    } else if (event.absolute && event.alpha != null) {
      this.offset = 0;
    }
    const k = this.forward ? 1 - Math.exp(-(now - this.time) / 150) : 1;
    this.time = now;
    const mix = (old, v) => (old ? old.map((o, i) => o + k * (v[i] - o)) : v);
    this.forward = mix(this.forward, forward);
    this.up = mix(this.up, up);
  }

  pose() {
    if (!this.forward) return null;
    const p = poseFromAxes(this.forward, this.up);
    return { ...p, yaw: this.offset == null ? null : mod360(p.yaw + this.offset) };
  }
}
