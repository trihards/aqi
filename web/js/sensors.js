// Local PM2.5 estimate from nearby outdoor PurpleAir sensors, cached on demand.
//
// Nothing here runs on a schedule: a place costs API points only when someone opens it, and what was
// fetched is shared by every place that uses the same sensors. The upstream is injected. Today that is
// synthetic data; a live one has to run on a server, because it holds the API key.
//   upstream.discover({ s, w, n, e })  -> [{ id, lat, lon, outdoor }]
//   upstream.history(id, start, end)   -> [{ t, a, b, rh }]   10-minute averages, t = window start (epoch s)
//                                         a, b = pm2.5_cf_1_a / _b
// The result carries counts and values only: no sensor ids and no coordinates leave this module.
import { hourlyPM25, nowcast, pm25Aqi, median, NOWCAST_HOURS, QA } from './pm25.js';

export const LOCAL = {
  radiiKm: [5, 10],     // look within 5 km, then 10 km if too few qualify; never further
  minSensors: 3,        // fewer than this is not shown as a local estimate
  perRing: 10,          // nearest sensors read per ring: bounds the cost in dense cities
  displayHours: 6,      // history drawn; every drawn point still gets a full 12-hour NowCast window
};
const HISTORY_HOURS = LOCAL.displayHours + NOWCAST_HOURS;
const META_TTL = 24 * 3600e3, DATA_TTL = 10 * 60e3, CELL = 0.1, W = 600, H = 3600;
const FIELDS = { discover: 3, history: 3 };   // single-point fields per row, for the running estimate

const kmBetween = (a, b) => {
  const r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r;
  return 6371 * Math.hypot(x, y);
};

// store: optional { get(key), set(key, value) }, sync or async. Memory by default; durable storage on a server.
export function createSensorService(upstream, { clock = () => Date.now(), store } = {}) {
  const mem = new Map(), flying = new Map();
  const load = async key => mem.get(key) ?? await store?.get(key);
  const keep = async (key, v) => { mem.set(key, v); await store?.set(key, v); };
  const usage = { calls: 0, points: 0 };

  // Simultaneous requests for the same thing share one upstream call.
  const once = (key, run) => {
    if (!flying.has(key)) flying.set(key, run().finally(() => flying.delete(key)));
    return flying.get(key);
  };

  function sensorsNear(p) {
    const i = Math.floor(p.lat / CELL + 1e-9), j = Math.floor(p.lon / CELL + 1e-9), key = `cell:${i},${j}`;
    return once(key, async () => {
      const hit = await load(key);
      if (hit && clock() - hit.at < META_TTL) return hit.list;
      const reach = LOCAL.radiiKm.at(-1), dLat = reach / 111, dLon = dLat / Math.max(0.2, Math.cos((p.lat * Math.PI) / 180));
      const list = await upstream.discover({ s: i * CELL - dLat, n: (i + 1) * CELL + dLat, w: j * CELL - dLon, e: (j + 1) * CELL + dLon });
      usage.calls++; usage.points += 5 + FIELDS.discover * list.length;
      await keep(key, { at: clock(), list });
      return list;
    });
  }

  // Keeps 18 hours of windows per sensor. A refresh asks only for the last hour held onwards.
  function rowsFor(id) {
    const key = `sensor:${id}`;
    return once(key, async () => {
      const hit = await load(key);
      if (hit && clock() - hit.at < DATA_TTL) return hit.rows;
      const end = Math.floor(clock() / 1000 / W) * W, floor = Math.floor(end / H) * H - HISTORY_HOURS * H;
      const held = [...(hit?.rows.keys() || [])];
      const start = held.length ? Math.max(floor, Math.max(...held) - H) : floor;
      let got;
      try { got = await upstream.history(id, start, end); }
      catch (e) { if (hit) return hit.rows; throw e; }   // held rows still face the 20-minute freshness rule
      usage.calls++; usage.points += 2 + FIELDS.history * got.length;
      const rows = new Map([...(hit?.rows || [])].filter(([t]) => t >= floor));
      for (const r of got) if (r.t >= floor && r.t < end) rows.set(r.t, r);
      await keep(key, { at: clock(), rows });
      return rows;
    });
  }

  // One sensor's NowCast at the end of each displayed hour, or the reason it can't be used now.
  function assess(rows, lastEnd) {
    const newest = rows.size ? Math.max(...rows.keys()) + W : 0;
    if (clock() - newest * 1000 > QA.freshMs) return { why: 'stale' };
    const hourly = [];   // newest first
    for (let k = 1; k <= HISTORY_HOURS; k++) {
      const t0 = lastEnd - k * H, win = [];
      for (let q = 0; q < QA.windowsPerHour; q++) { const r = rows.get(t0 + q * W); if (r) win.push(r); }
      hourly.push(hourlyPM25(win));
    }
    const pm = hourly.map(h => h.pm);
    const series = Array.from({ length: LOCAL.displayHours + 1 }, (_, k) => nowcast(pm.slice(k, k + NOWCAST_HOURS)));
    if (series[0] == null) return { why: hourly.slice(0, 3).some(h => h.why === 'channels') ? 'channels' : 'incomplete' };
    return { series };
  }

  async function read(lat, lon) {
    const near = (await sensorsNear({ lat, lon })).filter(s => s.outdoor)
      .map(s => ({ id: s.id, km: kmBetween({ lat, lon }, s) })).sort((a, b) => a.km - b.km);
    const lastEnd = Math.floor(clock() / 1000 / H) * H;
    const rejected = { stale: 0, channels: 0, incomplete: 0 }, good = [];
    let from = 0, radiusKm = 0, checked = 0;
    for (radiusKm of LOCAL.radiiKm) {
      const ring = near.filter(s => s.km > from && s.km <= radiusKm || (from === 0 && s.km === 0)).slice(0, LOCAL.perRing);
      from = radiusKm;
      const settled = await Promise.allSettled(ring.map(s => rowsFor(s.id)));
      if (ring.length && settled.every(x => x.status === 'rejected')) throw settled[0].reason;
      for (const x of settled) {
        checked++;
        const a = x.status === 'fulfilled' ? assess(x.value, lastEnd) : { why: 'stale' };
        if (a.series) good.push(a.series); else rejected[a.why]++;
      }
      if (good.length >= LOCAL.minSensors) break;
    }
    const base = { radiusKm, checked, used: good.length, rejected, fetchedAt: clock() };
    if (good.length < LOCAL.minSensors) return { ...base, status: checked ? 'few' : 'none', hours: [] };
    const hours = good[0].map((_, k) => {
      const v = good.map(s => s[k]).filter(x => x != null);
      const pm = v.length >= LOCAL.minSensors ? median(v) : null;
      return { t: lastEnd - k * H, pm, aqi: pm25Aqi(pm), n: v.length };
    }).reverse();
    return { ...base, status: 'ok', hours, ...hours.at(-1) };
  }

  return { read, usage };
}
