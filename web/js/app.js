import { CATS, category, POLLUTANTS } from './aqi.js';
import {
  fetchModel, fetchField, fetchMonitors, searchPlaces, PLACES, DOMAINS, nearest, fieldValueAt, indexAtOrBefore,
  domainFor, fieldSpec, fieldHolds, fieldCovers, cachedModel, viewBounds, inBayArea, airnowCovers, monitorBox, boxHolds, omPause,
  fetchSensors, SENSORS_CONNECTED, HOST, DEMO, DEMO_CASES,
} from './data.js';
import { Timeline } from './timeline.js';
import { NowChart, BACK, AHEAD } from './nowchart.js';
import { NextChart, forecastDays, forecastHeadline } from './nextview.js';
import { Explorer } from './map.js';

const $ = s => document.querySelector(s);
// `temporary` is true when the browser won't keep anything (private mode, blocked storage).
const store = {
  temporary: false,
  key: k => (DEMO ? `demo.${k}` : k),
  get(k) { try { return JSON.parse(localStorage.getItem(this.key(k))); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(this.key(k), JSON.stringify(v)); this.temporary = false; } catch { this.temporary = true; } },
};
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const MONITOR_RADIUS_KM = 10;
const MONITOR_CONTEXT_KM = 25;            // farther sites are named as context, never used as the reading
const MONITOR_LAST_MS = 6 * 3600e3;       // an older report is not mentioned with a value
const SENSOR_WAIT_MS = 2500;              // hold the headline this long so it doesn't switch source under the reader
const MONITOR_FRESH_MS = 3 * 3600e3;
const MONITOR_SKEW_MS = 10 * 60e3;   // a report stamped later than this ahead of the clock is not trusted
const RECENT_MAX = 5;

const validPlace = p => !!p && typeof p.kind === 'string' && Number.isFinite(p.lat) && Number.isFinite(p.lon)
  && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
const savedPlace = store.get('aqi.place');
const samePlace = (a, b) => a.kind === b.kind && a.lat === b.lat && a.lon === b.lon;

const S = {
  place: validPlace(savedPlace) ? savedPlace : { kind: 'preset', ...(DEMO || HOST ? PLACES.find(x => x.name === 'Pacifica') : PLACES[0]) },
  saved: (Array.isArray(store.get('aqi.saved')) ? store.get('aqi.saved') : []).filter(x => validPlace(x?.place)),
  view: 'now',
  nextT: null, nextZoom: false,   // Next: chosen hour as a time, and whether its day fills the chart
  nowSel: 0,           // hour selected on the Now chart, as an offset from the current hour
  sensors: { status: 'loading', data: null, start: Date.now() },
  recent: (Array.isArray(store.get('aqi.recent')) ? store.get('aqi.recent') : []).filter(validPlace).slice(0, RECENT_MAX),
  model: null, dayParts: [], modelStatus: 'loading', modelError: null, modelStart: Date.now(),
  monitors: { status: 'loading', list: [], error: null, data: null, bbox: null },
  search: { q: '', status: 'idle', results: [], error: null },
  field: { status: 'idle', data: null, error: null },
  selT: null,          // selected hour (epoch s); null = follow "now"
  mode: 'locations',
  sheet: 'compact',
  hint: null,
};

// ---- formatting ---------------------------------------------------------------
const fmtCache = new Map();
const fmt = (opts, tz) => {
  const k = JSON.stringify(opts) + tz;
  if (!fmtCache.has(k)) fmtCache.set(k, new Intl.DateTimeFormat('en-US', { ...opts, timeZone: tz }));
  return fmtCache.get(k);
};
// Times are shown in the selected location's zone. When that differs from the phone's
// own zone, the zone is named so a 3 PM in Paris is not read as 3 PM at home.
const deviceTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return null; } })();
const tzOf = () => S.model?.tz || S.place.tz
  || (inBayArea(S.place.lat, S.place.lon) ? 'America/Los_Angeles' : deviceTz) || 'UTC';
const zone = ms => {
  const tz = tzOf();
  if (tz === deviceTz) return '';
  const z = fmt({ hour: 'numeric', timeZoneName: 'short' }, tz).formatToParts(ms).find(x => x.type === 'timeZoneName');
  return z ? ` ${z.value}` : '';
};
const hourLabel = ms => fmt({ weekday: 'short', hour: 'numeric' }, tzOf()).format(ms) + zone(ms);
const clock = ms => fmt({ hour: 'numeric', minute: '2-digit' }, tzOf()).format(ms) + zone(ms);
const hourOnly = ms => fmt({ hour: 'numeric' }, tzOf()).format(ms) + zone(ms);
function rel(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  const a = Math.abs(m);
  let s;
  if (a < 1) return 'just now';
  if (a < 60) s = `${a} min`;
  else if (a < 48 * 60) { const h = Math.floor(a / 60), r = a % 60; s = `${h} h${r && h < 6 ? ` ${r} min` : ''}`; }
  else s = `${Math.round(a / 1440)} days`;
  return m >= 0 ? `${s} ago` : `in ${s}`;
}
// Miles for people whose phone is set to US English, kilometres for everyone else.
const MILES = navigator.language === 'en-US';
const km = d => (MILES ? (d < 0.4 ? 'right here' : `${(d * 0.6214).toFixed(d < 16 ? 1 : 0)} mi`) : d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(1)} km`);
const around = k => (MILES ? `${Math.round(k * 0.6214)} miles` : `${k} km`);
const n0 = v => (v == null ? '—' : Math.round(v));
const n1 = v => (v == null ? '—' : v < 10 ? v.toFixed(1) : Math.round(v));
const polLabel = key => POLLUTANTS.find(p => p.key === key)?.label ?? key;

function dayPartsFor(m) {
  const f = fmt({ weekday: 'short', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }, m.tz);
  return m.times.map(t => {
    const p = Object.fromEntries(f.formatToParts(t * 1000).map(x => [x.type, x.value]));
    return { hour: +p.hour % 24, wd: p.weekday.toUpperCase(), day: p.day };
  });
}

function placeLabel(p) {
  if (p.kind === 'preset' || p.kind === 'monitor' || p.kind === 'search') return p.name;
  const n = nearest(PLACES, p.lat, p.lon);
  if (p.kind === 'gps') return p.old ? 'Last known location' : 'Current location';
  return n && n.km < 25 ? `Near ${n.item.name}` : 'This spot';
}
function placeKind(p) {
  if (p.kind === 'monitor') return 'AirNow monitor';
  if (p.kind === 'preset') return 'Place';
  if (p.kind === 'search') return p.region || 'Place';
  const n = nearest(PLACES, p.lat, p.lon);
  const near = n && n.km < 25 ? ` · ${km(n.km)} from ${n.item.name}` : '';
  return p.kind === 'gps' ? `Device location${near}` : `${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}`;
}

// Header suffix: "Bay Area" there, otherwise the country when known. The scale stays US AQI everywhere.
function regionLabel(p) {
  if (inBayArea(p.lat, p.lon)) return 'Bay Area';
  return p.country || 'EPA scale';
}

// The CAMS domain behind the current reading; before the model loads, the one it will use.
const modelDomain = () => DOMAINS[S.model?.domain] || domainFor(S.place.lat, S.place.lon);
const modelName = () => (modelDomain().id === 'cams_europe' ? 'CAMS Europe model' : 'CAMS model');

// ---- derived state -------------------------------------------------------------
function modelInfo(selT = S.selT) {
  const m = S.model;
  if (!m) return null;
  const v = m.series.us_aqi;
  const lo = v.findIndex(x => x != null);
  if (lo < 0) return null;
  let hi = v.length - 1;
  while (hi > lo && v[hi] == null) hi--;
  const clamp = i => Math.max(lo, Math.min(hi, i));
  const nowIdx = clamp(indexAtOrBefore(m.times, Date.now() / 1000));
  const selIdx = selT == null ? nowIdx : clamp(indexAtOrBefore(m.times, selT));
  return { m, lo, hi, nowIdx, selIdx };
}

function dominantAt(s, i) {
  let best = null, bv = -1;
  for (const p of POLLUTANTS) {
    const v = s[p.aqiKey]?.[i];
    if (v != null && v > bv) { bv = v; best = p.key; }
  }
  return best;
}

function vm(selT = S.selT) {
  const mi = modelInfo(selT);
  const p = S.place;
  const mons = S.monitors.list;
  let mon = null, monKm = null;
  if (p.kind === 'monitor') { mon = mons.find(x => x.id === p.id) || null; monKm = 0; }
  else {
    const has = x => x.aqi != null, isFresh = x => has(x) && x.ts != null && x.ts <= Date.now() + MONITOR_SKEW_MS && Date.now() - x.ts < MONITOR_FRESH_MS;
    const n = nearest(mons, p.lat, p.lon, MONITOR_RADIUS_KM, isFresh) || nearest(mons, p.lat, p.lon, MONITOR_RADIUS_KM, has);
    if (n) { mon = n.item; monKm = n.km; }
  }
  const monTsOk = !!(mon && mon.ts != null && mon.ts <= Date.now() + MONITOR_SKEW_MS);
  const monFresh = !!(mon && mon.aqi != null && monTsOk && Date.now() - mon.ts < MONITOR_FRESH_MS);
  const isNow = !mi || mi.selIdx === mi.nowIdx;
  const r = { p, mi, mon, monKm, monTsOk, monFresh, isNow };
  if (!mon) r.far = nearest(mons, p.lat, p.lon, MONITOR_CONTEXT_KM, x => x.aqi != null && x.ts != null && x.ts <= Date.now() + MONITOR_SKEW_MS && Date.now() - x.ts < MONITOR_FRESH_MS);
  const sd = S.sensors.data;
  if (sd?.status === 'ok' && Date.now() - sd.t * 1000 < 2 * 3600e3) r.sens = sd;
  r.sensWait = S.sensors.status === 'loading' && Date.now() - S.sensors.start < SENSOR_WAIT_MS;
  if (mi) {
    const s = mi.m.series, i = mi.selIdx;
    r.t = mi.m.times[i] * 1000;
    r.modelAqi = s.us_aqi[i];
    r.phase = i > mi.nowIdx ? 'forecast' : 'estimate';
    r.modelDominant = dominantAt(s, i);
    const back = s.us_aqi[i - 3];
    if (r.modelAqi != null && back != null) r.trend = Math.round(r.modelAqi - back);
    // The observation is compared with the model hour it falls in, not with "now", and placed on
    // the timeline at its own time (fractional hour index).
    if (monFresh) {
      const ts = mon.ts / 1000, k = indexAtOrBefore(mi.m.times, ts);
      r.obsPos = k < 0 ? (ts - mi.m.times[0]) / 3600 : k + (ts - mi.m.times[k]) / 3600;
      r.obsInRange = r.obsPos >= mi.lo && r.obsPos <= mi.hi;
      const v = k >= mi.lo && k <= mi.hi ? s.us_aqi[k] : null;
      if (v != null) r.obsModel = { aqi: v, t: mi.m.times[k] * 1000 };
    }
  }
  // Local sensors lead. A monitor the person picked by name leads its own page.
  if (isNow && r.sens && !(p.kind === 'monitor' && monFresh)) {
    r.primary = { aqi: r.sens.aqi, kind: 'sensor', ts: r.sens.t * 1000, dominant: 'pm2_5' };
    r.sensTrend = r.sens.trend;   // from the same sensors at both ends; null when too few cover both
  } else if (isNow && r.sensWait && p.kind !== 'monitor') r.primary = null;
  else if (isNow && monFresh) r.primary = { aqi: mon.aqi, kind: 'measured', ts: mon.ts, dominant: mon.dominant };
  else if (r.modelAqi != null) r.primary = { aqi: r.modelAqi, kind: r.phase, ts: r.t, dominant: r.modelDominant };
  return r;
}

// ---- rendering: readout --------------------------------------------------------
// The private app keeps the map to one idea: tap somewhere, see its number. The modes, hourly sheet and model wording stay in the public build.
const SIMPLE = !!(HOST || DEMO);
document.documentElement.classList.toggle('simple', SIMPLE);
const KIND = {
  sensor: { badge: 'Local sensors', cls: 'b-meas' },
  measured: { badge: 'Measured', cls: 'b-meas' },
  estimate: { badge: 'Model estimate', cls: 'b-est' },
  forecast: { badge: 'Forecast', cls: 'b-fc' },
};
const badge = k => `<span class="badge ${KIND[k].cls}">${KIND[k].badge}</span>`;

function sourceText(r) {
  const k = r.primary?.kind;
  if (k === 'sensor') return `Middle of ${r.sens.used} outdoor PurpleAir sensors within ${r.sens.radiusKm} km`;
  if (k === 'measured' && r.p.kind === 'monitor') return 'AirNow · latest hourly report';
  if (k === 'measured') return `AirNow monitor · ${esc(r.mon.name)}${r.monKm > 0.2 ? ` · ${km(r.monKm)} away` : ''}`;
  if (k) return `${modelName()} via Open-Meteo · ${modelDomain().km} cell`;
  return '';
}

function freshText(r) {
  const pr = r.primary;
  if (!pr) return '';
  if (pr.kind === 'sensor') return `As of ${clock(pr.ts)} · ${rel(pr.ts)}`;
  if (pr.kind === 'measured') return `Reported ${clock(pr.ts)} · ${rel(pr.ts)}`;
  if (pr.kind === 'forecast') return `Forecast for ${hourLabel(pr.ts)} · ${rel(pr.ts)}`;
  if (r.isNow) return `Model hour ${clock(pr.ts)} · data fetched ${rel(S.model.fetchedAt)}`;
  return `Model estimate for ${hourLabel(pr.ts)} · ${rel(pr.ts)}`;
}

const trendWord = d => (Math.abs(d) < 3 ? ['▬', 'Steady'] : d > 0 ? ['▲', 'Rising'] : ['▼', 'Falling']);
function trendHTML(r) {
  if (r.primary?.kind === 'sensor') {
    if (r.sensTrend == null) return '<p class="ro-trend muted">Not enough history for a trend yet</p>';
    const [g, w] = trendWord(r.sensTrend), d = r.sensTrend;
    return `<p class="ro-trend"><span class="tr-g" aria-hidden="true">${g}</span>${w}, ${d < 0 ? '−' : '+'}${Math.abs(d)} over the past 3 h</p>`;
  }
  if (r.trend == null) return `<p class="ro-trend muted">Model trend unavailable for this hour</p>`;
  const d = r.trend;
  const [g, w] = trendWord(d);
  const mag = Math.abs(d) < 3 ? `${d >= 0 ? '+' : '−'}${Math.abs(d)}` : `${d > 0 ? '+' : '−'}${Math.abs(d)}`;
  return `<p class="ro-trend"><span class="tr-g" aria-hidden="true">${g}</span>Model trend: ${w.toLowerCase()}, ${mag} over the past 3 h</p>`;
}

// Wording for an Open-Meteo usage pause (HTTP 429). Times are relative, so no zone is involved.
function pauseText(p) {
  const s = Math.max(0, Math.ceil((p.until - Date.now()) / 1000));
  const when = s < 60 ? 'in under a minute' : s < 5400 ? `in about ${Math.ceil(s / 60)} min` : `in about ${Math.round(s / 3600)} h`;
  if (p.kind === 'concurrent') return `Open-Meteo is busy with this device’s other requests. Try again ${when}.`;
  const lim = { minute: 'per-minute', hour: 'hourly', day: 'daily' }[p.kind];
  return `Open-Meteo’s free ${lim ? `${lim} ` : ''}usage limit was reached, so new model data are paused. Try again ${when}.`;
}
// Retry is offered only once a pause has run out; nothing retries on its own.
const retryBtn = (what, sm = true) => (omPause() ? '' : `<button class="btn btn-retry${sm ? ' sm' : ''}" type="button" data-retry="${what}">Retry</button>`);
const modelFailText = () => (S.modelPause ? pauseText(S.modelPause) : `Model data unavailable (${esc(S.modelError)}).`);

// One line in the compact map sheet: the model estimate for the same hour, never combined with the reading.
function modelLineHTML(r) {
  const k = r.primary?.kind, m = k === 'measured' ? r.obsModel : k === 'sensor' && r.modelAqi != null ? { aqi: r.modelAqi, t: r.t } : null;
  if (!m) return '';
  const c = category(m.aqi);
  return `<p class="ro-model ro-model-c"><span class="badge b-est">Model estimate</span> <span class="ro-model-t"><b>${n0(m.aqi)}</b>
    <i class="sw" style="--c:${c.hex}"></i>${c.short} <span class="ro-model-src">· ${hourOnly(m.t)} hour</span></span></p>`;
}

const POL_WORD = { pm2_5: 'Fine particles', ozone: 'Ozone', pm10: 'Coarse particles', nitrogen_dioxide: 'Nitrogen dioxide', carbon_monoxide: 'Carbon monoxide', sulphur_dioxide: 'Sulfur dioxide' };
// A missing particle index is unknown, not clean.
const ozoneOnly = m => m.pollutantAqi.pm2_5 == null && m.pollutantAqi.ozone != null;

const smallRetry = what => (what === 'model' && omPause() ? '' : ` <button class="link" type="button" data-retry="${what}">Retry</button>`);

// The present reading: number, category, what it covers, where it came from, which way it is moving.
const PLAIN_CHANGE = 10;   // points in 3 hours before the plain wording says the air is changing; the exact figure is in More detail
// Two measurements close together that tell different stories: at least two categories apart, one of them over 100.
const clash = (a, b) => Math.max(a, b) > 100 && Math.abs(CATS.indexOf(category(a)) - CATS.indexOf(category(b))) >= 2;
function clashText(r) {
  const pr = r.primary, m = r.mon, v = m?.pollutantAqi.pm2_5;
  if (pr.kind === 'sensor' && r.monFresh && v != null && clash(pr.aqi, v)) {
    const at = `the official monitor${r.monKm > 0.4 ? ` ${km(r.monKm)} away` : ' here'} said ${Math.round(v)} at ${clock(m.ts)}`;
    return v > pr.aqi ? { means: 'Most sensors here say it’s clean, but not everything agrees.', note: `Heads up: ${at}. That’s ${category(v).label}. Smoke can be very local. If you see or smell it, go by that.` }
      : { note: `Heads up: ${at}. That’s ${category(v).label}. Air can differ a lot over a short distance.` };
  }
  const h = S.home && S.homeRead;   // looking at a monitor on the map, near the place they came from
  if (pr.kind === 'measured' && v != null && h?.kind === 'sensor' && h.km(r.p) < 10 && clash(pr.aqi, h.aqi)) return { note: `The ${h.used} sensors around ${h.name} say ${Math.round(h.aqi)}. This is one spot, and it may be very local.` };
  return {};
}
function heroHTML(r) {
  const pr = r.primary;
  if (!pr) {
    const failed = S.modelStatus === 'error' && !r.sensWait && S.monitors.status !== 'loading';
    const msg = S.locating ? 'Finding your location…' : failed ? 'Can’t get the air right now. It will keep trying.' : 'Checking the air…';
    return `<div class="hero" data-kind="${failed ? 'none' : 'loading'}"><strong class="ro-num is-blank">—</strong><div><p>${msg}</p>${failed ? '<button class="link" type="button" data-retry="all">Try now</button>' : ''}</div></div>`;
  }
  const c = category(pr.aqi), oz = pr.kind === 'measured' && ozoneOnly(r.mon);
  const from = pr.kind === 'sensor' ? `From ${r.sens.used} nearby sensors` : pr.kind === 'measured' ? `From the official monitor at ${esc(r.mon.name)}${r.monKm > 0.4 ? `, ${km(r.monKm)} away` : ''}`
    : 'An estimate for the wider area, not a nearby reading.';
  const odd = clashText(r);
  const d = pr.kind === 'sensor' ? r.sensTrend : pr.kind === 'estimate' ? r.trend : null;
  const trend = d == null ? '' : `<p class="ro-trend">${Math.abs(d) < PLAIN_CHANGE ? 'Holding steady' : d > 0 ? 'Getting worse' : 'Getting better'}</p>`;
  return `<div class="hero" data-kind="${pr.kind}"><strong class="ro-num" aria-label="AQI ${Math.round(pr.aqi)}">${Math.round(pr.aqi)}</strong>
    <div><b class="cat" style="--tone:${c.hex}">${c.label}</b><p class="ro-means">${odd.means && category(pr.aqi) === CATS[0] ? odd.means : c.means}</p>${trend}</div></div>
    <p class="note ro-src">${from}</p>${odd.note ? `<p class="ro-clash">${odd.note}</p>` : ''}${oz ? '<p class="note" data-ozone>This one checks ozone only. It can’t tell if there’s smoke.</p>' : ''}`;
}

// The other sources, one line each, with their own place and hour. Never blended with the reading.
function compareHTML(r) {
  const k = r.primary?.kind, rows = [];
  const row = (id, name, detail, aqi) => `<div class="cx" data-cx="${id}"><span class="cx-name">${name}</span><span class="cx-sub">${detail}</span>
    <b class="cx-num"${aqi == null ? '' : ` style="--tone:${category(aqi).hex}"`} aria-label="${aqi == null ? 'No value' : `AQI ${Math.round(aqi)}, ${category(aqi).label}`}">${n0(aqi)}</b></div>`;
  if (k !== 'sensor' && r.sens) rows.push(row('sensor', 'Local sensors', `Particles only · ${clock(r.sens.t * 1000)}`, r.sens.aqi));
  if (k !== 'measured') {
    const M = S.monitors, site = (m, d) => `${esc(m.name)}, ${km(d)}${ozoneOnly(m) ? ' · ozone only' : ''} · ${clock(m.ts)}`;
    if (r.monFresh) rows.push(row('airnow', 'AirNow', site(r.mon, r.monKm), r.mon.aqi));
    else if (r.mon) {
      const age = r.monTsOk ? Date.now() - r.mon.ts : null;
      rows.push(row('airnow', 'AirNow', `${esc(r.mon.name)} ${age == null ? (r.mon.ts == null ? 'has no usable report time' : 'has a report time ahead of the clock')
        : age < MONITOR_LAST_MS ? `last reported ${rel(r.mon.ts)}, too old to use` : 'hasn’t reported in 6 hours'}`, null));
    } else if (r.far) rows.push(row('airnow', 'AirNow, not local', site(r.far.item, r.far.km), r.far.item.aqi));
    else rows.push(row('airnow', 'AirNow', M.status === 'loading' ? 'Loading…' : M.status === 'error' ? `Didn’t respond.${smallRetry('monitors')}`
      : M.status === 'none' ? 'Checked only in North America' : `No reporting monitor within ${around(MONITOR_CONTEXT_KM)}`, null));
  }
  if (k !== 'estimate') {
    rows.push(r.modelAqi != null ? row('model', 'Regional model', `${r.modelDominant ? `${POL_WORD[r.modelDominant]} · ` : ''}${hourOnly(r.t)}`, r.modelAqi)
      : row('model', 'Regional model', S.modelStatus === 'loading' ? 'Loading…' : `${S.modelPause ? pauseText(S.modelPause) : 'Didn’t load.'}${smallRetry('model')}`, null));
  }
  return `<div class="cxs">${rows.join('')}</div>`;
}

// One line on why there is no local estimate and what is shown instead. The counts are in Local coverage.
function gapHTML(r) {
  if (r.sens) return '';
  const { status, data: d } = S.sensors, k = r.primary?.kind;
  if (status === 'waiting') return '';
  if (status === 'loading') return r.primary ? '<p class="note">Still checking local sensors.</p>' : '';
  const instead = k === 'measured' ? ' AirNow report shown.' : k === 'estimate' ? ' Regional estimate shown, not a local reading.' : '';
  const why = status === 'error' ? 'Local sensors didn’t respond.' : status === 'paused' ? 'Neighborhood sensors are unavailable for now.' : status === 'off' ? 'Local sensors aren’t connected.'
    : d.status === 'none' ? `No PurpleAir sensors within ${around(d.radiusKm)}.` : `${d.used || 'None'} of ${d.checked} nearby sensors usable; 3 needed.`;
  return `<p class="note" data-gap>${why}${instead}${status === 'error' ? smallRetry('sensors') : ''}</p>`;
}

function coverageHTML(r) {
  const { status, data: d } = S.sensors, out = [];
  if (d) {
    const x = d.rejected, left = [[x.stale, 'had not reported in 20 minutes'], [x.channels, 'had two channels that disagree'], [x.unusable, 'had a channel with no usable data'], [x.incomplete, 'had too few readings in the hour']].filter(([n]) => n).map(([n, t]) => `${n} ${t}`);
    out.push(d.checked ? `${d.checked} outdoor PurpleAir sensors checked within ${around(d.radiusKm)}. ${d.used} used.${left.length ? ` Left out: ${left.join(', ')}.` : ''}` : `No outdoor PurpleAir sensors found within ${around(d.radiusKm)}.`);
    if (r.sens) out.push(`${r.sens.low === r.sens.high ? `Every sensor reads ${r.sens.low}.` : `They range from ${r.sens.low} to ${r.sens.high}.`} Fine particles: ${n1(r.sens.pm)} µg/m³.${r.sens.trend == null ? '' : ` Change over 3 hours: ${r.sens.trend > 0 ? '+' : r.sens.trend < 0 ? '−' : ''}${Math.abs(r.sens.trend)}.`}`);
    if (r.sens) out.push('The reading is the middle sensor’s value, corrected with EPA’s equation. These sensors measure fine particles only.');
  }   // without data, the line above already says why
  const m = r.mon || r.far?.item;
  if (m) out.push(`AirNow’s ${esc(m.name)} monitor measures air at one site${ozoneOnly(m) ? ' and reports only ozone' : ''}. Its reports are preliminary.`);
  out.push(`The regional model covers a grid cell about <span data-res>${around(parseInt(modelDomain().km.slice(1), 10))}</span> wide. The dashed forecast continues that model.`);
  out.push('These cover different places, hours and pollutants, so they can differ. The data alone can’t say why, or which is right.');
  return out.map(t => `<p>${t}</p>`).join('');
}

// Sub-indices side by side. A dash means no reading was reported.
function pollutantTableHTML(r) {
  const mon = r.monFresh ? r.mon : r.far?.item, s = r.mi?.m.series, i = r.mi?.selIdx;
  const cols = [r.sens && ['Sensors', k => (k === 'pm2_5' ? r.sens.aqi : null)], mon && ['AirNow', k => mon.pollutantAqi[k]], s && ['Model', k => s[POLLUTANTS.find(p => p.key === k).aqiKey]?.[i]]].filter(Boolean);
  if (!cols.length) return '<p>No pollutant data loaded.</p>';
  return `<table><tr><th scope="col">US AQI</th>${cols.map(([n]) => `<th scope="col">${n}</th>`).join('')}</tr>${['pm2_5', 'ozone', 'pm10'].map(k =>
    `<tr><th scope="row">${polLabel(k)}</th>${cols.map(([, f]) => `<td>${n0(f(k))}</td>`).join('')}</tr>`).join('')}</table>
    <p>Pollutant sub-indices. A dash means no reading was reported.${mon && !r.monFresh ? ` AirNow is ${esc(mon.name)}, not local.` : ''}</p>`;
}

// A reading over 100 that sits at least a category above the forecast's own value for this hour.
const missesNow = (pr, model) => !!pr && pr.kind !== 'estimate' && pr.kind !== 'forecast' && pr.aqi > 100 && model != null && category(pr.aqi).lo > category(model).lo;

// What the forecast does, in one factual sentence.
function outlookText(h) {
  if (!h.mi) return S.modelStatus === 'loading' ? 'Loading the forecast…' : 'No forecast right now.';
  const { m, nowIdx } = h.mi, f = [];
  for (let o = 1; o <= AHEAD; o++) { const v = m.series.us_aqi[nowIdx + o]; if (v != null) f.push({ v, t: m.times[nowIdx + o] * 1000, c: category(v) }); }
  if (f.length < 2) return 'No forecast right now.';
  const end = f.at(-1), now = category(m.series.us_aqi[nowIdx]) || f[0].c;
  // Never a reassuring forecast under a bad reading the forecast doesn't know about.
  const top = Math.max(...f.map(x => x.v));
  if (missesNow(h.primary, m.series.us_aqi[nowIdx])) return `The area forecast isn’t picking up what’s here now, so don’t count on it. It says ${category(top).label}${end.c === category(top) && f[0].c === end.c ? '' : ' at worst'} through ${hourOnly(end.t)}.`;
  if (f.every(x => x.c === now)) return `The area forecast stays ${now.label} through ${hourOnly(end.t)}.`;
  if (end.c !== now) {
    let i = f.length - 1;
    while (i > 0 && f[i - 1].c === end.c) i--;
    return `The area forecast turns ${end.c.label} around ${hourOnly(f[i].t)}.`;
  }
  const odd = f.map(x => x.c).find(c => c !== now);
  return `The area forecast touches ${odd.label}, then is back to ${now.label} by ${hourOnly(end.t)}.`;
}

// Compact reading for the map sheet.
function readoutHTML(r) {
  if (SIMPLE) return `${heroHTML(r)}${r.primary ? `<p class="note">${clock(r.primary.ts)} · ${rel(r.primary.ts)}</p>` : ''}`;
  if (!r.primary) {
    if (S.modelStatus === 'error' && !r.sensWait && S.monitors.status !== 'loading') {
      return `<div class="ro ro-empty"><div class="ro-src"><span class="badge b-none">No reading</span></div>
        <p class="ro-msg">Nothing current is available for this place. ${modelFailText()} ${retryBtn('model')}</p></div>`;
    }
    const slow = Date.now() - S.modelStart > 5000;
    const msg = r.sensWait ? 'Checking local sensors…' : S.modelStatus === 'loading'
      ? (slow ? 'Still loading. The model service can take a few seconds.' : 'Loading…')
      : 'No value for this hour.';
    return `<div class="ro ro-empty ro-compact">
      <div class="ro-src"><span class="badge b-none">No reading</span></div>
      <div class="ro-main"><span class="ro-num is-blank">—</span>
      <div class="ro-side"><span class="ro-msg">${msg}</span></div></div></div>`;
  }
  const pr = r.primary, cat = category(pr.aqi), model = modelLineHTML(r);
  const unit = pr.kind === 'sensor' ? `PM2.5 AQI · <span class="nowrap">${n1(r.sens.pm)} µg/m³</span>` : null;
  const dom = pr.kind === 'measured' && ozoneOnly(r.mon) ? ' · <span class="nowrap">ozone only</span>' : pr.dominant ? ` · <span class="nowrap">dominant ${polLabel(pr.dominant)}</span>` : '';
  return `<div class="ro ro-compact">
    <div class="ro-src">${badge(pr.kind)} <span class="ro-srctext">${sourceText(r)}</span></div>
    <div class="ro-main">
      <span class="ro-num" aria-label="US AQI ${Math.round(pr.aqi)}">${Math.round(pr.aqi)}</span>
      <div class="ro-side">
        <span class="ro-cat"><i class="sw" style="--c:${cat.hex}"></i>${cat.label}</span>
        <span class="ro-unit">${unit ?? `US AQI${dom}`}</span>
      </div>
    </div>
    <p class="ro-fresh">${freshText(r)}</p>
    ${model ? '' : trendHTML(r)}
    ${model}
  </div>`;
}

function tlReadoutHTML(r) {
  if (!r.mi) {
    return S.modelStatus === 'error'
      ? `<span class="muted">Timeline unavailable: ${S.modelPause ? 'model data are paused by the usage limit' : 'model data did not load'}.</span> ${retryBtn('model')}`
      : '<span class="muted">Loading timeline…</span>';
  }
  const v = r.modelAqi;
  const cat = category(v);
  return `<span class="tlr-time">${hourLabel(r.t)}</span>
    <span class="tlr-val">${v == null ? '—' : `<b>${Math.round(v)}</b> ${cat.short}`}</span>
    ${badge(r.phase)}`;
}

function pollutantsHTML(r) {
  if (!r.mi) return `<p class="muted pad">Pollutant detail loads with the model data.</p>`;
  const s = r.mi.m.series, i = r.mi.selIdx, units = r.mi.m.units;
  const showMon = r.isNow && r.monFresh && Object.values(r.mon.pollutantAqi).some(v => v != null);
  const dom = r.modelDominant;
  const rows = POLLUTANTS.map(p => {
    const c = s[p.key]?.[i], a = s[p.aqiKey]?.[i];
    const cat = category(a);
    const mon = showMon ? r.mon.pollutantAqi[p.key] : undefined;
    return `<tr${p.key === dom ? ' class="is-dom"' : ''}>
      <th scope="row"><span class="pl">${p.label}</span><span class="pn">${p.name}</span></th>
      <td class="num">${n1(c)}</td>
      <td class="num">${a == null ? '—' : `<span class="aqi-cell"><i class="sw" style="--c:${cat.hex}"></i>${Math.round(a)}</span>`}</td>
      ${showMon ? `<td class="num">${mon == null ? '<span class="muted" title="Not reported">—</span>' : Math.round(mon)}</td>` : ''}
    </tr>`;
  }).join('');
  const unit = esc(units.pm2_5 || 'µg/m³');
  return `<div class="tbl-wrap"><table class="pol">
    <thead><tr><th scope="col">Pollutant</th><th scope="col" class="num">${unit}</th><th scope="col" class="num">AQI</th>
    ${showMon ? '<th scope="col" class="num">Monitor</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>
    <p class="fine">◆ marks the dominant pollutant. Concentration and AQI columns are CAMS model estimates for ${hourLabel(r.t)}. All concentrations, including ozone, are in ${unit}.
    ${showMon ? 'Monitor column: AirNow sub-index for the latest hour; — means the site does not measure it.' : ''}</p>`;
}

function sourcesHTML() {
  const M = S.monitors, m = S.model;
  const modelStatus = S.modelStatus === 'ok'
    ? `Loaded. ${DOMAINS[m.domain].name} cell centred at ${m.cellLat.toFixed(2)}, ${m.cellLon.toFixed(2)}; fetched ${rel(m.fetchedAt)}.`
    : S.modelStatus === 'error' ? (S.modelPause ? 'Paused by the usage limit.' : `Unavailable: ${esc(S.modelError)}.`) : 'Loading…';
  const monStatus = M.status === 'ok'
    ? `${M.list.length} site${M.list.length === 1 ? '' : 's'} within about 100 km in the latest feed; fetched ${rel(M.data.fetchedAt)}.`
    : M.status === 'none' ? 'Not checked here. This app queries AirNow only in North America.'
    : M.status === 'error' ? `Unavailable: ${esc(M.error)}. <button class="btn btn-retry sm" type="button" data-retry="monitors">Retry</button>` : 'Loading…';
  const inspector = M.data
    ? `<details class="inspect"><summary>Monitor feed fields</summary>
        <p class="fine">Fields matched automatically. Report anything marked unmatched.</p>
        <pre>${esc(Object.entries(M.data.mapping).map(([k, v]) => `${k.padEnd(8)} ${v ?? 'unmatched'}`).join('\n'))}\n\n${esc(M.data.fields.map(f => `${f.name}  ${f.type.replace('esriFieldType', '')}`).join('\n'))}${M.list[0] ? `\n\nsample time: ${esc(M.list[0].rawTime)}` : ''}</pre></details>`
    : '';
  return `<p>The number is the US Air Quality Index. It starts at 0, and lower is cleaner.</p>
  <p>When there are enough good sensors nearby, the reading comes from them. They pick up fine particles, like smoke. If not, you’ll see the nearest official monitor, or an estimate for the wider area.</p>
  <p>The forecast comes from a computer model of a wide area. It can differ from the nearby reading.</p>
  <details class="inspect"><summary>The technical version</summary>
  <dl class="src-list">
    <dt>Model estimates and forecast</dt>
    <dd>Copernicus Atmosphere Monitoring Service (CAMS) forecasts, served by
      <a href="https://open-meteo.com/en/docs/air-quality-api" target="_blank" rel="noopener">Open-Meteo</a> (CC BY 4.0).
      In Europe (30–72°N, 25°W–45°E) the CAMS European ensemble: 0.1° cells, about 10 km, forecast about 4 days ahead.
      Elsewhere the CAMS global model: 0.4° cells, about 40 km, forecast about 5 days ahead. This location uses ${modelDomain().name}.
      Past hours are model values, not observations. US AQI values are calculated by Open-Meteo from modeled concentrations.
      <span class="status">${modelStatus}</span></dd>
    <dt>Local sensors</dt>
    <dd>${DEMO ? 'Synthetic values standing in for <a href="https://www2.purpleair.com/" target="_blank" rel="noopener">PurpleAir</a>.' : HOST ? 'Powered by <a href="https://www2.purpleair.com/" target="_blank" rel="noopener">PurpleAir</a>. Live.' : 'PurpleAir. Not connected yet.'}
      The nearest current outdoor sensors within 5 km, or 10 km when fewer than 3 there qualify. A sensor counts only if it reported in the last 20 minutes, the last hour holds at least
      4 of 6 ten-minute averages, and its two channels agree within 5 µg/m³ or 70% (EPA’s hourly rules).
      Readings are corrected with the EPA equation of <a href="https://doi.org/10.3390/s22249669" target="_blank" rel="noopener">Barkjohn et al. 2022</a>,
      averaged with EPA’s 12-hour NowCast over rolling hours that end at the newest reading (EPA’s own map uses clock hours), and the middle sensor’s value is shown. The three-hour change uses only sensors that cover both ends. The reading covers fine particles only and isn’t an official AQI.
      Sensors belong to private owners; exact positions are never shown.
      ${S.sensors.data ? `<span class="status">${S.sensors.data.checked} checked, ${S.sensors.data.used} used; fetched ${rel(S.sensors.data.fetchedAt)}.</span>` : ''}</dd>
    <dt>Monitor observations</dt>
    <dd>U.S. EPA <a href="https://www.airnow.gov/" target="_blank" rel="noopener">AirNow</a>, via EPA's public
      “AirNow Current Monitor Data” feed. Latest hour only. AirNow data are preliminary and not fully verified; official records come from EPA AQS.
      <span class="status">${monStatus}</span>${inspector}</dd>
    <dt>How readings are chosen</dt>
    <dd>Local sensors come first. Without at least 3 usable ones, the reading is an AirNow monitor within ${MONITOR_RADIUS_KM} km that reported in the last 3 hours,
      and failing that the regional model. AirNow sites ${MONITOR_RADIUS_KM} to ${MONITOR_CONTEXT_KM} km away are named as context and never used as the reading.
      Values are never averaged across sources. They cover different places, hours and pollutants, so they often differ, and a difference does not show which is right.
      On the chart the local line stops at its last reading; the dashed line is the model’s own forecast and is not adjusted to meet it.
      The air quality map draws each model cell at its native size without smoothing, so nearby towns often share a value.</dd>
    <dt>Requests</dt>
    <dd>Open-Meteo’s free service counts each map cell as a request. The air quality map keeps the cells it has loaded and fetches
      only cells it does not have, and the Locations view loads no map cells unless named places nearby need them.
      If Open-Meteo’s usage limit is reached, the app waits for the time it gives and does not retry on its own.
      ${omPause() ? `<span class="status">${pauseText(omPause())}</span>` : ''}</dd>
    <dt>US AQI everywhere</dt>
    <dd>All values use the U.S. EPA Air Quality Index, including outside the United States. Local agencies may publish a different index
      (for example the European Air Quality Index), so their numbers will not match.</dd>
    <dt>Times</dt>
    <dd>Shown in the selected location’s time zone (${esc(tzOf())}).</dd>
    <dt>Map</dt>
    <dd>Map tiles from <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a>, © OpenMapTiles, data from OpenStreetMap. Falls back to OpenStreetMap’s own tiles.</dd>
    <dt>Place search</dt>
    <dd><a href="https://open-meteo.com/en/docs/geocoding-api" target="_blank" rel="noopener">Open-Meteo Geocoding</a>, based on GeoNames (CC BY 4.0).</dd>
    <dt>Privacy</dt>
    <dd>Your chosen location and recent searches are saved only in this browser. To get readings, the location’s coordinates
      (rounded to about 100 m) are sent to Open-Meteo; in North America, a box roughly 200 km across that contains it is also sent to EPA’s AirNow feed.
      Searches send the text you type to Open-Meteo. Map tiles for the area on screen come from OpenFreeMap, or OpenStreetMap as a fallback.</dd>
  </dl></details>`;
}

// ---- rendering: explorer ------------------------------------------------------
// Hour shown on the map field (epoch s), or null when the field does not cover it.
function fieldTime() {
  const t = S.selT ?? Date.now() / 1000;
  return fieldCovers(S.field.data, t) ? t : null;
}

function legendHTML(r) {
  if (S.mode === 'locations') {
    const M = S.monitors;
    if (SIMPLE) return `<p class="lg-row"><span class="lg-key lg-mon" aria-hidden="true"></span>Measured
      <span class="lg-key lg-est" aria-hidden="true"></span>Estimate</p><p class="lg-note">Tap anywhere to see its air.</p>`;
    const status = M.status === 'loading' ? '<p class="lg-note">Loading monitors…</p>'
      : M.status === 'error' ? `<p class="lg-note">Monitor feed unavailable. <button class="btn btn-retry sm" type="button" data-retry="monitors">Retry</button></p>`
      : !r.isNow ? '<p class="lg-note">Monitors show their latest hour only; place estimates follow the selected hour.</p>' : '';
    if (M.status === 'none') {
      return `<p class="lg-row"><span class="lg-key lg-est lg-first" aria-hidden="true"></span>Model estimate</p>${S.hint ? `<p class="lg-note">${S.hint}</p>` : ''}
        <p class="lg-note">No AirNow monitors outside North America.</p>`;
    }
    return `<p class="lg-row"><span class="lg-key lg-mon" aria-hidden="true"></span>Monitor, measured
      <span class="lg-key lg-est" aria-hidden="true"></span>Model estimate</p>${S.hint ? `<p class="lg-note">${S.hint}</p>` : ''}${status}`;
  }
  const F = S.field;
  const keys = CATS.slice(0, 5).map(c => `<span class="lg-cat"><i class="sw" style="--c:${c.hex}"></i>${c.short}</span>`).join('');
  const status = F.status === 'loading' ? '<p class="lg-note">Loading model field…</p>'
    : F.status === 'error' ? `<p class="lg-note">${F.pause ? pauseText(F.pause) : `Model field unavailable: ${esc(F.error)}.`}${F.data ? ' Cells already loaded stay on the map.' : ''} ${retryBtn('field')}</p>`
    : F.data && fieldTime() == null ? '<p class="lg-note">The regional field covers 2 days back to 4 days ahead. Pick an hour in that range.</p>' : '';
  const d = DOMAINS[F.data?.domain] || domainFor(S.place.lat, S.place.lon);
  return `<p class="lg-row">${d.id === 'cams_europe' ? 'CAMS Europe model' : 'CAMS model'} · ${d.km} cells · shown as-is, not interpolated</p><p class="lg-row lg-cats">${keys}</p>${status}`;
}

// ---- rendering: Now chart ------------------------------------------------------
function nowChartData(h) {
  const h0 = Math.floor(Date.now() / 3600e3) * 3600, mi = h.mi;
  // Sensor points end at the newest reading, not on the hour. k counts hours back from it, which is what the stepper selects.
  const sh = h.sens?.hours || [], now = (Date.now() / 1000 - h0) / 3600;
  const local = sh.map((x, i) => ({ k: i - sh.length + 1, t: x.t, o: (x.t - h0) / 3600, aqi: x.aqi })).filter(x => x.o >= -BACK && x.o <= now);
  const model = [];
  if (mi) for (let o = -BACK; o <= AHEAD; o++) model.push({ o, aqi: mi.m.series.us_aqi[mi.nowIdx + o] ?? null });
  const air = h.monFresh ? { o: (h.mon.ts / 1000 - h0) / 3600, aqi: h.mon.aqi, label: `AirNow ${n0(h.mon.aqi)} at ${clock(h.mon.ts)}` } : null;
  if (!local.length && !model.some(x => x.aqi != null)) return null;
  const sel = S.nowSel, pt = local.find(x => x.k === sel);
  return { local, model, air: air && air.o >= -BACK ? air : null, sel, now, at: pt?.o ?? (sel === 0 ? now : sel), shift: local.at(-1)?.o ?? 0,
    onSensor: pt?.aqi != null, ms: (pt?.aqi != null ? pt.t : h0 + sel * 3600) * 1000, l: pt?.aqi ?? null, m: model.find(x => x.o === sel)?.aqi ?? null,
    tick: o => fmt({ hour: 'numeric' }, tzOf()).format((h0 + o * 3600) * 1000).replace(' ', '') };
}
function renderNowChart(h) {
  const d = nowChartData(h);
  if (d) {
    const say = (name, v) => (v == null ? '' : `${name} ${Math.round(v)}, ${category(v).label}`);
    const modelName = d.sel > 0 ? 'Forecast' : 'Area';
    d.text = `${hourLabel(d.ms)}. ${[say('Local sensors', d.l), say(modelName, d.m)].filter(Boolean).join('. ') || 'No value'}`;
    const air = d.sel === 0 && h.monFresh && !h.sens ? ` · ${ozoneOnly(h.mon) ? 'Ozone' : 'Monitor'} ${n0(h.mon.aqi)}` : '';
    $('#nowReadout').textContent = `${d.onSensor ? clock(d.ms) : hourOnly(d.ms)}${d.l != null ? ` · Nearby ${Math.round(d.l)}` : ''}${air}${d.m != null ? ` · ${modelName} ${Math.round(d.m)}` : ''}${d.l == null && d.m == null ? ' · No value' : ''}`;
  } else {
    $('#nowReadout').textContent = '';
  }
  $('#nowChart').hidden = $('#nowLegend').hidden = $('#stepper').hidden = !d && S.modelStatus !== 'loading' && S.sensors.status !== 'loading';
  nowChart.set(d);
  $('#nowLegend').innerHTML = !d ? '' : [
    d.local.length && '<li><svg viewBox="0 0 24 8" aria-hidden="true"><path d="M1 4h15" class="lg-sens"/></svg>Nearby sensors</li>',
    d.model.length && '<li><svg viewBox="0 0 24 8" aria-hidden="true"><path d="M1 4h15" class="lg-model"/></svg>Area forecast</li>',
    d.air && `<li><svg viewBox="0 0 10 10" aria-hidden="true"><rect x="1" y="1" width="8" height="8" class="lg-meas"/></svg>Official monitor${h.mon.pollutantAqi.pm2_5 == null ? ', ozone only' : ''}</li>`,
  ].filter(Boolean).join('');
  document.querySelectorAll('[data-hour="now"]').forEach(b => { b.disabled = S.nowSel === 0; });
}
function selectHour(o) { S.nowSel = Math.max(-BACK, Math.min(AHEAD, o)); render(); }

// ---- rendering: Next ----------------------------------------------------------
const WD = { SUN: 'Sunday', MON: 'Monday', TUE: 'Tuesday', WED: 'Wednesday', THU: 'Thursday', FRI: 'Friday', SAT: 'Saturday' };
let nextDays = [];
function renderNext(h) {
  const mi = h.mi, box = $('#view-next');
  const m = mi?.m, days = m ? forecastDays({ times: m.times, values: m.series.us_aqi, parts: S.dayParts, nowIdx: mi.nowIdx }) : [];
  nextDays = days;
  const has = days.some(d => d.hi != null);
  for (const e of box.querySelectorAll('.next-bar, .stepper, #nextChart, #nextDays, .note')) e.hidden = !has;
  if (!has) { $('#nextHead').textContent = S.modelStatus === 'loading' || S.locating ? 'Loading the forecast…' : 'Can’t get the forecast right now. It will keep trying.'; nextChart.set(null); return; }
  const first = S.dayParts[mi.nowIdx].hour >= 17 ? 'Tonight' : 'Today', long = d => (d === days[0] ? first : WD[d.wd] ?? d.wd), short = d => (d === days[0] ? first : (WD[d.wd] ?? d.wd).slice(0, 3));
  // The chosen hour is kept as a time, so it survives new data and other places; the zoomed day is the one that holds it.
  let sel = S.nextT == null ? mi.nowIdx : m.times.indexOf(S.nextT);
  if (sel < days[0].from || sel > days.at(-1).to) { sel = mi.nowIdx; S.nextT = null; }
  const zoom = S.nextZoom ? days.findIndex(d => sel >= d.from && sel <= d.to) : null, z = zoom == null ? null : days[zoom], v = m.series.us_aqi[sel], ms = m.times[sel] * 1000;
  const label = `${fmt({ weekday: 'short' }, tzOf()).format(ms)} ${hourOnly(ms)}`;
  setHTML($('#nextHead'), `${forecastHeadline(days, long)}${missesNow(h.primary, m.series.us_aqi[mi.nowIdx]) ? '<span class="next-miss">It isn’t picking up what’s here now, so don’t count on it.</span>' : ''}`);
  $('#nextScope').textContent = z ? long(z) : `${long(days[0])} to ${WD[days.at(-1).wd] ?? ''}`;
  $('#nextAll').setAttribute('aria-pressed', String(!z)); $('#nextDay').setAttribute('aria-pressed', String(!!z));
  const text = v == null ? 'No forecast' : `${Math.round(v)} ${category(v).label}`;
  $('#nextReadout').textContent = `${label} · ${text}`;
  $('#nextStepper [data-next="-1"]').disabled = sel <= days[0].from; $('#nextStepper [data-next="1"]').disabled = sel >= days.at(-1).to;
  nextChart.set({ values: m.series.us_aqi, days, zoom, from: z ? z.from : days[0].from, to: z ? z.to : days.at(-1).to, sel, text: `${label}. ${text}`, dayName: short,
    hour: i => ({ h: S.dayParts[i].hour, label: fmt({ hour: 'numeric' }, tzOf()).format(m.times[i] * 1000).replace(/\s/, '') }) });
  setHTML($('#nextDays'), days.map((d, i) => `<button type="button" class="day" data-day="${i}" aria-pressed="${zoom === i}"><b>${long(d)}</b>
    <span>${d.hi == null ? '' : `<i class="sw" style="--c:${category(d.hi).hex}"></i>`}${d.text}</span><em>${d.hi == null ? '—' : d.lo === d.hi ? d.lo : `${d.lo}–${d.hi}`}</em></button>`).join(''));
}
function selectNext(i) { S.nextT = S.model.times[i]; render(); }

// ---- saved places ---------------------------------------------------------------
const SRC_LABEL = { sensor: 'local sensors', measured: 'AirNow monitor', estimate: 'regional model' };
const savedAt = p => S.saved.find(x => samePlace(x.place, p));
function noteSource(h) {   // remember which source last answered for a saved place, for its label in the list
  const e = savedAt(S.place), src = h.primary?.kind;
  if (e && src && !['loading', 'waiting'].includes(S.sensors.status) && e.src !== src) { e.src = src; store.set('aqi.saved', S.saved); renderSaved(); }
}
function toggleSaved(p) {
  S.saved = savedAt(p) ? S.saved.filter(x => !samePlace(x.place, p)) : [{ place: p, name: placeLabel(p), src: null }, ...S.saved];
  store.set('aqi.saved', S.saved);
  renderSaved(); render();
}

// ---- wiring -------------------------------------------------------------------
const nextChart = new NextChart($('#nextChart'), { onSelect: selectNext });
$('#nextAll').addEventListener('click', () => { S.nextZoom = false; render(); });
$('#nextDay').addEventListener('click', () => { S.nextZoom = true; render(); });
$('#nextStepper').addEventListener('click', e => {
  const b = e.target.closest('[data-next]');
  if (b && nextChart.d) selectNext(nextChart.d.sel + +b.dataset.next);
});
$('#nextDays').addEventListener('click', e => {
  const b = e.target.closest('[data-day]');
  if (!b) return;
  if (b.getAttribute('aria-pressed') === 'true') { S.nextZoom = false; render(); return; }   // tapping the open day closes it
  const d = nextDays[+b.dataset.day], hr = S.dayParts[nextChart.d.sel].hour;
  let i = d.from; for (let k = d.from; k <= d.to; k++) if (S.dayParts[k].hour === hr) i = k;   // same time of day where it exists
  S.nextZoom = true; selectNext(i);
  $(`#nextDays [data-day="${b.dataset.day}"]`)?.focus({ preventScroll: true });
});
const nowChart = new NowChart($('#nowChart'), { onSelect: selectHour });
const tlSheet = new Timeline($('#tlSheet'), { onSelect: selectIdx, height: 150 });
const explorer = new Explorer($('#map'), { onSelect: p => setPlace(p), bounds: viewBounds(S.place.lat, S.place.lon) });

// Model-estimate markers for the map: Bay Area shortcuts, recent searches and the selected
// place, limited to the model field around the selection so nothing from a previous region lingers.
function placeMarkers(fT) {
  const spec = fieldHolds(S.field.data, S.place.lat, S.place.lon) ? S.field.data : fieldSpec(S.place.lat, S.place.lon);
  const h = spec.step / 2;
  const lats = spec.cells.map(c => c.lat), lons = spec.cells.map(c => c.lon);
  const box = [Math.min(...lats) - h, Math.min(...lons) - h, Math.max(...lats) + h, Math.max(...lons) + h];
  const inside = p => p.lat >= box[0] && p.lat <= box[2] && p.lon >= box[1] && p.lon <= box[3];
  const cand = [
    ...PLACES.map(p => ({ ...p, place: { kind: 'preset', ...p } })),
    ...S.recent.map(p => ({ name: p.name, lat: p.lat, lon: p.lon, place: p })),
  ];
  if (S.place.kind !== 'monitor') cand.unshift({ name: placeLabel(S.place), lat: S.place.lat, lon: S.place.lon, place: S.place });
  const out = [];
  const mi = modelInfo(), own = mi ? mi.m.series.us_aqi[mi.selIdx] ?? null : null;
  for (const p of cand) {
    if (!inside(p) || out.some(o => o.lat === p.lat && o.lon === p.lon) || nearest(out, p.lat, p.lon, 1)) continue;
    // A named place sitting on top of a reporting monitor adds clutter, not information.
    if (nearest(S.monitors.list, p.lat, p.lon, 4, m => m.aqi != null)) continue;
    out.push({ ...p, value: p.place === S.place ? own : fieldValueAt(S.field.data, p.lat, p.lon, fT) ?? heldValue(p.place) });
  }
  return out;
}

// A named place's own point series, if one is already cached, read at the selected hour.
function heldValue(pl) {
  const m = cachedModel(pl.lat, pl.lon, knownTz(pl));
  if (!m) return null;
  const k = indexAtOrBefore(m.times, S.selT ?? Date.now() / 1000);
  return k >= 0 ? m.series.us_aqi[k] ?? null : null;
}

// The Locations view loads field cells only to label several named places (the Bay Area shortcuts)
// that have no cached point series; the selection and recent places read their own series.
function fieldNeeded() {
  if (S.mode === 'field') return true;
  const spec = fieldSpec(S.place.lat, S.place.lon), h = spec.step / 2;
  const lats = spec.cells.map(c => c.lat), lons = spec.cells.map(c => c.lon);
  const [s0, w0, n1_, e0] = [Math.min(...lats) - h, Math.min(...lons) - h, Math.max(...lats) + h, Math.max(...lons) + h];
  const unlabelled = [...PLACES.map(p => ({ kind: 'preset', ...p })), ...S.recent].filter(p => !(p.lat === S.place.lat && p.lon === S.place.lon)
    && p.lat >= s0 && p.lat <= n1_ && p.lon >= w0 && p.lon <= e0 && !cachedModel(p.lat, p.lon, knownTz(p)));
  return unlabelled.length >= 2;
}
const maybeLoadField = () => { if (S.field.status === 'idle' && fieldNeeded()) loadField(); };

function selectIdx(i) {
  const mi = modelInfo();
  if (!mi) return;
  i = Math.max(mi.lo, Math.min(mi.hi, i));
  S.selT = i === mi.nowIdx ? null : mi.m.times[i];
  render();
}

// Unchanged markup is left alone, so focus and screen-reader announcements survive the minute tick.
function setHTML(el, html) { if (el._html !== html) { el._html = html; el.innerHTML = html; } }

function render() {
  const r = vm(), h = vm(null);   // r follows the map sheet's selected hour; h is always the present
  const label = placeLabel(S.place);
  $('#plateModel').textContent = `US AQI · ${regionLabel(S.place)}`;
  $('#placeName').textContent = label;
  $('#sheetName').textContent = label;
  $('#sheetKind').textContent = placeKind(S.place);
  const sb = $('#saveBtn'), isSaved = !!savedAt(S.place);
  sb.setAttribute('aria-pressed', String(isSaved));
  sb.setAttribute('aria-label', isSaved ? `Remove ${label} from saved places` : `Save ${label}`);
  const ts = h.primary?.ts ?? Date.now(), hr = +fmt({ hour: 'numeric', hourCycle: 'h23' }, tzOf()).format(Date.now());
  $('#when').textContent = `${fmt({ month: 'short', day: 'numeric' }, tzOf()).format(ts)} · ${clock(ts)}${h.primary ? ` · ${rel(ts)}` : ''}`;
  setHTML($('#readout'), heroHTML(h));
  $('#lbl-tl').textContent = hr >= 16 || hr < 2 ? 'Overnight outlook' : hr < 11 ? 'Day ahead' : 'Evening outlook';
  $('#outlook').textContent = outlookText(h);
  setHTML($('#compare'), compareHTML(h) + gapHTML(h));
  setHTML($('#coverage'), coverageHTML(h));
  renderNext(h);
  renderNowChart(h);
  noteSource(h);
  $('#sheetReadout').innerHTML = readoutHTML(r);
  const tlr = tlReadoutHTML(r);
  $('#tlSheetReadout').innerHTML = tlr;
  setHTML($('#pollutants'), pollutantTableHTML(h));
  $('#sheetPollutants').innerHTML = pollutantsHTML(r);
  setHTML($('#sources'), sourcesHTML());
  if (DEMO) $('#demoCase').value = DEMO_CASES.some(c => c.name === S.place.name) ? S.place.name : '';

  if (r.mi) {
    const { m, lo, hi, nowIdx, selIdx } = r.mi;
    const d = {
      values: m.series.us_aqi, times: m.times, nowIdx, selIdx, lo, hi, dayParts: S.dayParts,
      measured: r.monFresh ? { aqi: r.mon.aqi, pos: r.obsPos, label: `Measured ${n0(r.mon.aqi)} at ${clock(r.mon.ts)}` } : null,
      label: i => hourLabel(m.times[i] * 1000),
    };
    tlSheet.set(d);
  } else tlSheet.set(null);
  document.querySelectorAll('[data-now]').forEach(b => { b.disabled = r.isNow; });

  if (!$('#explorer').hidden) {
    const fT = fieldTime();
    explorer.draw({
      declutter: SIMPLE,
      pin: S.home && S.homeRead && !sameSpot(S.place, S.homeRead) ? { ...S.homeRead, est: S.homeRead.kind === 'estimate', place: S.home } : null,
      reading: SIMPLE && r.primary && S.place.kind !== 'monitor' ? { aqi: r.primary.aqi, est: r.primary.kind === 'estimate' } : null,
      field: S.field.data, fieldT: fT, monitors: S.monitors.list, isNow: r.isNow, place: S.place,
      places: placeMarkers(fT),
    });
    $('#exLegend').innerHTML = legendHTML(r);
    const et = $('#exTime');
    et.hidden = r.isNow || !r.mi;
    if (!et.hidden) et.innerHTML = `${hourLabel(r.t)} · ${r.phase === 'forecast' ? 'forecast' : 'model'} <span class="ex-time-reset">Back to now</span>`;
  }
}

// A pause ends without a retry: the page only re-renders, so Retry buttons come back.
let pauseTimer = 0;
function notePause(p) {
  if (!p) return p;
  clearTimeout(pauseTimer);
  pauseTimer = setTimeout(render, Math.max(0, p.until - Date.now()) + 250);
  return p;
}

// Time zone known before asking: from the search result, or the Bay Area's. Otherwise the model
// request asks Open-Meteo to resolve it (timezone=auto).
const knownTz = p => p.tz || (inBayArea(p.lat, p.lon) ? 'America/Los_Angeles' : null);

let modelToken = 0, modelCtl = null;
async function loadModel() {
  const t = ++modelToken;
  modelCtl?.abort();
  const ctl = modelCtl = new AbortController();
  S.model = null; S.modelStatus = 'loading'; S.modelError = null; S.modelPause = null; S.modelStart = Date.now();
  render();
  setTimeout(() => { if (t === modelToken && S.modelStatus === 'loading') render(); }, 5200);
  try {
    const m = await fetchModel(S.place.lat, S.place.lon, knownTz(S.place), ctl.signal);
    if (t !== modelToken) return;
    S.model = m; S.dayParts = dayPartsFor(m); S.modelStatus = 'ok';
  } catch (e) {
    if (t !== modelToken) return;
    S.modelStatus = 'error'; S.modelError = e.message || 'request failed'; S.modelPause = notePause(e.pause);
  }
  render();
}

let sensToken = 0;
const sameSpot = (a, b) => !!a && !!b && a.kind !== 'monitor' && a.lat === b.lat && a.lon === b.lon;
async function loadSensors({ keep = false } = {}) {
  const t = ++sensToken, p = S.place;
  if (!keep && S.homeSensors && sameSpot(p, S.homeRead) && Date.now() - S.homeSensors.fetchedAt < 10 * 60e3) { S.sensors = S.homeSensors; render(); return; }
  if (!keep) {
    // Browsing the map picks many places. Sensors are asked for once the person comes back to the reading.
    const browsing = SENSORS_CONNECTED && !$('#explorer').hidden;
    S.sensors = { status: browsing ? 'waiting' : SENSORS_CONNECTED ? 'loading' : 'off', data: null, start: Date.now() };
    render();
    if (!SENSORS_CONNECTED || browsing) return;
    setTimeout(() => { if (t === sensToken && S.sensors.status === 'loading') render(); }, SENSOR_WAIT_MS + 50);
  }
  if (HOST && !keep) { await new Promise(r => setTimeout(r, 600)); if (t !== sensToken) return; }   // passing through a place costs nothing
  let next;
  try { const data = await fetchSensors(p.lat, p.lon); next = data.status === 'off' || data.status === 'paused' ? { status: data.status, data: null } : { status: 'ok', data }; }
  catch (e) { next = { status: 'error', data: null, error: e.message || 'request failed' }; }
  if (t !== sensToken) return;   // the place changed while this was on its way
  S.sensors = { ...S.sensors, ...next, fetchedAt: Date.now() };
  render();
}

// Each loader keeps a token so a slow response for a previous location is dropped, not drawn.
let monToken = 0;
async function loadMonitors() {
  const t = ++monToken;
  const p = S.place;
  if (!airnowCovers(p.lat, p.lon)) {
    S.monitors = { status: 'none', list: [], data: null, error: null, bbox: null };
    render();
    return;
  }
  const bbox = monitorBox(p.lat, p.lon);
  const same = S.monitors.bbox?.join() === bbox.join();
  S.monitors = { status: 'loading', list: same ? S.monitors.list : [], data: same ? S.monitors.data : null, error: null, bbox };
  render();
  try {
    const d = await fetchMonitors(bbox);
    if (t !== monToken) return;
    S.monitors = { status: 'ok', list: d.list, data: d, error: null, bbox };
  } catch (e) {
    if (t !== monToken) return;
    S.monitors = { status: 'error', list: [], data: null, error: e.message || 'request failed', bbox };
  }
  render();
}

// While new cells load, or if they fail, cells already on the map stay drawn: they are still
// correctly placed values for their own area.
let fieldToken = 0, fieldCtl = null;
async function loadField() {
  const t = ++fieldToken;
  fieldCtl?.abort();
  const ctl = fieldCtl = new AbortController();
  const spec = fieldSpec(S.place.lat, S.place.lon);
  const keep = S.field.data?.domain === spec.domain ? S.field.data : null;
  S.field = { status: 'loading', data: keep, error: null };
  render();
  try {
    const d = await fetchField(spec, ctl.signal);
    if (t !== fieldToken) return;
    S.field = { status: 'ok', data: d, error: null };
  } catch (e) {
    if (t !== fieldToken) return;
    S.field = { status: 'error', data: keep, error: e.message || 'request failed', pause: notePause(e.pause) };
  }
  render();
}

function remember(p) {
  S.recent = [p, ...S.recent.filter(x => !(x.name === p.name && x.lat === p.lat && x.lon === p.lon))].slice(0, RECENT_MAX);
  store.set('aqi.recent', S.recent);
  renderRecent();
}

// recenter: frame the map on the new place (chooser selections). Taps on the map leave it where it is.
function setPlace(p, { recenter = false } = {}) {
  S.locating = false;
  if (S.asking) { S.asking = false; welcome(false); }
  if (p.kind === 'point' || p.kind === 'gps') p = { ...p, lat: +p.lat.toFixed(3), lon: +p.lon.toFixed(3) };
  S.place = p;
  S.hint = null;
  if (!S.home) store.set('aqi.place', p);   // looking around the map doesn't move them
  if (p.kind === 'search') remember(p);
  // A tap inside the loaded field reuses it; outside it, only the missing cells are requested.
  if (!fieldHolds(S.field.data, p.lat, p.lon)) {
    fieldToken++; fieldCtl?.abort();
    S.field = { status: 'idle', data: S.field.data?.domain === domainFor(p.lat, p.lon).id ? S.field.data : null, error: null };
  }
  const M = S.monitors;
  if (!((M.status === 'ok' || M.status === 'loading') && boxHolds(M.bbox, p.lat, p.lon))) loadMonitors();
  const b = viewBounds(p.lat, p.lon);
  if (recenter) explorer.focus(b);
  loadModel();
  loadSensors();
  if (!$('#explorer').hidden) maybeLoadField();
}

// Explorer open/close, with history so the iOS back gesture works.
function openExplorer() {
  $('#explorer').hidden = false;
  $('#home').inert = true;
  document.body.classList.add('ex-open');
  if (history.state?.ex !== 1) history.pushState({ ex: 1 }, '');
  explorer.show();
  maybeLoadField();
  render();
  requestAnimationFrame(() => tlSheet.render());
}
function hideExplorer() {
  $('#explorer').hidden = true;
  explorer.hide();
  $('#home').inert = false;
  document.body.classList.remove('ex-open');
  S.hint = null;
  const home = S.home; S.home = null;
  if (home && home !== S.place) { setPlace(home); S.homeSensors = S.homeRead = null; render(); return; }
  S.homeSensors = S.homeRead = null;
  if (S.sensors.status === 'waiting') loadSensors(); else render();
}
// In the private app the map is for looking: closing it returns to where they were, so it can't stop following them.
// Their own place keeps its reading while they look: same number on the map, in the sheet and after closing.
$('#openMap').addEventListener('click', () => {
  if (SIMPLE) {
    const r = vm(null), p = S.home = S.place;
    S.homeSensors = S.sensors.status === 'ok' ? S.sensors : null;
    S.homeRead = r.primary && { aqi: r.primary.aqi, kind: r.primary.kind, used: r.sens?.used, lat: p.lat, lon: p.lon, name: p.kind === 'gps' ? 'you' : placeLabel(p),
      km: q => nearest([p], q.lat, q.lon, 1e5)?.km ?? 1e5 };
  }
  openExplorer();
});
$('#exBack').addEventListener('click', () => (history.state?.ex === 1 ? history.back() : hideExplorer()));
addEventListener('popstate', () => { if (!$('#explorer').hidden) hideExplorer(); });

// ---- Then / Now / Next ----------------------------------------------------------
const tabs = [...document.querySelectorAll('[role="tab"]')];
function setView(v, focus) {
  S.view = v;
  if (v === 'next') nextChart.render();
  for (const t of tabs) {
    const on = t.id === `tab-${v}`;
    t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
    $(`#${t.getAttribute('aria-controls')}`).hidden = !on;
    if (on && focus) t.focus();
  }
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => setView(t.id.slice(4)));
  t.addEventListener('keydown', e => {
    const j = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (j == null) return;
    e.preventDefault(); setView(tabs[(j + tabs.length) % tabs.length].id.slice(4), true);
  });
});
$('#saveBtn').addEventListener('click', () => toggleSaved(S.place));

document.querySelectorAll('.seg [data-mode]').forEach(b => b.addEventListener('click', () => {
  S.mode = b.dataset.mode;
  document.querySelectorAll('.seg [data-mode]').forEach(x => x.setAttribute('aria-checked', String(x === b)));
  explorer.setMode(S.mode);
  maybeLoadField();
  render();
}));
$('#exTime').addEventListener('click', () => { S.selT = null; render(); });

document.addEventListener('click', e => {
  const step = e.target.closest('[data-step]');
  if (step) { const mi = modelInfo(); if (mi) selectIdx(mi.selIdx + +step.dataset.step); return; }
  const hr = e.target.closest('[data-hour]');
  if (hr) { selectHour(hr.dataset.hour === 'now' ? 0 : S.nowSel + +hr.dataset.hour); return; }
  if (e.target.closest('[data-now]')) { S.selT = null; render(); return; }
  const retry = e.target.closest('[data-retry]');
  if (retry) ({ model: loadModel, monitors: loadMonitors, field: loadField, sensors: loadSensors, all: loadAll })[retry.dataset.retry]();
});

// ---- bottom sheet: two snap heights, tap or drag ------------------------------
const sheet = $('#sheet');
const probe = cls => { const d = document.createElement('div'); d.className = `sheet-probe ${cls}`; document.body.appendChild(d); return d; };
const probeC = probe('sp-c'), probeE = probe('sp-e');

function setSheet(state) {
  if (SIMPLE) state = 'compact';
  S.sheet = state;
  sheet.dataset.state = state;
  sheet.style.height = '';
  const t = $('#sheetToggle');
  t.setAttribute('aria-expanded', String(state === 'expanded'));
  t.querySelector('span').textContent = state === 'expanded' ? 'Less' : 'More';
  if (state === 'expanded') requestAnimationFrame(() => tlSheet.render());
}
$('#sheetToggle').addEventListener('click', () => setSheet(S.sheet === 'expanded' ? 'compact' : 'expanded'));

(() => {
  let drag = null;
  const startTargets = [$('#sheetGrab'), $('.sheet-head')];
  for (const el of startTargets) {
    el.addEventListener('pointerdown', e => {
      if (SIMPLE || e.target.closest('button')) return;
      drag = { y: e.clientY, h: sheet.offsetHeight, t: performance.now(), moved: false, id: e.pointerId };
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dy) < 6) return;
      drag.moved = true;
      sheet.classList.add('dragging');
      const h = Math.max(probeC.offsetHeight * 0.85, Math.min(probeE.offsetHeight * 1.03, drag.h - dy));
      sheet.style.height = `${h}px`;
      drag.last = { dy, t: performance.now() };
    });
    const end = e => {
      if (!drag || e.pointerId !== drag.id) return;
      sheet.classList.remove('dragging');
      if (!drag.moved) { if (e.type === 'pointerup') setSheet(S.sheet === 'expanded' ? 'compact' : 'expanded'); }
      else {
        const h = sheet.offsetHeight, c = probeC.offsetHeight, x = probeE.offsetHeight;
        const v = drag.last ? drag.last.dy / Math.max(1, drag.last.t - drag.t) : 0; // px/ms, +down
        const target = Math.abs(v) > 0.5 ? (v < 0 ? 'expanded' : 'compact') : (h > (c + x) / 2 ? 'expanded' : 'compact');
        setSheet(target);
      }
      drag = null;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
})();

// ---- place dialog -------------------------------------------------------------
const dlg = $('#placeDialog');
const q = $('#placeQuery');
const GPS_NOTE = 'Checks where you are each time you open the app';
const placeRow = (attr, name, note) =>
  `<button class="row-btn" type="button" ${attr}><span class="row-main">${esc(name)}</span>${note ? `<span class="row-note">${esc(note)}</span>` : ''}</button>`;
function renderPresets() {
  $('#placeList').innerHTML = PLACES.map((p, i) => {
    const n = nearest(S.monitors.list, p.lat, p.lon, MONITOR_RADIUS_KM, m => m.aqi != null && m.ts != null && Date.now() - m.ts < MONITOR_FRESH_MS);
    return placeRow(`data-place="${i}"`, p.name, n ? 'Local monitor' : '');
  }).join('');
}
$('#placeBtn').addEventListener('click', () => { renderPresets(); renderSaved(); renderSearch(); dlg.showModal(); });
$('#placeClose').addEventListener('click', () => dlg.close());
dlg.addEventListener('close', () => {
  clearTimeout(searchTimer); searchCtl?.abort(); searchSeq++;
  q.value = '';
  S.search = { q: '', status: 'idle', results: [], error: null };
  renderSearch();
});
function choose(p) {
  if (p.kind === 'gps' && !p.at) { $('#useGps').click(); return; }   // a saved "current location" means wherever they are now
  setPlace(p, { recenter: true }); dlg.close();
}
$('#placeList').addEventListener('click', e => {
  const b = e.target.closest('[data-place]');
  if (b) choose({ kind: 'preset', ...PLACES[+b.dataset.place] });
});
$('#pickOnMap').addEventListener('click', () => {
  dlg.close();
  S.hint = 'Tap the map to choose a location, or tap a marker.';
  if (S.mode !== 'locations') document.querySelector('.seg [data-mode="locations"]').click();
  openExplorer();
});
$('#useGps').addEventListener('click', () => {
  const note = $('#useGps .row-note');
  if (!navigator.geolocation) { note.textContent = 'Location is not available in this browser'; return; }
  note.textContent = 'Locating…';
  navigator.geolocation.getCurrentPosition(
    pos => { note.textContent = GPS_NOTE; choose({ kind: 'gps', lat: pos.coords.latitude, lon: pos.coords.longitude, at: Date.now() }); },
    err => { note.textContent = err.code === 1 ? 'Location permission was denied' : 'Could not get a location'; },
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
  );
});

// Once chosen, "Current location" follows the person: it is checked again when the app opens and when they come back
// to it. Staying within a kilometre keeps the same place, so nothing is loaded twice.
const FIX_TTL = 10 * 60e3;
function followLocation(launch) {
  const p = S.place;
  if (p.kind !== 'gps' || (!launch && Date.now() - (p.at || 0) < FIX_TTL)) return false;
  const stay = extra => { Object.assign(S.place, extra); store.set('aqi.place', S.place); S.locating = false; if (launch) loadAll(); else render(); };
  if (!navigator.geolocation) { stay({ old: true }); return true; }
  S.locating = launch;
  navigator.geolocation.getCurrentPosition(pos => {
    if (S.place !== p) { S.locating = false; return; }   // they picked somewhere else meanwhile
    const at = Date.now(), lat = pos.coords.latitude, lon = pos.coords.longitude;
    if (nearest([p], lat, lon, 1, () => true)) { stay({ at, old: false }); return; }
    S.locating = false;
    setPlace({ kind: 'gps', lat, lon, at }, { recenter: true });
  }, () => { if (S.place === p) stay({ old: true }); else S.locating = false; }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
  return true;
}
// Refresh starts the page over: newest version, where they are now, newest readings. The server is tried first, so a phone
// with no signal keeps the screen it has instead of a browser error. Held readings still last ten minutes, so it can't run up points.
let refreshing = false;
async function refresh(asked) {
  if (refreshing) return;
  refreshing = true;
  const b = $('#refreshBtn'), note = $('#refreshNote');
  b.classList.toggle('busy', asked); note.hidden = true;
  try {
    const r = await fetch(HOST ? '/session' : location.pathname, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (r.status < 500) { location.reload(); return; }
  } catch { /* no signal */ }
  refreshing = false; b.classList.remove('busy');
  if (asked) { note.textContent = 'Can’t connect right now. This is the last reading it got.'; note.hidden = false; setTimeout(() => { note.hidden = true; }, 6000); }
  else followLocation(false);
}
$('#refreshBtn').addEventListener('click', () => refresh(true));
// Phones keep an app open for days. Coming back after half an hour starts it over without being asked.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (HOST && !S.asking && hiddenAt && Date.now() - hiddenAt > 30 * 60e3) refresh(false); else followLocation(false);
});

// Worldwide search (Open-Meteo Geocoding). Debounced; each keystroke cancels the request
// before it, and a sequence number drops any answer that arrives late.
let searchTimer = 0, searchCtl = null, searchSeq = 0;
const searchCache = new Map();
const coordText = (lat, lon) =>
  `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;

// Region line that tells same-named places apart: state/province and country, plus the
// county when two results share both, plus coordinates if even that is not enough.
function regionOf(r, all) {
  const twins = all.filter(x => x !== r && x.name === r.name && x.admin1 === r.admin1 && x.country === r.country);
  const parts = [r.admin1, r.country];
  if (twins.length && r.admin2) parts.unshift(r.admin2);
  if (twins.some(x => x.admin2 === r.admin2)) parts.push(coordText(r.lat, r.lon));
  return parts.filter((x, i, a) => x && x !== r.name && a.indexOf(x) === i).join(', ') || coordText(r.lat, r.lon);
}

async function runSearch() {
  clearTimeout(searchTimer);
  searchCtl?.abort();
  const seq = ++searchSeq;
  const text = q.value.trim();
  if (text.split(',')[0].trim().length < 2) {
    S.search = { q: text, status: text ? 'short' : 'idle', results: [], error: null };
    renderSearch();
    return;
  }
  const key = text.toLowerCase();
  if (searchCache.has(key)) {
    S.search = { q: text, status: 'ok', results: searchCache.get(key), error: null };
    renderSearch();
    return;
  }
  S.search = { q: text, status: 'loading', results: [], error: null };
  renderSearch();
  searchCtl = new AbortController();
  try {
    const list = await searchPlaces(text, searchCtl.signal);
    if (seq !== searchSeq) return;
    const results = list.map((r, _, all) => ({ ...r, region: regionOf(r, all) }));
    searchCache.set(key, results);
    S.search = { q: text, status: 'ok', results, error: null };
  } catch (e) {
    if (seq !== searchSeq) return;
    S.search = { q: text, status: 'error', results: [], error: e.message || 'request failed' };
  }
  renderSearch();
}

function renderSearch() {
  const { q: text, status, results, error } = S.search;
  const st = $('#searchStatus');
  st.dataset.state = status;
  st.innerHTML = status === 'idle' ? 'Any city or town worldwide. Narrow it with a comma: “Paris, France”.'
    : status === 'short' ? 'Type at least 2 letters.'
    : status === 'loading' ? 'Searching…'
    : status === 'error' ? `Search is unavailable right now (${esc(error)}). Current location, the map and Bay Area places still work.
        <button class="btn btn-retry sm" type="button" data-retry-search>Retry</button>`
    : results.length ? `${results.length} place${results.length === 1 ? '' : 's'} found`
    : `No places found for “${esc(text)}”. Check the spelling, or try a larger town nearby.`;
  $('#searchResults').innerHTML = status === 'ok'
    ? results.map((r, i) => placeRow(`data-result="${i}"`, r.name, r.region)).join('') : '';
}

function renderSaved() {
  $('#savedLabel').hidden = !S.saved.length;
  $('#savedNote').hidden = !(S.saved.length && store.temporary);
  $('#savedList').innerHTML = S.saved.map((x, i) => `<div class="saved-row">${placeRow(`data-saved="${i}"`, x.name,
    [x.place.region, x.src ? `Last read: ${SRC_LABEL[x.src] ?? x.src}` : 'Not read yet'].filter(Boolean).join(' · '))}
    <button class="btn btn-icon" type="button" data-unsave="${i}" aria-label="Remove ${esc(x.name)} from saved places">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button></div>`).join('');
}
function renderRecent() {
  $('#recentLabel').hidden = !S.recent.length;
  $('#recentList').innerHTML = S.recent.map((p, i) => placeRow(`data-recent="${i}"`, p.name, p.region)).join('');
}
renderRecent();

// Results for the previous text are withdrawn as soon as the text changes, so a tap can't land on a stale row.
q.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const text = q.value.trim();
  if (text.split(',')[0].trim().length >= 2) {
    S.search = { q: text, status: 'loading', results: [], error: null };
    renderSearch();
  }
  searchTimer = setTimeout(runSearch, 300);
});
// Enter / the keyboard's Search key: search now and drop the keyboard so results are visible.
$('#placeForm').addEventListener('submit', e => { e.preventDefault(); runSearch(); q.blur(); });
dlg.addEventListener('click', e => {
  if (e.target.closest('[data-retry-search]')) { searchCache.delete(S.search.q.toLowerCase()); runSearch(); return; }
  const un = e.target.closest('[data-unsave]');
  if (un) { toggleSaved(S.saved[+un.dataset.unsave].place); return; }
  const sv = e.target.closest('[data-saved]');
  if (sv) { choose(S.saved[+sv.dataset.saved].place); return; }
  const res = e.target.closest('[data-result]');
  if (res) {
    const r = S.search.results[+res.dataset.result];
    if (r) choose({ kind: 'search', id: r.id, name: r.name, region: r.region, country: r.country, tz: r.tz, lat: r.lat, lon: r.lon });
    return;
  }
  const rec = e.target.closest('[data-recent]');
  if (rec) { const p = S.recent[+rec.dataset.recent]; if (p) choose(p); }
});

// ---- boot ---------------------------------------------------------------------
if (history.state?.ex === 1) history.replaceState(null, '');
if (DEMO) {
  $('#demoBar').hidden = false;
  $('#demoCase').innerHTML = '<option value="" hidden>Other place</option>' + DEMO_CASES.map(c => `<option value="${c.name}">${c.name}: ${c.label}</option>`).join('');
  $('#demoCase').addEventListener('change', e => {
    const c = DEMO_CASES.find(x => x.name === e.target.value), i = PLACES.findIndex(x => x.name === c.name);
    setPlace(i >= 0 ? { kind: 'preset', ...PLACES[i] } : { kind: 'search', name: c.name, region: c.country, country: c.country, tz: c.tz, lat: c.lat, lon: c.lon }, { recenter: true });
  });
}
function loadAll() { loadModel(); loadMonitors(); loadSensors(); }
// A new phone is asked where it is before anything else loads. Nothing is guessed and nothing is bought.
function welcome(on) {
  $('#welcome').hidden = !on;
  $('#pickOnMap').hidden = on;
  for (const e of [$('.locbar'), $('#tabs'), $('#view-now'), $('#view-next'), $('#home footer')]) e.hidden = on || (e.id === 'view-next' && S.view !== 'next') || (e.id === 'view-now' && S.view !== 'now');
}
if (HOST === 'live' && !validPlace(savedPlace)) {
  S.asking = true;
  welcome(true);
  $('#welcomeSearch').addEventListener('click', () => { $('#placeBtn').click(); $('#placeQuery').focus(); });
  $('#welcomeGps').addEventListener('click', () => {
    const b = $('#welcomeGps'), note = $('#welcomeNote');
    b.disabled = true; note.textContent = 'Finding you…';
    const no = t => { b.disabled = false; note.textContent = t; };
    if (!navigator.geolocation) { no('This phone won’t share its location here. Type a town instead.'); return; }
    navigator.geolocation.getCurrentPosition(p => choose({ kind: 'gps', lat: p.coords.latitude, lon: p.coords.longitude, at: Date.now() }),
      e => no(e.code === 1 ? 'Location is turned off for this app. You can type a town instead.' : 'Couldn’t find you. Try again, or type a town.'), { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  });
} else if (followLocation(true)) render(); else loadAll();
setInterval(() => {
  if (document.hidden || S.asking) return;   // a page nobody is looking at costs nothing
  // Failures mend themselves: nobody should have to find a Retry button.
  if (S.sensors.status === 'error') loadSensors({ keep: true });
  if (S.modelStatus === 'error' && !omPause()) loadModel();
  if (S.monitors.status === 'error') loadMonitors();
  if (S.sensors.fetchedAt && Date.now() - S.sensors.fetchedAt > 10 * 60e3) loadSensors({ keep: true });
  if (S.model && Date.now() - S.model.fetchedAt > 15 * 60e3 && !omPause()) loadModel();
  if (S.monitors.data && Date.now() - S.monitors.data.fetchedAt > 15 * 60e3) loadMonitors();
  else render();
}, 60e3);
