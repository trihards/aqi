// PM2.5 from PurpleAir channels to a NowCast and US AQI. Pure functions, no I/O.
//
// Correction: Barkjohn et al. 2022, Sensors 22(24) 9669, section 3.1.3, Eq. 1-3 (doi 10.3390/s22249669).
// Input is the mean of channels A and B in the cf_1 field, plus the sensor's own relative humidity (%).
// AirNow's Fire and Smoke Map uses a DIFFERENT piecewise form (breaks at 30/50/210/260) that takes
// cf_atm. The two are not interchangeable: never feed cf_1 to that one or cf_atm to this one.
export const CORRECTION = { field: 'cf_1', lowMax: 570, highMin: 611 };

export function correctPM25(cf1, rh) {
  const low = 0.524 * cf1 - 0.0862 * rh + 5.75;
  if (cf1 < CORRECTION.lowMax) return low;
  const high = 4.21e-4 * cf1 ** 2 + 0.392 * cf1 + 3.44;
  if (cf1 >= CORRECTION.highMin) return high;
  const w = Math.max(0, Math.min(1, 0.0244 * cf1 - 13.9));
  return w * high + (1 - w) * low;
}

const ok = v => typeof v === 'number' && Number.isFinite(v);
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;

export const QA = {
  windowsPerHour: 6, minWindows: 4,   // EPA: at least 4 of the hour's six 10-minute windows
  absDiff: 5, relDiff: 0.7,           // EPA hourly: keep if within 5 µg/m³ OR under 70% relative difference
  maxRaw: 1000,                       // PurpleAir: readings above this are implausible
  defaultRH: 50,                      // EPA: used when humidity is missing or outside 0-100%
  freshMs: 20 * 60e3,                 // EPA: the sensor must have reported in the last 20 minutes
};

export function channelsAgree(a, b) {
  const d = Math.abs(a - b);
  return d <= QA.absDiff || (2 * d) / (a + b) < QA.relDiff;
}

// One hour of 10-minute windows [{ a, b, rh }] -> { pm } or { pm: null, why }.
export function hourlyPM25(windows) {
  const w = windows.filter(x => ok(x.a) && ok(x.b) && x.a >= 0 && x.b >= 0 && x.a <= QA.maxRaw && x.b <= QA.maxRaw);
  // 'unusable': the averages arrived, but a channel in them is missing or implausible. 'incomplete': they didn't arrive.
  if (w.length < QA.minWindows) return { pm: null, why: windows.length >= QA.minWindows ? 'unusable' : 'incomplete' };
  const a = mean(w.map(x => x.a)), b = mean(w.map(x => x.b));
  if (!channelsAgree(a, b)) return { pm: null, why: 'channels' };
  const rhs = w.map(x => x.rh).filter(x => ok(x) && x >= 0 && x <= 100);
  // Small negatives are baseline noise; EPA's map shows them as zero.
  return { pm: Math.max(0, correctPM25((a + b) / 2, rhs.length ? mean(rhs) : QA.defaultRH)) };
}

// EPA PM NowCast over 12 hourly values, newest first, null for a missing hour.
export const NOWCAST_HOURS = 12;
export function nowcast(hours) {
  const h = hours.slice(0, NOWCAST_HOURS);
  if (h.slice(0, 3).filter(ok).length < 2) return null;
  const v = h.filter(ok), max = Math.max(...v), min = Math.min(...v);
  const w = max > 0 ? Math.max(0.5, min / max) : 1;
  let num = 0, den = 0;
  h.forEach((c, i) => { if (ok(c)) { num += c * w ** i; den += w ** i; } });
  return num / den;
}

// PM2.5 breakpoints in effect since May 2024. Above 500 the top segment continues, as EPA does.
const BP = [[0, 9, 0, 50], [9.1, 35.4, 51, 100], [35.5, 55.4, 101, 150], [55.5, 125.4, 151, 200], [125.5, 225.4, 201, 300], [225.5, 325.4, 301, 500]];
export function pm25Aqi(pm) {
  if (!ok(pm)) return null;
  const c = Math.floor(Math.max(0, pm) * 10 + 1e-6) / 10;   // truncated to 0.1, not rounded
  const [cl, ch, al, ah] = BP.find(b => c <= b[1]) || BP[BP.length - 1];
  return Math.round(((ah - al) / (ch - cl)) * (c - cl) + al);
}

export function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
