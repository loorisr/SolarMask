// Sun position (Meeus / NOAA low-accuracy algorithm, better than 0.02° for 1950-2050).
// All angles are in degrees. Azimuth is clockwise from true north.

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

export const mod360 = (x) => ((x % 360) + 360) % 360;
/** Signed smallest difference a - b, in (-180, 180]. */
export const angleDiff = (a, b) => {
  const d = mod360(a - b);
  return d > 180 ? d - 360 : d;
};

/** Declination (deg) and equation of time (minutes) for a timestamp in ms. */
export function sunEphemeris(ms) {
  const T = (ms / 86400000 + 2440587.5 - 2451545) / 36525;
  const L0 = mod360(280.46646 + T * (36000.76983 + T * 0.0003032));
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C =
    Math.sin(M * RAD) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * M * RAD) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * M * RAD) * 0.000289;
  const omega = 125.04 - 1934.136 * T;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);
  const declination = Math.asin(Math.sin(eps * RAD) * Math.sin(lambda * RAD)) * DEG;
  const y = Math.tan((eps / 2) * RAD) ** 2;
  const eqTime =
    4 * DEG *
    (y * Math.sin(2 * L0 * RAD) -
      2 * e * Math.sin(M * RAD) +
      4 * e * y * Math.sin(M * RAD) * Math.cos(2 * L0 * RAD) -
      0.5 * y * y * Math.sin(4 * L0 * RAD) -
      1.25 * e * e * Math.sin(2 * M * RAD));
  return { declination, eqTime };
}

/** Atmospheric refraction to add to a true elevation (Saemundsson), degrees. */
export function refraction(el) {
  if (el < -1 || el > 89) return 0;
  return 1.02 / Math.tan((el + 10.3 / (el + 5.11)) * RAD) / 60;
}

/** Apparent sun position {az, el} seen from lat/lon at a Date or ms timestamp. */
export function sunPosition(date, lat, lon) {
  const ms = +date;
  const { declination, eqTime } = sunEphemeris(ms);
  const utcMinutes = (((ms / 60000) % 1440) + 1440) % 1440;
  const hourAngle = angleDiff((utcMinutes + eqTime + 4 * lon) / 4 - 180, 0) * RAD;
  const phi = lat * RAD;
  const dec = declination * RAD;
  const east = -Math.cos(dec) * Math.sin(hourAngle);
  const north = Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.sin(phi) * Math.cos(hourAngle);
  const up = Math.sin(dec) * Math.sin(phi) + Math.cos(dec) * Math.cos(phi) * Math.cos(hourAngle);
  const el = Math.asin(Math.max(-1, Math.min(1, up))) * DEG;
  return { az: mod360(Math.atan2(east, north) * DEG), el: el + refraction(el) };
}

/** Initial great-circle bearing (deg) and distance (m) from one point to another. */
export function bearing(from, to) {
  const p1 = from.lat * RAD, p2 = to.lat * RAD, dl = (to.lon - from.lon) * RAD;
  const az = mod360(Math.atan2(
    Math.sin(dl) * Math.cos(p2),
    Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) * DEG);
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return { az, distance: 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h))) };
}
