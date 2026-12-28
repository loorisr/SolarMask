// Minimal photo metadata reader: position, camera orientation, focal length and capture time.
// It looks for the "Exif" block itself, so it works for JPEG, HEIC, WebP and AVIF alike.
//
// Where the camera orientation can come from:
//   heading     EXIF GPSImgDirection (most phones, when location is on), or GPano in panoramas
//   pitch/roll  Apple maker note: gravity vector (iPhone); EXIF CameraElevationAngle (rare);
//               GPano pose in Android panoramas and photo spheres

import { levelFromVertical } from './camera.js';

const MAKER_NOTE = 0x927c;
const SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

function readIfd(view, tiff, offset, le) {
  const tags = new Map();
  const at = tiff + offset;
  if (at + 2 > view.byteLength) return tags;
  const count = view.getUint16(at, le);
  for (let i = 0; i < count; i++) {
    const e = at + 2 + i * 12;
    if (e + 12 > view.byteLength) break;
    const tag = view.getUint16(e, le), type = view.getUint16(e + 2, le), n = view.getUint32(e + 4, le);
    if (tag === MAKER_NOTE) { tags.set(tag, [tiff + view.getUint32(e + 8, le)]); continue; } // its position
    const size = (SIZES[type] || 0) * n;
    if (!size || n > 1024) continue;
    const p = size > 4 ? tiff + view.getUint32(e + 8, le) : e + 8;
    if (p + size > view.byteLength) continue;
    const values = [];
    for (let k = 0; k < n; k++) {
      const q = p + k * SIZES[type];
      if (type === 5) values.push(view.getUint32(q, le) / view.getUint32(q + 4, le));
      else if (type === 10) values.push(view.getInt32(q, le) / view.getInt32(q + 4, le));
      else if (type === 3) values.push(view.getUint16(q, le));
      else if (type === 4) values.push(view.getUint32(q, le));
      else if (type === 9) values.push(view.getInt32(q, le));
      else values.push(view.getUint8(q));
    }
    tags.set(tag, type === 2 ? String.fromCharCode(...values).replace(/\0.*$/s, '').trim() : values);
  }
  return tags;
}

function findTiff(bytes) {
  const sig = [0x45, 0x78, 0x69, 0x66, 0, 0]; // "Exif\0\0"
  for (let i = bytes.indexOf(0x45); i >= 0 && i < bytes.length - 14; i = bytes.indexOf(0x45, i + 1)) {
    if (!sig.every((b, k) => bytes[i + k] === b)) continue;
    const order = bytes[i + 6];
    if ((order === 0x49 || order === 0x4d) && bytes[i + 7] === order) return i + 6;
  }
  return -1;
}

/** Gravity recorded by iPhones, in device axes (x right, y top, z out of the screen), in g. */
function appleGravity(view, at) {
  const text = 'Apple iOS\0';
  if (at + 14 > view.byteLength || ![...text].every((c, i) => view.getUint8(at + i) === c.charCodeAt(0))) return null;
  const g = readIfd(view, at, 14, view.getUint8(at + 12) === 0x49).get(0x0008);
  if (g?.length !== 3 || !g.every(Number.isFinite)) return null;
  const size = Math.hypot(...g);
  return size > 0.8 && size < 1.2 ? g : null; // otherwise the phone was being shaken
}

/**
 * Pitch and roll of the rear camera from the gravity vector, for a displayed image of width x height.
 * The top of the image is the device side that was highest, along the axis matching the image shape:
 * unlike the EXIF orientation tag, this still holds after a phone has re-encoded the file.
 */
export function levelFromGravity([gx, gy, gz], width, height) {
  const up = [-gx, -gy, -gz];
  const portrait = width === height ? Math.abs(gy) > Math.abs(gx) : width < height;
  // Image axes in device axes: top = (0, s, 0), right = (s, 0, 0) or top = (s, 0, 0), right = (0, -s, 0).
  const s = (portrait ? up[1] : up[0]) < 0 ? -1 : 1;
  return portrait
    ? levelFromVertical([s * up[0], s * up[1], -up[2]])
    : levelFromVertical([-s * up[1], s * up[0], -up[2]]);
}

/** Google's panorama metadata (XMP), or null. */
function readGPano(bytes) {
  const text = new TextDecoder('latin1').decode(bytes.subarray(0, 262144));
  if (!text.includes('GPano:')) return null;
  const raw = (name) => new RegExp(`GPano:${name}(?:\\s*=\\s*"|>)([^"<]+)`).exec(text)?.[1];
  const num = (name) => { const v = parseFloat(raw(name)); return Number.isFinite(v) ? v : null; };
  const full = num('FullPanoWidthPixels'), crop = num('CroppedAreaImageWidthPixels');
  const fullH = num('FullPanoHeightPixels'), cropH = num('CroppedAreaImageHeightPixels'), top = num('CroppedAreaTopPixels');
  const equirectangular = raw('ProjectionType') !== 'cylindrical';
  return {
    type: equirectangular ? 'sphere' : 'pano',
    hfov: full > 0 && crop > 0 ? Math.min(360, (crop / full) * 360) : null,
    heading: num('PoseHeadingDegrees'),
    roll: num('PoseRollDegrees'),
    // Elevation of the middle row of the picture.
    pitch: equirectangular && fullH > 0 && cropH > 0 && top != null
      ? 90 - ((top + cropH / 2) / fullH) * 180 + (num('PosePitchDegrees') ?? 0) : num('PosePitchDegrees'),
  };
}

/**
 * Returns {lat, lon, heading, headingRef 'T'|'M', gravity, elevationAngle, focal35, zoom, takenAt, camera, pano};
 * missing fields are null.
 */
export function readExif(buffer) {
  const out = {
    lat: null, lon: null, heading: null, headingRef: null, gravity: null, elevationAngle: null,
    focal35: null, zoom: null, takenAt: null, camera: null, pano: null,
  };
  const bytes = new Uint8Array(buffer);
  out.pano = readGPano(bytes);
  const tiff = findTiff(bytes);
  if (tiff < 0) return out;
  const view = new DataView(buffer);
  const le = bytes[tiff] === 0x49;
  const ifd0 = readIfd(view, tiff, view.getUint32(tiff + 4, le), le);
  const exif = ifd0.has(0x8769) ? readIfd(view, tiff, ifd0.get(0x8769)[0], le) : new Map();
  const gps = ifd0.has(0x8825) ? readIfd(view, tiff, ifd0.get(0x8825)[0], le) : new Map();

  out.camera = ifd0.get(0x0110) || null;
  const f35 = exif.get(0xa405)?.[0];
  if (f35 > 5 && f35 < 1000) out.focal35 = f35;
  const zoom = exif.get(0xa404)?.[0];
  if (zoom > 1.01) out.zoom = zoom;
  const elevationAngle = exif.get(0x9405)?.[0];
  if (Number.isFinite(elevationAngle) && Math.abs(elevationAngle) <= 90) out.elevationAngle = elevationAngle;
  if (exif.has(MAKER_NOTE)) out.gravity = appleGravity(view, exif.get(MAKER_NOTE)[0]);

  const time = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(exif.get(0x9003) || '');
  if (time) {
    const [, y, mo, d, h, mi, s] = time;
    const offset = /^[+-]\d\d:\d\d$/.test(exif.get(0x9011) || '') ? exif.get(0x9011) : '';
    const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${offset}`); // no offset: this device's time zone
    if (!Number.isNaN(+date)) out.takenAt = date;
  }

  const degrees = (v) => (v?.length === 3 ? v[0] + v[1] / 60 + v[2] / 3600 : NaN);
  const lat = degrees(gps.get(2)), lon = degrees(gps.get(4));
  // Some phones blank the position with zeros when a browser asks for the file.
  if (Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon) && lat <= 90 && lon <= 180) {
    out.lat = gps.get(1) === 'S' ? -lat : lat;
    out.lon = gps.get(3) === 'W' ? -lon : lon;
  }
  const heading = gps.get(17)?.[0];
  if (Number.isFinite(heading) && heading >= 0 && heading <= 360) {
    out.heading = heading % 360;
    out.headingRef = gps.get(16) === 'M' ? 'M' : 'T';
  }
  return out;
}

/** Capture time from names such as PXL_20260621_101530123.jpg (UTC) or IMG_20260621_121530.jpg (local time). */
export function timeFromName(name) {
  const m = /(PXL_)?(20\d\d)([01]\d)([0-3]\d)[_-]([0-2]\d)([0-5]\d)([0-5]\d)/.exec(name);
  if (!m) return null;
  const parts = [+m[2], m[3] - 1, +m[4], +m[5], +m[6], +m[7]];
  const date = m[1] ? new Date(Date.UTC(...parts)) : new Date(...parts);
  return Number.isNaN(+date) ? null : date;
}
