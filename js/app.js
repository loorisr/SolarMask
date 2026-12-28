import { sunPosition, mod360, bearing } from './solar.js';
import { declination } from './geomag.js';
import * as cam from './camera.js';
import { readExif, levelFromGravity, timeFromName } from './exif.js';
import { detectSky, growRegion } from './sky.js';
import { estimateLevel } from './level.js';
import * as M from './mask.js';
import * as charts from './charts.js';
import * as stage from './stage.js';
import { openLive } from './live.js';
import { pickOnMap, parseCoords } from './map.js';
import * as R from './radiation.js';
import { loadWeather } from './weather.js';
import { save, maskCsv, pvgisHorizon, energyCsv, diagramPng } from './export.js';

const $ = (id) => document.getElementById(id);
const DISPLAY_SIZE = 1600, WORK_SIZE = 640;
const DEFAULT_FOCAL = 26; // mm equivalent of a typical phone main camera
const ANDROID = /Android/i.test(navigator.userAgent);
const today = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };

/** Small settings kept between visits; silently off when the browser blocks storage. */
const store = {
  get(key) { try { return localStorage.getItem(`solarmask.${key}`); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(`solarmask.${key}`, value); } catch { /* not kept */ } },
};

const state = {
  photos: [], current: 0, tab: 'align', tool: null, lines: [], marker: null,
  place: null, placeKind: null, day: today(), unseenIsSky: false, sun: null, grid: null,
  material: 'solid', glass: 0.7, facing: null, tilt: 90, albedo: { ground: 0.2, facades: 0.2 },
  weatherOn: store.get('weather') === 'average', weather: null, weatherError: null, irradiance: null,
};
const photo = () => state.photos[state.current];

// ---------------------------------------------------------------- photos

const known = (text, kind = 'known') => ({ text, kind });
const unknown = (text) => ({ text, kind: 'unknown' });

/** Build a photo from a drawable, with whatever its metadata or the sensors say about the pose. */
function createPhoto(source, sw, sh, { meta = null, live = null, name = '' }) {
  const fit = (max) => { const k = Math.min(1, max / Math.max(sw, sh)); return [Math.round(sw * k), Math.round(sh * k)]; };
  const paint = ([w, h]) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);
    return c;
  };
  const display = paint(fit(DISPLAY_SIZE)), work = paint(fit(WORK_SIZE));
  const p = {
    name, display, width: work.width, height: work.height,
    rgba: work.getContext('2d').getImageData(0, 0, work.width, work.height).data,
    mask: null, maskVersion: 0, undo: [], magnetic: null, takenAt: live?.takenAt ?? meta?.takenAt ?? timeFromName(name),
    lens: null, pose: { yaw: 0, pitch: 0, roll: 0 }, sources: {},
  };

  // Field of view.
  if (live) {
    p.lens = { type: 'flat', hfov: live.hfov };
    p.sources.fov = known('From the camera view');
  } else if (meta?.pano?.hfov) {
    p.lens = { type: meta.pano.type, hfov: meta.pano.hfov };
    p.sources.fov = known('From the panorama data in the photo');
  } else {
    const type = sw / sh > 2.1 ? 'pano' : 'flat', f = meta?.focal35 ?? DEFAULT_FOCAL;
    p.lens = { type, hfov: type === 'pano' ? cam.panoHfovFrom35mm(f, sw, sh) : cam.hfovFrom35mm(f, sw, sh) };
    p.sources.fov = !meta?.focal35 ? known('Not in the photo. Assumed typical for a phone', 'guess')
      : type === 'pano' ? known('Estimated from the focal length and shape. Check it', 'guess')
      : meta.zoom ? known(`From the photo: ${meta.focal35} mm equivalent, zoomed ${meta.zoom.toFixed(1)}×. Check it`, 'guess')
      : known(`From the photo: ${meta.focal35} mm equivalent`);
  }

  // Heading.
  const heading = meta?.heading ?? meta?.pano?.heading ?? null;
  if (live?.pose?.yaw != null) {
    p.pose.yaw = mod360(live.pose.yaw); p.magnetic = live.pose.magnetic;
    p.sources.yaw = known('From the compass. Check it with a landmark or the sun', 'compass');
  } else if (heading != null) {
    p.pose.yaw = heading;
    if (meta.headingRef === 'M') p.magnetic = heading;
    p.sources.yaw = known('From the photo (phone compass). Check it with a landmark or the sun', 'compass');
  } else {
    p.sources.yaw = unknown('Not in the photo. Match a landmark, tap the sun, or type it in degrees from true north');
  }

  // Tilt.
  const gravity = meta?.gravity;
  if (live?.pose) {
    p.pose.pitch = live.pose.pitch; p.pose.roll = live.pose.roll;
    p.sources.tilt = known('From the motion sensors');
  } else if (meta?.pano?.pitch != null) {
    p.pose.pitch = meta.pano.pitch; p.pose.roll = meta.pano.roll ?? 0;
    p.sources.tilt = known('From the panorama data in the photo');
  } else if (gravity && p.lens.type === 'flat') {
    Object.assign(p.pose, levelFromGravity(gravity, sw, sh));
    p.sources.tilt = known('From the photo (gravity sensor)');
  } else if (gravity) {
    p.pose.pitch = levelFromGravity(gravity, 3, 4).pitch; // panoramas are swept with the phone upright
    p.sources.tilt = known('From the photo (gravity sensor)', 'guess');
  } else {
    levelFromPicture(p);
    if (meta?.elevationAngle != null) {
      p.pose.pitch = meta.elevationAngle;
      p.sources.tilt = known(p.sources.tilt.kind === 'edges' ? 'Tilt from the photo, roll from its vertical edges' : 'Tilt from the photo. Check the roll', 'guess');
    }
  }

  p.mask = detectSky(p.rgba, p.width, p.height);
  p.original = { pose: { ...p.pose }, lens: { ...p.lens }, sources: { ...p.sources }, magnetic: p.magnetic };
  return p;
}

function levelFromPicture(p) {
  const level = estimateLevel(p.rgba, p.width, p.height, p.lens);
  if (level && level.confidence > 0.3) {
    p.pose.pitch = level.pitch; p.pose.roll = level.roll;
    p.sources.tilt = known('Not in the photo. Estimated from its vertical edges', 'edges');
  } else {
    p.sources.tilt = unknown('Not in the photo. Trace two vertical edges, or line up the horizon');
  }
}

/** Compass headings are magnetic; correct them once the location is known. */
function applyDeclination(p) {
  if (p.magnetic == null || p.sources.yaw.kind !== 'compass') return;
  p.pose.yaw = mod360(p.magnetic + (state.place ? declination(state.place.lat, state.place.lon, p.takenAt ?? new Date()) : 0));
}

async function addFiles(files) {
  const images = [...files].filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(f.name));
  if (!images.length) return toast('Choose image files, such as JPEG or HEIC.');
  const bad = [];
  for (const file of images) {
    const url = URL.createObjectURL(file);
    try {
      const meta = readExif(await file.arrayBuffer());
      const img = new Image();
      img.src = url;
      await img.decode();
      addPhoto(createPhoto(img, img.naturalWidth, img.naturalHeight, { meta, name: file.name }), meta);
    } catch (e) {
      console.warn(file.name, e);
      bad.push(file.name);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (bad.length) toast(`${bad.join(', ')} could not be opened by this browser. Export it as JPEG and try again.`);
}

function addPhoto(p, meta) {
  if (meta?.lat != null && (!state.place || state.placeKind === 'stored')) setPlace({ lat: meta.lat, lon: meta.lon }, 'photo');
  applyDeclination(p);
  state.photos.push(p);
  select(state.photos.length - 1);
  $('start').hidden = true;
  $('work').hidden = false;
  update();
}

function select(i) {
  state.current = i;
  state.lines = []; state.marker = null;
  setTool(state.tab === 'sky' ? state.tool ?? 'brush' : null);
}

async function chooseFiles() {
  // On Android the gallery picker strips position and heading; the file chooser keeps them.
  if (ANDROID && window.showOpenFilePicker) {
    try {
      const handles = await window.showOpenFilePicker({
        multiple: true, types: [{ description: 'Photos', accept: { 'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.avif'] } }],
      });
      return addFiles(await Promise.all(handles.map((h) => h.getFile())));
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  $('file').click();
}

async function openCamera() {
  try {
    await openLive({
      onShot: ({ canvas, ...live }) => addPhoto(createPhoto(canvas, canvas.width, canvas.height, { live, name: 'Camera' })),
      correction: () => (state.place ? declination(state.place.lat, state.place.lon) : 0),
      place: state.place, day: state.day,
    });
  } catch (e) { toast(e.message); }
}

async function openDemo() {
  try {
    const names = ['demo-1.jpg', 'demo-2.jpg', 'demo-3.jpg'];
    await addFiles(await Promise.all(names.map(async (n) => {
      const r = await fetch(`assets/${n}`);
      if (!r.ok) throw new Error(n);
      return new File([await r.blob()], n, { type: 'image/jpeg' });
    })));
    select(1); update();
  } catch { toast('The example could not be loaded. Check your connection.'); }
}

// ---------------------------------------------------------------- location

function setPlace(place, kind) {
  state.place = place; state.placeKind = kind; state.sun = null; state.weather = null; state.weatherError = null;
  store.set('place', JSON.stringify(place));
  $('lat').value = place.lat.toFixed(5); $('lon').value = place.lon.toFixed(5);
  $('place-note').textContent = {
    photo: 'From the photo.', device: 'From this device.', map: 'Set on the map.', typed: '',
    stored: 'From your last visit. Check that it is still right.',
  }[kind];
  state.photos.forEach(applyDeclination);
}

function locate() {
  const button = $('locate');
  if (!navigator.geolocation) return toast('This browser gives no location. Set it on the map instead.');
  button.disabled = true; $('place-note').textContent = 'Locating…';
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      button.disabled = false;
      setPlace({ lat: coords.latitude, lon: coords.longitude }, 'device');
      if (coords.accuracy > 50) $('place-note').textContent = `Accurate to ${Math.round(coords.accuracy)} m. Refine it on the map before matching landmarks.`;
      update();
    },
    (e) => {
      button.disabled = false;
      $('place-note').textContent = e.code === 1 ? 'Location access was refused. Set it on the map instead.' : 'No position found. Set it on the map instead.';
    },
    { enableHighAccuracy: true, timeout: 15000 },
  );
}

async function placeOnMap() {
  const views = state.photos.filter((p) => p.sources.yaw.kind !== 'unknown').map((p) => ({ yaw: p.pose.yaw, hfov: p.lens.hfov }));
  const p = await pickOnMap({ mode: 'place', place: state.place, views });
  if (p) { setPlace(p, 'map'); update(); }
}

function typePlace() {
  const pasted = parseCoords($('lat').value); // "48.85, 2.35" pasted into the first box
  const p = pasted ?? parseCoords(`${$('lat').value} ; ${$('lon').value}`);
  if (p) { setPlace(p, 'typed'); update(); }
  else if ($('lat').value && $('lon').value) $('place-note').textContent = 'Use decimal degrees: latitude from -90 to 90, longitude from -180 to 180.';
}

// ---------------------------------------------------------------- alignment

const DIALS = [
  { key: 'yaw', label: 'Heading', min: 0, max: 360, step: 0.1, source: 'yaw' },
  { key: 'pitch', label: 'Tilt up', min: -60, max: 85, step: 0.1, source: 'tilt' },
  { key: 'roll', label: 'Roll', min: -45, max: 45, step: 0.1, source: 'tilt' },
  { key: 'hfov', label: 'Field of view', min: 15, max: 130, step: 0.1, source: 'fov' },
];

function buildDials() {
  for (const d of DIALS) {
    const row = document.createElement('div');
    row.className = 'dial full';
    const name = document.createElement('label'), range = document.createElement('input'), number = document.createElement('input');
    name.textContent = d.label; name.htmlFor = `n-${d.key}`;
    range.type = 'range'; number.type = 'number'; number.id = `n-${d.key}`;
    range.setAttribute('aria-label', d.label);
    for (const el of [range, number]) { el.min = d.min; el.max = d.max; el.step = d.step; }
    const onInput = (e) => {
      const v = parseFloat(e.target.value);
      if (!Number.isFinite(v)) return;
      setDial(d, Math.max(+range.min, Math.min(+range.max, v)), e.target);
    };
    range.addEventListener('input', onInput);
    number.addEventListener('change', onInput);
    row.append(name, range, number);
    if (d.key !== 'roll') { d.note = document.createElement('small'); row.append(d.note); }
    Object.assign(d, { row, range, number });
    $('dials').append(row);
  }
}

function setDial(d, value) {
  const p = photo();
  if (d.key === 'hfov') {
    p.lens.hfov = value; p.sources.fov = known('Set by hand');
    if (p.sources.tilt.kind === 'edges') levelFromPicture(p);
  } else {
    p.pose[d.key] = value;
    p.sources[d.source] = known('Set by hand');
  }
  state.lines = [];
  update();
}

function showDials() {
  const p = photo(), values = { ...p.pose, hfov: p.lens.hfov };
  for (const d of DIALS) {
    if (d.key === 'hfov') d.range.max = d.number.max = p.lens.type === 'flat' ? 130 : 360;
    d.range.value = values[d.key];
    if (document.activeElement !== d.number) d.number.value = values[d.key].toFixed(1);
    if (d.note) d.note.textContent = p.sources[d.source].text;
    d.row.classList.toggle('unknown', p.sources[d.source].kind === 'unknown');
  }
  $('lens-type').value = p.lens.type;
  document.querySelector('[data-tool="verticals"]').disabled = p.lens.type !== 'flat';
}

const HINTS = {
  drag: 'Drag the photo to slide the grid until the horizon and headings fit.',
  verticals: 'Draw along an edge that is vertical in reality, such as a building corner or the window frame.',
  landmark: 'Tap something you can find on a map: a tower, a chimney, the corner of a distant building.',
  sun: 'Tap the centre of the sun in the photo.',
};
const MATERIAL_HINTS = {
  solid: 'anything that hides the sky', sky: 'sky that was marked as an obstacle',
  glass: 'what lets part of the light through, such as a glass roof', tree: 'the whole crown of the tree, gaps included',
};
const materialHint = () => (state.tool === 'fill' ? 'Tap to mark an area of similar colour: ' : 'Paint over ') + MATERIAL_HINTS[state.material] + '.';

function setTool(tool) {
  state.tool = tool; state.lines = []; state.marker = null;
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === tool);
  $('sun-time').hidden = tool !== 'sun';
  $('size-row').hidden = tool !== 'brush'; $('tolerance-row').hidden = tool !== 'fill';
  if (tool === 'sun') $('taken-at').value = localDateTime(photo().takenAt ?? new Date());
  const canvas = $('photo');
  canvas.classList.toggle('active', !!tool);
  canvas.classList.toggle('grab', tool === 'drag');
  setHint();
  update('stage');
}

function setHint(text, warn = false) {
  const p = photo();
  if (!text && !state.tool && p) {
    if (p.sources.yaw.kind === 'unknown') { text = 'This photo has no heading, so SolarMask cannot tell where it looks. Match a landmark or tap the sun to find it.'; warn = true; }
    else if (p.sources.tilt.kind === 'unknown') { text = 'The tilt of the camera is unknown. Trace two vertical edges to find it.'; warn = true; }
    else if (state.tab === 'align') text = 'Vertical grid lines should run parallel to building edges, and the thick line should sit at the horizon.';
  }
  $('hint').textContent = text ?? HINTS[state.tool] ?? (state.tab === 'sky' ? materialHint() : '');
  $('hint').classList.toggle('warn', warn);
}

const localDateTime = (d) => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function setTab(tab) {
  state.tab = tab;
  for (const t of ['align', 'sky']) { $(`tab-${t}`).setAttribute('aria-selected', t === tab); $(`panel-${t}`).hidden = t !== tab; }
  setTool(tab === 'sky' ? 'brush' : null);
}

async function useLandmark(x, y) {
  if (!state.place) { setHint('Set the window location first: the heading is measured from there.', true); return; }
  state.marker = { x, y }; update('stage');
  const target = await pickOnMap({ mode: 'landmark', place: state.place });
  const p = photo();
  if (target) {
    p.pose = cam.aimPixel(p.pose, p.lens, p.width, p.height, x * p.width, y * p.height, bearing(state.place, target).az);
    p.sources.yaw = known('From a landmark');
  }
  setTool(null); update();
}

function useSun(x, y) {
  if (!state.place) { setHint('Set the window location first: the position of the sun depends on it.', true); return; }
  const p = photo(), when = new Date($('taken-at').value);
  if (Number.isNaN(+when)) { setHint('Enter when the photo was taken.', true); return; }
  const s = sunPosition(when, state.place.lat, state.place.lon);
  if (s.el < 0) { setHint('The sun was below the horizon at that time. Check the date and time.', true); return; }
  p.pose = cam.aimPixel(p.pose, p.lens, p.width, p.height, x * p.width, y * p.height, s.az, s.el);
  p.sources.yaw = known('From the sun'); p.sources.tilt = known('From the sun');
  p.takenAt = when;
  setTool(null); update();
}

function useVerticals() {
  const p = photo();
  if (state.lines.length < 2) { setHint('Now trace a second vertical edge, far from the first one.'); return; }
  const px = state.lines.map(([a, b, c, d]) => [a * p.width, b * p.height, c * p.width, d * p.height]);
  const level = cam.levelFromLines(px[0], px[1], p.lens, p.width, p.height);
  if (!level) { state.lines = []; setHint('Those two lines are too close together. Trace two edges farther apart.', true); update('stage'); return; }
  Object.assign(p.pose, level);
  p.sources.tilt = known('From traced vertical edges');
  setTool(null); update();
}

// ---------------------------------------------------------------- pointer on the photo

function paintAt(p, a, b, value) {
  const r = (+$('brush').value / 640) * Math.max(p.width, p.height);
  const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (r / 2)) || 1;
  for (let s = 0; s <= steps; s++) {
    const cx = a.x + ((b.x - a.x) * s) / steps, cy = a.y + ((b.y - a.y) * s) / steps;
    for (let y = Math.max(0, Math.ceil(cy - r)); y <= Math.min(p.height - 1, cy + r); y++) {
      const half = Math.sqrt(r * r - (y - cy) ** 2);
      p.mask.fill(value, y * p.width + Math.max(0, Math.ceil(cx - half)), y * p.width + Math.min(p.width - 1, Math.floor(cx + half)) + 1);
    }
  }
  p.maskVersion++;
}
const remember = (p) => { p.undo.push(p.mask.slice()); if (p.undo.length > 25) p.undo.shift(); };

function bindStage() {
  const canvas = $('photo');
  let grab = null, last = null;
  const at = (e) => {
    const r = canvas.getBoundingClientRect(), clamp = (v) => Math.max(0, Math.min(0.9999, v));
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const px = (p, q) => ({ x: q.x * p.width, y: q.y * p.height });
  canvas.addEventListener('pointerdown', (e) => {
    const p = photo(), tool = state.tool, q = at(e);
    if (!tool || e.button) return;
    canvas.setPointerCapture(e.pointerId);
    if (tool === 'drag') grab = cam.projector(p.pose, p.lens, p.width, p.height).toSky(q.x * p.width, q.y * p.height);
    else if (tool === 'verticals') { state.lines = state.lines.slice(0, 1); state.lines.push([q.x, q.y, q.x, q.y]); grab = true; }
    else if (tool === 'brush') { remember(p); last = px(p, q); grab = true; paintAt(p, last, last, M.PIXEL[state.material]); }
    else if (tool === 'fill') {
      remember(p);
      const region = growRegion(p.rgba, p.width, p.height, Math.floor(q.x * p.width), Math.floor(q.y * p.height), +$('tolerance').value);
      const value = M.PIXEL[state.material];
      for (let i = 0; i < region.length; i++) if (region[i]) p.mask[i] = value;
      p.maskVersion++;
      update();
    }
    update('stage');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!grab) return;
    const p = photo(), q = at(e);
    if (state.tool === 'drag') {
      p.pose = cam.aimPixel(p.pose, p.lens, p.width, p.height, q.x * p.width, q.y * p.height, grab.az, grab.el);
      p.sources.yaw = known('Set by hand'); p.sources.tilt = known('Set by hand');
      update();
    } else if (state.tool === 'verticals') { const l = state.lines.at(-1); l[2] = q.x; l[3] = q.y; update('stage'); }
    else if (state.tool === 'brush') { const now = px(p, q); paintAt(p, last, now, M.PIXEL[state.material]); last = now; update('stage'); }
  });
  const end = (e) => {
    const was = grab; grab = null;
    if (e.type === 'pointercancel') return;
    const q = at(e);
    if (state.tool === 'landmark') useLandmark(q.x, q.y);
    else if (state.tool === 'sun') useSun(q.x, q.y);
    else if (state.tool === 'verticals' && was) {
      const l = state.lines.at(-1), p = photo();
      if (Math.hypot((l[2] - l[0]) * p.width, (l[3] - l[1]) * p.height) < p.height * 0.05) { state.lines.pop(); setHint('Draw a longer line along the edge.', true); update('stage'); }
      else useVerticals();
    } else if (was) update();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
}

// ---------------------------------------------------------------- drawing

let pending = null, heavyTimer = 0;
/** Redraw soon. 'stage' redraws the photo only; otherwise results follow once changes settle. */
function update(what = 'all') {
  if (!state.photos.length) return;
  pending ??= requestAnimationFrame(() => { pending = null; drawStage(); });
  if (what === 'stage') return;
  clearTimeout(heavyTimer);
  heavyTimer = setTimeout(drawResults, 90);
}

function drawStage() {
  const p = photo(), canvas = $('photo'), room = $('stage').clientWidth;
  const maxHeight = Math.max(280, innerHeight * 0.68), k = Math.min(room / p.display.width, maxHeight / p.display.height);
  canvas.style.width = `${Math.round(p.display.width * k)}px`; canvas.style.height = `${Math.round(p.display.height * k)}px`;
  const { ctx, w, h } = charts.prepare(canvas);
  ctx.drawImage(p.display, 0, 0, w, h);
  if (state.tab === 'sky') stage.drawObstacles(ctx, w, h, p);
  if (p.sources.yaw.kind !== 'unknown' || state.tab === 'align') {
    if (state.tab === 'align') stage.drawGrid(ctx, w, h, p.pose, p.lens, true);
    if (state.place && p.sources.yaw.kind !== 'unknown' && state.tool !== 'verticals') stage.drawSun(ctx, w, h, p.pose, p.lens, state.place, state.day);
  }
  stage.drawLines(ctx, w, h, state.lines);
  if (state.marker) stage.drawLines(ctx, w, h, [[state.marker.x, state.marker.y, state.marker.x, state.marker.y]]);
  if (state.tab === 'align') showDials();
  if (!state.tool) setHint();
}

function drawStrip() {
  const strip = $('strip');
  strip.replaceChildren(...state.photos.map((p, i) => {
    const b = document.createElement('button'), c = document.createElement('canvas'), s = document.createElement('span');
    b.type = 'button'; b.className = 'thumb'; b.setAttribute('aria-current', i === state.current);
    c.width = 208; c.height = 132;
    const k = Math.max(c.width / p.display.width, c.height / p.display.height);
    c.getContext('2d').drawImage(p.display, (c.width - p.display.width * k) / 2, (c.height - p.display.height * k) / 2, p.display.width * k, p.display.height * k);
    const missing = p.sources.yaw.kind === 'unknown';
    b.classList.toggle('missing', missing);
    s.textContent = missing ? 'No heading' : `${charts.compass(p.pose.yaw)} ${Math.round(p.pose.yaw) % 360}°`;
    b.append(c, s);
    b.addEventListener('click', () => { select(i); drawStrip(); update('stage'); });
    return b;
  }));
  const add = document.createElement('div');
  add.className = 'add';
  for (const [text, action] of [['Use camera', openCamera], ['Add photos', chooseFiles]]) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = text; b.addEventListener('click', action); add.append(b);
  }
  strip.append(add);
}

const picks = {};
function drawResults() {
  if (!state.photos.length) return;
  drawStrip();
  const blind = state.photos.findIndex((p) => p.sources.yaw.kind === 'unknown');
  const ready = state.place && blind < 0;
  $('results').hidden = !ready; $('todo').hidden = ready;
  if (!ready) return drawTodo(blind);

  const year = state.day.getFullYear();
  if (!state.sun || state.sun.year !== year) { state.sun = M.yearSun(state.place.lat, state.place.lon, year); state.irradiance = null; }
  state.grid = M.buildGrid(state.photos);
  const passesOn = (d) => M.transmission(d, state.place.lat, { unseenIsSky: state.unseenIsSky, glass: state.glass });
  state.passes = passesOn(charts.dayIndex(state.day));
  const analysis = M.analyseYear(state.grid, state.sun, passesOn);
  const months = M.monthly(analysis);
  const range = charts.diagramRange(state.grid, state.sun, state.place.lat);
  drawDay();
  drawCoverage(analysis);
  const veiled = [M.GLASS, M.TREE].find((v) => state.grid.includes(v));
  for (const el of document.querySelectorAll('[data-if-filtered]')) {
    el.hidden = !veiled;
    if (veiled) el.style.setProperty('--through', `${Math.round(state.passes[veiled] * 100)}%`);
  }

  const theme = charts.readTheme(document.documentElement);
  const draw = (id, fn, data) => { const { ctx, w, h } = charts.prepare($(id)); picks[id] = fn(ctx, w, h, theme, data); };
  state.diagram = { grid: state.grid, range, place: state.place, day: state.day, passes: state.passes, zone: zone() };
  draw('diagram', charts.drawDiagram, state.diagram);
  draw('year', charts.drawYear, { analysis, day: state.day });
  draw('months', charts.drawColumns, {
    unit: ' h', step: 4,
    months: months.map((m) => ({
      back: m.possible, stack: [{ value: m.direct, fill: theme.sun }, { value: m.filtered, fill: theme.filtered }, { value: m.unseen, fill: 'hatch' }],
      tip: {
        title: `${charts.duration(m.direct * 60)} a day`,
        text: `${charts.MONTHS[m.month]}, of ${charts.duration(m.possible * 60)} of daylight`
          + (m.filtered > 0.05 ? `\n${charts.duration(m.filtered * 60)} filtered` : '')
          + (m.unseen > 0.05 ? `\n${charts.duration(m.unseen * 60)} not photographed` : ''),
      },
    })),
  });
  drawEnergy(draw, theme, passesOn);
  $('zone').textContent = `Local time, ${zone()}. Tap a day to select it.`;

  fillTable('months-table', ['Month', 'Direct sun', 'Filtered', 'Not photographed', 'Daylight'],
    months.map((m) => [charts.MONTHS[m.month], ...[m.direct, m.filtered, m.unseen, m.possible].map((v) => charts.duration(v * 60))]));
}

function fillTable(id, head, rows) {
  const row = (cells, tag) => {
    const tr = document.createElement('tr');
    tr.append(...cells.map((c) => { const el = document.createElement(tag); el.textContent = c; return el; }));
    return tr;
  };
  $(id).replaceChildren(row(head, 'th'), ...rows.map((r) => row(r, 'td')));
}

// ---------------------------------------------------------------- energy

/** Direction the window faces: as set, or else the middle of the photographed directions. */
function facing() {
  if (state.facing != null) return state.facing;
  let x = 0, y = 0;
  for (const p of state.photos) { x += Math.sin((p.pose.yaw * Math.PI) / 180); y += Math.cos((p.pose.yaw * Math.PI) / 180); }
  return Math.round(mod360((Math.atan2(x, y) * 180) / Math.PI));
}

function drawEnergy(draw, theme, passesOn) {
  if (state.weatherOn && !state.weather && !state.weatherError) fetchWeather();
  const weather = state.weatherOn ? state.weather : null;
  const plane = { facing: facing(), tilt: state.tilt }, sum = (a) => a.reduce((s, v) => s + v, 0);
  state.irradiance ??= R.yearIrradiance(state.sun, weather);
  const e = R.yearEnergy({ grid: state.grid, sun: state.sun, irradiance: state.irradiance, plane, passesOn, albedo: state.albedo });
  const [direct, diffuse, reflected, ...open] = ['direct', 'diffuse', 'reflected', 'openDirect', 'openDiffuse', 'openReflected'].map((k) => R.perMonth(e[k], state.sun.year));
  state.energy = direct.map((v, m) => ({ direct: v, diffuse: diffuse[m], reflected: reflected[m], open: open.reduce((s, a) => s + a[m], 0) }));

  const [D, F, B] = [direct, diffuse, reflected].map((a) => Math.round(sum(a))), free = sum(open.map(sum)), more = sum(e.unseen);
  const total = $('energy-total'), small = document.createElement('small');
  total.textContent = `${D + F + B} kWh/m²`;
  small.textContent = ' a year'; total.append(small);
  $('energy-text').textContent = (B ? `${D} direct, ${F} diffuse and about ${B} reflected. ` : `${D} direct and ${F} diffuse. `)
    + (free > 0 ? `Obstacles take away ${Math.round(100 * (1 - (D + F + B) / free))}% of what this window would receive in the open. ` : '')
    + (more > Math.max(5, 0.03 * free) ? `Directions that were not photographed count as blocked. They would add up to ${Math.round(more)} kWh/m² if they were open sky.` : '');

  for (const b of document.querySelectorAll('[data-weather]')) b.setAttribute('aria-pressed', (b.dataset.weather === 'average') === state.weatherOn);
  $('weather-note').textContent = !state.weatherOn
    ? 'As if there was never a cloud. Average weather uses 25 years of NASA data and sends NASA your position rounded to about 10 km.'
    : state.weatherError ? `${state.weatherError} The figures below are for a clear sky.`
    : weather ? 'Average of 2001 to 2025 with clouds, from NASA POWER.' : 'Loading average weather. The figures below are for a clear sky.';
  for (const [id, v] of [['facing', plane.facing], ['tilt', plane.tilt]]) {
    $(id).value = v;
    if (document.activeElement !== $(`n-${id}`)) $(`n-${id}`).value = v;
  }
  for (const key of ['ground', 'facades']) {
    const v = `${Math.round(state.albedo[key] * 100)}%`;
    $(key).value = state.albedo[key] * 100;
    $(`${key}-value`).textContent = $(`${key}-sum`).textContent = v;
  }
  $('facing-note').textContent = `${charts.compass(plane.facing)}. ${state.facing == null ? 'Assumed from the middle of your photos. Set it to the direction straight out of the window.' : 'Set by hand.'}`;

  const show = (v) => v.toFixed(v < 10 ? 1 : 0);
  draw('energy', charts.drawColumns, {
    digits: 0, sumLabel: true,
    months: state.energy.map((m, i) => ({
      back: m.open, stack: [{ value: m.diffuse, fill: theme.diffuse }, { value: m.reflected, fill: theme.reflected }, { value: m.direct, fill: theme.sun }],
      tip: { title: `${show(m.direct + m.diffuse + m.reflected)} kWh/m²`, text: `${charts.MONTHS[i]}: ${show(m.direct)} direct, ${show(m.diffuse)} diffuse, ${show(m.reflected)} reflected\nWithout obstacles ${show(m.open)}` },
    })),
  });
  fillTable('energy-table', ['Month', 'Direct', 'Diffuse', 'Reflected', 'Total', 'Without obstacles'],
    state.energy.map((m, i) => [charts.MONTHS[i], ...[m.direct, m.diffuse, m.reflected, m.direct + m.diffuse + m.reflected, m.open].map((v) => v.toFixed(1))]));

  const day = charts.dayIndex(state.day);
  const profile = R.dayProfile({ grid: state.grid, date: state.day, day, place: state.place, plane, weather, passes: state.passes, albedo: state.albedo, step: 2 });
  const kwh = (key) => profile.reduce((s, p) => s + p[key] / 30000, 0); // 2-minute steps
  $('profile-title').textContent = `${charts.dayLabel(state.day)}${weather ? ', average weather' : ', clear sky'}: ${(kwh('direct') + kwh('diffuse') + kwh('reflected')).toFixed(2)} kWh/m²`;
  draw('profile', charts.drawProfile, { profile });
}

let fetching = null;
async function fetchWeather() {
  const place = state.place;
  if (fetching === place) return;
  fetching = place;
  let weather = null, error = null;
  try { weather = await loadWeather(place); } catch (e) {
    console.warn(e);
    error = 'Average weather could not be loaded. Choose Average weather again to retry.';
  }
  if (fetching === place) fetching = null;
  if (state.place !== place) return; // moved meanwhile
  state.weather = weather; state.weatherError = error; state.irradiance = null;
  update();
}

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function drawDay() {
  const d = M.analyseDay(state.grid, state.day, state.place.lat, state.place.lon, state.passes);
  const time = (t) => t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const total = $('day-total'), small = document.createElement('small');
  total.textContent = d.intervals.length ? charts.duration(d.minutes) : 'None';
  small.textContent = d.rise ? `  of ${charts.duration((d.set - d.rise) / 60000)} of daylight` : '  The sun does not rise that day';
  total.append(small);
  const spans = (list) => list.map((i) => `${time(i.from)} to ${time(i.to)}`).join(', ');
  $('day-spans').textContent = spans(d.intervals);
  $('day-filtered').textContent = d.filtered.length ? `Filtered by glass or branches: ${charts.duration(d.filteredMinutes)}, ${spans(d.filtered)}` : '';
  $('day').value = `${state.day.getFullYear()}-${String(state.day.getMonth() + 1).padStart(2, '0')}-${String(state.day.getDate()).padStart(2, '0')}`;
}

/** Say how much of the sun's year falls outside the photos, and where to point the camera next. */
function drawCoverage(a) {
  const total = a.possible.reduce((s, v) => s + v, 0), unseen = a.unseen.reduce((s, v) => s + v, 0);
  const share = total ? unseen / total : 0;
  $('coverage').hidden = share < 0.01;
  const hits = new Float32Array(72);
  for (let i = 0; i < a.az.length; i++) if (a.el[i] > 0 && M.cellAt(state.grid, a.az[i], a.el[i]) === M.UNSEEN) hits[Math.floor(a.az[i] / 5) % 72]++;
  const best = hits.indexOf(Math.max(...hits));
  $('coverage-text').textContent = `${Math.round(share * 100)}% of the year's daylight hours have the sun outside your photos, mostly towards ${charts.compass(best * 5 + 2.5)}. `
    + `They count as ${state.unseenIsSky ? 'open sky' : 'blocked'}. If you can see sky there from the window, add a photo.`;
}

function drawTodo(blind) {
  const title = document.createElement('h2'), list = document.createElement('ul');
  title.textContent = 'Before the result';
  const item = (text) => { const li = document.createElement('li'); li.textContent = text; list.append(li); };
  if (!state.place) item('Set the window location.');
  state.photos.forEach((p, i) => { if (p.sources.yaw.kind === 'unknown') item(`Set the heading of photo ${i + 1}: match a landmark, tap the sun, or type it.`); });
  const actions = document.createElement('div');
  actions.className = 'tools';
  const button = (text, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'primary'; b.textContent = text; b.addEventListener('click', fn); actions.append(b); };
  if (!state.place) button('Use my location', locate);
  else if (blind >= 0) button('Match a landmark', () => { select(blind); setTab('align'); setTool('landmark'); drawStrip(); $('stage').scrollIntoView({ block: 'center' }); });
  $('todo').replaceChildren(title, list, actions);
}

// ---------------------------------------------------------------- small things

let toastTimer = 0;
function toast(text) {
  $('toast').textContent = text; $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6000);
}

function bindTips() {
  const tip = document.createElement('div');
  tip.className = 'tip'; tip.hidden = true;
  document.body.append(tip);
  const cross = document.createElement('div');
  cross.className = 'cross'; cross.hidden = true;
  document.body.append(cross);
  const hide = () => { tip.hidden = cross.hidden = true; };
  for (const id of ['diagram', 'year', 'months', 'energy', 'profile']) {
    const canvas = $(id);
    const show = (e) => {
      const hit = picks[id]?.(e.offsetX, e.offsetY);
      tip.hidden = !hit; cross.hidden = !hit?.cross;
      if (!hit) return;
      if (hit.cross) {
        const r = canvas.getBoundingClientRect();
        cross.style.cssText = `left:${r.left + hit.cross.x}px;top:${r.top + hit.cross.top}px;height:${hit.cross.bottom - hit.cross.top}px`;
      }
      const b = document.createElement('b');
      b.textContent = hit.title;
      tip.replaceChildren(b, hit.text);
      const w = tip.offsetWidth, h = tip.offsetHeight;
      tip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, e.clientX - w / 2))}px`;
      tip.style.top = `${e.clientY - h - 16 < 8 ? e.clientY + 20 : e.clientY - h - 16}px`;
    };
    canvas.addEventListener('pointermove', show);
    canvas.addEventListener('pointerdown', show);
    canvas.addEventListener('pointerleave', hide);
  }
  addEventListener('scroll', hide, { passive: true });
  $('year').addEventListener('click', (e) => { const hit = picks.year?.(e.offsetX, e.offsetY); if (hit) { state.day = hit.date; update(); } });
}

async function runExport(kind) {
  clearTimeout(heavyTimer); drawResults(); // settle any change still waiting to be drawn
  const day = new Date().toISOString().slice(0, 10);
  if (kind === 'png') save(await diagramPng(state.diagram), `solar-mask-${day}.png`);
  // These formats have no seasons: a deciduous tree counts with its yearly average.
  const passes = [...state.passes];
  passes[M.TREE] = (M.TREE_IN_LEAF + M.TREE_BARE) / 2;
  if (kind === 'csv') save(new Blob([maskCsv(state.grid, passes)], { type: 'text/csv' }), `solar-mask-${day}.csv`);
  if (kind === 'energy') save(new Blob([energyCsv(state.energy)], { type: 'text/csv' }), `solar-energy-${day}.csv`);
  if (kind === 'pvgis') save(new Blob([pvgisHorizon(state.grid, passes)], { type: 'text/plain' }), `pvgis-horizon-${day}.txt`);
}

function start() {
  buildDials(); bindStage(); bindTips();
  const actions = { camera: openCamera, files: chooseFiles, demo: openDemo };
  for (const b of document.querySelectorAll('[data-action]')) b.addEventListener('click', actions[b.dataset.action]);
  // An extra non-image type stops Chrome on Android from using the gallery picker.
  if (ANDROID) $('file').accept = 'image/*,audio/*';
  $('file').addEventListener('change', async (e) => { const files = [...e.target.files]; e.target.value = ''; await addFiles(files); });

  $('tab-align').addEventListener('click', () => setTab('align'));
  $('tab-sky').addEventListener('click', () => setTab('sky'));
  for (const t of ['align', 'sky']) {
    $(`tab-${t}`).addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const other = t === 'align' ? 'sky' : 'align';
      setTab(other); $(`tab-${other}`).focus();
    });
  }
  for (const b of document.querySelectorAll('[data-tool]')) {
    b.addEventListener('click', () => setTool(state.tool === b.dataset.tool && state.tab === 'align' ? null : b.dataset.tool));
  }
  $('align-reset').addEventListener('click', () => {
    const p = photo(), o = p.original;
    p.pose = { ...o.pose }; p.lens = { ...o.lens }; p.sources = { ...o.sources }; p.magnetic = o.magnetic;
    applyDeclination(p); setTool(null); update();
  });
  $('lens-type').addEventListener('change', (e) => {
    const p = photo(), before = p.lens.type;
    p.lens.type = e.target.value;
    if ((before === 'flat') !== (p.lens.type === 'flat')) {
      p.lens.hfov = p.lens.type === 'flat' ? cam.hfovFrom35mm(DEFAULT_FOCAL, p.width, p.height) : cam.panoHfovFrom35mm(DEFAULT_FOCAL, p.width, p.height);
      p.sources.fov = known('Assumed typical for a phone', 'guess');
      if (p.sources.tilt.kind === 'edges' || p.sources.tilt.kind === 'unknown') levelFromPicture(p);
    }
    setTool(null); update();
  });
  $('sky-undo').addEventListener('click', () => { const p = photo(), m = p.undo.pop(); if (m) { p.mask = m; p.maskVersion++; update(); } });
  $('sky-detect').addEventListener('click', () => { const p = photo(); remember(p); p.mask = detectSky(p.rgba, p.width, p.height); p.maskVersion++; update(); });
  $('photo-remove').addEventListener('click', () => {
    state.photos.splice(state.current, 1);
    if (!state.photos.length) { $('work').hidden = true; $('start').hidden = false; return; }
    select(Math.min(state.current, state.photos.length - 1)); update();
  });

  $('locate').addEventListener('click', locate);
  $('place-map').addEventListener('click', placeOnMap);
  $('lat').addEventListener('change', typePlace); $('lon').addEventListener('change', typePlace);

  $('day').addEventListener('change', (e) => {
    const [y, m, d] = e.target.value.split('-').map(Number);
    if (y > 1950 && y < 2100) { state.day = new Date(y, m - 1, d); update(); }
  });
  for (const b of document.querySelectorAll('[data-day]')) {
    b.addEventListener('click', () => {
      const [m, d] = b.dataset.day.split('-').map(Number);
      state.day = b.dataset.day === 'today' ? today() : new Date(state.day.getFullYear(), m - 1, d);
      update();
    });
  }
  for (const b of document.querySelectorAll('[data-material]')) {
    b.addEventListener('click', () => {
      state.material = b.dataset.material;
      for (const o of document.querySelectorAll('[data-material]')) o.setAttribute('aria-pressed', o === b);
      $('glass-row').hidden = state.material !== 'glass';
      setHint();
    });
  }
  $('glass').addEventListener('input', (e) => { state.glass = e.target.value / 100; $('glass-value').textContent = `${e.target.value}%`; update(); });
  for (const id of ['facing', 'tilt']) {
    const set = (e) => {
      const v = parseFloat(e.target.value), max = +$(id).max;
      if (!Number.isFinite(v)) return;
      state[id] = Math.max(0, Math.min(max, v)); update();
    };
    $(id).addEventListener('input', set); $(`n-${id}`).addEventListener('change', set);
  }
  for (const key of ['ground', 'facades']) $(key).addEventListener('input', (e) => { state.albedo[key] = e.target.value / 100; update(); });
  for (const b of document.querySelectorAll('[data-weather]')) {
    b.addEventListener('click', () => {
      state.weatherOn = b.dataset.weather === 'average'; state.weatherError = null; state.irradiance = null;
      store.set('weather', b.dataset.weather);
      update();
    });
  }
  $('unseen-open').addEventListener('change', (e) => { state.unseenIsSky = e.target.checked; update(); });
  for (const b of document.querySelectorAll('[data-export]')) b.addEventListener('click', () => runExport(b.dataset.export));
  $('about-open').addEventListener('click', () => $('about').showModal());
  $('about-close').addEventListener('click', () => $('about').close());

  let depth = 0;
  addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { depth++; $('drop').hidden = false; } });
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('drop').hidden = true; } });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => { e.preventDefault(); depth = 0; $('drop').hidden = true; if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });

  let width = innerWidth;
  addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; update(); } });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => update());
  document.fonts?.ready.then(() => update());

  try {
    const p = JSON.parse(store.get('place'));
    if (Number.isFinite(p?.lat) && Number.isFinite(p?.lon)) setPlace(p, 'stored');
  } catch { /* nothing stored */ }
}

start();
