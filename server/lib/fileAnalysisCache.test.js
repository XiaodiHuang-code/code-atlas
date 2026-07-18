import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cachedAnalysisForLanguage,
  migrateLegacyAnalysisCache,
  storeAnalysisForLanguage,
} from '../../src/lib/fileAnalysisCache.js';

const files = ['src/a.js', 'src/b.js'];
const zh = files.map((path) => ({ path, summary: '中文 ' + path }));
const en = files.map((path) => ({ path, summary: 'English ' + path }));

test('stores file analysis independently by language and restores it in file order', () => {
  let overview = storeAnalysisForLanguage({ files }, 'zh', zh);
  overview = storeAnalysisForLanguage(overview, 'en', en);
  assert.deepEqual(cachedAnalysisForLanguage(overview, 'zh', files), zh);
  assert.deepEqual(cachedAnalysisForLanguage(overview, 'en', files), en);
});

test('requires a complete per-file cache before treating a language as cached', () => {
  const overview = storeAnalysisForLanguage({ files }, 'zh', zh.slice(0, 1));
  assert.equal(cachedAnalysisForLanguage(overview, 'zh', files), null);
});

test('migrates legacy descriptions into the language encoded by their version', () => {
  const migrated = migrateLegacyAnalysisCache({
    files,
    descriptions: en,
    aiDescriptionVersion: 'v3:en',
  });
  assert.deepEqual(cachedAnalysisForLanguage(migrated, 'en', files), en);
});
