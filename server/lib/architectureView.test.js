import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveModuleGraphPositions,
  effectiveProjectMode,
  scopeDependencyGraph,
  selectModuleAnalysisPaths,
} from '../../src/lib/architectureView.js';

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
