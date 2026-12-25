// Serves the app and its sensor endpoint to holders of a private link. Everything is refused by default.
// Never log a request, its body or its cookies from here.
import { DurableObject } from 'cloudflare:workers';
import { createSensorService } from '../../web/js/sensors.js';
import { syntheticUpstream, sensorsDownAt } from '../../web/js/demo.js';
import { slotForKey, slotForRequest, cookieFor } from './session.js';
import { unlockPage } from './unlock.js';
import { purpleAir, UpstreamError } from './purpleair.js';
import { reportText, reportPage } from './report.js';

// Live unless a local test says otherwise. Live and synthetic never share storage, pages or responses.
const modeOf = env => (env.MODE === 'synthetic' ? 'synthetic' : 'live');
// Live sensors are switched on place by place. Anywhere else gets { status: 'off' } and costs nothing.
const LIVE_PLACES = [{ lat: 37.6138, lon: -122.4869, km: 6 }];   // Pacifica
const isLivePlace = (lat, lon) => LIVE_PLACES.some(p => Math.hypot(lat - p.lat, (lon - p.lon) * Math.cos((p.lat * Math.PI) / 180)) * 111.2 <= p.km);
const DAILY_CAP = 15000;   // estimated points per UTC day; past it, held data is served until it is too old

const APP_POLICY = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
  "img-src 'self' data: https://server.arcgisonline.com https://tile.openstreetmap.org",
  "connect-src 'self' https://air-quality-api.open-meteo.com https://geocoding-api.open-meteo.com https://services.arcgis.com",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Applied to every response. "private, no-cache" makes browsers ask again each time, so a revoked link stops working
// even for files already on the phone.
function seal(res, cookie) {
  const r = new Response(res.body, res), h = r.headers;
  h.set('cache-control', r.headers.get('content-type')?.includes('json') ? 'no-store' : 'private, no-cache');
  h.set('strict-transport-security', 'max-age=31536000');
  h.set('referrer-policy', 'strict-origin');   // the map tile servers need the site name; they never get more than that
  h.set('x-content-type-options', 'nosniff');
  h.set('x-robots-tag', 'noindex, nofollow');
  if (!h.has('content-security-policy')) h.set('content-security-policy', APP_POLICY);
  if (cookie) h.append('set-cookie', cookie);
  return r;
}

async function route(req, env) {
  const url = new URL(req.url), path = url.pathname, get = req.method === 'GET' || req.method === 'HEAD';

  if (path === '/session' && req.method === 'POST') {
    if (req.headers.get('origin') !== url.origin || !req.headers.get('content-type')?.startsWith('application/json')
      || +(req.headers.get('content-length') || 0) > 200) return [json({ error: 'refused' }, 400)];
    const body = await req.json().catch(() => null), slot = await slotForKey(env, body?.key);
    return slot ? [new Response(null, { status: 204 }), await cookieFor(env, slot)] : [json({ error: 'unknown link' }, 401)];
  }
  if (get && path === '/icon-180.png') return [await env.ASSETS.fetch(req)];   // iOS may fetch it without the cookie; it is only a picture

  const slot = await slotForRequest(env, req);
  if (!slot) return [path.startsWith('/api/') || path === '/session' ? json({ error: 'no access' }, 401) : await unlockPage()];
  if (!get) return [json({ error: 'method' }, 405)];
  if (path === '/session') return [new Response(null, { status: 204 })];
  if (path === '/api/sensors') {
    const q = url.searchParams, lat = parseFloat(q.get('lat')), lon = parseFloat(q.get('lon'));
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return [json({ error: 'place' }, 400)];
    // A page that is still in the other mode is told to reload, so live and invented values can't share a screen.
    if (q.get('mode') !== modeOf(env)) return [json({ error: 'reload' }, 401)];
    const r = await env.SENSORS.getByName(modeOf(env)).read(+lat.toFixed(3), +lon.toFixed(3));
    return [r.error ? json(r, 502) : json(r)];
  }
  if (path === '/report') return [await reportPage(await env.SENSORS.getByName(modeOf(env)).report())];
  if (path === '/js/demo.js' && modeOf(env) === 'live') return [json({ error: 'not found' }, 404)];
  if (path.startsWith('/api/')) return [json({ error: 'not found' }, 404)];

  // The page itself is always sent whole: it carries settings that can change without the file changing.
  const fresh = path === '/' ? new Request(req.url, { method: req.method }) : req;
  const res = await env.ASSETS.fetch(fresh);
  if (!res.headers.get('content-type')?.includes('text/html')) return [res];
  const page = new HTMLRewriter().on('head', { element(e) {
    e.prepend(`<meta name="aqi-host" content="${modeOf(env)}"><link rel="apple-touch-icon" href="/icon-180.png">`, { html: true });
  } }).transform(res);
  page.headers.delete('etag');
  return [page, await cookieFor(env, slot)];   // every visit renews the 400 days
}

export default {
  async fetch(req, env) {
    try { return seal(...await route(req, env)); }
    catch { return seal(json({ error: 'unavailable' }, 500)); }   // no detail, and nothing written to a log
  },
};

// One shared object for both people: requests for the same sensors are combined and results survive restarts.
// It works only when asked. No alarm, no schedule.
export class SensorCache extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.swept = 0;
    this.line = Promise.resolve();
    this.run = null;
    this.ledger = { day: null, points: 0, total: 0, first: null, runs: [], error: null };
    this.live = modeOf(env) === 'live';
    this.hasKey = !!env.PURPLEAIR_KEY?.trim();
    const local = /^http:\/\/localhost:\d+$/.test(env.PURPLEAIR_BASE || '') ? { base: env.PURPLEAIR_BASE, gapMs: 20 } : {};   // tests only
    this.api = purpleAir({ key: env.PURPLEAIR_KEY?.trim(), ...local, allow: () => this.allow(), paid: (...a) => this.paid(...a) });
    this.service = createSensorService(this.live ? this.api : syntheticUpstream, { store: {
      get: k => ctx.storage.get(k), set: (k, v) => ctx.storage.put(k, v),
    } });
    ctx.blockConcurrencyWhile(async () => {
      this.ledger = (await ctx.storage.get('ledger')) ?? this.ledger;
      this.lastRead = (await ctx.storage.get('last'))?.value ?? null;
    });
  }

  // Before every paid request: note the real balance once per fetch, and refuse past the daily cap.
  async allow() {
    const day = new Date().toISOString().slice(0, 10), l = this.ledger;
    if (l.day !== day) { l.day = day; l.points = 0; }
    if (l.points >= DAILY_CAP) throw new UpstreamError('cap');
    if (this.run && !this.run.asked) {
      this.run.asked = true;
      this.run.before = await this.api.balance();
      l.first ??= this.run.before;
    }
  }
  async paid(kind, rows, points) {
    const l = this.ledger, r = this.run;
    l.points += points; l.total += points;
    if (r) { r.points += points; if (kind === 'history') { r.history++; r.rows += rows; } else r[kind] += rows; }
    await this.ctx.storage.put('ledger', l);
  }

  async read(lat, lon) {
    if (!this.live) {
      try { if (sensorsDownAt(lat, lon)) throw 0; await this.sweep(); return await this.service.read(lat, lon); }
      catch { return { error: 'sensors unavailable' }; }
    }
    if (!this.hasKey || !isLivePlace(lat, lon)) return { status: 'off' };
    const turn = this.line.then(() => this.readLive(lat, lon));   // one at a time, so each fetch's cost can be measured
    this.line = turn.catch(() => {});
    return turn;
  }
  async readLive(lat, lon) {
    const run = this.run = { at: Date.now(), before: null, after: null, points: 0, discover: 0, seen: 0, history: 0, rows: 0, asked: false };
    let out;
    try {
      await this.sweep();
      out = await this.service.read(lat, lon);
      this.lastRead = this.service.last();
      await this.ctx.storage.put('last', { value: this.lastRead });
    } catch (e) {
      this.ledger.error = { at: Date.now(), why: e?.why || 'unknown' };
      out = { error: 'sensors unavailable' };
    }
    this.run = null;
    if (run.asked) {
      run.after = await this.api.balance();
      run.ms = Date.now() - run.at;
      this.ledger.runs = [...this.ledger.runs, run].slice(-12);
    }
    if (run.asked || out.error) await this.ctx.storage.put('ledger', this.ledger);
    return out;
  }
  async report() {
    if (!this.live) return 'Synthetic mode. Nothing here is real.';
    return reportText({ ledger: this.ledger, last: this.lastRead, balance: this.hasKey ? await this.api.balance() : null, cap: DAILY_CAP, hasKey: this.hasKey, now: Date.now() });
  }

  async sweep() {   // at most once a day, as part of a visit: drop anything untouched for two days
    if (Date.now() - this.swept < 86400e3) return;
    this.swept = Date.now();
    const old = [...await this.ctx.storage.list()].filter(([, v]) => Date.now() - v.at > 2 * 86400e3).map(([k]) => k);
    for (let i = 0; i < old.length; i += 128) await this.ctx.storage.delete(old.slice(i, i + 128));
    // The object that held invented values before live data was connected.
    if (this.live && !(await this.ctx.storage.get('cleared'))) { await this.env.SENSORS.getByName('shared').clear(); await this.ctx.storage.put('cleared', true); }
  }
  async clear() { await this.ctx.storage.deleteAll(); }
}
