import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const root = new URL('../', import.meta.url);
const catalog = JSON.parse(await readFile(new URL('body-regions.json', root), 'utf8'));
const regions = catalog.regions;
assert.equal(regions.length, 59);
assert.equal(new Set(regions.map((r) => r.id)).size, 59);
assert.equal(new Set(regions.map((r) => r.plsFieldId)).size, 59);
for (const [view, count] of [['front', 30], ['back', 29]]) {
  const visible = regions.filter((r) => r.view === view);
  assert.equal(visible.length, count);
  assert.deepEqual(visible.map((r) => r.order), Array.from({ length: count }, (_, i) => i));
}
assert.deepEqual(regions.map((r) => r.plsFieldId).sort((a, b) => a - b),
  Array.from({ length: 59 }, (_, i) => i + 100));
for (const r of regions) {
  assert.ok(r.label);
  assert.ok(['ellipse', 'rect', 'path'].includes(r.svg.element));
  assert.equal(r.side, r.id.includes('_links') ? 'left' : r.id.includes('_rechts') ? 'right' : null);
}
const schema = JSON.stringify({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  description: 'Generated from body-regions.json. PLS region keys for new writes. Legacy keys remain readable but are not mapped.',
  type: 'string',
  enum: regions.map((r) => r.id),
}, null, 2) + '\n';
const target = new URL('schemas/body-region-key.schema.json', root);
if (process.argv.includes('--write')) await writeFile(target, schema);
else assert.equal(await readFile(target, 'utf8'), schema, 'Run npm run generate to synchronize the catalog schema.');
console.log('Body regions: 59 unique keys; 30 front / 29 back; persisted IDs 100–158; schema synchronized.');

// Optional read-only comparison with a checkout. CI never needs the PLS repository.
const reference = process.argv.indexOf('--pls');
if (reference !== -1) {
  const { resolve } = await import('node:path');
  const base = process.argv[reference + 1];
  const constants = await readFile(resolve(base, 'src/PLS.Api/Models/Entities/BodyPartConstants.cs'), 'utf8');
  const keys = [...constants.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(new Set(regions.map((r) => r.id)), new Set(keys));
  for (const [view, name] of [['front', 'Front'], ['back', 'Back']]) {
    const source = await readFile(resolve(base, `client-app/src/components/BodyParts${name}.tsx`), 'utf8');
    const shapes = new Map([...source.matchAll(/case '([^']+)':\s*return <(\w+) ([^>]+)\/>;/g)]
      .map((m) => [m[1], { element: m[2], attributes: Object.fromEntries([...m[3].matchAll(/(\w+)="([^"]*)"/g)]
        .filter((a) => a[1] !== 'id').map((a) => [a[1], a[2]])) }]));
    const visible = regions.filter((r) => r.view === view);
    assert.deepEqual(visible.map((r) => r.id), keys.filter((key) => shapes.has(key)));
    for (const r of visible) assert.deepEqual(r.svg, shapes.get(r.id), r.id);
    const page = await readFile(resolve(base, `client-app/src/pages/ShowBody${name}.tsx`), 'utf8');
    assert.ok(page.includes(`viewBox="${catalog.viewBoxes[view]}"`));
  }
  console.log('PLS checkout: keys, views, geometry, view boxes and initialization paint order match.');
}
