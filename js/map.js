// Map dialog, used to place the window and to pick landmarks. Leaflet and OpenStreetMap tiles are only
// loaded when it opens.

import { bearing } from './solar.js';
import { compass } from './charts.js';
import { direction } from './camera.js';

const $ = (id) => document.getElementById(id);
let map = null, layer = null;

async function load() {
  if (map) return;
  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css';
  document.head.prepend(css); // before our own stylesheet
  await Promise.all([import('../vendor/leaflet/leaflet.js'), new Promise((ok) => { css.onload = css.onerror = ok; })]);
  map = window.L.map('map', { zoomSnap: 0.5 });
  window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  layer = window.L.layerGroup().addTo(map);
}

export function parseCoords(s) {
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*°?\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)\s*°?\s*$/.exec(s);
  if (!m) return null;
  const lat = parseFloat(m[1].replace(',', '.')), lon = parseFloat(m[2].replace(',', '.'));
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

const project = (p, az, metres) => {
  const [e, n] = direction(az, 0);
  return [p.lat + (n * metres) / 111320, p.lon + (e * metres) / (111320 * Math.cos((p.lat * Math.PI) / 180))];
};

/**
 * mode 'place': pick the window. mode 'landmark': pick what was tapped in the photo.
 * `views` are {yaw, hfov} wedges to draw from the window. Resolves to {lat, lon} or null.
 */
export async function pickOnMap({ mode, place, views = [] }) {
  const dialog = $('map-dialog'), ok = $('map-ok'), coords = $('map-coords'), note = $('map-note');
  $('map-title').textContent = mode === 'place' ? 'Where is the window?' : 'Where is that landmark?';
  $('map-help').textContent = mode === 'place'
    ? 'Zoom in and tap the exact window, on the right side of the building.'
    : 'Tap the point you marked in the photo. The farther away it is, the better the heading.';
  coords.value = ''; note.textContent = ''; ok.disabled = true;
  let chosen = null;
  dialog.showModal();
  let failed = false;
  try { await load(); } catch { failed = true; note.textContent = 'The map could not be loaded. Type the coordinates instead.'; }
  const L = window.L, ink = '#174468';

  const draw = () => {
    if (failed) return;
    layer.clearLayers();
    const from = mode === 'place' ? chosen ?? place : place;
    if (from) {
      for (const v of views) {
        const half = Math.min(179, v.hfov / 2), points = [[from.lat, from.lon]];
        for (let a = -half; a <= half + 0.01; a += half / 10) points.push(project(from, v.yaw + a, 160));
        L.polygon(points, { color: ink, weight: 1.5, fillOpacity: 0.15, interactive: false }).addTo(layer);
      }
      L.circleMarker([from.lat, from.lon], { radius: 7, color: '#fff', weight: 2, fillColor: ink, fillOpacity: 1, interactive: false }).addTo(layer);
    }
    if (mode === 'landmark' && chosen) {
      L.polyline([[from.lat, from.lon], [chosen.lat, chosen.lon]], { color: '#d67c00', weight: 3, interactive: false }).addTo(layer);
      L.circleMarker([chosen.lat, chosen.lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#d67c00', fillOpacity: 1, interactive: false }).addTo(layer);
    }
  };
  const choose = (p, typed) => {
    chosen = p; ok.disabled = !p;
    if (p && !typed) coords.value = `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`;
    if (p && mode === 'landmark') {
      const b = bearing(place, p);
      const error = (Math.atan2(5, b.distance) * 180) / Math.PI; // 5 m of error on either point
      note.textContent = `${compass(b.az)} ${b.az.toFixed(1)}°, ${b.distance < 1000 ? `${b.distance.toFixed(0)} m` : `${(b.distance / 1000).toFixed(1)} km`} away. `
        + (error > 2 ? `Too close for a good heading: 5 m of error turns it by ${error.toFixed(0)}°.` : `Accurate to about ${Math.max(0.1, error).toFixed(1)}°.`);
    }
    draw();
  };
  const onMap = (e) => choose({ lat: e.latlng.lat, lon: e.latlng.wrap().lng });
  const onType = () => { const p = parseCoords(coords.value); choose(p, true); if (p && !failed) map.panTo([p.lat, p.lon]); };
  if (!failed) {
    map.invalidateSize();
    map.setView(place ? [place.lat, place.lon] : [30, 5], place ? 17.5 : 2, { animate: false });
    map.on('click', onMap);
    draw();
  }
  coords.addEventListener('input', onType);

  const result = await new Promise((resolve) => {
    const finish = (value) => { cleanup(); resolve(value); };
    const accept = () => { dialog.close('ok'); }, cancel = () => dialog.close('cancel');
    const closed = () => finish(dialog.returnValue === 'ok' ? chosen : null);
    const cleanup = () => { ok.removeEventListener('click', accept); $('map-cancel').removeEventListener('click', cancel); dialog.removeEventListener('close', closed); };
    dialog.returnValue = '';
    ok.addEventListener('click', accept);
    $('map-cancel').addEventListener('click', cancel);
    dialog.addEventListener('close', closed);
  });
  coords.removeEventListener('input', onType);
  if (!failed) map.off('click', onMap);
  return result;
}
