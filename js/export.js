// File exports.

import { limits, GLASS, TREE } from './mask.js';
import { drawDiagram, readTheme, dayLabel } from './charts.js';

export function save(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

const fixed = (v) => v.toFixed(1);

/** One line per degree of azimuth (clockwise from north) with the visible band of sky. */
export function maskCsv(grid, passes) {
  return ['azimuth_deg,sky_from_deg,sky_to_deg', ...limits(grid, passes).map((l) => `${l.az},${fixed(l.lower)},${fixed(l.upper)}`)].join('\r\n') + '\r\n';
}

/** PVGIS horizon file: one height per line, equally spaced, clockwise from north. */
export function pvgisHorizon(grid, passes) {
  return limits(grid, passes).map((l) => fixed(l.lower)).join('\n') + '\n';
}

/** Monthly energy on the window in kWh/m2. */
export function energyCsv(rows) {
  return ['month,direct_kwh_m2,diffuse_kwh_m2,reflected_kwh_m2,total_kwh_m2,without_obstacles_kwh_m2',
    ...rows.map((r, i) => [i + 1, r.direct, r.diffuse, r.reflected, r.direct + r.diffuse + r.reflected, r.open].map((v, k) => (k ? v.toFixed(2) : v)).join(','))].join('\r\n') + '\r\n';
}

export async function diagramPng(data) {
  const holder = document.createElement('div');
  holder.className = 'print-theme';
  document.body.append(holder);
  const theme = readTheme(holder);
  holder.remove();
  const w = 1100, h = 620, scale = 2;
  const canvas = new OffscreenCanvas(w * scale, h * scale), ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = theme.panel; ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  ctx.fillStyle = theme.ink; ctx.font = `700 20px ${theme.font}`; ctx.fillText('Solar mask', 24, 36);
  ctx.fillStyle = theme.muted; ctx.font = `13px ${theme.font}`;
  ctx.fillText(`${data.place.lat.toFixed(4)}°, ${data.place.lon.toFixed(4)}°   thick line: ${dayLabel(data.day)}   times: ${data.zone}`, 24, 58);
  let x = w - 24;
  ctx.textAlign = 'right';
  const veiled = [GLASS, TREE].find((v) => data.grid.includes(v));
  const legend = [['Sun hidden', theme.off, 1], veiled && ['Sun filtered', theme.filtered, 1], ['Sun visible', theme.sun, 1],
    ['Not photographed', theme.hatch], veiled && ['See-through', theme.solid, 0, data.passes[veiled]], ['Obstacle', theme.solid], ['Sky', theme.sky]];
  for (const [name, colour, line, through] of legend.filter(Boolean)) {
    ctx.fillStyle = theme.muted; ctx.fillText(name, x, 36);
    x -= ctx.measureText(name).width + 18;
    ctx.fillStyle = colour; ctx.fillRect(x, line ? 30 : 26, 12, line ? 3 : 12);
    if (through) { ctx.globalAlpha = through; ctx.fillStyle = theme.sky; ctx.fillRect(x, 26, 12, 12); ctx.globalAlpha = 1; }
    x -= 16;
  }
  const inner = new OffscreenCanvas((w - 32) * scale, (h - 84) * scale), c = inner.getContext('2d');
  c.scale(scale, scale);
  drawDiagram(c, w - 32, h - 84, theme, data);
  ctx.drawImage(inner, 16, 74, w - 32, h - 84);
  return canvas.convertToBlob({ type: 'image/png' });
}
