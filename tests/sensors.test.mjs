// Unit tests for the sensor math and the on-demand cache. Synthetic values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { correctPM25, channelsAgree, hourlyPM25, nowcast, pm25Aqi } from '../web/js/pm25.js';
import { createSensorService } from '../web/js/sensors.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);
const six = (a, b, rh = 50, n = 6) => Array.from({ length: n }, () => ({ a, b, rh }));

test('correction follows Barkjohn 2022 Eq. 1-3 on cf_1', () => {
  near(correctPM25(20, 50), 0.524 * 20 - 4.31 + 5.75);
  near(correctPM25(300, 40), 157.2 - 3.448 + 5.75);          // still the linear piece: no break at 50 or 260
  near(correctPM25(700, 90), 206.29 + 274.4 + 3.44);         // quadratic, no humidity term
  near(correctPM25(590, 50), 0.496 * (146.5501 + 231.28 + 3.44) + 0.504 * (309.16 - 4.31 + 5.75), 1e-3);
  for (const x of [570, 611]) assert.ok(Math.abs(correctPM25(x, 50) - correctPM25(x - 0.001, 50)) < 1.5, `no jump at ${x}`);
});
test('channel rule rejects only when both limits are exceeded', () => {
  assert.ok(channelsAgree(1, 5));        // 133% apart, but 4 µg/m³
  assert.ok(channelsAgree(117.5, 82.5)); // 35 µg/m³ apart, but 35%
  assert.ok(!channelsAgree(5, 20));
  assert.ok(channelsAgree(0, 0));
});
test('an hour needs four of six windows with both channels', () => {
  assert.equal(hourlyPM25(six(10, 10, 50, 3)).why, 'incomplete');
  assert.ok(hourlyPM25(six(10, 10, 50, 4)).pm > 0);
  assert.equal(hourlyPM25(six(10, null)).why, 'unusable');
  assert.equal(hourlyPM25(six(5, 40)).why, 'channels');
  assert.equal(hourlyPM25(six(1200, 1200)).why, 'unusable');
  near(hourlyPM25(six(20, 20, 255)).pm, correctPM25(20, 50)); // bad humidity becomes 50%
  assert.equal(hourlyPM25(six(0, 0, 100)).pm, 0);             // negatives shown as zero
});
test('NowCast weighting and its two-of-three rule', () => {
  near(nowcast(Array(12).fill(10)), 10);
  near(nowcast([40, 10]), (40 + 0.5 * 10) / 1.5);             // weight floors at 0.5
  near(nowcast([20, null, 16]), (20 + 0.64 * 16) / 1.64);     // skipped hour keeps its place
  assert.equal(nowcast([10, null, null, 10, 10]), null);
  assert.ok(nowcast([null, 10, 10]) != null);
  near(nowcast([...Array(12).fill(10), 999]), 10);            // a 13th hour is ignored
  near(nowcast([0, 0, 0]), 0);
});
test('AQI uses the 2024 breakpoints, truncates, and does not clip', () => {
  const want = { 0: 0, 9: 50, 9.09: 50, 9.1: 51, 35.4: 100, 35.5: 101, 55.4: 150, 55.5: 151, 125.4: 200, 125.5: 201, 225.4: 300, 225.5: 301, 325.4: 500 };
  for (const [c, a] of Object.entries(want)) assert.equal(pm25Aqi(+c), a, c);
  assert.ok(pm25Aqi(400) > 500);
  assert.equal(pm25Aqi(null), null);
});

// ---- service ----
const T0 = Date.UTC(2026, 11, 25, 1, 5) , P = { lat: 37.61, lon: -122.48 };
function rig(list, rows = () => ({ a: 20, b: 21, rh: 60 }), store) {
  const s = { now: T0, disc: 0, hist: [], fail: false };
  s.svc = createSensorService({
    async discover() { s.disc++; return list; },
    async seen(ids) {
      if (s.fail) throw new Error('down');
      const now = s.now / 1000;
      return new Map(ids.map(id => { let t = Math.floor(now / 600) * 600 - 600; while (now - t < 86400 && !rows(id, t, now)) t -= 600; return [id, t + 600]; }));
    },
    async history(id, start, end) {
      s.hist.push({ id, n: (end - start) / 600 });
      if (s.fail) throw new Error('down');
      const out = [];
      for (let t = start; t < end; t += 600) { const r = rows(id, t, s.now / 1000); if (r) out.push({ t, ...r }); }
      return out;
    },
  }, { clock: () => s.now, store });
  return s;
}
const at = (n, km = 1, outdoor = true) => Array.from({ length: n }, (_, i) => ({ id: `${km}-${i}`, lat: P.lat + km / 111.2 + i * 1e-5, lon: P.lon, outdoor }));

test('qualified sensors give six hours of history and leak no ids or coordinates', async () => {
  const s = rig(at(5)), r = await s.svc.read(P.lat, P.lon);
  assert.equal(r.status, 'ok'); assert.equal(r.used, 5); assert.equal(r.radiusKm, 5);
  assert.equal(r.hours.length, 7); assert.ok(r.hours.every(h => h.aqi != null));
  assert.equal(r.t * 1000, Date.UTC(2026, 11, 25, 1));
  near(r.pm, correctPM25(20.5, 60));
  assert.ok(!/"(id|lat|lon)"/.test(JSON.stringify(r)));
});
test('widens to 10 km only when needed, and never further', async () => {
  let r = await rig([...at(2, 2), ...at(3, 8)]).svc.read(P.lat, P.lon);
  assert.equal(r.radiusKm, 10); assert.equal(r.used, 5);
  r = await rig([...at(2, 2), ...at(5, 11)]).svc.read(P.lat, P.lon);
  assert.equal(r.status, 'few'); assert.equal(r.used, 2);
  assert.equal((await rig([]).svc.read(P.lat, P.lon)).status, 'none');
  assert.equal((await rig(at(6, 1, false)).svc.read(P.lat, P.lon)).status, 'none');
});
test('reports why sensors were left out', async () => {
  const rows = (id, t, now) => id === '1-0' ? { a: 3, b: 60, rh: 50 } : id === '1-1' ? (t < now - 7200 ? { a: 9, b: 9, rh: 50 } : null)
    : id === '1-2' ? ((t / 600) % 6 > 3 ? { a: 9, b: 9, rh: 50 } : null) : { a: 9, b: 9, rh: 50 };
  const r = await rig(at(6), rows).svc.read(P.lat, P.lon);
  assert.deepEqual(r.rejected, { channels: 1, stale: 1, incomplete: 1, unusable: 0 }); assert.equal(r.used, 3);
});
test('one faulty sensor does not move the median', async () => {
  const r = await rig(at(5), id => (id === '1-0' ? { a: 400, b: 400, rh: 50 } : { a: 10, b: 10, rh: 50 })).svc.read(P.lat, P.lon);
  near(r.pm, correctPM25(10, 50));
});
test('cache: idle is free, concurrent reads share calls, refresh is incremental', async () => {
  const s = rig(at(5));
  assert.equal(s.svc.usage.calls, 0);
  await Promise.all([s.svc.read(P.lat, P.lon), s.svc.read(P.lat, P.lon), s.svc.read(P.lat + 0.002, P.lon)]);
  assert.equal(s.disc, 1); assert.equal(s.hist.length, 5);
  assert.equal(s.hist[0].n, 18 * 6 + 2);
  s.now += 5 * 60e3; await s.svc.read(P.lat, P.lon); assert.equal(s.hist.length, 5);
  s.now += 60 * 60e3; const r = await s.svc.read(P.lat, P.lon);
  assert.equal(s.disc, 1); assert.equal(s.hist.length, 10); assert.ok(s.hist[5].n <= 14, `${s.hist[5].n} windows`);
  assert.equal(r.status, 'ok'); assert.ok(r.hours.every(h => h.aqi != null));
});
test('upstream failure: held data serves until it is stale, then says so', async () => {
  const s = rig(at(5)); s.fail = true;
  await assert.rejects(s.svc.read(P.lat, P.lon));
  s.fail = false; await s.svc.read(P.lat, P.lon); s.fail = true;
  s.now += 12 * 60e3; assert.equal((await s.svc.read(P.lat, P.lon)).status, 'ok');
  s.now += 40 * 60e3; const r = await s.svc.read(P.lat, P.lon);
  assert.equal(r.status, 'few'); assert.equal(r.rejected.stale, 5);
});
test('dense cities are capped', async () => {
  const s = rig(at(80)), r = await s.svc.read(P.lat, P.lon);
  assert.equal(s.hist.length, 6); assert.equal(r.checked, 6); assert.equal(r.used, 6);
  console.log(`cold lookup, 80 found / 6 read: ${s.svc.usage.points} estimated points`);
});
test('a durable store carries the cache across a restart', async () => {
  const m = new Map(), store = { get: async k => structuredClone(m.get(k)), set: async (k, v) => { m.set(k, structuredClone(v)); } };
  const a = rig(at(5), undefined, store), first = await a.svc.read(P.lat, P.lon);
  const b = rig(at(5), undefined, store), again = await b.svc.read(P.lat, P.lon);
  assert.equal(b.disc + b.hist.length, 0); assert.deepEqual(again.hours, first.hours);
});
test('a sensor joining or leaving does not fake a trend', async () => {
  // Every sensor is perfectly steady. Three dirtier ones began reporting two hours ago.
  const rows = (id, t, now) => (+id.split('-')[1] < 3 ? (t < now - 2.5 * 3600 ? null : { a: 60, b: 60, rh: 50 }) : { a: 12, b: 12, rh: 50 });
  const r = await rig(at(6), rows).svc.read(P.lat, P.lon);
  assert.equal(r.used, 6); assert.equal(r.trend, 0); assert.equal(r.trendSensors, 3);
  console.log(`steady air, three sensors joining: naive change ${r.aqi - r.hours.at(-4).aqi}, matched change ${r.trend}`);
  assert.ok(r.aqi - r.hours.at(-4).aqi > 20);
  const few = await rig(at(5), (id, t, now) => (+id.split('-')[1] < 3 && t < now - 2.5 * 3600 ? null : { a: 12, b: 12, rh: 50 })).svc.read(P.lat, P.lon);
  assert.equal(few.trend, null);
});
test('a real change still shows as a trend', async () => {
  const r = await rig(at(5), (id, t, now) => { const v = t > now - 3 * 3600 ? 60 : 15; return { a: v, b: v, rh: 50 }; }).svc.read(P.lat, P.lon);
  assert.ok(r.trend > 30);
});
test('silent sensors cost no history and do not use up a place', async () => {
  const s = rig(at(14), (id, t, now) => (+id.split('-')[1] < 4 && t > now - 7200 ? null : { a: 9, b: 9, rh: 50 })), r = await s.svc.read(P.lat, P.lon);
  assert.equal(s.hist.length, 6); assert.equal(r.used, 6); assert.equal(r.rejected.stale, 4);
});
test('the reading ends at the newest average, not at the last clock hour', async () => {
  const s = rig(at(5)); s.now = T0 + 52 * 60e3;   // 1:57
  const r = await s.svc.read(P.lat, P.lon);
  assert.equal(r.t * 1000, Date.UTC(2026, 11, 25, 1, 50)); assert.equal(r.hours.length, 7); assert.ok(r.hours.every(h => h.aqi != null));
});
test('spread, dead channels and stuck sensors are reported; a stuck one is not dropped', async () => {
  const s = rig(at(6), (id, t) => { const w = (t / 600) % 5; return id === '1-0' ? { a: 0, b: 0, rh: 80 } : id === '1-1' ? { a: 12 + w, b: null, rh: 50 } : id === '1-2' ? { a: 60 + w, b: 61 + w, rh: 50 } : { a: 9 + w, b: 9 + w, rh: 50 }; });
  const r = await s.svc.read(P.lat, P.lon), d = s.svc.last().detail;
  assert.equal(r.rejected.unusable, 1); assert.equal(r.used, 5); assert.equal(r.low, 0); assert.ok(r.high > 80);
  assert.equal(d.filter(x => x.stuck).length, 1); assert.equal(d.find(x => x.stuck).stuck, 'AB'); assert.ok(!('stuck' in r) && !('detail' in r));
});
test('reads past six only when too few qualify', async () => {
  const s = rig(at(14), id => (+id.split('-')[1] < 3 ? { a: 9, b: null, rh: 50 } : { a: 9, b: 9, rh: 50 })), r = await s.svc.read(P.lat, P.lon);
  assert.equal(s.hist.length, 10); assert.equal(r.used, 7);
});
test('a dead sensor is bought once a day, not every time', async () => {
  const s = rig(at(8), id => (id === '1-0' ? { a: null, b: null, rh: 50 } : { a: 9, b: 9, rh: 50 })), dead = () => s.hist.filter(h => h.id === '1-0').length;
  await s.svc.read(P.lat, P.lon); assert.equal(dead(), 1);
  s.now += 11 * 60e3; const r = await s.svc.read(P.lat, P.lon);
  assert.equal(dead(), 1); assert.equal(r.used, 5); assert.equal(r.rejected.unusable, 1); assert.equal(new Set(s.hist.map(h => h.id)).size, 6);
  s.now += 25 * 3600e3; await s.svc.read(P.lat, P.lon); assert.equal(dead(), 2);
});
