// The live path end to end, against a stand-in for PurpleAir that counts points. Nothing here reaches PurpleAir.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
const { chromium } = createRequire(new URL('../../package.json', import.meta.url))('playwright');
const PORT = 8793, PA = 8794, BASE = `http://localhost:${PORT}`, state = mkdtempSync(`${tmpdir()}/aqi-`), cwd = new URL('..', import.meta.url).pathname;
const K = randomBytes(32).toString('base64url'), KEY = 'STANDIN-KEY-123', hash = createHash('sha256').update(K).digest('hex');
let bad = 0, proc, output = '', points = 1e6, fail = 0, log = [];
const check = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) bad++; };

// 14 sensors: 4 silent for hours, 1 with channels that disagree, 2 that joined two hours ago, 7 plain.
const now = () => Date.now() / 1000;
const S = Array.from({ length: 14 }, (_, i) => ({ id: 900001 + i, lat: 37.6138 + (0.6 + i * 0.25) / 111.2, lon: -122.4869, kind: i < 4 ? 'silent' : i === 4 ? 'split' : i < 7 ? 'new' : 'ok' }));
const mock = createServer((q, r) => {
  const u = new URL(q.url, 'http://x'), f = u.searchParams.get('fields')?.split(','), send = (o, s = 200) => { r.writeHead(s, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
  if (q.headers['x-api-key'] !== KEY) return send({ error: 'ApiKeyInvalidError' }, 403);
  if (u.pathname === '/v1/organization') return send({ remaining_points: points, consumption_rate: 0 });
  log.push(u.pathname + u.search);
  if (fail) return send({ error: 'x' }, fail);
  const h = u.pathname.match(/^\/v1\/sensors\/(\d+)\/history$/);
  if (h) {
    const s = S.find(x => x.id === +h[1]), data = [], a = +u.searchParams.get('start_timestamp'), b = +u.searchParams.get('end_timestamp');
    for (let t = a; t < b; t += 600) {
      if (s.kind === 'new' && t < now() - 2.5 * 3600) continue;
      const v = s.kind === 'new' ? 70 : 14;
      data.push([t, v, s.kind === 'split' ? v * 5 : v + 0.4, 71]);
    }
    points -= 2 + 3 * data.length;
    return send({ fields: ['time_stamp', ...f], data: data.sort(() => Math.random() - 0.5) });   // PurpleAir doesn't promise an order
  }
  const only = u.searchParams.get('show_only')?.split(',').map(Number), list = S.filter(s => !only || only.includes(s.id));
  const col = { latitude: s => s.lat, longitude: s => s.lon, last_seen: s => Math.floor(now()) - (s.kind === 'silent' ? 9000 : 70) };
  points -= 5 + f.length * list.length;
  send({ fields: ['sensor_index', ...f], data: list.map(s => [s.id, ...f.map(k => col[k](s))]) });
}).listen(PA);

async function serve(vars) {
  if (proc) { process.kill(-proc.pid, 'SIGTERM'); await new Promise(r => proc.once('exit', r)); await new Promise(r => setTimeout(r, 500)); }
  proc = spawn('npx', ['wrangler', 'dev', '--port', PORT, '--persist-to', state, ...Object.entries({ LINK_1: hash, PURPLEAIR_BASE: `http://localhost:${PA}`, ...vars }).flatMap(([k, v]) => ['--var', `${k}:${v}`])],
    { cwd, detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' } });
  for (const s of [proc.stdout, proc.stderr]) s.on('data', d => { output += d; });
  for (let i = 0; i < 80; i++) { try { await fetch(`${BASE}/session`); return; } catch { await new Promise(r => setTimeout(r, 400)); } }
  throw new Error(output);
}
const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: 'America/Los_Angeles' });
const outside = [], errors = [];
await ctx.route(u => !u.href.startsWith(BASE), r => { outside.push(r.request().url()); return r.abort(); });
const pg = await ctx.newPage(); pg.on('pageerror', e => errors.push(e.message));
const t = async s => (await pg.textContent(s)).replace(/\s+/g, ' ').trim();
const report = async () => { const r = await ctx.newPage(); await r.goto(`${BASE}/report`); const x = await r.textContent('#t'); if (process.argv[2]) await r.screenshot({ path: `${process.argv[2]}/report.png`, fullPage: true }); await r.close(); return x; };
const settled = () => pg.waitForFunction(() => document.querySelector('#readout .hero') && !/Checking|Still|Loading/.test(document.querySelector('#view-now').textContent), null, { timeout: 25000 });

try {
  // 1. synthetic page open while the server goes live
  await serve({ MODE: 'synthetic' });
  await pg.goto(`${BASE}/#k=${K}`); await pg.waitForSelector('#readout .hero[data-kind="sensor"]');
  check(await pg.isVisible('#demoBar'), 'before: synthetic page, marked as such');
  await serve({});
  check((await (await ctx.request.get(`${BASE}/api/sensors?lat=37.6138&lon=-122.4869`)).status()) === 401, 'a page still in synthetic mode is refused live readings');
  await pg.selectOption('#demoCase', 'Half Moon Bay'); await pg.waitForFunction(() => document.querySelector('#demoBar')?.hidden, null, { timeout: 10000 });
  await pg.waitForSelector('#welcome:not([hidden])'); outside.length = 0; await pg.waitForTimeout(1200);
  check(await pg.isHidden('.locbar') && await pg.isHidden('#tabs') && await pg.isHidden('#view-now') && outside.length === 0, 'it reloads into live mode by itself; a new phone is asked where it is, and nothing loads until it answers');
  await pg.click('#welcomeGps'); await pg.waitForFunction(() => /turned off|Couldn’t|won’t/.test(document.querySelector('#welcomeNote').textContent), null, { timeout: 15000 });
  check(await pg.isEnabled('#welcomeGps') && /type a town/i.test(await t('#welcomeNote')), 'location refused on day one: says what to do instead');
  await pg.click('#welcomeSearch'); await pg.click('#placeList [data-place]:has-text("Pacifica")'); await settled();
  check(await pg.isHidden('#welcome') && /aren’t connected/.test(await t('#compare')) && await t('#placeName') === 'Pacifica', 'a town works; without a key, the detail says sensors aren’t connected');
  check(points === 1e6 && /No PurpleAir key yet/.test(await report()), 'no key: nothing spent, report says what is missing');

  // 2. first live read
  await serve({ PURPLEAIR_KEY: KEY });
  await pg.goto(`${BASE}/?demo`); await pg.waitForSelector('#readout .hero[data-kind="sensor"]', { timeout: 25000 });
  check(await pg.isHidden('#demoBar') && !(await pg.evaluate(() => performance.getEntriesByType('resource').some(r => /demo\.js/.test(r.name)))) && (await ctx.request.get(`${BASE}/js/demo.js`)).status() === 404, 'live: ?demo does nothing and the synthetic file isn’t served');
  check(outside.some(u => /open-meteo/.test(u)) && outside.some(u => /arcgis\.com/.test(u)), 'AirNow and the model are asked from their real services');
  const api = await (await ctx.request.get(`${BASE}/api/sensors?lat=37.6138&lon=-122.4869&mode=live`)).json();
  check(api.used === 5 && api.checked === 10 && api.rejected.stale === 4 && api.rejected.channels === 1, `policy applied: ${api.used} of ${api.checked} used`);
  check(!/90000|37\.6|"id"|detail/.test(JSON.stringify(api)), 'no sensor ids, positions or per-sensor detail sent to the app');
  check(api.hours.length === 7 && api.hours.every(h => h.aqi != null) && api.trend === 0 && api.trendSensors === 3, 'six-hour history complete; joining sensors don’t move the trend');
  check(/^Holding steady/.test(await t('#readout .ro-trend')), 'app shows it as steady');
  const spent = 1e6 - points; let rep = await report();
  check(rep.includes(`Used since the test began: ${spent.toLocaleString('en-US')} actual, ${spent.toLocaleString('en-US')} estimated`), `report shows real use, equal to the estimate (${spent})`);
  check(!rep.includes(KEY) && !/90000\d/.test(rep), 'report has no key or sensor ids');

  // 3. no surprise spending
  const calls = log.length; await pg.reload(); await settled(); await report();
  check(log.length === calls, 'reopening within ten minutes and reading the report cost nothing');
  await pg.click('#openMap'); await pg.waitForTimeout(400);
  for (const [x, y] of [[80, 200], [300, 260], [200, 330]]) { await pg.mouse.click(x, y); await pg.waitForTimeout(900); }
  const picked = await t('#sheet .sheet-name'), during = log.length;
  check(outside.some(u => u === 'https://tiles.openfreemap.org/planet') && outside.some(u => /tile\.openstreetmap/.test(u)), 'the page may ask for the map, and for the spare when it can’t be reached');
  await pg.click('#exBack'); await pg.waitForTimeout(3500);
  check(picked !== 'Pacifica' && during === calls && log.length === calls && await t('#placeName') === 'Pacifica' && (await pg.evaluate(() => JSON.parse(localStorage.getItem('aqi.place')).name)) === 'Pacifica', `browsing the map (${picked}) cost nothing and closing it returns to Pacifica`);
  await pg.click('#placeBtn'); await pg.click('#placeList [data-place]:has-text("Pacifica")'); await settled();
  const held = log.length;
  await serve({ PURPLEAIR_KEY: KEY }); await pg.reload(); await settled();
  check(log.length === held && await pg.getAttribute('#readout .hero', 'data-kind') === 'sensor', 'a server restart keeps the held readings');

  // 4. refusals: a new place near Pacifica needs new requests
  fail = 402; const miss = () => ctx.request.get(`${BASE}/api/sensors?lat=38.64&lon=-122.4869&mode=live`), m1 = await miss(), after = log.length; await miss();
  rep = await report();
  check((await m1.json()).status === 'paused' && log.length === after && /out of points/.test(rep), 'out of points: reported, and it stops asking for five minutes');

  // the daily limit: a fetch under way finishes, the next one waits
  fail = 0; await serve({ PURPLEAIR_KEY: KEY, DAILY_CAP: String(1e6 - points + 50) });
  const at = lat => ctx.request.get(`${BASE}/api/sensors?lat=${lat}&lon=-122.4869&mode=live`).then(r => r.json());
  const one = await at(37.65), two = await at(37.69);
  check(one.used >= 3 && two.status === 'paused', `daily limit: the reading in progress finishes (${one.used} used), the next is paused`);

  // 5. a person who moves
  const go = async (lat, lon) => { await ctx.setGeolocation({ latitude: lat, longitude: lon }); };
  await serve({ PURPLEAIR_KEY: KEY }); await ctx.grantPermissions(['geolocation'], { origin: BASE }); await go(37.6138, -122.4869);
  await pg.goto(BASE); await settled(); await pg.click('#placeBtn'); await pg.click('#useGps'); await pg.waitForFunction(() => document.querySelector('#placeName').textContent === 'Current location'); await pg.waitForTimeout(300); await settled();
  const where = () => pg.evaluate(() => JSON.parse(localStorage.getItem('aqi.place')));
  check(await t('#placeName') === 'Current location' && await pg.getAttribute('#readout .hero', 'data-kind') === 'sensor', 'current location gets a local reading');
  await go(37.616, -122.486); let n = log.length; await pg.reload(); await pg.waitForTimeout(500); await settled();
  check((await where()).lat === 37.614 && log.length === n, 'reopened a few hundred metres away: same place, nothing bought');
  await go(38.44, -122.71); await pg.reload(); await pg.waitForFunction(() => JSON.parse(localStorage.getItem('aqi.place')).lat === 38.44); await settled();
  check(await t('#placeName') === 'Current location' && /No PurpleAir sensors within 6 miles/.test(await t('#compare')), 'reopened in another city: it follows without being asked');
  await ctx.clearPermissions(); await pg.reload(); await settled();
  check(await t('#placeName') === 'Last known location', 'location refused: labelled as last known, not current');
  { // a new phone that says yes to location
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ['geolocation'], geolocation: { latitude: 37.6138, longitude: -122.4869 } });
    await c.route(u => !u.href.startsWith(BASE), r => r.abort());
    const q = await c.newPage(); q.on('pageerror', e => errors.push(e.message));
    await q.goto(`${BASE}/#k=${K}`); await q.click('#welcomeGps'); await q.waitForSelector('#readout .hero[data-kind="sensor"]', { timeout: 25000 });
    check(await q.isHidden('#welcome') && await q.textContent('#placeName') === 'Current location', 'new phone: link, one tap, a reading');
    await q.reload(); await q.waitForSelector('#readout .hero[data-kind="sensor"]', { timeout: 25000 });
    check(await q.isHidden('#welcome'), 'and it is never asked again');
    if (process.argv[2]) await q.screenshot({ path: `${process.argv[2]}/firstrun.png` });
    const held = log.length, mark = () => q.evaluate(() => { window.old = 1; }), ready = () => q.waitForFunction(() => !window.old && document.querySelector('#readout .hero[data-kind="sensor"]'), null, { timeout: 25000 });
    await mark(); await q.click('#refreshBtn'); await ready();
    check(log.length === held && await q.textContent('#placeName') === 'Current location', 'refresh starts the page over, keeps the place and buys nothing new within ten minutes');
    const away = min => q.evaluate(m => { const d = Date.now, set = h => { Object.defineProperty(document, 'hidden', { value: h, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }; set(true); Date.now = () => d() + m * 60e3; set(false); Date.now = d; }, min);
    await mark(); await away(5); await q.waitForTimeout(1200); check(await q.evaluate(() => window.old === 1), 'back after five minutes: left alone');
    await away(45); await ready(); check(true, 'back after 45 minutes: starts over by itself');
    await mark(); await c.setOffline(true); await q.click('#refreshBtn'); await q.waitForSelector('#refreshNote:not([hidden])');
    check(await q.evaluate(() => window.old === 1) && await q.isVisible('#readout .ro-num') && /last reading/.test(await q.textContent('#refreshNote')), 'no signal: keeps the reading and says so');
    await c.setOffline(false);
    await c.close();
  }
  check(!output.includes(KEY) && !output.includes(K), 'neither key appears in the server’s output');
  check(errors.length === 0, `no page errors (${errors.join(' | ')})`);
  if (process.argv[2]) { await pg.goto(BASE); await settled(); await pg.screenshot({ path: `${process.argv[2]}/live.png` }); }
} catch (e) { bad++; console.log('ERROR', e.message, output.slice(-1500)); }
await browser.close(); mock.close(); process.kill(-proc.pid, 'SIGTERM');
console.log(bad ? `${bad} failed` : 'all checks passed'); process.exit(bad ? 1 : 0);
