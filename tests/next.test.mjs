// How the forecast is cut into days. No browser, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { forecastDays, forecastHeadline } from '../web/js/nextview.js';
const build = (startIso, hours, tz, val) => {
  const t0 = Date.parse(startIso) / 1000, f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', day: 'numeric', hour: 'numeric', hourCycle: 'h23' });
  const times = Array.from({ length: hours }, (_, i) => t0 + i * 3600);
  const parts = times.map(t => { const p = Object.fromEntries(f.formatToParts(t * 1000).map(x => [x.type, x.value])); return { hour: +p.hour % 24, wd: p.weekday.toUpperCase(), day: p.day }; });
  return { times, parts, values: times.map((_, i) => val(i, parts[i])), nowIdx: 0 };
};
const LA = 'America/Los_Angeles';
test('rest of today plus four days, each ending at local midnight', () => {
  const d = forecastDays(build('2026-12-25T02:00:00Z', 200, LA, () => 40));   // 6 PM Thursday
  assert.equal(d.length, 5); assert.equal(d[0].to - d[0].from + 1, 6); assert.ok(d.slice(1).every(x => x.to - x.from === 23));
  assert.equal(d[1].text, 'Good all day'); assert.equal(forecastHeadline(d, x => x.wd), 'Good through MON.');
});
test('days are as long as they really are when the clocks change', () => {
  assert.equal(forecastDays(build('2026-03-07T20:00:00Z', 100, LA, () => 40))[1].to - forecastDays(build('2026-03-07T20:00:00Z', 100, LA, () => 40))[1].from + 1, 23);
  const fall = forecastDays(build('2026-10-31T19:00:00Z', 100, LA, () => 40)); assert.equal(fall[1].to - fall[1].from + 1, 25);
});
test('a day the forecast does not finish says so', () => {
  const d = forecastDays(build('2026-12-25T18:00:00Z', 200, LA, i => (i < 100 ? 40 : null)));
  assert.ok(d.at(-1).partial); assert.match(d.at(-1).text, /part day/);
});
test('missing hours are never zero', () => {
  const d = forecastDays(build('2026-12-25T18:00:00Z', 120, LA, (i, p) => (p.wd === 'SAT' ? null : 40)));
  const sat = d.find(x => x.wd === 'SAT'); assert.equal(sat.lo, null); assert.equal(sat.text, 'No forecast'); assert.ok(d.filter(x => x !== sat).every(x => x.lo === 40));
});
test('wording follows the numbers', () => {
  const at = fn => forecastDays(build('2026-12-25T08:00:00Z', 120, LA, (i, p) => (p.wd === 'SAT' ? fn(p.hour) : 40))).find(x => x.wd === 'SAT').text;
  assert.equal(at(h => (h < 12 ? 40 : 70)), 'Rises to Moderate'); assert.equal(at(h => (h < 12 ? 70 : 40)), 'Eases to Good');
  assert.equal(at(h => (h === 12 ? 160 : 40)), 'Unhealthy at times');
  const d = forecastDays(build('2026-12-25T08:00:00Z', 120, LA, (i, p) => (p.wd === 'SUN' && p.hour === 9 ? 170 : 40)));
  assert.equal(forecastHeadline(d, x => x.wd), 'Highest on SUN: Unhealthy, up to 170.');
});
