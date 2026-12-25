import { CATS, category } from './aqi.js';

const NS = 'http://www.w3.org/2000/svg';

// The forecast split into local calendar days: what is left of today, then up to four more. Days come from the place's
// own dates, so a 23- or 25-hour day is simply shorter or longer. A last day the forecast doesn't finish says so.
// parts[i] = { hour, day, wd } for times[i], in the place's time zone.
export function forecastDays({ times, values, parts, nowIdx }) {
  let last = values.length - 1;
  while (last > nowIdx && values[last] == null) last--;
  const days = [];
  for (let i = nowIdx; i <= last; i++) {
    const p = parts[i], d = days.at(-1);
    if (!d || d.day !== p.day) { if (days.length === 5) break; days.push({ day: p.day, wd: p.wd, from: i, to: i }); } else d.to = i;
  }
  for (const d of days) {
    const v = values.slice(d.from, d.to + 1).filter(x => x != null);
    if (!v.length) { d.lo = d.hi = null; d.text = 'No forecast'; continue; }
    d.lo = Math.min(...v); d.hi = Math.max(...v);
    const a = category(v[0]), b = category(v.at(-1)), top = category(d.hi);
    d.partial = d !== days[0] && parts[d.to].hour !== 23;
    d.text = category(d.lo) === top ? d === days[0] ? top.brief : d.partial ? `${top.brief}, part day` : `${top.brief} all day`
      : top !== a && top !== b ? `${top.brief} at times` : b === a ? 'Mostly ' + a.brief : b.lo > a.lo ? `Rises to ${b.brief}` : `Eases to ${b.brief}`;
  }
  return days;
}

export function forecastHeadline(days, name) {
  const d = days.filter(x => x.hi != null);
  if (!d.length) return '';
  const hi = Math.max(...d.map(x => x.hi)), worst = d.find(x => x.hi === hi), top = category(hi);
  if (d.every(x => category(x.lo) === top)) return `${top.label} through ${name(d.at(-1))}.`;
  return `Highest ${worst === d[0] ? name(worst).toLowerCase() : `on ${name(worst)}`}: ${top.label}, up to ${hi}.`;
}

export class NextChart {
  constructor(root, { onSelect }) {
    Object.assign(this, { root, onSelect, d: null });
    const s = this.svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ class: 'tl-svg', role: 'slider', tabindex: '0', 'aria-label': 'Forecast hour' })) s.setAttribute(k, v);
    root.appendChild(s);
    new ResizeObserver(() => this.render()).observe(root);
    let start = null;
    s.addEventListener('pointerdown', e => { start = { x: e.clientX, y: e.clientY }; if (e.pointerType === 'mouse') s.setPointerCapture(e.pointerId); });
    s.addEventListener('pointermove', e => { if (start && Math.abs(e.clientX - start.x) > 6) this.pick(e.clientX); });
    s.addEventListener('pointerup', e => { if (start && Math.abs(e.clientY - start.y) < 12) this.pick(e.clientX); start = null; });
    s.addEventListener('pointercancel', () => { start = null; });
    s.addEventListener('keydown', e => {
      if (!this.d) return;
      const i = { ArrowLeft: this.d.sel - 1, ArrowRight: this.d.sel + 1, Home: this.d.from, End: this.d.to }[e.key];
      if (i != null) { e.preventDefault(); this.onSelect(i); }
    });
  }
  set(d) { this.d = d; this.render(); }
  pick(cx) {
    if (!this.g) return;
    const { from, to } = this.d, f = (cx - this.svg.getBoundingClientRect().left - this.g.ml) / this.g.w;
    this.onSelect(Math.max(from, Math.min(to, Math.round(from + f * (to - from)))));
  }
  // d: { values, days, zoom (index or null), from, to, sel, hour(i), dayName(d), text }
  render() {
    const d = this.d, W = this.root.clientWidth;
    if (!d || W < 120) { this.svg.innerHTML = ''; return; }
    const H = 168, ml = 32, mr = 12, mt = 22, mb = 22, w = W - ml - mr, h = H - mt - mb, span = Math.max(1, d.to - d.from);
    this.g = { ml, w };
    const x = i => ml + ((i - d.from) / span) * w;
    const top = Math.max(0, ...d.values.slice(d.days[0].from, d.days.at(-1).to + 1).map(v => v ?? 0));   // same scale zoomed in or out
    const ymax = Math.max(100, Math.ceil((top + 8) / 50) * 50), y = v => mt + h - (v / ymax) * h, out = [];
    for (const c of CATS) {
      const a = c.lo ? c.lo - 1 : 0;
      if (a >= ymax) break;
      const b = c === CATS.at(-1) ? ymax : Math.min(c.hi, ymax);
      out.push(`<rect x="${ml}" y="${y(b)}" width="${w}" height="${y(a) - y(b)}" fill="${c.hex}" class="tl-band"/>`);
      if (y(a) - y(b) > 24) out.push(`<text x="${ml + 5}" y="${c.lo ? y(b) + 14 : y(a) - 6}" class="nx-band">${c.brief}</text>`);
    }
    let ly = Infinity;
    for (const t of [0, 50, 100, 150, 200, 300, 400, 500, 750, 1000].filter(t => t <= ymax)) {
      out.push(`<line x1="${ml}" x2="${ml + w}" y1="${y(t)}" y2="${y(t)}" class="tl-grid"/>`);
      if (ly - y(t) >= 13) { out.push(`<text x="${ml - 6}" y="${y(t) + 3.5}" class="tl-ytick" text-anchor="end">${t}</text>`); ly = y(t); }
    }
    if (d.zoom == null) {
      for (const day of d.days) {
        const a = x(day.from), b = x(Math.min(day.to + 1, d.to));
        if (day !== d.days[0]) out.push(`<line x1="${a}" x2="${a}" y1="${mt}" y2="${mt + h}" class="nx-day"/>`);
        if (b - a > 26) out.push(`<text x="${(a + b) / 2}" y="${H - 6}" class="tl-xtick" text-anchor="middle">${d.dayName(day)}</text>`);
      }
    } else {
      const step = span > 14 ? 6 : 3;
      for (let i = d.from; i <= d.to; i++) if (d.hour(i).h % step === 0) out.push(`<text x="${x(i)}" y="${H - 6}" class="tl-xtick" text-anchor="middle">${d.hour(i).label}</text>`);
    }
    let path = '', on = false;
    for (let i = d.from; i <= d.to; i++) { const v = d.values[i]; if (v == null) { on = false; continue; } path += `${on ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; on = true; }
    const v = d.values[d.sel];
    out.push(`<line x1="${x(d.sel)}" x2="${x(d.sel)}" y1="${mt}" y2="${mt + h}" class="nc-cursor"/><path d="${path}" class="nc-model nc-fc"/>`);
    if (v != null) out.push(`<circle cx="${x(d.sel)}" cy="${y(v)}" r="5" class="nc-mdot nc-sel"/>`);
    const s = this.svg;
    for (const [k, val] of Object.entries({ viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-valuemin': d.from, 'aria-valuemax': d.to, 'aria-valuenow': d.sel, 'aria-valuetext': d.text })) s.setAttribute(k, val);
    s.innerHTML = out.join('');
  }
}
