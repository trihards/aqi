// Local PM2.5 estimate from nearby outdoor PurpleAir sensors, cached on demand.
//
// Nothing here runs on a schedule: a place costs API points only when someone opens it, and what was
// fetched is shared by every place that uses the same sensors. The upstream is injected. The live one
// runs only on the private server, because it holds the API key.
//   upstream.discover({ s, w, n, e })  -> [{ id, lat, lon, outdoor }]
//   upstream.seen(ids)                 -> Map id -> last report (epoch s)
//   upstream.history(id, start, end)   -> [{ t, a, b, rh }]   10-minute averages, t = window start (epoch s)
//                                         a, b = pm2.5_cf_1_a / _b
// The result carries counts and values only: no sensor ids and no coordinates leave this module.
import { hourlyPM25, nowcast, pm25Aqi, median, NOWCAST_HOURS, QA } from './pm25.js';

export const LOCAL = {
  radiiKm: [5, 10],     // look within 5 km, then 10 km if too few qualify; never further
  minSensors: 3,        // fewer than this is not shown as a local estimate
  first: 6, enough: 4,  // read the nearest 6; if fewer than 4 of them qualify, read on
  perRing: 10,          // up to this many per ring: bounds the cost in dense cities
  displayHours: 6,      // history drawn; every drawn point still gets a full 12-hour NowCast window
};
const HISTORY_HOURS = LOCAL.displayHours + NOWCAST_HOURS;
const META_TTL = 24 * 3600e3, DATA_TTL = 10 * 60e3, SNAP = 0.02, W = 600, H = 3600;
const SKIP_TTL = 24 * 3600e3;                  // a sensor with no usable hour in 18 is left alone for a day
const TREND_HOURS = 3, LOOK = 30;               // LOOK: nearest sensors per ring whose last report is checked
const COST = { discover: [5, 2], seen: [5, 1], history: [2, 3] };   // points: per request, per row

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
  const bill = (kind, rows) => { usage.calls++; usage.points += COST[kind][0] + COST[kind][1] * rows; };

  // Simultaneous requests for the same thing share one upstream call.
  const once = (key, run) => {
    if (!flying.has(key)) flying.set(key, run().finally(() => flying.delete(key)));
    return flying.get(key);
  };

  // Outdoor sensors around a place. The box is only as wide as the ring being read, and nearby places share it.
  function sensorsNear(p, radius) {
    const i = Math.round(p.lat / SNAP), j = Math.round(p.lon / SNAP), key = `area:${i},${j}:${radius}`;
    return once(key, async () => {
      const hit = await load(key);
      if (hit && clock() - hit.at < META_TTL) return { key, list: hit.list };
      const c = { lat: i * SNAP, lon: j * SNAP }, dLat = (radius + 1.5) / 111, dLon = dLat / Math.max(0.2, Math.cos((p.lat * Math.PI) / 180));
      const list = await upstream.discover({ s: c.lat - dLat, n: c.lat + dLat, w: c.lon - dLon, e: c.lon + dLon });
      bill('discover', list.length);
      await keep(key, { at: clock(), list });
      return { key, list };
    });
  }

  // When each sensor last reported. Asked first, so no history is bought for a silent sensor.
  function lastReports(key, ids) {
    return once(`seen:${key}`, async () => {
      const hit = await load(`seen:${key}`);
      if (hit && clock() - hit.at < DATA_TTL && ids.every(id => hit.seen.has(id))) return hit.seen;
      try {
        const got = await upstream.seen(ids), seen = new Map(ids.map(id => [id, got.get(id) ?? null]));
        bill('seen', got.size);
        await keep(`seen:${key}`, { at: clock(), seen });
        return seen;
      } catch (e) { if (hit) return hit.seen; throw e; }   // still subject to the 20-minute rule
    });
  }

  // Keeps 18 hours of windows per sensor. A refresh asks only for the last hour held onwards.
  function rowsFor(id) {
    const key = `sensor:${id}`;
    return once(key, async () => {
      const hit = await load(key);
      if (hit && clock() - hit.at < DATA_TTL) return hit.rows;
      const end = Math.floor(clock() / 1000 / W) * W, floor = end - HISTORY_HOURS * H - 2 * W;   // two spare, for averages that post late
      const held = [...(hit?.rows.keys() || [])];
      const start = held.length ? Math.max(floor, Math.max(...held) - H) : floor;
      let got;
      try { got = await upstream.history(id, start, end); }
      catch (e) { if (hit) return hit.rows; throw e; }
      bill('history', got.length);
      const rows = new Map([...(hit?.rows || [])].filter(([t]) => t >= floor));
      for (const r of got) if (r.t >= floor && r.t < end) rows.set(r.t, r);
      await keep(key, { at: clock(), rows });
      return rows;
    });
  }

  // One sensor's NowCast at the end of each displayed hour, or the reason it can't be used now.
  // Hours here are rolling: each runs back from the newest ten-minute average, so the reading isn't up to an hour old.
  // EPA's own map uses clock hours.
  function assess(rows, lastEnd) {
    const hourly = [];   // newest first
    for (let k = 1; k <= HISTORY_HOURS; k++) {
      const t0 = lastEnd - k * H, win = [];
      for (let q = 0; q < QA.windowsPerHour; q++) { const r = rows.get(t0 + q * W); if (r) win.push(r); }
      hourly.push(hourlyPM25(win));
    }
    const pm = hourly.map(h => h.pm);
    const series = Array.from({ length: LOCAL.displayHours + 1 }, (_, k) => nowcast(pm.slice(k, k + NOWCAST_HOURS)));
    const out = { hours: pm.filter(v => v != null).length, series };
    if (series[0] == null) { const recent = hourly.slice(0, 3).map(h => h.why); out.why = ['channels', 'unusable'].find(w => recent.includes(w)) || 'incomplete'; }
    return out;
  }

  // Raw readings that hardly move, or sit at zero, for as long as we hold. Clean, damp air can do this too, so it is
  // only pointed out in the report and never leaves a sensor out.
  function looksStuck(rows) {
    return ['a', 'b'].filter(c => {
      const v = [...rows.values()].map(r => r[c]).filter(x => typeof x === 'number');
      return v.length >= 12 * QA.windowsPerHour && (Math.max(...v) <= 0.05 || Math.max(...v) - Math.min(...v) < 0.01);
    }).join('').toUpperCase();
  }

  // Change over three hours, from the same sensors at both ends. Taking the median of whoever is reporting at each
  // end lets a sensor joining or leaving look like a change in the air.
  function trendOf(good) {
    const both = good.filter(s => s[TREND_HOURS] != null), at = (l, k) => pm25Aqi(median(l.map(s => s[k])));
    if (both.length < LOCAL.minSensors) return { trend: null, trendSensors: both.length };
    const change = l => at(l, 0) - at(l, TREND_HOURS), leaveOne = both.map((_, i) => change(both.filter((_, j) => j !== i)));
    return { trend: change(both), trendSensors: both.length, range: [Math.min(...leaveOne), Math.max(...leaveOne)] };
  }

  async function read(lat, lon) {
    const p = { lat, lon }, held = [];
    let detail = [];
    let from = -1, radiusKm = 0, rejected, good, lastEnd, refused;
    for (radiusKm of LOCAL.radiiKm) {
      const { key, list } = await sensorsNear(p, radiusKm);
      const ring = list.filter(s => s.outdoor).map(s => ({ id: s.id, km: kmBetween(p, s) }))
        .filter(s => s.km > from && s.km <= radiusKm).sort((a, b) => a.km - b.km).slice(0, LOOK);
      from = radiusKm;
      if (!ring.length) continue;
      const seen = await lastReports(key, ring.map(s => s.id)), pick = [];
      for (const s of ring) {   // nearest first, until enough current ones are found
        if (pick.length === LOCAL.perRing) break;
        const last = seen.get(s.id), d = { seenMin: last == null ? null : Math.round((clock() / 1000 - last) / 60) };
        detail.push(d);
        if (last == null || clock() - last * 1000 > QA.freshMs) { d.why = 'stale'; continue; }
        const skip = await load(`skip:${s.id}`);
        if (skip && clock() - skip.at < SKIP_TTL) { d.why = skip.why; d.skipped = true; pick.push(null); continue; }   // keeps its place, so no stand-in is bought unless one is needed
        pick.push({ id: s.id, d });
      }
      for (const part of [pick.slice(0, LOCAL.first), pick.slice(LOCAL.first)]) {
        const batch = part.filter(Boolean);
        if (!batch.length) continue;
        const settled = await Promise.allSettled(batch.map(s => rowsFor(s.id)));
        refused ??= settled.find(x => x.status === 'rejected')?.reason;
        settled.forEach((x, i) => { if (x.status === 'fulfilled') held.push({ rows: x.value, id: batch[i].id, d: batch[i].d }); else batch[i].d.why = 'incomplete'; });
        // Every sensor is judged over the same hours, ending at the newest average any of them has.
        lastEnd = Math.max(0, ...held.map(h => (h.rows.size ? Math.max(...h.rows.keys()) + W : 0)));
        good = [];
        for (const { rows, id, d } of held) {
          const a = assess(rows, lastEnd), all = [...rows.values()], span = c => { const v = all.map(r => r[c]).filter(x => typeof x === 'number'); return v.length ? [Math.min(...v), Math.max(...v)] : null; };
          Object.assign(d, { windows: rows.size, newestMin: rows.size ? Math.round(clock() / 60e3 - Math.max(...rows.keys()) / 60) : null,
            noHumidity: all.filter(r => r.rh == null).length, hours: a.hours, series: a.series.map(pm25Aqi), rawA: span('a'), rawB: span('b'), stuck: looksStuck(rows), why: a.why });
          if (!a.why) good.push(a.series);
          else if (!a.hours && rows.size >= NOWCAST_HOURS * QA.windowsPerHour) await keep(`skip:${id}`, { at: clock(), why: a.why });
        }
        if (good.length >= LOCAL.enough) break;
      }
      if (good?.length >= LOCAL.minSensors) break;
    }
    good ??= [];
    if (refused && good.length < LOCAL.minSensors) throw refused;   // a failed request is not a bad sensor
    detail = detail.filter(d => d.why || d.series);                 // the rest were not needed
    rejected = Object.fromEntries(['stale', 'channels', 'unusable', 'incomplete'].map(w => [w, detail.filter(d => d.why === w).length]));
    const base = { radiusKm, checked: detail.length, used: good.length, rejected, fetchedAt: clock() };
    let out;
    if (good.length < LOCAL.minSensors) out = { ...base, status: detail.length ? 'few' : 'none', hours: [] };
    else {
      const hours = good[0].map((_, k) => {
        const v = good.map(s => s[k]).filter(x => x != null);
        const pm = v.length >= LOCAL.minSensors ? median(v) : null;
        return { t: lastEnd - k * H, pm, aqi: pm25Aqi(pm), n: v.length };
      }).reverse();
      out = { ...base, status: 'ok', hours, ...hours.at(-1), ...trendOf(good),
        low: Math.min(...good.map(g => pm25Aqi(g[0]))), high: Math.max(...good.map(g => pm25Aqi(g[0]))) };
    }
    last = { ...out, detail };   // for the private test report only
    return out;
  }

  let last = null;
  return { read, usage, last: () => last };
}
