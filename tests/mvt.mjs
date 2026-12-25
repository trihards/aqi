// Builds one small vector tile by hand, so tests need no map service. Coastline, a highway, a tunnel and two towns.
const vint = n => { const o = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
const num = (f, v) => [...vint(f * 8), ...vint(v)], bytes = (f, b) => [...vint(f * 8 + 2), ...vint(b.length), ...b], str = (f, s) => bytes(f, [...Buffer.from(s)]);
const zz = n => (n < 0 ? -2 * n - 1 : 2 * n);
function geom(rings, closed) {
  let x = 0, y = 0; const o = [];
  for (const r of rings) { r.forEach(([a, b], i) => { if (i === 0) o.push(9); if (i === 1) o.push((r.length - 1) * 8 + 2); o.push(zz(a - x), zz(b - y)); x = a; y = b; }); if (closed) o.push(15); }
  return o.flatMap(vint);
}
function layer(name, feats) {
  const keys = [], vals = [], at = (l, v) => (l.indexOf(v) < 0 ? l.push(v) - 1 : l.indexOf(v)), body = [];
  for (const [type, rings, props] of feats) {
    const tags = Object.entries(props).flatMap(([k, v]) => [at(keys, k), at(vals, v)]);
    body.push(...bytes(2, [...bytes(2, tags.flatMap(vint)), ...num(3, type), ...bytes(4, geom(rings, type === 3))]));
  }
  return bytes(3, [...num(15, 2), ...str(1, name), ...body, ...keys.flatMap(k => str(3, k)), ...vals.flatMap(v => bytes(4, typeof v === 'string' ? str(1, v) : num(5, v))), ...num(5, 4096)]);
}
export const TILE = Buffer.from([
  ...layer('building', [[3, [[[0, 0], [9, 0], [9, 9]]], { height: 3 }]]),
  ...layer('water', [[3, [[[0, 0], [2048, 0], [2048, 4096], [0, 4096]], [[500, 500], [500, 900], [900, 900], [900, 500]]], { class: 'ocean' }]]),
  ...layer('transportation', [[2, [[[3000, -64], [3000, 4160]]], { class: 'motorway' }], [2, [[[2500, 0], [2500, 4096]]], { class: 'motorway', brunnel: 'tunnel' }]]),
  ...layer('place', [[1, [[[3400, 2000]]], { class: 'town', name: 'Testville', rank: 9 }], [1, [[[4200, 10]]], { class: 'city', name: 'Next door', rank: 1 }]]),
]);
export const INDEX = JSON.stringify({ tiles: ['https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf'] });
