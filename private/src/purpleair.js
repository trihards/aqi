// Talks to PurpleAir. Runs only on the server. Reads only what the sensor policy needs.
//   discover  GET /v1/sensors            outdoor sensors in a box, heard from in the last day: position only
//   seen      GET /v1/sensors?show_only  when each of those last reported
//   history   GET /v1/sensors/:id/history   10-minute averages: cf_1 channel A and B, humidity
//   balance   GET /v1/organization       points left. Free.
export class UpstreamError extends Error { constructor(why) { super(why); this.why = why; } }
const WHY = { 401: 'key', 402: 'points', 403: 'key', 429: 'limit' };
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// allow(): called before each paid request, throws to refuse it. paid(kind, rows, points): called after each one.
export function purpleAir({ key, base = 'https://api.purpleair.com', allow, paid, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)), gapMs = 1100, get = (u, o) => fetch(u, o) }) {
  let rest = 0, why = null, line = Promise.resolve();
  async function call(path, params) {
    const r = await get(`${base}/v1/${path}?${new URLSearchParams(params)}`, { headers: { 'X-API-Key': key }, redirect: 'manual', signal: AbortSignal.timeout(20000) })
      .catch(() => { throw new UpstreamError('network'); });
    if (r.ok) return r.json();
    await r.body?.cancel();
    if (r.status === 404) throw new UpstreamError('missing');
    why = WHY[r.status] || 'service';
    rest = now() + (WHY[r.status] ? 5 : 1) * 60e3;   // stop asking for a while instead of retrying
    throw new UpstreamError(why);
  }
  async function rows(kind, path, params, baseCost, perRow) {
    if (now() < rest) throw new UpstreamError(why);
    await allow();
    const d = await call(path, params);
    if (!Array.isArray(d?.fields) || !Array.isArray(d.data)) throw new UpstreamError('shape');
    await paid(kind, d.data.length, baseCost + perRow * d.data.length);
    return d.data.map(r => Object.fromEntries(d.fields.map((f, i) => [f, r[i]])));
  }
  // PurpleAir limits history requests that arrive less than a second apart, so they go one at a time.
  const inLine = run => { const p = line.then(run); line = p.catch(() => {}).then(() => sleep(gapMs)); return p; };
  return {
    async discover(b) {
      const f = v => v.toFixed(4);
      return (await rows('discover', 'sensors', { fields: 'latitude,longitude', location_type: 0, max_age: 86400, nwlng: f(b.w), nwlat: f(b.n), selng: f(b.e), selat: f(b.s) }, 5, 2))
        .filter(r => num(r.latitude) != null && num(r.longitude) != null)
        .map(r => ({ id: r.sensor_index, lat: r.latitude, lon: r.longitude, outdoor: true }));   // location_type=0 asked for outdoor only
    },
    async seen(ids) {
      return new Map((await rows('seen', 'sensors', { fields: 'last_seen', show_only: ids.join(',') }, 5, 1)).map(r => [r.sensor_index, num(r.last_seen)]));
    },
    history: (id, start, end) => inLine(async () =>
      (await rows('history', `sensors/${id}/history`, { fields: 'pm2.5_cf_1_a,pm2.5_cf_1_b,humidity_a', average: 10, start_timestamp: start, end_timestamp: end }, 2, 3))
        .map(r => ({ t: r.time_stamp, a: num(r['pm2.5_cf_1_a']), b: num(r['pm2.5_cf_1_b']), rh: num(r.humidity_a) }))),
    async balance() { try { return num((await call('organization', {})).remaining_points); } catch { return null; } },
  };
}
