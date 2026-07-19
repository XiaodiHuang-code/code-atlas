import assert from 'node:assert/strict';
import test from 'node:test';
import { effectiveProjectMode, scopeDependencyGraph } from '../../src/lib/architectureView.js';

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
