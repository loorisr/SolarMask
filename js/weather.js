// Average weather from NASA POWER: monthly means of direct and diffuse radiation over 2001-2025.
// Only a position rounded to 0.1 degree (about 10 km) is sent. The data grid is about 100 km wide.

import { clearSky } from './radiation.js';
import { sunPosition } from './solar.js';

const KEYS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const round = (v) => Math.round(v * 10) / 10;

/** Mean daily clear-sky direct normal and diffuse horizontal energy for each month, in kWh/m2. */
export function clearMonths(lat, lon) {
  return KEYS.map((_, m) => {
    let direct = 0, diffuse = 0;
    const days = [3, 10, 17, 24, 30].map((d) => Math.min(d, m === 1 ? 27 : 30));
    for (const d of days) {
      const start = Date.UTC(2026, m, d), day = Math.round((start - Date.UTC(2026, 0, 1)) / 86400000);
      for (let t = 5; t < 1440; t += 10) {
        const c = clearSky(sunPosition(start + t * 60000, lat, lon).el, day);
        direct += c.dni / 6000; diffuse += c.dhi / 6000;
      }
    }
    return { direct: direct / days.length, diffuse: diffuse / days.length };
  });
}

/** Turn a POWER climatology reply into factors to apply to the clear-sky model. */
export function weatherFactors(reply, lat, lon) {
  const p = reply.properties.parameter, clear = clearMonths(lat, lon);
  const factors = (name, key) => KEYS.map((k, m) => {
    const v = p[name]?.[k];
    if (!Number.isFinite(v) || v < -900) throw new Error('No radiation data for this place.');
    return clear[m][key] > 0.05 ? Math.max(0, v) / clear[m][key] : 1; // polar night: nothing to scale
  });
  return { direct: factors('ALLSKY_SFC_SW_DNI', 'direct'), diffuse: factors('ALLSKY_SFC_SW_DIFF', 'diffuse') };
}

export async function loadWeather(place) {
  const lat = round(place.lat), lon = round(place.lon), key = `solarmask.weather.${lat},${lon}`;
  try {
    const stored = JSON.parse(localStorage.getItem(key));
    if (stored?.direct?.length === 12 && stored?.diffuse?.length === 12) return stored;
  } catch { /* fetch it again */ }
  const reply = await fetch('https://power.larc.nasa.gov/api/temporal/climatology/point'
    + `?parameters=ALLSKY_SFC_SW_DNI,ALLSKY_SFC_SW_DIFF&community=RE&longitude=${lon}&latitude=${lat}&format=JSON`,
  { signal: AbortSignal.timeout(20000), referrerPolicy: 'no-referrer' });
  if (!reply.ok) throw new Error(`NASA POWER answered ${reply.status}.`);
  const weather = weatherFactors(await reply.json(), lat, lon);
  try { localStorage.setItem(key, JSON.stringify(weather)); } catch { /* storage full or blocked */ }
  return weather;
}
