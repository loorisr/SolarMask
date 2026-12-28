// Builds EXIF blocks like those of phones, for the tests and the example photos.

const rational = (v, signed) => { const d = 1000000; const b = Buffer.alloc(8); signed ? b.writeInt32BE(Math.round(v * d)) : b.writeUInt32BE(Math.round(v * d / 1000)); b.writeUInt32BE(signed ? d : d / 1000, 4); return b; };
const TYPES = {
  ascii: (v) => [2, v.length + 1, Buffer.from(v + '\0')],
  short: (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v); return [3, 1, b]; },
  long: (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return [4, 1, b]; },
  rational: (v) => [5, [v].flat().length, Buffer.concat([v].flat().map((x) => rational(x)))],
  srational: (v) => [10, [v].flat().length, Buffer.concat([v].flat().map((x) => rational(x, true)))],
  bytes: (v) => [7, v.length, v],
};

/** Serialise [tag, type, value] entries as an IFD located at `offset` from the TIFF header. */
function ifd(entries, offset) {
  const head = Buffer.alloc(2 + entries.length * 12 + 4);
  head.writeUInt16BE(entries.length);
  const extra = [];
  let at = offset + head.length;
  entries.forEach(([tag, type, value], i) => {
    const [code, count, data] = TYPES[type](value), e = 2 + i * 12;
    head.writeUInt16BE(tag, e); head.writeUInt16BE(code, e + 2); head.writeUInt32BE(count, e + 4);
    if (data.length <= 4 && type !== 'bytes') data.copy(head, e + 8);
    else { head.writeUInt32BE(at, e + 8); extra.push(data); at += data.length; }
  });
  return Buffer.concat([head, ...extra]);
}

const dms = (v) => { const a = Math.abs(v), d = Math.floor(a), m = Math.floor((a - d) * 60); return [d, m, ((a - d) * 60 - m) * 60]; };

export function exifBlock({ lat, lon, heading, headingRef = 'T', gravity, focal35, takenAt, elevationAngle }) {
  const exif = [[0x9003, 'ascii', takenAt], [0x9011, 'ascii', '+01:00']];
  if (gravity) exif.push([0x927c, 'bytes', Buffer.concat([Buffer.from('Apple iOS\0\0\x01MM', 'latin1'), ifd([[8, 'srational', gravity]], 14)])]);
  if (elevationAngle != null) exif.push([0x9405, 'srational', elevationAngle]);
  if (focal35) exif.push([0xa405, 'short', focal35]);
  const gps = [];
  if (lat != null) gps.push([1, 'ascii', lat < 0 ? 'S' : 'N'], [2, 'rational', dms(lat)], [3, 'ascii', lon < 0 ? 'W' : 'E'], [4, 'rational', dms(lon)]);
  if (heading != null) gps.push([16, 'ascii', headingRef], [17, 'rational', heading]);
  const base = (a, b) => ifd([[0x8769, 'long', a], [0x8825, 'long', b]], 8);
  const exifAt = 8 + base(0, 0).length, exifIfd = ifd(exif, exifAt), gpsAt = exifAt + exifIfd.length;
  const header = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8]);
  return Buffer.concat([Buffer.from('Exif\0\0'), header, base(exifAt, gpsAt), exifIfd, ifd(gps, gpsAt)]);
}

/** Insert an EXIF block right after the start of a JPEG. */
export function withExif(jpeg, fields) {
  const block = exifBlock(fields), marker = Buffer.from([0xff, 0xe1, 0, 0]);
  marker.writeUInt16BE(block.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), marker, block, jpeg.subarray(2)]);
}
