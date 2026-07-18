import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOverviewBatches, normalizeOverviewFiles } from './fileOverview.js';

test('normalizes file overview input while preserving code and architecture context', () => {
  const files = normalizeOverviewFiles([{
    path: 'src/app.js',
    content: 'export function start() {}',
    functions: ['start', 'start'],
    mainSymbols: ['start'],
    upstream: ['src/index.js'],
    downstream: ['src/config.js'],
  }]);
  assert.equal(files.length, 1);
  assert.deepEqual(files[0].functions, ['start']);
  assert.deepEqual(files[0].exports, ['start']);
  assert.match(files[0].content, /export function start/);
});

test('splits large AI file maps into bounded batches without dropping nodes', () => {
  const files = normalizeOverviewFiles(Array.from({ length: 81 }, (_, index) => ({
    path: `src/file-${index}.js`,
    content: 'export const value = 1;',
  })));
  const batches = buildOverviewBatches(files);
  assert.equal(batches.flat().length, 81);
  assert.ok(batches.every((batch) => batch.length <= 40));
});
