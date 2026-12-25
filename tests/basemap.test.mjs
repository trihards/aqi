// Reading map tiles and placing town names. No browser, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TILE } from './mvt.mjs';
globalThis.window = { L: { GridLayer: { extend: x => x } } };
const { readTile, trace, layoutLabels } = await import('../web/js/basemap.js');
test('reads the wanted layers and skips the rest', () => {
  const t = readTile(new Uint8Array(TILE), new Set(['water', 'place', 'transportation']));
  assert.deepEqual(Object.keys(t).sort(), ['place', 'transportation', 'water']);
  assert.deepEqual(t.place.features[0].props, { class: 'town', name: 'Testville', rank: 9 });
  const pts = []; let closed = 0;
  trace(t.water.features[0].geom, { moveTo: (x, y) => pts.push([x, y]), lineTo: (x, y) => pts.push([x, y]), closePath: () => closed++ });
  assert.equal(closed, 2); assert.deepEqual(pts.slice(0, 5), [[0, 0], [2048, 0], [2048, 4096], [0, 4096], [500, 500]]);
});
test('town names never overlap, hide a reading or run off the edge', () => {
  const P = (name, x, y, kind = 1) => ({ name, x, y, kind, rank: 5 }), size = { x: 400, y: 800 };
  const out = layoutLabels([P('Small', 205, 203, 2), P('Bigtown', 200, 200, 0), P('Reading', 100, 400), P('Edge', 398, 100), P('Bigtown', 300, 700)], p => p, [[83, 383, 117, 417]], size);
  assert.equal(out[0].name, 'Bigtown'); assert.equal(out.filter(o => o.name === 'Bigtown').length, 1);
  assert.equal(out.find(o => o.name === 'Reading').dy, 27); assert.ok(!out.some(o => o.name === 'Edge'));
  assert.notEqual(out.find(o => o.name === 'Small').dy, 0);
});
