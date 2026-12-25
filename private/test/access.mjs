// Private links end to end, on Cloudflare's own runtime (wrangler dev) with a phone-size browser. Throwaway keys only.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
const { chromium } = createRequire(new URL('../../package.json', import.meta.url))('playwright');
const PORT = 8791, BASE = `http://localhost:${PORT}`, state = mkdtempSync(`${tmpdir()}/aqi-`), cwd = new URL('..', import.meta.url).pathname;
const key = () => randomBytes(32).toString('base64url'), hash = k => createHash('sha256').update(k).digest('hex');
let bad = 0, proc, output = '';
const check = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) bad++; };
async function serve(given) {
  const vars = { MODE: 'synthetic', ...given };
  if (proc) { process.kill(-proc.pid, 'SIGTERM'); await new Promise(r => proc.once('exit', r)); await new Promise(r => setTimeout(r, 500)); }
  proc = spawn('npx', ['wrangler', 'dev', '--port', PORT, '--persist-to', state, ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])],
    { cwd, detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' } });
  for (const s of [proc.stdout, proc.stderr]) s.on('data', d => { output += d; });
  for (let i = 0; i < 80; i++) { try { await fetch(`${BASE}/session`); return; } catch { await new Promise(r => setTimeout(r, 400)); } }
  throw new Error(output);
}
const K1 = key(), K2 = key(), K1b = key();
const link = k => `${BASE}/#k=${k}`;
const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const phone = async state => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: 'America/Los_Angeles', storageState: state });
  const sent = [], errors = [], outside = [];
  ctx.on('request', r => { sent.push(r.url() + ' ' + JSON.stringify(r.headers())); if (!r.url().startsWith(BASE)) outside.push(r.url()); });
  await ctx.route(u => !u.href.startsWith(BASE), r => r.abort());
  const pg = await ctx.newPage(); pg.on('pageerror', e => errors.push(e.message));
  pg.on('console', m => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
  return { ctx, pg, sent, errors, outside };
};
const inApp = pg => pg.waitForSelector('#readout .hero[data-kind="sensor"]', { timeout: 15000 }).then(() => true, () => false);
const post = (body, headers = {}) => fetch(`${BASE}/session`, { method: 'POST', headers: { origin: BASE, 'content-type': 'application/json', ...headers }, body });

try {
  await serve({});
  check((await post(JSON.stringify({ key: K1 }))).status === 401 && (await fetch(BASE)).status === 403, 'with no links set up, everyone is locked out');

  await serve({ LINK_1: hash(K1), LINK_2: hash(K2) });
  const paths = ['/', '/index.html', '/js/app.js', '/js/sensors.js', '/css/app.css', '/vendor/leaflet/leaflet.js', '/nothing'];
  const got = await Promise.all(paths.map(p => fetch(BASE + p).then(async r => [r.status, await r.text()])));
  check(got.every(([s, t]) => s === 403 && !/AQI|sensor|leaflet/i.test(t)), 'no access: every page, script and style is refused, and the locked page names nothing');
  check((await fetch(`${BASE}/api/sensors?lat=37.6138&lon=-122.4869`)).status === 401, 'no access: sensor data refused');
  check((await post(JSON.stringify({ key: key() }))).status === 401 && (await post('x')).status === 401 && (await post(JSON.stringify({ key: K1 }), { origin: 'https://evil.example' })).status === 400, 'wrong keys and requests from other sites refused');
  check((await fetch(BASE, { headers: { cookie: `__Host-aqi=LINK_1.${'0'.repeat(64)}` } })).status === 403, 'made-up cookie refused');

  const a = await phone();
  await a.pg.goto(link(K1));
  check(await inApp(a.pg), 'opening link 1 goes straight into the app, sensors answered by the server');
  const c = (await a.ctx.cookies())[0];
  check(c.httpOnly && c.secure && c.sameSite === 'Lax' && c.expires - Date.now() / 1000 > 390 * 86400 && !c.value.includes(K1), 'cookie: hidden from scripts, over a year, doesn’t contain the key');
  check(!a.sent.some(s => s.includes(K1)), 'the key is in no request address or header');
  check(a.pg.url() === link(K1), 'the link stays in the address, so Add to Home Screen saves it');
  check(!(await a.pg.$('link[rel=manifest]')), 'no manifest that would replace the saved address');
  await a.pg.selectOption('#demoCase', 'Livermore'); await a.pg.waitForSelector('[data-retry="sensors"]', { state: 'attached' });
  check(true, 'server-side sensor failure falls back in the app');
  await a.pg.selectOption('#demoCase', 'San Rafael'); await inApp(a.pg);
  await a.pg.click('#openMap'); await a.pg.waitForTimeout(400); await a.pg.click('#exBack');
  check(a.errors.length === 0, `no script or policy errors (${a.errors.join(' | ')})`);
  check(!a.outside.some(u => !/arcgisonline|openstreetmap/.test(u)), 'only map tiles load from outside');

  await a.pg.goto('about:blank'); await a.pg.goto(link(K1));
  check(await inApp(a.pg), 'reopening the original link works');
  const p2 = await a.ctx.newPage(); await p2.goto(BASE + '/');
  check(await inApp(p2), 'so does the plain address on the same phone');

  const home = await phone();   // worst case: the home-screen app starts with no cookies at all
  await home.pg.goto(link(K1));
  check(await inApp(home.pg), 'home-screen launch, empty storage: the saved link signs in by itself');
  const home2 = await phone(await a.ctx.storageState());   // newer iPhones copy cookies when adding
  await home2.pg.goto(BASE + '/');
  check(await inApp(home2.pg), 'home-screen launch, copied cookie but no link: still in');
  const lost = await phone();
  await lost.pg.goto(BASE + '/'); await lost.pg.waitForSelector('#f:not([hidden])');
  await lost.pg.fill('#link', `  ${link(K1)} `); await lost.pg.click('#f button');
  check(await inApp(lost.pg), 'if both are lost, pasting the link works');

  const b = await phone();
  await b.pg.goto(link(K2)); check(await inApp(b.pg), 'link 2 works on its own');
  const headers = (await fetch(BASE + '/js/app.js', { headers: { cookie: `${c.name}=${c.value}` } })).headers;
  check(headers.get('cache-control') === 'private, no-cache' && headers.get('referrer-policy') === 'strict-origin' && /noindex/.test(headers.get('x-robots-tag')), 'files are never publicly cached or indexed');
  const api = await (await fetch(`${BASE}/api/sensors?lat=37.6138&lon=-122.4869&mode=synthetic`, { headers: { cookie: `${c.name}=${c.value}` } })).json();
  check(api.status === 'ok' && api.used >= 4 && api.used <= 6 && !/"(id|lat|lon)"/.test(JSON.stringify(api)), 'sensor endpoint applies the quality rules and returns no ids or positions');

  await serve({ LINK_1: hash(K1b), LINK_2: hash(K2) });   // replace link 1
  const again = await (await fetch(`${BASE}/api/sensors?lat=37.6138&lon=-122.4869&mode=synthetic`, { headers: { cookie: (await b.ctx.cookies()).map(x => `${x.name}=${x.value}`).join() } })).json();
  check(again.fetchedAt >= api.fetchedAt && again.pm === api.pm, 'link 2 is untouched and the sensor cache survives a restart');
  check((await fetch(BASE, { headers: { cookie: `${c.name}=${c.value}` } })).status === 403, 'replacing link 1 ends its open sessions at once');
  await a.pg.selectOption('#demoCase', 'Pacifica'); await a.pg.waitForFunction(() => /no longer works/.test(document.body.textContent), null, { timeout: 10000 });
  check(true, 'an app left open drops to the locked page on its next request');
  await a.pg.goto('about:blank'); await a.pg.goto(link(K1b));
  check(await inApp(a.pg), 'the replacement link works on the same phone');
  await b.pg.reload(); check(await inApp(b.pg), 'link 2 stays signed in');

  await serve({ LINK_1: hash(K1b) });   // delete link 2
  await b.pg.reload(); await b.pg.waitForFunction(() => /no longer works/.test(document.body.textContent), null, { timeout: 10000 });
  await a.pg.reload(); check(await inApp(a.pg), 'deleting link 2 locks it out and leaves link 1 alone');
  check(![K1, K2, K1b].some(k => output.includes(k)), 'no key in the server’s own output');
  if (process.argv[2]) { await lost.pg.goto(BASE); await b.pg.screenshot({ path: `${process.argv[2]}/locked.png` }); await a.pg.screenshot({ path: `${process.argv[2]}/open.png` }); }
} catch (e) { bad++; console.log('ERROR', e.message, output.slice(-1500)); }
await browser.close(); process.kill(-proc.pid, 'SIGTERM');
console.log(bad ? `${bad} failed` : 'all checks passed'); process.exit(bad ? 1 : 0);
