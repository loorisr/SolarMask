// Magnetic declination from the World Magnetic Model WMM2025 (NOAA/NCEI and BGS, public domain).
// Phone compasses point to magnetic north; the sun is computed from true north.

const EPOCH = 2025;
const N = 12;
// g, h, dg/dt, dh/dt for (n, m) = (1,0), (1,1), (2,0), (2,1), (2,2), ...
const COEFFICIENTS = [
  -29351.8,0,12,0, -1410.8,4545.4,9.7,-21.5, -2556.6,0,-11.6,0, 2951.1,-3133.6,-5.2,-27.7,
  1649.3,-815.1,-8,-12.1, 1361,0,-1.3,0, -2404.1,-56.6,-4.2,4, 1243.8,237.5,0.4,-0.3, 453.6,-549.5,-15.6,-4.1,
  895,0,-1.6,0, 799.5,278.6,-2.4,-1.1, 55.7,-133.9,-6,4.1, -281.1,212,5.6,1.6, 12.1,-375.6,-7,-4.4,
  -233.2,0,0.6,0, 368.9,45.4,1.4,-0.5, 187.2,220.2,0,2.2, -138.7,-122.9,0.6,0.4, -142,43,2.2,1.7,
  20.9,106.1,0.9,1.9, 64.4,0,-0.2,0, 63.8,-18.4,-0.4,0.3, 76.9,16.8,0.9,-1.6, -115.7,48.8,1.2,-0.4,
  -40.9,-59.8,-0.9,0.9, 14.9,10.9,0.3,0.7, -60.7,72.7,0.9,0.9, 79.5,0,0,0, -77,-48.9,-0.1,0.6,
  -8.8,-14.4,-0.1,0.5, 59.3,-1,0.5,-0.8, 15.8,23.4,-0.1,0, 2.5,-7.4,-0.8,-1, -11.1,-25.1,-0.8,0.6,
  14.2,-2.3,0.8,-0.2, 23.2,0,-0.1,0, 10.8,7.1,0.2,-0.2, -17.5,-12.6,0,0.5, 2,11.4,0.5,-0.4,
  -21.7,-9.7,-0.1,0.4, 16.9,12.7,0.3,-0.5, 15,0.7,0.2,-0.6, -16.8,-5.2,0,0.3, 0.9,3.9,0.2,0.2, 4.6,0,0,0,
  7.8,-24.8,-0.1,-0.3, 3,12.2,0.1,0.3, -0.2,8.3,0.3,-0.3, -2.5,-3.3,-0.3,0.3, -13.1,-5.2,0,0.2,
  2.4,7.2,0.3,-0.1, 8.6,-0.6,-0.1,-0.2, -8.7,0.8,0.1,0.4, -12.9,10,-0.1,0.1, -1.3,0,0.1,0, -6.4,3.3,0,0,
  0.2,0,0.1,0, 2,2.4,0.1,-0.2, -1,5.3,0,0.1, -0.6,-9.1,-0.3,-0.1, -0.9,0.4,0,0.1, 1.5,-4.2,-0.1,0,
  0.9,-3.8,-0.1,-0.1, -2.7,0.9,0,0.2, -3.9,-9.1,0,0, 2.9,0,0,0, -1.5,0,0,0, -2.5,2.9,0,0.1, 2.4,-0.6,0,0,
  -0.6,0.2,0,0.1, -0.1,0.5,-0.1,0, -0.6,-0.3,0,0, -0.1,-1.2,0,0.1, 1.1,-1.7,-0.1,0, -1,-2.9,-0.1,0,
  -0.2,-1.8,-0.1,0, 2.6,-2.3,-0.1,0, -2,0,0,0, -0.2,-1.3,0,0, 0.3,0.7,0,0, 1.2,1,0,-0.1, -1.3,-1.4,0,0.1,
  0.6,0,0,0, 0.6,0.6,0.1,0, 0.5,-0.1,0,0, -0.1,0.8,0,0, -0.4,0.1,0,0, -0.2,-1,-0.1,0, -1.3,0.1,0,0,
  -0.7,0.2,-0.1,-0.1,
];

/** Declination in degrees (east positive) at sea level: true heading = magnetic heading + declination. */
export function declination(lat, lon, date = new Date()) {
  const RAD = Math.PI / 180;
  const year = date.getUTCFullYear() + date.getUTCMonth() / 12;
  const t = Math.max(0, Math.min(5, year - EPOCH));

  // Geodetic to geocentric latitude and radius on the WGS84 ellipsoid.
  const a = 6378.137, b = 6356.7523142, phi = Math.max(-89.99, Math.min(89.99, lat)) * RAD;
  const rc = (a * a) / Math.hypot(a * Math.cos(phi), b * Math.sin(phi));
  const x = rc * Math.cos(phi), z = rc * (b * b) / (a * a) * Math.sin(phi);
  const r = Math.hypot(x, z), phiC = Math.atan2(z, x);
  const cosT = Math.sin(phiC), sinT = Math.cos(phiC); // colatitude
  const lambda = lon * RAD;

  // Schmidt semi-normalised associated Legendre functions and their colatitude derivatives.
  const P = [[1]], D = [[0]];
  let north = 0, east = 0, down = 0, k = 0;
  for (let n = 1; n <= N; n++) {
    P[n] = []; D[n] = [];
    const scale = (6371.2 / r) ** (n + 2);
    for (let m = 0; m <= n; m++) {
      if (m === n) {
        const c = n === 1 ? 1 : Math.sqrt(1 - 1 / (2 * n));
        P[n][n] = c * sinT * P[n - 1][n - 1];
        D[n][n] = c * (sinT * D[n - 1][n - 1] + cosT * P[n - 1][n - 1]);
      } else {
        const c = Math.sqrt(n * n - m * m), e = Math.sqrt((n - 1) ** 2 - m * m);
        const p2 = n > 1 && m <= n - 2 ? P[n - 2][m] : 0, d2 = n > 1 && m <= n - 2 ? D[n - 2][m] : 0;
        P[n][m] = ((2 * n - 1) * cosT * P[n - 1][m] - e * p2) / c;
        D[n][m] = ((2 * n - 1) * (cosT * D[n - 1][m] - sinT * P[n - 1][m]) - e * d2) / c;
      }
      const g = COEFFICIENTS[k] + t * COEFFICIENTS[k + 2];
      const h = COEFFICIENTS[k + 1] + t * COEFFICIENTS[k + 3];
      k += 4;
      const cos = Math.cos(m * lambda), sin = Math.sin(m * lambda);
      north += scale * (g * cos + h * sin) * D[n][m];
      east += (scale * m * (g * sin - h * cos) * P[n][m]) / sinT;
      down -= scale * (n + 1) * (g * cos + h * sin) * P[n][m];
    }
  }
  const psi = phiC - phi; // rotate back to the geodetic frame
  const geodeticNorth = north * Math.cos(psi) - down * Math.sin(psi);
  return Math.atan2(east, geodeticNorth) / RAD;
}
