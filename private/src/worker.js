// Serves the app and its sensor endpoint to holders of a private link. Everything is refused by default.
// Never log a request, its body or its cookies from here.
import { DurableObject } from 'cloudflare:workers';
import { createSensorService } from '../../web/js/sensors.js';
import { syntheticUpstream, sensorsDownAt } from '../../web/js/demo.js';
import { slotForKey, slotForRequest, cookieFor } from './session.js';
import { unlockPage } from './unlock.js';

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
    const r = await env.SENSORS.getByName('shared').read(+lat.toFixed(3), +lon.toFixed(3));
    return [r.error ? json(r, 502) : json(r)];
  }
  if (path.startsWith('/api/')) return [json({ error: 'not found' }, 404)];

  // The page itself is always sent whole: it carries settings that can change without the file changing.
  const fresh = path === '/' ? new Request(req.url, { method: req.method }) : req;
  const res = await env.ASSETS.fetch(fresh);
  if (!res.headers.get('content-type')?.includes('text/html')) return [res];
  const page = new HTMLRewriter().on('head', { element(e) {
    e.prepend('<meta name="aqi-host" content="synthetic"><link rel="apple-touch-icon" href="/icon-180.png">', { html: true });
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
    this.service = createSensorService(syntheticUpstream, { store: {
      get: k => ctx.storage.get(k), set: (k, v) => ctx.storage.put(k, v),
    } });
  }
  async read(lat, lon) {
    try {
      if (sensorsDownAt(lat, lon)) throw new Error('synthetic outage');
      await this.sweep();
      return await this.service.read(lat, lon);
    } catch { return { error: 'sensors unavailable' }; }
  }
  async sweep() {   // at most once a day, as part of a visit: drop anything untouched for two days
    if (Date.now() - this.swept < 86400e3) return;
    this.swept = Date.now();
    const old = [...await this.ctx.storage.list()].filter(([, v]) => Date.now() - v.at > 2 * 86400e3).map(([k]) => k);
    for (let i = 0; i < old.length; i += 128) await this.ctx.storage.delete(old.slice(i, i + 128));
  }
}
