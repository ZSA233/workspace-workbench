import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

test('a worker fingerprints nested runtime modules once per generation and ignores unrelated files', async (ctx) => {
  const root = mkdtempSync(join(tmpdir(), 'wb-build-id-'));
  ctx.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path: string, text = '') => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const module = join(root, 'shared/build-id.mjs');
  for (const path of [
    'shared/extensions/fixture/index.ts',
    'server/backend/extensions/registry.ts',
    'server/io/context.ts',
    'server/bounded-map.ts',
    'server/event-loop-metrics.ts',
    'server/html-preview-location.ts',
    'server/integration-experiment.mjs',
    'server/projects.ts',
  ])
    write(path);
  copyFileSync(new URL('../shared/build-id.mjs', import.meta.url), module);
  let generation = 0;
  const start = () => import(pathToFileURL(module).href + '?generation=' + ++generation);
  const first = await start(),
    original = first.backendBuildId();
  write('server/backend/extensions/registry.ts', 'changed');
  assert.equal(first.backendBuildId(), original);
  const changed = (await start()).backendBuildId();
  assert.notEqual(changed, original);
  write('shared/extensions/fixture/index.ts', 'changed');
  const next = (await start()).backendBuildId();
  assert.notEqual(next, changed);
  write('server/backend/notes.md', 'unrelated');
  write('server/backend/node_modules/example/index.mjs', 'external');
  assert.equal((await start()).backendBuildId(), next);
});
