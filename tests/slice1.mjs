// Now, tabs and saved places, run against the app's own synthetic mode (?demo). No request may leave the page.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
const ROOT = resolve(new URL('../web', import.meta.url).pathname), TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (q, r) => {
  try { const p = join(ROOT, new URL(q.url, 'http://x').pathname.replace(/\/$/, '/index.html')); const b = await readFile(p); r.writeHead(200, { 'content-type': TYPES[extname(p)] || 'image/png' }); r.end(b); }
  catch { r.writeHead(404); r.end(); }
}).listen(0);
const BASE = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
let bad = 0;
const check = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) bad++; };
async function open({ width = 390, height = 844, init, tz = 'America/Los_Angeles', url = '?demo', ...o } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, timezoneId: tz, ...o });
  if (init) await ctx.addInitScript(init);
  const pg = await ctx.newPage(), errors = [], data = [];
  pg.on('pageerror', e => errors.push(e.message));
  await pg.route(/^https?:\/\/(?!localhost)/, r => { if (/open-meteo|arcgis\.com|purpleair/.test(r.request().url())) data.push(r.request().url()); return r.abort(); });
  await pg.goto(BASE + url);
  return { pg, ctx, errors, data, t: async s => (await pg.textContent(s)).replace(/\s+/g, ' ').trim(),
    go: async n => { await pg.selectOption('#demoCase', n); await settle(pg); } };
}
const settle = pg => pg.waitForFunction(() => document.querySelector('#readout .hero') && !/Checking|Loading|Still/.test(document.querySelector('#view-now').textContent), null, { timeout: 9000 });
const kind = pg => pg.getAttribute('#readout .hero', 'data-kind');
const has = (pg, s) => pg.$(s).then(Boolean);

{ // states
  const { pg, ctx, t, go, errors, data } = await open();
  await settle(pg);
  check(/Synthetic data/.test(await t('#demoBar')) && await pg.isVisible('#demoBar'), 'synthetic data is announced on screen');
  check(await t('#placeName') === 'Pacifica' && await kind(pg) === 'sensor', 'Pacifica: local sensors lead');
  check(/^From [4-6] nearby sensors$/.test(await t('#readout .ro-src')) && /\S/.test(await t('.ro-means')) && /Holding steady|Getting/.test(await t('.ro-trend')) && !/µg|PM2|km/.test(await t('#readout')) && /ago$/.test(await t('#when')), 'in plain words, with how many sensors and when; no units or jargon');
  check(/AirNow, not local/.test(await t('[data-cx="airnow"]')) && /San Francisco \(sample\), 11 mi/.test(await t('[data-cx="airnow"]')), 'a distant AirNow site is named, with its distance');
  check(await has(pg, '[data-cx="model"]') && !(await has(pg, '#nowChart .tl-meas')), 'regional model kept separate; distant AirNow site is not on the local chart');
  check((await pg.$$('#nowChart .nc-dot')).length === 7, 'chart shows six hours of sensor history');
  const gap = await pg.$$eval('#nowChart .nc-sel', d => d.map(x => +x.getAttribute('cy')));
  check(gap.length === 2 && Math.abs(gap[0] - gap[1]) > 5, 'at now, sensors and model stay two separate points');
  check(!/purpleair-id|37\.6\d{3},/.test(await pg.content()), 'no sensor positions in the page');
  await go('Half Moon Bay');
  check(await kind(pg) === 'estimate' && /2 of 5 nearby sensors usable; 3 needed/.test(await t('[data-gap]')) && /estimate for the wider area/.test(await t('.ro-src')), 'too few sensors: gap explained, regional model labelled');
  await go('Hayward');
  check(/ozone only/.test(await t('[data-ozone]')) && /can’t tell if there’s smoke/.test(await t('[data-ozone]')) && /ozone only/.test(await t('#nowLegend')), 'ozone-only report is identified; particles unknown');
  await go('Santa Rosa');
  check(await kind(pg) === 'estimate' && /too old to use/.test(await t('[data-cx="airnow"]')) && /6 had not reported/.test(await t('#coverage')), 'stale sensors and stale monitor are not used');
  await go('Livermore');
  check(await kind(pg) === 'measured' && /didn’t respond/.test(await t('[data-gap]')) && await has(pg, '[data-retry="sensors"]'), 'sensor outage: AirNow leads, with Retry');
  await go('Napa');
  check(await kind(pg) === 'none' && await pg.isHidden('#nowChart') && !/\d/.test((await pg.$$eval('#compare .cx-num, #readout .ro-num', e => e.map(x => x.textContent))).join('')), 'nothing loads: no number is shown');
  await go('San Rafael');
  const smoke = +(await t('#readout .ro-num')), ticks = await pg.$$eval('#nowChart .nc-dot', d => d.map(x => +x.getAttribute('cy')));
  check(smoke > 200 && ticks.every(y => y >= 20), `smoke: ${smoke}, chart scale grows and nothing is clipped`);
  const [nb, cb] = [await (await pg.$('#readout .ro-num')).boundingBox(), await (await pg.$('#readout .hero > div')).boundingBox()];
  check(nb.x + nb.width <= cb.x, 'three-digit reading clears its category');
  await go('Paris');
  check(/only in North America/.test(await t('[data-cx="airnow"]')) && /GMT\+1/.test(await t('#when')), 'outside the US: model, local time');
  check(errors.length === 0 && data.length === 0, `no errors; no data request left the page (${[...errors, ...data].join(' | ')})`);
  await ctx.close();
}
{ // switching places
  const { pg, ctx, t } = await open();
  await settle(pg);
  await pg.click('[data-hour="1"]'); await pg.click('[data-hour="1"]');
  const old = await t('#readout .ro-num');
  await pg.selectOption('#demoCase', 'San Rafael');
  const mid = await pg.evaluate(() => [document.querySelector('#placeName').textContent, document.querySelector('#readout .ro-num')?.textContent]);
  check(mid[0] === 'San Rafael' && mid[1] === '—', `old value (${old}) leaves with the old name`);
  await pg.selectOption('#demoCase', 'Pacifica'); await pg.selectOption('#demoCase', 'San Rafael'); await pg.selectOption('#demoCase', 'Hayward');
  await pg.waitForTimeout(2200);
  check(await t('#placeName') === 'Hayward' && /ozone only/.test(await t('#readout')), 'late answers for earlier places are dropped');
  check(+(await pg.getAttribute('#nowChart svg', 'aria-valuenow')) === 2, 'selected hour is kept across places');
  await ctx.close();
}
{ // tabs, keyboard, saved places
  const { pg, ctx, t } = await open();
  await settle(pg);
  check((await pg.$$eval('#tabs [role="tab"]', a => a.map(x => x.textContent))).join() === 'Now,Next' && await pg.getAttribute('#tab-now', 'aria-selected') === 'true', 'Now and Next; opens on Now');
  await pg.focus('#nowChart svg'); await pg.keyboard.press('ArrowRight');
  check(/Forecast/.test(await pg.getAttribute('#nowChart svg', 'aria-valuetext')), 'chart works from the keyboard');
  await pg.focus('#tab-now'); await pg.keyboard.press('ArrowRight');
  check(await pg.isVisible('#view-next') && (await pg.$$('#nextDays .day')).length === 5 && await pg.evaluate(() => document.activeElement.id) === 'tab-next', 'arrow keys move between tabs; Next shows five days');
  await pg.click('#tab-now');
  check(+(await pg.getAttribute('#nowChart svg', 'aria-valuenow')) === 1, 'Now keeps its selected hour');
  await pg.click('#saveBtn');
  check(await pg.getAttribute('#saveBtn', 'aria-pressed') === 'true', 'place saved');
  await pg.reload(); await settle(pg);
  check(await pg.getAttribute('#saveBtn', 'aria-pressed') === 'true', 'and still saved after a reload');
  await pg.click('#placeBtn');
  check(/Pacifica ?Last read: local sensors/.test(await t('#savedList')) && await pg.isHidden('#savedNote'), 'saved list names the source');
  const small = await pg.$$eval('#placeDialog button, #home button, #home select, #home summary', b => b.filter(x => x.offsetParent && (x.offsetHeight < 36 || x.offsetWidth < 40)).length);
  check(small === 0, 'comfortable tap targets');
  check(!(await has(pg, '#home .leaflet-container')), 'no map loads until it is opened');
  await pg.click('[data-unsave="0"]');
  check(await pg.isHidden('#savedLabel'), 'removed from the list');
  check(await pg.evaluate(() => !localStorage.getItem('aqi.place') && !localStorage.getItem('aqi.saved') && !!localStorage.getItem('demo.aqi.saved') && !Object.keys(sessionStorage).some(k => !k.startsWith('demo:'))), 'synthetic values are stored apart from real ones');
  await ctx.close();
}
{ // the reference's one-screen layout
  const { pg, ctx, go, t } = await open({ width: 390, height: 844 });
  for (const n of ['Pacifica', 'San Rafael']) {
    await go(n);
    const y = await pg.evaluate(() => document.querySelector('#stepper').getBoundingClientRect().bottom - document.querySelector('#demoBar').offsetHeight);
    check(y < 700, `${n}: reading, sources, outlook and chart fit one phone screen (${Math.round(y)}px)`);
  }
  check(/^The area forecast (stays|turns|touches|isn’t picking up)/.test(await t('#outlook')), 'outlook is one factual sentence');
  await ctx.close();
}
{ // a bad reading the forecast misses
  const { pg, ctx, t, go } = await open();
  await go('San Rafael');
  check(/isn’t picking up what’s here now/.test(await t('#outlook')) && !/stays Good/.test(await t('#outlook')), 'heavy smoke: the forecast is not offered as reassurance');
  await pg.click('#tab-next'); check(/isn’t picking up/.test(await t('#nextHead')), 'and Next says so too');
  await ctx.close();
}
{ // clean sensors beside a monitor reading 193
  const { pg, ctx, t, go, errors } = await open();
  await go('Paradise');
  const n = await t('#readout .ro-num');
  check(+n < 50 && !/The air is clean/.test(await t('#readout')) && /Heads up: the official monitor .* said 193 .* Unhealthy/.test(await t('.ro-clash')), 'sources far apart: said up front, not hidden in the detail');
  await pg.click('#openMap'); await pg.waitForTimeout(600);
  check(await t('#sheetReadout .ro-num') === n && /193/.test(await t('#sheetReadout .ro-clash')), 'map sheet gives the same number and the same warning');
  const sheetFits = await pg.evaluate(() => { const s = document.querySelector('#sheet').getBoundingClientRect(), l = document.querySelector('#sheetReadout').getBoundingClientRect(); return l.bottom <= s.bottom && s.bottom <= innerHeight + 1; });
  check(sheetFits, 'the warning fits the sheet');
  if (process.argv[2]) await pg.screenshot({ path: `${process.argv[2]}/clash-map.png` });
  await pg.mouse.click(60, 250); await pg.waitForTimeout(500);
  const pins = await pg.$$eval('#map .mk-mon span', e => e.map(x => x.textContent));
  check(pins.includes(n), `looking elsewhere leaves their own number on the map (${pins})`);
  const at = await pg.$$eval('#map .mk-mon', (e, n) => { const b = e.find(x => x.textContent === n).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }, n);
  await pg.mouse.click(...at); await pg.waitForTimeout(500);
  check(await t('#sheetReadout .ro-num') === n, 'tapping it gives that number again, not the monitor’s');
  await pg.click('#exBack'); await pg.waitForTimeout(500);
  check(await t('#readout .ro-num') === n && await t('#placeName') === 'Paradise' && errors.length === 0, `and so does closing the map (${errors.join(' | ')})`);
  if (process.argv[2]) await pg.screenshot({ path: `${process.argv[2]}/clash-now.png` });
  await ctx.close();
}
{ // Next
  const { pg, ctx, t, go, errors } = await open();
  await settle(pg); await pg.click('#tab-next');
  const y = await pg.evaluate(() => document.querySelector('#nextDays').getBoundingClientRect().bottom - document.querySelector('#demoBar').offsetHeight);
  check(y < 720, `Next: forecast and five days fit one phone screen (${Math.round(y)}px)`);
  check(await pg.isDisabled('[data-next="-1"]') && /\S/.test(await t('#nextHead')), 'starts at the present hour with a one-line answer');
  await pg.click('[data-next="1"]'); const kept = await t('#nextReadout');
  await pg.click('[data-day="2"]');
  const zoomed = await t('#nextReadout'), hour = x => x.match(/\d+ [AP]M/)[0];
  check(await pg.getAttribute('[data-day="2"]', 'aria-pressed') === 'true' && await pg.getAttribute('#nextDay', 'aria-pressed') === 'true' && hour(zoomed) === hour(kept), 'tapping a day zooms in at the same time of day');
  await pg.click('[data-day="2"]');
  check(await pg.getAttribute('#nextAll', 'aria-pressed') === 'true' && await t('#nextReadout') === zoomed, 'tapping it again goes back to 5 days and keeps the hour');
  await pg.focus('#nextChart svg'); await pg.keyboard.press('ArrowLeft'); check(await t('#nextReadout') !== zoomed, 'works from the keyboard');
  const before = (await t('#nextReadout')).split(' · ')[0];
  await go('Livermore'); check((await t('#nextReadout')).split(' · ')[0] === before, 'the chosen hour stays when the place changes');
  await pg.click('#tab-now'); await pg.click('#tab-next'); check((await t('#nextReadout')).split(' · ')[0] === before, 'and when switching views');
  await go('Napa'); check(/keep trying/.test(await t('#nextHead')) && await pg.isHidden('#nextDays') && await pg.isHidden('#nextChart'), 'no forecast: says so and shows no numbers');
  check(errors.length === 0, `no errors (${errors.join(' | ')})`);
  await ctx.close();
}
{ // storage refused
  const { pg, ctx, errors } = await open({ init: () => { Storage.prototype.setItem = () => { throw new Error('blocked'); }; } });
  await settle(pg); await pg.click('#saveBtn'); await pg.click('#placeBtn');
  check(await pg.isVisible('#savedNote') && errors.length === 0, 'blocked storage: says saved places are temporary');
  await ctx.close();
}
for (const [width, height, scheme, scale] of [[320, 568, 'dark', 1], [390, 664, 'light', 1], [390, 844, 'light', 1.2], [390, 844, 'light', 1.5], [844, 390, 'dark', 1]]) {
  const { pg, ctx, errors, go } = await open({ width, height, colorScheme: scheme, reducedMotion: 'reduce' });
  await go('San Rafael');
  if (scale !== 1) await pg.addStyleTag({ content: `html{zoom:${scale}}` });
  await pg.waitForTimeout(150);
  const over = await pg.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(over <= 0 && errors.length === 0, `${width}×${height} ${scheme} at ${scale}×: no sideways scroll (${over})`);
  if (process.argv[2]) await pg.screenshot({ path: `${process.argv[2]}/slice1-${width}x${height}-${scale}.png`, fullPage: true });
  await ctx.close();
}
{ // without ?demo nothing synthetic exists
  const { pg, ctx, data } = await open({ url: '' });
  await pg.waitForTimeout(800);
  check(await pg.isHidden('#demoBar') && data.length > 0 && /aren’t connected/.test(await pg.textContent('#compare')) && !(await pg.evaluate(() => performance.getEntriesByType('resource').some(r => /demo\.js/.test(r.name)))), 'normal mode: real sources only, sensors say they aren’t connected');
  await ctx.close();
}
await browser.close(); server.close();
console.log(bad ? `${bad} check(s) failed` : 'all checks passed'); process.exit(bad ? 1 : 0);
