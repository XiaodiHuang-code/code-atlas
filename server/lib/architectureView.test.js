import assert from 'node:assert/strict';
import test from 'node:test';
import {
  architectureIndexNeedsRelationRefresh,
  deriveModuleGraphPositions,
  effectiveProjectMode,
  normalizeArchitectureCoverage,
  scopeDependencyGraph,
  selectModuleAnalysisPaths,
} from '../../src/lib/architectureView.js';

test('refreshes old architecture snapshots when a source is available to rescan', () => {
  assert.equal(architectureIndexNeedsRelationRefresh({
    schemaVersion: 1,
    coverage: { source: { analyzed: 10, total: 20 } },
  }), true);
  assert.equal(architectureIndexNeedsRelationRefresh({
    schemaVersion: 2,
    coverage: { relations: { scanned: 20, total: 20 } },
  }), true);
  assert.equal(architectureIndexNeedsRelationRefresh({
    schemaVersion: 3,
    coverage: { relations: { scanned: 20, total: 20 } },
  }), true);
  assert.equal(architectureIndexNeedsRelationRefresh({
    schemaVersion: 4,
    coverage: { relations: { scanned: 20, total: 20 } },
  }), true);
  assert.equal(architectureIndexNeedsRelationRefresh({
    schemaVersion: 5,
    coverage: { relations: { scanned: 20, total: 20 } },
  }), true);
  assert.equal(architectureIndexNeedsRelationRefresh({
    schemaVersion: 6,
    coverage: { relations: { scanned: 20, total: 20 } },
  }), false);
  assert.equal(architectureIndexNeedsRelationRefresh(null), false);
});

test('separates relationship scanning from deep reading coverage', () => {
  const coverage = normalizeArchitectureCoverage({
    relations: { scanned: 3393, total: 3393, ratio: 1, truncated: false },
    deepRead: { analyzed: 1500, total: 3393, ratio: 1500 / 3393, truncated: true },
    complete: true,
  }, {
    sourceFileCount: 3393,
  });

  assert.equal(coverage.relations.percent, 100);
  assert.equal(coverage.relations.completed, 3393);
  assert.equal(coverage.relationIncomplete, false);
  assert.equal(coverage.deepRead.percent, 44);
  assert.equal(coverage.deepReadIncomplete, true);
});

test('accepts local relationship counts and safely adapts legacy source coverage', () => {
  const local = normalizeArchitectureCoverage({
    relations: { analyzed: 20, total: 24, complete: false },
    deepRead: { analyzed: 8, total: 24 },
  });
  assert.equal(local.relations.completed, 20);
  assert.equal(local.relations.percent, 83);
  assert.equal(local.relationIncomplete, true);

  const legacy = normalizeArchitectureCoverage({
    source: { analyzed: 1500, total: 3393, ratio: 1500 / 3393, truncated: true },
    complete: false,
  });
  assert.equal(legacy.relations.percent, 44);
  assert.equal(legacy.relations.legacy, true);
  assert.equal(legacy.deepRead.percent, 44);
  assert.equal(legacy.deepRead.legacy, true);
  assert.equal(legacy.relationIncomplete, true);
});

test('treats every architecture graph-completeness stage as relationship coverage', () => {
  const coverage = normalizeArchitectureCoverage({
    complete: false,
    relations: { analyzed: 12, total: 12, complete: true },
    deepRead: { analyzed: 5, total: 12, complete: false },
    manifests: { parsed: 2, total: 3, ratio: 2 / 3 },
  });

  assert.equal(coverage.relationIncomplete, true);
  assert.equal(coverage.graph.percent, 67);
  assert.equal(coverage.graph.stages.manifests.completed, 2);
  assert.equal(coverage.deepReadIncomplete, true);
});

test('never rounds an incomplete relationship graph up to one hundred percent', () => {
  const coverage = normalizeArchitectureCoverage({
    complete: false,
    relations: { scanned: 3392, total: 3393, ratio: 3392 / 3393, truncated: true },
    manifests: { parsed: 40, total: 40, ratio: 1 },
    assignments: { assigned: 6302, total: 6302, ratio: 1 },
    dependencies: { assigned: 77, total: 77, ratio: 1 },
  });

  assert.equal(coverage.relations.percent, 99);
  assert.equal(coverage.graph.percent, 99);
  assert.equal(coverage.graph.incomplete, true);
});

test('derives deterministic graph positions for legacy architecture caches', () => {
  const modules = [{ id: 'app' }, { id: 'ui' }, { id: 'core' }, { id: 'idle' }];
  const positions = deriveModuleGraphPositions(modules, [
    { from: 'app', to: 'ui', weight: 2 },
    { from: 'ui', to: 'core', weight: 3 },
  ]);
  assert.equal(positions.app.primaryRole, 'entry');
  assert.deepEqual(positions.app.roles, ['entry', 'leaf']);
  assert.equal(positions.ui.primaryRole, 'hub');
  assert.equal(positions.core.primaryRole, 'foundation');
  assert.equal(positions.idle.primaryRole, 'isolated');
  assert.equal(positions.ui.totalEvidenceCount, 5);

  const cycle = deriveModuleGraphPositions([{ id: 'a' }, { id: 'b' }], [
    { from: 'a', to: 'b', weight: 1 },
    { from: 'b', to: 'a', weight: 1 },
  ]);
  assert.ok(cycle.a.roles.includes('cycle'));
  assert.ok(cycle.b.roles.includes('cycle'));
});

test('architecture mode honors an explicit override and otherwise follows the project profile', () => {
  const index = { profile: { recommendedMode: 'architecture' } };
  assert.equal(effectiveProjectMode(index, 'auto'), 'architecture');
  assert.equal(effectiveProjectMode(index, 'standard'), 'standard');
  assert.equal(effectiveProjectMode({ profile: { recommendedMode: 'standard' } }, 'architecture'), 'architecture');
});

test('module drill-down keeps only internal file edges and reports scoped coverage', () => {
  const overview = {
    files: ['packages/app/a.ts', 'packages/app/b.ts', 'packages/core/c.ts'],
    dependencies: {
      'packages/app/a.ts': ['packages/app/b.ts', 'packages/core/c.ts'],
      'packages/app/b.ts': [],
      'packages/core/c.ts': [],
    },
    externalDependencies: { 'packages/app/a.ts': ['solid-js'] },
    unresolvedImports: {},
    fileInfos: [{ path: 'packages/app/a.ts' }, { path: 'packages/app/b.ts' }],
    cycles: [],
    stats: {},
    coverage: {},
  };
  const scoped = scopeDependencyGraph(overview, {
    id: 'module:packages/app',
    name: 'app',
    root: 'packages/app',
    files: ['packages/app/a.ts', 'packages/app/b.ts', 'packages/app/README.md'],
    stats: { analyzedSourceFileCount: 2 },
  });

  assert.deepEqual(scoped.files, ['packages/app/a.ts', 'packages/app/b.ts']);
  assert.deepEqual(scoped.dependencies['packages/app/a.ts'], ['packages/app/b.ts']);
  assert.equal(scoped.stats.edgeCount, 1);
  assert.equal(scoped.coverage.analyzed, 2);
  assert.equal(scoped.coverage.total, 2);
  assert.equal(scoped.architectureScope.moduleId, 'module:packages/app');
});

test('module AI context prioritizes manifests, entrypoints, and real boundary evidence', () => {
  const module = {
    id: 'module:packages/app',
    root: 'packages/app',
    manifestPath: 'packages/app/package.json',
    entrypoints: [{ kind: 'main', targets: ['src/main.ts'] }],
    publicApi: { exports: [{ name: '.', targets: ['./src/index.ts'] }] },
    files: [
      'packages/app/src/feature.ts',
      'packages/app/src/main.ts',
      'packages/app/src/index.ts',
      'packages/app/src/boundary.ts',
      'packages/app/package.json',
      'packages/app/README.md',
      'packages/app/dist/app.min.js',
      'packages/app/pnpm-lock.yaml',
    ],
  };
  const paths = selectModuleAnalysisPaths({
    moduleEdges: [{
      from: module.id,
      to: 'module:packages/core',
      evidence: [{ fromFile: 'packages/app/src/boundary.ts', toFile: 'packages/core/src/index.ts' }],
    }],
    fileToModule: { 'packages/app/src/extra.ts': module.id },
  }, module, { maxFiles: 6 });

  assert.deepEqual(paths.slice(0, 4), [
    'packages/app/package.json',
    'packages/app/README.md',
    'packages/app/src/main.ts',
    'packages/app/src/index.ts',
  ]);
  assert.ok(paths.includes('packages/app/src/boundary.ts'));
  assert.equal(paths.some((path) => path.includes('/dist/')), false);
  assert.equal(paths.some((path) => path.endsWith('.yaml')), false);
});
