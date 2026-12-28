// The photo with its overlays: direction grid and sun paths, sky/obstacle tint, tool markers.

import { projector } from './camera.js';
import { PIXEL } from './mask.js';
import { compass, sunPath, referenceDays, dayLabel } from './charts.js';

const FONT = '12px B612, "Segoe UI", system-ui, sans-serif';

/** Draw a list of {az, el} as a line in the picture, skipping parts behind the camera. */
function trace(ctx, proj, w, h, points) {
  let previous = null;
  for (const p of points) {
    const q = proj.toPixel(p.az, p.el);
    const ok = q && q.x > -w && q.x < 2 * w && q.y > -h && q.y < 2 * h;
    if (ok && previous && Math.abs(q.x - previous.x) < w / 2) { ctx.moveTo(previous.x, previous.y); ctx.lineTo(q.x, q.y); }
    previous = ok ? q : null;
  }
}

function text(ctx, s, x, y, colour = '#fff') {
  ctx.font = FONT;
  ctx.lineJoin = 'round'; ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(8,24,38,.85)';
  ctx.strokeText(s, x, y);
  ctx.fillStyle = colour; ctx.fillText(s, x, y);
}

/** Lines of equal heading and elevation every 10 degrees; horizon and compass points stand out. */
export function drawGrid(ctx, w, h, pose, lens, strong = true) {
  const proj = projector(pose, lens, w, h);
  const range = (a, b, s) => Array.from({ length: Math.floor((b - a) / s) + 1 }, (_, i) => a + i * s);
  const stroke = (colour, width, draw) => {
    for (const [c, lw] of [['rgba(8,24,38,.45)', width + 1.6], [colour, width]]) {
      ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.beginPath(); draw(); ctx.stroke();
    }
  };
  const start = Math.floor(pose.yaw / 10) * 10 - 180;
  if (strong) {
    stroke('rgba(255,255,255,.6)', 0.9, () => {
      for (const az of range(start, start + 350, 10)) trace(ctx, proj, w, h, range(-40, 80, 4).map((el) => ({ az, el })));
      for (const el of range(-30, 80, 10)) if (el) trace(ctx, proj, w, h, range(start, start + 360, 3).map((az) => ({ az, el })));
    });
  }
  stroke('#fff', 2.4, () => trace(ctx, proj, w, h, range(start, start + 360, 2).map((az) => ({ az, el: 0 }))));

  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const az of range(start, start + 350, 10)) {
    // Label headings on the horizon, or near the closest visible edge when it is out of the picture.
    const q = proj.toPixel(az, 0);
    if (!q || q.x < 12 || q.x > w - 12) continue;
    const y = Math.max(14, Math.min(h - 12, q.y + 14));
    const a = ((az % 360) + 360) % 360;
    text(ctx, a % 90 === 0 ? `${compass(a)} ${a}°` : `${a}°`, q.x, y);
  }
  ctx.textAlign = 'left';
  for (const el of range(-30, 80, 10)) {
    const c = proj.toSky(w * 0.02, h / 2), q = proj.toPixel(c.az, el);
    if (q && q.y > 10 && q.y < h - 10 && Math.abs(q.x) < w * 0.2) text(ctx, el ? `${el}°` : 'horizon', Math.max(6, q.x), q.y - (el ? 0 : 11));
  }
}

export function drawSun(ctx, w, h, pose, lens, place, day) {
  const proj = projector(pose, lens, w, h);
  const line = (points, width) => {
    for (const [c, lw] of [['rgba(8,24,38,.6)', width + 2], ['#ffab2e', width]]) {
      ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.beginPath(); trace(ctx, proj, w, h, points); ctx.stroke();
    }
  };
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const inside = (q) => q && q.x > 16 && q.x < w - 16 && q.y > 12 && q.y < h - 12;
  for (const d of referenceDays(day.getFullYear())) {
    const points = sunPath(d, place);
    line(points, 1.4);
    if (d.getMonth() === day.getMonth() && Math.abs(d.getDate() - day.getDate()) <= 12) continue;
    const seen = points.map((p) => proj.toPixel(p.az, p.el)).filter(inside);
    if (seen.length) { const q = seen[Math.floor(seen.length * 0.3)]; text(ctx, dayLabel(d), q.x, q.y - 12); }
  }
  const today = sunPath(day, place);
  line(today, 3);
  for (const p of today) {
    if (p.minutes % 60) continue;
    const q = proj.toPixel(p.az, p.el);
    if (!inside(q)) continue;
    ctx.beginPath(); ctx.arc(q.x, q.y, 5, 0, 7); ctx.fillStyle = '#ffab2e'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(8,24,38,.85)'; ctx.stroke();
    text(ctx, `${p.minutes / 60}h`, q.x, q.y + 16);
  }
}

/** Tint everything that is not sky: solid blue, striped for see-through, green for trees. The tint is cached on the photo until its mask version changes. */
export function drawObstacles(ctx, w, h, photo) {
  if (photo.tintVersion !== photo.maskVersion) {
    photo.tint ??= new OffscreenCanvas(photo.width, photo.height);
    const c = photo.tint.getContext('2d'), img = c.createImageData(photo.width, photo.height);
    for (let i = 0; i < photo.mask.length; i++) {
      const m = photo.mask[i];
      if (m === PIXEL.sky) continue;
      const stripe = (i % photo.width + Math.floor(i / photo.width)) % 10 < 5;
      img.data.set(m === PIXEL.tree ? [26, 104, 62, stripe ? 175 : 120] : [20, 62, 98, m === PIXEL.solid ? 168 : stripe ? 170 : 50], i * 4);
    }
    c.putImageData(img, 0, 0);
    photo.tintVersion = photo.maskVersion;
  }
  ctx.drawImage(photo.tint, 0, 0, w, h);
}

export function drawLines(ctx, w, h, lines) {
  for (const [x1, y1, x2, y2] of lines) {
    for (const [c, lw] of [['rgba(8,24,38,.8)', 5], ['#fff', 2.5]]) {
      ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(x1 * w, y1 * h); ctx.lineTo(x2 * w, y2 * h); ctx.stroke();
    }
    for (const [x, y] of [[x1, y1], [x2, y2]]) {
      ctx.beginPath(); ctx.arc(x * w, y * h, 6, 0, 7); ctx.fillStyle = '#fff'; ctx.fill();
      ctx.strokeStyle = 'rgba(8,24,38,.8)'; ctx.lineWidth = 2; ctx.stroke();
    }
  }
}
