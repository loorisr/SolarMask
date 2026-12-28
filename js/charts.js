// Canvas charts: solar mask diagram, year map and monthly bars. Each draw function returns a
// `pick(x, y)` that describes what is under the pointer.

import { angleDiff, mod360, sunPosition } from './solar.js';
import * as M from './mask.js';

export const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (az) => COMPASS[Math.round(mod360(az) / 22.5) % 16];
const MONTHS = Array.from({ length: 12 }, (_, m) => new Date(2023, m, 15).toLocaleDateString('en-GB', { month: 'short' }));

export function readTheme(element) {
  const css = getComputedStyle(element);
  const get = (n) => css.getPropertyValue(`--${n}`).trim();
  return {
    paper: get('paper'), panel: get('panel'), ink: get('ink'), muted: get('muted'), line: get('line'), sun: get('sun'),
    sky: get('sky'), solid: get('solid'), blocked: get('blocked'), possible: get('possible'),
    unseen: get('unseen'), hatch: get('hatch'), off: get('path-off'), font: 'B612, "Segoe UI", system-ui, sans-serif',
  };
}

/** Size a canvas to its CSS box and return a context scaled to CSS pixels. */
export function prepare(canvas) {
  const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function hatch(ctx, x, y, w, h, t) {
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.fillStyle = t.unseen; ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = t.hatch; ctx.lineWidth = 1;
  ctx.beginPath();
  for (let k = -h; k < w; k += 6) { ctx.moveTo(x + k, y + h); ctx.lineTo(x + k + h, y); }
  ctx.stroke();
  ctx.restore();
}

const rgb = (css) => {
  const c = new OffscreenCanvas(1, 1).getContext('2d');
  c.fillStyle = css; c.fillRect(0, 0, 1, 1);
  return c.getImageData(0, 0, 1, 1).data;
};

function raster(cols, rows, colourAt) {
  const c = new OffscreenCanvas(cols, rows), ctx = c.getContext('2d');
  const img = ctx.createImageData(cols, rows);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const v = colourAt(x, y);
    if (v) img.data.set(v, (y * cols + x) * 4);
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function label(ctx, text, x, y, colour, halo) {
  if (halo) { ctx.lineWidth = 3.5; ctx.strokeStyle = halo; ctx.lineJoin = 'round'; ctx.strokeText(text, x, y); }
  ctx.fillStyle = colour;
  ctx.fillText(text, x, y);
}

/** Azimuth window worth showing: where the sun can be, plus what was photographed. */
export function diagramRange(grid, sun, lat) {
  const centre = lat >= 0 ? 180 : 0;
  let half = 60, top = 40;
  for (let i = 0; i < sun.az.length; i += 3) {
    if (sun.el[i] <= 0) continue;
    half = Math.max(half, Math.abs(angleDiff(sun.az[i], centre)) + 4);
    top = Math.max(top, sun.el[i] + 6);
  }
  for (let c = 0; c < M.COLS; c++) {
    for (let r = 0; r < M.ROWS; r += 8) {
      if (grid[r * M.COLS + c]) { half = Math.max(half, Math.abs(angleDiff(c * M.STEP, centre)) + 2); break; }
    }
  }
  half = Math.min(180, Math.ceil(half / 5) * 5);
  return { from: centre - half, to: centre + half, top: Math.min(90, Math.ceil(top / 5) * 5) };
}

/** Points of the sun's path on a local day, one every `step` minutes, while it is up. */
export function sunPath(day, place, step = 5) {
  const points = [];
  for (let m = 0; m < 1440; m += step) {
    const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m);
    const p = sunPosition(t, place.lat, place.lon);
    if (p.el > -0.5) points.push({ ...p, minutes: m });
  }
  return points;
}

export const referenceDays = (year) => [new Date(year, 11, 21), new Date(year, 2, 20), new Date(year, 5, 21)];
export const dayLabel = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

export function drawDiagram(ctx, w, h, t, { grid, range, place, day, unseenIsSky }) {
  const box = { x: 34, y: 8, w: w - 42, h: h - 44 };
  const X = (az) => box.x + ((az - range.from) / (range.to - range.from)) * box.w;
  const Y = (el) => box.y + box.h - (el / range.top) * box.h;
  const unwrap = (az) => { let a = mod360(az - range.from) + range.from; if (a > range.to + 0.01) a -= 360; return a; };
  ctx.clearRect(0, 0, w, h);
  hatch(ctx, box.x, box.y, box.w, box.h, t);

  const cols = Math.round((range.to - range.from) / M.STEP), rows = Math.round(range.top / M.STEP);
  const sky = rgb(t.sky), solid = rgb(t.solid), first = Math.round(mod360(range.from) / M.STEP);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(raster(cols, rows, (x, y) => {
    const v = grid[(rows - 1 - y) * M.COLS + ((first + x) % M.COLS)];
    return v === M.SKY ? sky : v === M.OBSTACLE ? solid : null;
  }), box.x, box.y, box.w, box.h);
  ctx.imageSmoothingEnabled = true;

  // Axes.
  ctx.font = `11.5px ${t.font}`;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
  ctx.lineWidth = 1;
  for (let el = 0; el <= range.top; el += range.top > 60 ? 15 : 10) {
    ctx.globalAlpha = 0.35; ctx.strokeStyle = t.muted;
    ctx.beginPath(); ctx.moveTo(box.x, Y(el)); ctx.lineTo(box.x + box.w, Y(el)); ctx.stroke();
    ctx.globalAlpha = 1; label(ctx, `${el}°`, box.x - 6, Y(el), t.muted);
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  const step = box.w / ((range.to - range.from) / 22.5) > 46 ? 22.5 : 45;
  for (let az = Math.ceil(range.from / step) * step; az <= range.to; az += step) {
    ctx.globalAlpha = 0.35; ctx.strokeStyle = t.muted;
    ctx.beginPath(); ctx.moveTo(X(az), box.y); ctx.lineTo(X(az), box.y + box.h); ctx.stroke();
    ctx.globalAlpha = 1;
    const tx = Math.max(box.x + 8, Math.min(w - 14, X(az)));
    label(ctx, compass(az), tx, box.y + box.h + 6, t.ink);
    if (step < 45 || (mod360(az) % 90 === 0)) label(ctx, `${Math.round(mod360(az))}°`, tx, box.y + box.h + 20, t.muted);
  }

  // Sun paths: amber where the sun is visible, grey where something hides it.
  ctx.save();
  ctx.beginPath(); ctx.rect(box.x, box.y, box.w, box.h); ctx.clip();
  const lit = (p) => { const v = M.cellAt(grid, p.az, Math.max(0, p.el)); return v === M.SKY || (v === M.UNSEEN && unseenIsSky); };
  const drawPath = (points, width) => {
    const run = (colour, lineWidth, only) => {
      ctx.strokeStyle = colour; ctx.lineWidth = lineWidth; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i];
        const xa = X(unwrap(a.az)), xb = X(unwrap(b.az));
        if (b.minutes - a.minutes > 60 || Math.abs(xa - xb) > box.w / 2 || (only != null && lit(b) !== only)) continue;
        ctx.moveTo(xa, Y(a.el)); ctx.lineTo(xb, Y(b.el));
      }
      ctx.stroke();
    };
    run(t.panel, width + 2.5);
    run(t.off, width, false);
    run(t.sun, width, true);
  };
  for (const d of referenceDays(day.getFullYear())) drawPath(sunPath(d, place), 1.5);
  const today = sunPath(day, place);
  drawPath(today, 3.5);

  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `11.5px ${t.font}`;
  for (const d of referenceDays(day.getFullYear())) {
    const noon = sunPath(d, place).reduce((a, b) => (b.el > a.el ? b : a), { el: -1, az: 180 });
    if (noon.el > 0 && (d.getMonth() !== day.getMonth() || Math.abs(d.getDate() - day.getDate()) > 12)) {
      label(ctx, dayLabel(d), X(unwrap(noon.az)), Y(noon.el) - 11, t.ink, t.panel);
    }
  }
  const every = box.w < 420 ? 3 : 2;
  for (const p of today) {
    if (p.minutes % 60 || p.el < 0) continue;
    const x = X(unwrap(p.az)), y = Y(p.el), hour = p.minutes / 60;
    ctx.beginPath(); ctx.arc(x, y, 4, 0, 7); ctx.fillStyle = lit(p) ? t.sun : t.off; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = t.panel; ctx.stroke();
    if (hour % every === 0 && y < box.y + box.h - 18) label(ctx, `${hour}h`, x, y + 14, t.ink, t.panel);
  }
  ctx.restore();

  return (px, py) => {
    if (px < box.x || px > box.x + box.w || py < box.y || py > box.y + box.h) return null;
    const az = mod360(range.from + ((px - box.x) / box.w) * (range.to - range.from));
    const el = ((box.y + box.h - py) / box.h) * range.top;
    const v = M.cellAt(grid, az, Math.min(89.9, el));
    return { title: ['Not photographed', 'Sky', 'Obstacle'][v], text: `${compass(az)} ${az.toFixed(0)}°, ${el.toFixed(0)}° up` };
  };
}

export const clock = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(Math.floor(minutes % 60)).padStart(2, '0')}`;

export function drawYear(ctx, w, h, t, { analysis, day }) {
  let first = M.SLOTS, last = 0;
  for (let i = 0; i < analysis.states.length; i++) {
    if (analysis.states[i] === M.NIGHT) continue;
    const s = i % M.SLOTS; if (s < first) first = s; if (s > last) last = s;
  }
  if (first > last) { first = 0; last = M.SLOTS - 1; }
  const perHour = 60 / M.SLOT;
  first = Math.floor(first / perHour) * perHour; last = Math.min(M.SLOTS, Math.ceil((last + 1) / perHour) * perHour);
  const box = { x: 34, y: 8, w: w - 42, h: h - 32 }, n = last - first;
  const Y = (slot) => box.y + ((slot - first) / n) * box.h, X = (d) => box.x + (d / analysis.days) * box.w;
  ctx.clearRect(0, 0, w, h);

  const sun = rgb(t.sun), blocked = rgb(t.blocked);
  const hatchA = rgb(t.unseen), hatchB = rgb(t.hatch);
  // One pixel per device-independent pixel keeps the hatching even.
  const cols = Math.round(box.w), rows = Math.round(box.h);
  ctx.drawImage(raster(cols, rows, (x, y) => {
    const d = Math.min(analysis.days - 1, Math.floor((x / cols) * analysis.days));
    const s = Math.min(M.SLOTS - 1, first + Math.floor((y / rows) * n));
    const v = analysis.states[d * M.SLOTS + s];
    return v === M.SUN ? sun : v === M.BLOCKED ? blocked : v === M.NOT_SEEN ? ((x + y) % 6 === 0 ? hatchB : hatchA) : null;
  }), box.x, box.y, box.w, box.h);

  ctx.font = `11.5px ${t.font}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'right'; ctx.lineWidth = 1;
  for (let hour = Math.ceil(first / perHour); hour <= last / perHour; hour++) {
    if (hour % (n / perHour > 12 ? 3 : 2)) continue;
    const y = Y(hour * perHour);
    ctx.globalAlpha = 0.3; ctx.strokeStyle = t.muted;
    ctx.beginPath(); ctx.moveTo(box.x, y); ctx.lineTo(box.x + box.w, y); ctx.stroke();
    ctx.globalAlpha = 1; label(ctx, `${hour}h`, box.x - 6, Math.max(y, 8), t.muted);
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let m = 0; m < 12; m++) {
    const a = dayIndex(new Date(analysis.year, m, 1)), b = m === 11 ? analysis.days : dayIndex(new Date(analysis.year, m + 1, 1));
    if (m) { ctx.globalAlpha = 0.3; ctx.beginPath(); ctx.moveTo(X(a), box.y); ctx.lineTo(X(a), box.y + box.h); ctx.stroke(); ctx.globalAlpha = 1; }
    label(ctx, box.w < 420 ? MONTHS[m][0] : MONTHS[m], X((a + b) / 2), box.y + box.h + 7, t.muted);
  }
  const x = X(dayIndex(day) + 0.5);
  ctx.strokeStyle = t.panel; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(x, box.y); ctx.lineTo(x, box.y + box.h); ctx.stroke();
  ctx.strokeStyle = t.ink; ctx.lineWidth = 2; ctx.stroke();

  return (px, py) => {
    if (px < box.x || px >= box.x + box.w || py < box.y || py >= box.y + box.h) return null;
    const d = Math.floor(((px - box.x) / box.w) * analysis.days), s = first + Math.floor(((py - box.y) / box.h) * n);
    const date = new Date(analysis.year, 0, 1 + d);
    return {
      date, title: ['Sun below the horizon', 'Direct sun', 'Behind an obstacle', 'Not photographed'][analysis.states[d * M.SLOTS + s]],
      text: `${dayLabel(date)}, ${clock(s * M.SLOT)}\n${duration(analysis.direct[d] * 60)} of sun that day`,
    };
  };
}

export const dayIndex = (d) => Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 1)) / 86400000);
export function duration(minutes) {
  const m = Math.round(minutes);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export function drawMonths(ctx, w, h, t, { months }) {
  const box = { x: 34, y: 18, w: w - 42, h: h - 42 };
  const max = Math.max(4, Math.ceil(Math.max(...months.map((m) => m.possible)) / 4) * 4);
  const Y = (v) => box.y + box.h - (v / max) * box.h, slot = box.w / 12, bar = Math.min(24, slot * 0.66);
  ctx.clearRect(0, 0, w, h);
  ctx.font = `11.5px ${t.font}`; ctx.lineWidth = 1; ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
  for (let v = 0; v <= max; v += 4) {
    ctx.strokeStyle = t.line; ctx.beginPath(); ctx.moveTo(box.x, Y(v)); ctx.lineTo(box.x + box.w, Y(v)); ctx.stroke();
    label(ctx, `${v} h`, box.x - 6, Y(v), t.muted);
  }
  const column = (x, v, colour) => {
    if (v <= 0) return;
    ctx.fillStyle = colour; ctx.beginPath();
    ctx.roundRect(x, Y(v), bar, box.y + box.h - Y(v), [Math.min(4, box.y + box.h - Y(v)), Math.min(4, box.y + box.h - Y(v)), 0, 0]);
    ctx.fill();
  };
  ctx.textAlign = 'center';
  months.forEach((m, i) => {
    const x = box.x + slot * i + (slot - bar) / 2;
    column(x, m.possible, t.possible);
    if (m.unseen > 0.05) { // stacked on the sun: hours nobody can tell from these photos
      const y = Y(m.direct + m.unseen), bottom = Y(m.direct);
      ctx.fillStyle = t.paper; ctx.fillRect(x, y - 2, bar, bottom - y + 2);
      hatch(ctx, x, y, bar, bottom - y, t);
    }
    column(x, m.direct, t.sun);
    ctx.textBaseline = 'top'; label(ctx, w < 460 ? MONTHS[i][0] : MONTHS[i], x + bar / 2, box.y + box.h + 7, t.muted);
    ctx.textBaseline = 'bottom'; label(ctx, m.direct.toFixed(1), x + bar / 2, Y(m.direct) - 2, t.ink, m.unseen > 0.05 ? t.unseen : null);
  });
  return (px, py) => {
    const i = Math.floor((px - box.x) / slot);
    if (i < 0 || i > 11 || py < 0 || py > h) return null;
    return { title: `${duration(months[i].direct * 60)} a day`, text: `${MONTHS[i]}, of ${duration(months[i].possible * 60)} of daylight`
      + (months[i].unseen > 0.05 ? `\n${duration(months[i].unseen * 60)} not photographed` : '') };
  };
}
export { MONTHS };
