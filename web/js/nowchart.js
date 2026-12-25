import { CATS, category } from './aqi.js';

const NS = 'http://www.w3.org/2000/svg';
export const BACK = 6, AHEAD = 12;

// Six hours of local history, twelve of regional forecast. Offsets are hours from the current clock hour.
// Model hours already past are a thin solid line, forecast hours are dashed. The local line stops at its last reading; the model starts from its own estimate, so the step between
// them at "now" is real and is never joined up.
export class NowChart {
  constructor(root, { onSelect, height = 166 }) {
    Object.assign(this, { root, onSelect, h: height, d: null });
    this.svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ class: 'tl-svg', role: 'slider', tabindex: '0', 'aria-label': 'Hour',
      'aria-valuemin': -BACK, 'aria-valuemax': AHEAD })) this.svg.setAttribute(k, v);
    root.appendChild(this.svg);
    new ResizeObserver(() => this.render()).observe(root);
    const s = this.svg;
    let start = null;
    s.addEventListener('pointerdown', e => { start = { x: e.clientX, y: e.clientY }; if (e.pointerType === 'mouse') s.setPointerCapture(e.pointerId); });
    s.addEventListener('pointermove', e => {   // touch-action: pan-y leaves vertical swipes to the page
      if (start && Math.abs(e.clientX - start.x) > 6) this.pick(e.clientX);
    });
    s.addEventListener('pointerup', e => { if (start && Math.abs(e.clientY - start.y) < 12) this.pick(e.clientX); start = null; });
    s.addEventListener('pointercancel', () => { start = null; });
    s.addEventListener('keydown', e => {
      const o = { ArrowLeft: this.d?.sel - 1, ArrowRight: this.d?.sel + 1, Home: -BACK, End: AHEAD, n: 0 }[e.key];
      if (o == null || !this.d) return;
      e.preventDefault(); this.onSelect(o);
    });
  }
  set(d) { this.d = d; this.render(); }
  pick(cx) {
    if (!this.g) return;
    const f = (cx - this.svg.getBoundingClientRect().left - this.g.ml) / this.g.w;
    const o = f * (BACK + AHEAD) - BACK, { now, shift } = this.d;
    this.onSelect(o > now ? Math.max(1, Math.round(o)) : Math.min(0, Math.round(o - shift)));
  }

  // d: { local: [{k, o, aqi}], model: [{o, aqi}], air: {o, aqi}|null, sel, at, now, shift, tick(o), text }
  // o is hours from the current clock hour; now and at are where the present and the selection fall on that scale.
  render() {
    const d = this.d, W = this.root.clientWidth;
    if (!d || W < 120) { this.svg.innerHTML = ''; return; }
    const H = this.h, ml = 32, mr = 18, mt = 20, mb = 22, w = W - ml - mr, h = H - mt - mb;
    this.g = { ml, w };
    const x = o => ml + ((o + BACK) / (BACK + AHEAD)) * w;
    const top = Math.max(0, ...[...d.local, ...d.model, ...(d.air ? [d.air] : [])].map(p => p.aqi ?? 0));
    const ymax = Math.max(100, Math.ceil((top + 8) / 50) * 50), y = v => mt + h - (v / ymax) * h;
    const out = [];
    for (const c of CATS) {
      const a = c.lo ? c.lo - 1 : 0;
      if (a >= ymax) break;
      const b = c === CATS.at(-1) ? ymax : Math.min(c.hi, ymax);
      out.push(`<rect x="${ml}" y="${y(b)}" width="${w}" height="${y(a) - y(b)}" fill="${c.hex}" class="tl-band"/>`);
    }
    const ticks = [0, 50, 100, 150, 200, 300, 400, 500, 750, 1000].filter(t => t <= ymax);
    let ly = Infinity;
    for (const t of ticks) {
      out.push(`<line x1="${ml}" x2="${ml + w}" y1="${y(t)}" y2="${y(t)}" class="tl-grid"/>`);
      if (ly - y(t) >= 13) { out.push(`<text x="${ml - 6}" y="${y(t) + 3.5}" class="tl-ytick" text-anchor="end">${t}</text>`); ly = y(t); }
    }
    for (let o = -BACK; o <= AHEAD; o += w < 260 ? 6 : 3) {
      out.push(`<text x="${x(o)}" y="${H - 7}" class="tl-xtick" text-anchor="middle">${d.tick(o)}</text>`);
    }
    const nx = x(d.now), lerp = o => { const a = d.model.find(p => p.o === Math.floor(o))?.aqi, b = d.model.find(p => p.o === Math.ceil(o))?.aqi; return a == null || b == null ? null : a + (b - a) * (o - Math.floor(o)); };
    const mid = { o: d.now, aqi: lerp(d.now) };
    out.push(`<line x1="${nx}" x2="${nx}" y1="${mt - 6}" y2="${mt + h}" class="tl-now"/><text x="${nx - 10}" y="${mt - 8}" class="tl-label" text-anchor="end">PAST 6 H</text><text x="${nx + 10}" y="${mt - 8}" class="tl-label">FORECAST</text>`);
    const path = pts => {
      let s = '', prev = null;
      for (const p of pts) {
        if (p.aqi == null) { prev = null; continue; }
        s += `${prev != null && p.o - prev < 1.01 ? 'L' : 'M'}${x(p.o).toFixed(1)},${y(p.aqi).toFixed(1)}`; prev = p.o;
      }
      return s;
    };
    out.push(`<line x1="${x(d.at)}" x2="${x(d.at)}" y1="${mt}" y2="${mt + h}" class="nc-cursor"/>`);
    out.push(`<path d="${path([...d.model.filter(p => p.o <= d.now), mid])}" class="nc-model"/><path d="${path([mid, ...d.model.filter(p => p.o > d.now)])}" class="nc-model nc-fc"/>`);
    out.push(`<path d="${path(d.local)}" class="nc-sens"/>`);
    const ms = lerp(d.at);
    if (ms != null) out.push(`<circle cx="${x(d.at)}" cy="${y(ms)}" r="5" class="nc-mdot nc-sel"/>`);
    for (const p of d.local) if (p.aqi != null) out.push(`<circle cx="${x(p.o)}" cy="${y(p.aqi)}" r="${p.k === d.sel ? 5 : 2.8}" class="nc-dot${p.k === d.sel ? ' nc-sel' : ''}"/>`);
    if (d.air) out.push(`<rect x="${x(d.air.o) - 4.5}" y="${y(d.air.aqi) - 4.5}" width="9" height="9" class="tl-meas"><title>${d.air.label}</title></rect>`);
    const s = this.svg;
    s.setAttribute('viewBox', `0 0 ${W} ${H}`); s.setAttribute('width', W); s.setAttribute('height', H);
    s.setAttribute('aria-valuenow', d.sel); s.setAttribute('aria-valuetext', d.text);
    s.innerHTML = out.join('');
  }
}
