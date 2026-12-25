// A plain-text account of the live test, for the two people with links. No sensor ids, positions or keys.
const pt = ms => new Date(ms).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const n = v => (v == null ? 'unknown' : Math.round(v).toLocaleString('en-US'));
const span = v => (v ? `${v[0].toFixed(1)}–${v[1].toFixed(1)}` : 'none');
const REASON = { key: 'PurpleAir refused the key', points: 'the PurpleAir account is out of points', limit: 'PurpleAir asked us to slow down', cap: 'today’s spending cap was reached',
  network: 'PurpleAir could not be reached', service: 'PurpleAir had a problem', shape: 'PurpleAir sent something unexpected', missing: 'a sensor was not found' };

export function reportText({ ledger, last, balance, cap, hasKey, now }) {
  const o = [`AQI live test · ${pt(now)} Pacific`];
  if (!hasKey) return [...o, '', 'No PurpleAir key yet. Add the secret PURPLEAIR_KEY.'].join('\n');
  o.push('', 'POINTS', `Left now: ${n(balance)}`);
  if (ledger.first != null && balance != null) o.push(`Used since the test began: ${n(ledger.first - balance)} actual, ${n(ledger.total)} estimated`);
  o.push(`Estimated today: ${n(ledger.points)} of a ${n(cap)} daily cap`);
  if (ledger.error) o.push(`Last problem: ${REASON[ledger.error.why] || 'unknown'} (${pt(ledger.error.at)})`);
  o.push('', 'FETCHES, newest first');
  for (const r of [...ledger.runs].reverse()) {
    const actual = r.before != null && r.after != null ? r.before - r.after : null;
    o.push(`${pt(r.at)} · ${n(actual)} actual, ${n(r.points)} est · ${r.discover} found, ${r.seen} checked, ${r.history} histories (${r.rows} rows) · ${Math.round(r.ms / 1000)} s`);
  }
  if (!ledger.runs.length) o.push('None yet. Open the app first.');
  if (last) {
    o.push('', 'READING', `Status ${last.status} · within ${last.radiusKm} km · ${last.used} of ${last.checked} used`,
      `Left out: ${last.rejected.stale} not current, ${last.rejected.channels} channels disagree, ${last.rejected.unusable ?? 0} channel with no usable data, ${last.rejected.incomplete} too few readings`);
    const stuck = last.detail.map((d, i) => (d.stuck ? `${i + 1}` : null)).filter(Boolean);
    o.push(stuck.length ? `CHECK: sensor ${stuck.join(', ')} hardly moved or read zero the whole time. Not left out.` : 'No sensor looks stuck.');
    if (last.status === 'ok') {
      const raw = last.hours.at(-4)?.aqi;
      o.push(`AQI ${last.aqi} · ${last.pm.toFixed(1)} µg/m³ · as of ${pt(last.t * 1000)}`, `Sensors range ${last.low ?? '?'} to ${last.high ?? '?'} · reading was ${Math.round((last.fetchedAt / 1000 - last.t) / 60)} min old when fetched`, '', 'SIX HOURS (AQI, sensors)', ...last.hours.map(h => `${pt(h.t * 1000)}: ${h.aqi ?? 'gap'} (${h.n})`),
        '', 'THREE-HOUR CHANGE', `Same sensors at both ends: ${last.trend ?? 'not enough'} (${last.trendSensors} sensors)`,
        `Whoever was reporting: ${raw == null ? 'not enough' : last.aqi - raw}`);
      if (last.range) o.push(`Dropping any one sensor: ${last.range[0]} to ${last.range[1]}`);
    }
    o.push('', 'EACH SENSOR (nearest first)', 'last report · newest average began · averages held · good hours of 18 · no humidity · AQI newest to oldest · raw channel A, B (µg/m³, low to high)');
    last.detail.forEach((d, i) => o.push(`${i + 1}. ${d.seenMin == null ? 'silent' : `${d.seenMin} min`} · ${d.newestMin == null ? '-' : `${d.newestMin} min`} · ${d.windows ?? '-'} · ${d.hours ?? '-'} · ${d.noHumidity ?? '-'} · ${d.series ? d.series.map(v => v ?? '-').join(' ') : '-'}${d.rawA !== undefined ? ` · A ${span(d.rawA)}, B ${span(d.rawB)}` : ''}${d.stuck ? ` · CHECK ${d.stuck}` : ''}${d.why ? ` · LEFT OUT: ${d.why}${d.skipped ? ', not bought again today' : ''}` : ''}`));
  }
  return o.join('\n');
}

const script = `
const b = document.getElementById('b'), t = document.getElementById('t');
b.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(t.textContent); b.textContent = 'Copied'; }
  catch { getSelection().selectAllChildren(t); b.textContent = 'Selected. Use Copy from the menu'; }
});`;
export async function reportPage(text) {
  const hash = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script)))));
  const safe = text.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Live test report</title>
<style>:root{color-scheme:light dark}body{margin:0;padding:18px;background:light-dark(#eeefe9,#14201d);color:light-dark(#1b322f,#e8ece3);font:15px/1.45 Arial,sans-serif}
pre{font:13px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere;margin:16px 0}button{font:600 16px Arial,sans-serif;min-height:46px;width:100%;max-width:420px;border:0;border-radius:8px;background:#244b42;color:#fff}a{color:inherit}</style></head>
<body><button id="b" type="button">Copy report</button><pre id="t">${safe}</pre><a href="/">Back to the app</a><script>${script}</script></body></html>`,
  { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` } });
}
