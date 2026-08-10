import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCollectedDependencyGraphs,
  dependencyGraphCacheKey,
  filterModuleSymbolFiles,
  parseModuleScope,
  MAX_GRAPH_INVENTORY_FILES,
  selectGraphInventory,
  shouldCacheDependencyResult,
  summarizeRelationScans,
} from './dependencies.js';

test('keeps a dot root as an explicit module scope', () => {
  assert.deepEqual(parseModuleScope({ moduleRoot: '.' }), {
    requested: true,
    root: '',
  });
});

test('distinguishes project analysis from nested module analysis', () => {
  assert.deepEqual(parseModuleScope({}), { requested: false, root: '' });
  assert.deepEqual(parseModuleScope({ moduleRoot: 'packages/app/' }), {
    requested: true,
    root: 'packages/app',
  });
  assert.throws(() => parseModuleScope({ moduleRoot: '../outside' }), /模块路径不正确/);
});

test('module call trees exclude source owned by nested package boundaries', () => {
  const codeFiles = [
    { path: 'src/root.ts', content: 'root()' },
    { path: 'packages/a/src/index.ts', content: 'nested()' },
    { path: 'package.json', content: '{}' },
  ];
  const architectureIndex = {
    fileToModule: {
      'src/root.ts': 'module:.',
      'packages/a/src/index.ts': 'module:packages/a',
      'package.json': 'module:.',
    },
  };

  assert.deepEqual(
    filterModuleSymbolFiles(codeFiles, architectureIndex, 'module:.').map((file) => file.path),
    ['src/root.ts'],
  );
});

test('keeps the deep file graph sampled while relation scans cover unselected source', () => {
  const allFiles = [
    'packages/a/src/index.ts',
    'packages/b/src/index.ts',
  ];
  const { graph, relationGraph } = buildCollectedDependencyGraphs({
    allFiles,
    codeFiles: [{ path: 'packages/a/src/index.ts', content: 'export const value = 1' }],
    dependencyScans: [
      { path: 'packages/a/src/index.ts', imports: [] },
      {
        path: 'packages/b/src/index.ts',
        imports: [{ kind: 'module', specifier: '../../a/src/index' }],
      },
    ],
    truncated: true,
    relationTruncated: false,
  });

  assert.equal(graph.stats.analyzedFileCount, 1);
  assert.equal(graph.stats.truncated, true);
  assert.deepEqual(graph.dependencies['packages/b/src/index.ts'], []);
  assert.equal(relationGraph.stats.analyzedFileCount, 2);
  assert.equal(relationGraph.stats.truncated, false);
  assert.deepEqual(relationGraph.dependencies['packages/b/src/index.ts'], ['packages/a/src/index.ts']);
});

test('relation graph falls back to retained bodies for missing or truncated scans', () => {
  const allFiles = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
  const { relationGraph } = buildCollectedDependencyGraphs({
    allFiles,
    codeFiles: [
      { path: 'src/a.ts', content: "import './b'" },
      { path: 'src/b.ts', content: "import './a'" },
      { path: 'src/c.ts', content: "import './a'" },
    ],
    dependencyScans: [
      { path: 'src/a.ts', imports: [] },
      { path: 'src/b.ts', imports: [], truncated: true },
    ],
    truncated: false,
    relationTruncated: true,
  });

  assert.deepEqual(relationGraph.dependencies['src/a.ts'], []);
  assert.deepEqual(relationGraph.dependencies['src/b.ts'], ['src/a.ts']);
  assert.deepEqual(relationGraph.dependencies['src/c.ts'], ['src/a.ts']);
});

test('marks relation coverage incomplete when the project scan budget rejects files', () => {
  const summary = summarizeRelationScans(
    ['src/a.js', 'src/b.js', 'src/c.js'],
    [{ path: 'src/a.js', imports: [] }, { path: 'src/b.js', imports: [] }],
    {
      relationBudget: {
        exceeded: true,
        reason: 'bytes',
        files: 2,
        imports: 0,
        bytes: 100,
      },
    },
  );

  assert.equal(summary.relationTruncated, true);
  assert.deepEqual(summary.relationScannedFiles, ['src/a.js', 'src/b.js']);
  assert.deepEqual(summary.relationMissingFiles, ['src/c.js']);
});

test('dependency cache keys bind the deep-read budget and v21 large-project schema', () => {
  const input = {
    ref: 'main',
    pushedAt: '2026-07-19T00:00:00Z',
    scopeKey: 'project',
    analysisPreference: 'architecture',
  };
  const defaultBudget = dependencyGraphCacheKey({ ...input, maxFiles: 1500 });
  const raisedBudget = dependencyGraphCacheKey({ ...input, maxFiles: 4000 });

  assert.notEqual(defaultBudget, raisedBudget);
  assert.match(defaultBudget, /max-files-1500:scanner-static-imports-v3:v21-large-project-mode$/);
  assert.match(raisedBudget, /max-files-4000:scanner-static-imports-v3:v21-large-project-mode$/);
});

test('retries transient raw fallbacks but caches deterministic partial archive results', () => {
  assert.equal(shouldCacheDependencyResult({ mode: 'archive', relationTruncated: false }), true);
  assert.equal(shouldCacheDependencyResult({ mode: 'module+raw', relationTruncated: false }), true);
  assert.equal(shouldCacheDependencyResult({ mode: 'module+raw', selectedFetchComplete: false }), false);
  assert.equal(shouldCacheDependencyResult({ mode: 'tree+raw', relationTruncated: false }), false);
  assert.equal(shouldCacheDependencyResult({ mode: 'archive', relationTruncated: true }), true);
});

test('bounds graph inventory without losing detected totals or scan evidence', () => {
  const blobs = Array.from({ length: MAX_GRAPH_INVENTORY_FILES + 10 }, (_, index) => ({
    path: `assets/file-${String(index).padStart(5, '0')}.txt`,
  }));
  const evidencePath = 'src/z-evidence.ts';
  const manifestPath = 'packages/z/package.json';
  blobs.push({ path: evidencePath });
  blobs.push({ path: manifestPath });
  const inventory = selectGraphInventory({
    blobs,
    dependencyScans: [{ path: evidencePath, imports: [] }],
    codeFiles: [],
    manifests: [{ path: manifestPath }],
    sourceEntries: [{ path: evidencePath }],
  });

  assert.equal(inventory.files.length, MAX_GRAPH_INVENTORY_FILES);
  assert.equal(inventory.detectedFileCount, MAX_GRAPH_INVENTORY_FILES + 12);
  assert.equal(inventory.truncated, true);
  assert.deepEqual(inventory.files.slice(0, 2), [manifestPath, evidencePath]);
});
