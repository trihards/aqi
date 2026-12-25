// The map underneath: OpenFreeMap vector tiles (OpenStreetMap data, OpenMapTiles schema, no key), drawn here in the app's
// own colors. Only what helps someone find themselves is drawn: land, water, green space, main roads, borders, town names.
const L = window.L;
const INDEX = 'https://tiles.openfreemap.org/planet';   // names the current tile set, which changes weekly
export const MAP_ATTR = '<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://www.openmaptiles.org/">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const SIZE = 512;

const LIGHT = { land: '#f3f1e7', town: '#e9e5d8', green: '#dce6d1', wood: '#d3e0ca', water: '#bcd5d8', border: '#9fae9f', casing: '#d2cab4', major: '#ffffff', minor: '#fbfaf4' };
const DARK = { land: '#1d2c28', town: '#25352f', green: '#21382f', wood: '#1f3a2f', water: '#0f2026', border: '#5b7268', casing: '#16221f', major: '#5d756b', minor: '#42574f' };

// ---- reading a tile (Mapbox Vector Tile 2, only the parts used here) ----
function reader(buf, at = 0, end = buf.length) {
  const r = {
    more: () => at < end,
    varint() { let v = 0, m = 1, b; do { b = buf[at++]; v += (b & 127) * m; m *= 128; } while (b > 127); return v; },
    // Calls on(field, wireType) for each field; what it doesn't read is skipped.
    fields(on) {
      while (at < end) {
        const k = r.varint(), t = k & 7, was = at;
        on(k >> 3, t);
        if (at === was) { if (t === 0) r.varint(); else if (t === 1) at += 8; else if (t === 5) at += 4; else if (t === 2) { const n = r.varint(); at += n; } else throw new Error('bad tile'); }
      }
    },
    sub() { const n = r.varint(), s = reader(buf, at, at + n); at += n; return s; },
    text() { const n = r.varint(), s = new TextDecoder().decode(buf.subarray(at, at + n)); at += n; return s; },
    list() { const s = r.sub(), out = []; while (s.more()) out.push(s.varint()); return out; },
  };
  return r;
}

// { layer: { extent, features: [{ type, props, geom }] } }, for the wanted layers only.
export function readTile(buf, wanted) {
  const out = {}, top = reader(buf);
  top.fields(f => {
    if (f !== 3) return;
    const layer = top.sub(), raw = [], keys = [], vals = [];
    let name = '', extent = 4096, skip = false;
    layer.fields(g => {
      if (skip) return;
      if (g === 1) { name = layer.text(); skip = !wanted.has(name); }   // the name comes first in practice; checked again below
      else if (g === 2) raw.push(layer.sub());
      else if (g === 3) keys.push(layer.text());
      else if (g === 4) {
        const v = layer.sub(); let x = null;
        v.fields(h => { if (h === 1) x = v.text(); else if (h === 4 || h === 5) x = v.varint(); else if (h === 6) { const z = v.varint(); x = z % 2 ? -(z + 1) / 2 : z / 2; } else if (h === 7) x = !!v.varint(); });
        vals.push(x);
      } else if (g === 5) extent = layer.varint();
    });
    if (!wanted.has(name)) return;
    out[name] = { extent, features: raw.map(q => {
      let type = 0, tags = [], geom = []; const props = {};
      q.fields(h => { if (h === 2) tags = q.list(); else if (h === 3) type = q.varint(); else if (h === 4) geom = q.list(); });
      for (let i = 0; i < tags.length; i += 2) props[keys[tags[i]]] = vals[tags[i + 1]];
      return { type, props, geom };
    }) };
  });
  return out;
}

// Walks a feature's drawing commands. Polygons arrive with holes wound the other way, so a plain fill leaves them open.
export function trace(geom, to) {
  let x = 0, y = 0;
  const step = v => (v % 2 ? -(v + 1) / 2 : v / 2);
  for (let i = 0; i < geom.length;) {
    const c = geom[i] & 7, n = Math.floor(geom[i++] / 8);
    if (c === 7) { to.closePath?.(); continue; }
    for (let k = 0; k < n; k++) { x += step(geom[i++]); y += step(geom[i++]); if (c === 1) to.moveTo(x, y); else to.lineTo(x, y); }
  }
}

const WANTED = new Set(['landcover', 'landuse', 'park', 'water', 'waterway', 'boundary', 'transportation', 'place']);
const ROADS = [   // class, narrowest zoom, width at zoom 8, growth per zoom, main road?
  [['tertiary'], 11, .5, 1.3, false], [['secondary'], 10, .7, 1.3, false], [['primary'], 8, .8, 1.3, false], [['trunk'], 6, 1.2, 1.28, true], [['motorway'], 5, 1.7, 1.26, true],
];

function paint(ctx, tile, z, c) {
  ctx.fillStyle = c.land; ctx.fillRect(0, 0, SIZE + 1, SIZE + 1);
  const draw = (name, test, go) => {
    const l = tile[name]; if (!l) return;
    const k = SIZE / l.extent, pen = { moveTo: (x, y) => ctx.moveTo(x * k, y * k), lineTo: (x, y) => ctx.lineTo(x * k, y * k), closePath: () => ctx.closePath() };
    ctx.beginPath(); let any = false;
    for (const f of l.features) if (test(f)) { trace(f.geom, pen); any = true; }
    if (any) go();
  };
  const fill = (name, test, color) => draw(name, f => f.type === 3 && test(f.props), () => { ctx.fillStyle = color; ctx.fill(); });
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  fill('landuse', p => ['residential', 'suburb', 'neighbourhood', 'commercial', 'industrial', 'retail'].includes(p.class), c.town);
  fill('landcover', p => p.class === 'grass' || p.class === 'wetland', c.green);
  fill('park', () => true, c.green);
  fill('landcover', p => p.class === 'wood', c.wood);
  draw('waterway', f => f.type === 2 && (f.props.class === 'river' || z >= 12), () => { ctx.strokeStyle = c.water; ctx.lineWidth = z >= 11 ? 1.8 : 1; ctx.stroke(); });
  fill('water', p => p.brunnel !== 'tunnel', c.water);
  draw('boundary', f => f.type === 2 && f.props.admin_level <= 4 && !f.props.maritime, () => { ctx.strokeStyle = c.border; ctx.lineWidth = 1; ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]); });
  const roads = ROADS.filter(r => z >= r[1]), is = r => f => f.type === 2 && r[0].includes(f.props.class) && f.props.brunnel !== 'tunnel' && !(f.props.ramp && z < 12);
  for (const pass of ['casing', 'line']) for (const r of roads) {
    const w = r[2] * r[3] ** (z - 8);
    draw('transportation', is(r), () => { ctx.strokeStyle = pass === 'casing' ? c.casing : r[4] ? c.major : c.minor; ctx.lineWidth = pass === 'casing' ? w + 1.6 : w; ctx.stroke(); });
  }
}

// ---- town names, laid out across the whole screen so none is cut at a tile edge or sits under a reading ----
const KINDS = { city: 0, town: 1, village: 2, suburb: 3 };
function placesIn(tile, coords) {
  const l = tile.place; if (!l) return [];
  const world = SIZE * 2 ** (coords.z - 1), out = [];
  for (const f of l.features) {
    if (f.type !== 1 || KINDS[f.props.class] == null || !f.props.name) continue;
    let pt; trace(f.geom, { moveTo: (x, y) => { pt ??= [x, y]; }, lineTo() {} });
    if (!pt || pt[0] < 0 || pt[1] < 0 || pt[0] >= l.extent || pt[1] >= l.extent) continue;   // the neighbouring tile has it
    const mx = (coords.x + pt[0] / l.extent) * SIZE / world, my = (coords.y + pt[1] / l.extent) * SIZE / world;
    out.push({ name: f.props['name:en'] || f.props.name_en || f.props.name, kind: KINDS[f.props.class], rank: f.props.rank ?? 20,
      lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI, lon: mx * 360 - 180 });
  }
  return out;
}

export function layoutLabels(places, project, taken, size) {
  const boxes = [...taken], out = [], seen = new Set();
  const hits = b => boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
  for (const p of [...places].sort((a, b) => a.kind - b.kind || a.rank - b.rank || (a.name < b.name ? -1 : 1))) {
    if (seen.has(p.name)) continue;
    const { x, y } = project(p), w = p.name.length * (p.kind ? 6 : 7) / 2 + 4;
    if (x < w || y < 0 || x > size.x - w || y > size.y) continue;
    for (const dy of [0, 27, -27, 39, -39]) {   // on the town, else just under or over a reading sitting there
      const b = [x - w, y + dy - 9, x + w, y + dy + 9];
      if (hits(b)) continue;
      boxes.push(b); seen.add(p.name); out.push({ ...p, dy }); break;
    }
    if (out.length >= 30) break;
  }
  return out;
}

export const Basemap = L.GridLayer.extend({
  options: { tileSize: SIZE, minZoom: 6, maxZoom: 14, updateWhenZooming: false, keepBuffer: 1 },
  initialize({ dark, taken }) { L.GridLayer.prototype.initialize.call(this); this.dark = dark; this.taken = taken; this.data = new Map(); this.errors = 0; },
  onAdd(map) {
    this.names = L.layerGroup([], { pane: 'labels' }).addTo(map);
    this.later = () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.label(), 60); };
    map.on('moveend zoomend resize', this.later);
    this.on('tileunload', e => { const k = this._tileCoordsToKey(e.coords); this.data.get(k)?.ctl.abort(); this.data.delete(k); });
    L.GridLayer.prototype.onAdd.call(this, map);
  },
  onRemove(map) { clearTimeout(this.timer); map.off('moveend zoomend resize', this.later); this.names.remove(); L.GridLayer.prototype.onRemove.call(this, map); },
  url() {
    this.index ??= fetch(INDEX, { signal: AbortSignal.timeout(12000) }).then(r => { if (!r.ok) throw new Error(`map ${r.status}`); return r.json(); }).then(j => j.tiles[0]);
    this.index.catch(() => { this.index = null; });
    return this.index;
  },
  createTile(coords, done) {
    const cv = document.createElement('canvas'), dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = cv.height = (SIZE + 1) * dpr; cv.className = 'vtile';
    const held = { ctl: new AbortController(), cv, coords, dpr, tile: null };
    this.data.set(this._tileCoordsToKey(coords), held);
    (async () => {
      const t = await this.url();
      const r = await fetch(t.replace('{z}', coords.z - 1).replace('{x}', coords.x).replace('{y}', coords.y), { signal: held.ctl.signal });
      if (!r.ok && r.status !== 404) throw new Error(`map tile ${r.status}`);
      held.tile = r.status === 404 || r.status === 204 ? {} : readTile(new Uint8Array(await r.arrayBuffer()), WANTED);
      held.places = placesIn(held.tile, coords);
      this.draw(held); this.errors = 0; this.worked = true;
      done(null, cv); this.later();
    })().catch(e => { if (held.ctl.signal.aborted) return; done(e, cv); if (++this.errors >= 3 && !this.worked) this.fire('unavailable'); });
    return cv;
  },
  draw(h) {
    const ctx = h.cv.getContext('2d');
    ctx.setTransform(h.dpr, 0, 0, h.dpr, 0, 0);
    paint(ctx, h.tile, h.coords.z, this.dark() ? DARK : LIGHT);
  },
  recolor() { for (const h of this.data.values()) if (h.tile) this.draw(h); },
  label() {
    const map = this._map; if (!map) return;
    const z = this._tileZoom, all = [];
    for (const h of this.data.values()) if (h.coords.z === z && h.places) all.push(...h.places);
    this.names.clearLayers();
    for (const p of layoutLabels(all, q => map.latLngToContainerPoint([q.lat, q.lon]), this.taken(), map.getSize())) {
      const el = document.createElement('span'); el.textContent = p.name; el.style.transform = `translate(-50%, calc(-50% + ${p.dy}px))`;
      L.marker([p.lat, p.lon], { pane: 'labels', interactive: false, keyboard: false, icon: L.divIcon({ className: `town t${p.kind}`, iconSize: [0, 0], html: el }) }).addTo(this.names);
    }
  },
});
