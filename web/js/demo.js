// SYNTHETIC DATA. Every value here is invented. Loaded only with ?demo (or window.AQI_DEMO), never otherwise.
// It answers in the shape of the real services, so the app's own parsing, quality checks and fallbacks all run.
import { createSensorService } from './sensors.js';

const H = 3600, LA = 'America/Los_Angeles';
// sensors: how many outdoor sensors, their level (raw cf_1) and what is wrong with some of them.
// air: AirNow sites as [name, km north, km east, PM2.5 AQI, ozone AQI, hours old].
// Places in one 0.4° model cell share a model series, as in the real service, so cases that differ sit in different cells.
export const CASES = [
  { name: 'Pacifica', lat: 37.6138, lon: -122.4869, label: 'Sensors qualify, AirNow is farther away', model: 38,
    sensors: { n: 12, level: 27, ramp: 0.8, bad: { channels: 1, incomplete: 1, stale: 1 } }, air: [['San Francisco (sample)', 17, 7, 47, 21, 0.6]] },
  { name: 'Half Moon Bay', lat: 37.4636, lon: -122.4286, label: 'Too few usable sensors, model only', model: 38,
    sensors: { n: 5, level: 14, ramp: 0, bad: { stale: 2, channels: 1 } }, air: [] },
  { name: 'Hayward', lat: 37.6688, lon: -122.0808, label: 'Ozone-only AirNow report', model: 46,
    sensors: { n: 0 }, air: [['Hayward (sample)', 1.2, 2.1, null, 36, 0.6]] },
  { name: 'San Rafael', lat: 37.9735, lon: -122.5311, label: 'Heavy smoke, sources disagree', model: 92,
    sensors: { n: 14, level: 285, ramp: 12, bad: { channels: 2 } }, air: [['San Rafael (sample)', -0.2, 1.1, 212, 40, 0.6]] },
  { name: 'Santa Rosa', lat: 38.4404, lon: -122.7141, label: 'Everything local is stale', model: 41,
    sensors: { n: 6, level: 15, ramp: 0, bad: { stale: 6 } }, air: [['Santa Rosa (sample)', 1, 1, 52, 30, 5]] },
  { name: 'Livermore', lat: 37.6819, lon: -121.768, label: 'Sensor service is down', model: 57, sensors: { fail: true },
    air: [['Livermore (sample)', 0.6, -1.4, 61, 44, 0.6]] },
  { name: 'Paradise', lat: 39.7596, lon: -121.6219, label: 'Sensors clean, monitor very high', model: 31,
    sensors: { n: 8, level: 5, ramp: 0, bad: { channels: 1 } }, air: [['Clark Road (sample)', -0.2, 1.2, 193, 31, 0.6]] },
  { name: 'Napa', lat: 38.2975, lon: -122.2869, label: 'Nothing loads', fail: true, sensors: { fail: true }, air: [] },
  { name: 'Paris', lat: 48.8534, lon: 2.3488, tz: 'Europe/Paris', admin1: 'Île-de-France', country: 'France', cc: 'FR', label: 'Outside the US', model: 44,
    sensors: { n: 0 }, air: [] },
];
const typical = { model: 40, sensors: { n: 8, level: 18, ramp: 0.3, bad: { stale: 1 } }, air: [] };
const dist = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180)) * 111.2;
// The model case is the nearest one within a grid cell or so; sensors and monitors sit at their case.
const caseAt = p => { const c = [...CASES].sort((a, b) => dist(a, p) - dist(b, p))[0]; return dist(c, p) < 9 ? c : typical; };
const wave = (t, seed) => Math.sin(t / H / 5 + seed) * 0.6 + Math.sin(t / H / 1.7 + seed * 2) * 0.4;
const nowS = () => Date.now() / 1000;
const wait = ms => new Promise(r => setTimeout(r, ms));

// ---- sensors ----
const roster = CASES.flatMap((c, ci) => Array.from({ length: c.sensors.n || 0 }, (_, i) => {
  const bad = Object.entries(c.sensors.bad || {}).flatMap(([k, n]) => Array(n).fill(k))[i];
  const r = 0.5 + ((i * 1.37) % 3.8), th = i * 2.4;
  return { id: ci * 100 + i, lat: c.lat + (r / 111.2) * Math.sin(th), lon: c.lon + (r / 88) * Math.cos(th), outdoor: true, bad, ci };
}));
export const syntheticUpstream = {
  async discover(b) {
    await wait(120);
    return roster.filter(s => s.lat >= b.s && s.lat <= b.n && s.lon >= b.w && s.lon <= b.e).map(({ id, lat, lon, outdoor }) => ({ id, lat, lon, outdoor }));
  },
  async seen(ids) {
    return new Map(ids.map(id => [id, Math.floor(nowS()) - (roster.find(x => x.id === id).bad === 'stale' ? 3 * H : 90)]));
  },
  async history(id, start, end) {
    await wait(120);
    const s = roster.find(x => x.id === id), { level, ramp } = CASES[s.ci].sensors, rows = [];
    for (let t = start; t < end; t += 600) {
      const age = (nowS() - t) / H;
      if (s.bad === 'stale' && age < 3) continue;
      if (s.bad === 'incomplete' && (t / 600) % 6 < 3) continue;
      const v = Math.max(0, (level - ramp * age) * (1 + 0.12 * wave(t, 1) + 0.05 * wave(t, id)) * (0.92 + (id % 7) * 0.025));
      rows.push({ t, a: +v.toFixed(1), b: +(s.bad === 'channels' ? v * 0.2 : v * 1.04).toFixed(1), rh: 68 + 8 * wave(t, 3) });
    }
    return rows;
  },
};
export const sensorsDownAt = (lat, lon) => !!caseAt({ lat, lon }).sensors.fail;
const service = createSensorService(syntheticUpstream);
export async function sensorsFor(lat, lon) {
  if (sensorsDownAt(lat, lon)) { await wait(250); throw new Error('synthetic outage'); }
  return service.read(lat, lon);
}

// ---- the app's other requests ----
function model(q) {
  const lats = q.get('latitude').split(',').map(Number), lons = q.get('longitude').split(',').map(Number), vars = q.get('hourly').split(',');
  const t0 = Math.floor(nowS() / 86400) * 86400 - q.get('past_days') * 86400, n = (+q.get('past_days') + +q.get('forecast_days')) * 24;
  const one = (lat, lon) => {
    const c = caseAt({ lat, lon });
    if (c.fail && lats.length === 1) throw new Error('synthetic outage');
    const time = Array.from({ length: n }, (_, i) => t0 + i * H), hourly = { time };
    const aqi = time.map(t => Math.max(3, Math.round((c.model ?? 40) * (1 + 0.28 * wave(t, 2) - 0.28 * wave(nowS(), 2)))));
    for (const k of vars) {
      const f = k === 'us_aqi' || k.includes('pm2_5') ? 1 : k.includes('ozone') ? 0.7 : 0.25;
      hourly[k] = aqi.map(v => (k.startsWith('us_aqi') ? Math.round(v * f) : +(v * f * 0.35).toFixed(1)));
    }
    return { timezone: c.tz || (q.get('timezone') === 'auto' ? LA : q.get('timezone')), hourly, hourly_units: { pm2_5: 'μg/m³' } };
  };
  const out = lats.map((la, i) => one(la, lons[i]));
  return out.length === 1 ? out[0] : out;
}
function monitors(q) {
  const [w, s, e, n] = q.get('geometry').split(',').map(Number);
  const f = (name, type) => ({ name, type: `esriFieldType${type}` });
  const sites = CASES.flatMap(c => c.air.map(([name, dn, de, pm, o3, old]) => ({ name, lat: c.lat + dn / 111.2, lon: c.lon + de / 88, pm, o3, old })))
    .filter(x => x.lon >= w && x.lon <= e && x.lat >= s && x.lat <= n);
  return {
    fields: [f('SiteName', 'String'), f('AQSID', 'String'), f('PM25_AQI', 'Integer'), f('OZONE_AQI', 'Integer'), f('LocalTimeString', 'String')],
    features: sites.map(x => ({ geometry: { x: x.lon, y: x.lat },
      attributes: { SiteName: x.name, AQSID: x.name, PM25_AQI: x.pm ?? -999, OZONE_AQI: x.o3 ?? -999, LocalTimeString: new Date(Date.now() - x.old * H * 1000).toISOString() } })),
  };
}
const geocode = q => ({ results: CASES.filter(c => c.name.toLowerCase().startsWith(q.get('name').toLowerCase())).map((c, i) => ({
  id: i + 1, name: c.name, latitude: c.lat, longitude: c.lon, timezone: c.tz || LA, admin1: c.admin1 || 'California', country: c.country || 'United States', country_code: c.cc || 'US' })) });

export async function respond(url) {
  await wait(180);
  const u = new URL(url), q = u.searchParams;
  if (u.host.startsWith('geocoding')) return geocode(q);
  if (u.host.endsWith('open-meteo.com')) return model(q);
  return monitors(q);
}
