import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeModulePositions, buildArchitectureIndex } from './architecture.js';

function packageFile(path, value) {
  return { path, content: JSON.stringify(value) };
}

test('discovers workspace packages, assigns files to the deepest manifest, and aggregates dependency evidence', () => {
  const allFiles = [
    'package.json',
    'scripts/release.ts',
    'packages/app/package.json',
    'packages/app/src/index.ts',
    'packages/app/plugins/formatter/package.json',
    'packages/app/plugins/formatter/src/index.ts',
    'packages/core/package.json',
    'packages/core/src/index.ts',
  ];
  const codeFiles = [
    packageFile('package.json', { private: true, workspaces: ['packages/*', 'packages/console/*'] }),
    packageFile('packages/app/package.json', {
      name: '@atlas/app',
      dependencies: { '@atlas/core': 'workspace:*' },
      devDependencies: { '@atlas/formatter': 'workspace:*' },
    }),
    { path: 'packages/app/src/index.ts', content: "import core from '@atlas/core'; import format from '@atlas/core/format';" },
    packageFile('packages/app/plugins/formatter/package.json', { name: '@atlas/formatter' }),
    { path: 'packages/app/plugins/formatter/src/index.ts', content: 'export const format = String' },
    packageFile('packages/core/package.json', { name: '@atlas/core' }),
    { path: 'packages/core/src/index.ts', content: 'export default {}' },
    { path: 'scripts/release.ts', content: 'export const release = true' },
  ];
  const dependencyGraph = {
    files: [
      'packages/app/plugins/formatter/src/index.ts',
      'packages/app/src/index.ts',
      'packages/core/src/index.ts',
      'scripts/release.ts',
    ],
    dependencies: {
      'packages/app/src/index.ts': ['packages/core/src/index.ts'],
      'packages/app/plugins/formatter/src/index.ts': [],
      'packages/core/src/index.ts': [],
      'scripts/release.ts': [],
    },
    externalDependencies: {
      'packages/app/src/index.ts': ['@atlas/core', '@atlas/core/format'],
    },
    unresolvedImports: {},
    stats: { truncated: false },
  };

  const index = buildArchitectureIndex(allFiles, codeFiles, dependencyGraph);

  assert.equal(index.schemaVersion, 6);
  assert.equal(index.fileToModule['packages/app/src/index.ts'], 'module:packages/app');
  assert.equal(
    index.fileToModule['packages/app/plugins/formatter/src/index.ts'],
    'module:packages/app/plugins/formatter',
  );
  assert.equal(index.fileToModule['packages/core/src/index.ts'], 'module:packages/core');
  assert.equal(index.fileToModule['scripts/release.ts'], 'module:.');

  const app = index.modules.find((module) => module.id === 'module:packages/app');
  const formatter = index.modules.find((module) => module.id === 'module:packages/app/plugins/formatter');
  assert.deepEqual(app.workspace, {
    member: true,
    ownerId: 'module:.',
    pattern: 'packages/*',
    patterns: [],
  });
  assert.equal(app.kind, 'workspace-package');
  assert.equal(formatter.kind, 'package');
  assert.equal(formatter.workspace.member, false);
  assert.deepEqual(app.position.roles, ['entry']);
  assert.deepEqual(app.position.outgoingModuleIds, [
    'module:packages/app/plugins/formatter',
    'module:packages/core',
  ]);
  assert.equal(app.position.outDegree, 2);

  const appToCore = index.moduleEdges.find((edge) => (
    edge.from === 'module:packages/app' && edge.to === 'module:packages/core'
  ));
  assert.deepEqual(appToCore.types, ['file-import', 'runtime', 'workspace-import']);
  assert.deepEqual(appToCore.counts, { manifest: 1, file: 1, workspaceImport: 2 });
  assert.equal(appToCore.evidenceCount, 4);
  assert.ok(appToCore.evidence.some((item) => item.kind === 'manifest-dependency' && item.section === 'dependencies'));
  assert.ok(appToCore.evidence.some((item) => item.kind === 'file-dependency'));
  assert.ok(appToCore.evidence.some((item) => item.kind === 'workspace-import' && item.specifier === '@atlas/core/format'));

  const appToFormatter = index.moduleEdges.find((edge) => edge.to === 'module:packages/app/plugins/formatter');
  assert.deepEqual(appToFormatter.types, ['development']);
  assert.equal(appToFormatter.confidence, 1);
  assert.equal(index.coverage.complete, true);
});

test('normalizes package exports, conditional targets, bins, and conventional entrypoints', () => {
  const manifest = {
    name: '@atlas/cli',
    exports: {
      '.': { types: './src/index.ts', import: './dist/index.js' },
      './feature': ['./dist/feature.js', { types: './src/feature.ts' }],
    },
    bin: { atlas: './bin/atlas.js', 'atlas-admin': './bin/admin.js' },
    main: './dist/index.cjs',
    module: './dist/index.js',
    types: './src/index.ts',
  };
  const index = buildArchitectureIndex(
    ['package.json', 'src/index.ts', 'src/feature.ts', 'bin/atlas.js', 'bin/admin.js'],
    [packageFile('package.json', manifest), { path: 'src/index.ts', content: '' }, { path: 'src/feature.ts', content: '' }],
    { files: ['src/feature.ts', 'src/index.ts'], dependencies: {}, stats: {} },
  );
  const root = index.modules[0];

  assert.deepEqual(root.publicApi.exports, [
    { name: '.', targets: ['./dist/index.js', './src/index.ts'] },
    { name: './feature', targets: ['./dist/feature.js', './src/feature.ts'] },
  ]);
  assert.deepEqual(root.publicApi.bins, [
    { name: 'atlas', path: './bin/atlas.js' },
    { name: 'atlas-admin', path: './bin/admin.js' },
  ]);
  assert.ok(root.entrypoints.some((entry) => entry.kind === 'export' && entry.name === './feature'));
  assert.ok(root.entrypoints.some((entry) => entry.kind === 'bin' && entry.name === 'atlas'));
  assert.ok(root.entrypoints.some((entry) => entry.kind === 'main' && entry.targets[0] === './dist/index.cjs'));
});

test('falls back to bounded directory modules when no manifest exists', () => {
  const files = [
    'README.md',
    'scripts/build.sh',
    'src/index.ts',
    'src/api/client.ts',
    'src/ui/Button.tsx',
  ];
  const dependencyGraph = {
    files: ['scripts/build.sh', 'src/api/client.ts', 'src/index.ts', 'src/ui/Button.tsx'],
    dependencies: {
      'scripts/build.sh': [],
      'src/api/client.ts': [],
      'src/index.ts': ['src/api/client.ts'],
      'src/ui/Button.tsx': ['src/api/client.ts'],
    },
    externalDependencies: {},
    unresolvedImports: {},
    stats: {},
  };
  const index = buildArchitectureIndex(
    files,
    dependencyGraph.files.map((path) => ({ path, content: '' })),
    dependencyGraph,
  );

  assert.deepEqual(index.modules.map((module) => module.root), ['.', 'scripts', 'src', 'src/api', 'src/ui']);
  assert.ok(index.modules.every((module) => module.kind === 'directory'));
  assert.equal(index.fileToModule['src/ui/Button.tsx'], 'module:src/ui');
  assert.equal(index.fileToModule['src/index.ts'], 'module:src');
  assert.equal(index.fileToModule['README.md'], 'module:.');
  assert.ok(index.moduleEdges.some((edge) => edge.from === 'module:src/ui' && edge.to === 'module:src/api'));
  assert.equal(index.modules.find((module) => module.id === 'module:src/ui').boundary.confidence, 0.55);
});

test('reports missing and invalid manifests without losing their package boundaries', () => {
  const index = buildArchitectureIndex(
    ['package.json', 'src/main.ts', 'packages/a/package.json', 'packages/a/src/index.ts'],
    [
      { path: 'package.json', content: '{ invalid json' },
      { path: 'src/main.ts', content: '' },
      { path: 'packages/a/src/index.ts', content: '' },
    ],
    {
      files: ['packages/a/src/index.ts', 'src/main.ts'],
      dependencies: {},
      stats: { truncated: true },
    },
  );

  assert.equal(index.fileToModule['src/main.ts'], 'module:.');
  assert.equal(index.fileToModule['packages/a/src/index.ts'], 'module:packages/a');
  assert.equal(index.modules.find((module) => module.id === 'module:.').manifestStatus, 'invalid');
  assert.equal(index.modules.find((module) => module.id === 'module:packages/a').manifestStatus, 'missing');
  assert.deepEqual(index.coverage.manifests, {
    parsed: 0,
    total: 2,
    ratio: 0,
    invalid: 1,
    missingContent: 1,
    skippedByResourceLimit: 0,
  });
  assert.equal(index.coverage.complete, false);
  assert.equal(index.profile.largeProject, false);
  assert.equal(index.profile.recommendedMode, 'standard');
  assert.ok(!index.profile.largeProjectReasons.some((reason) => reason.code === 'truncated-analysis'));
  assert.equal(index.diagnostics.invalidManifests[0].path, 'package.json');
  assert.deepEqual(index.diagnostics.missingManifestContents, ['packages/a/package.json']);
});

test('separates complete relationship scanning from sampled deep reading', () => {
  const files = [
    'packages/app/package.json',
    'packages/app/src/index.ts',
    'packages/core/package.json',
    'packages/core/src/index.ts',
  ];
  const code = [
    packageFile('packages/app/package.json', { name: '@atlas/app' }),
    packageFile('packages/core/package.json', { name: '@atlas/core' }),
    { path: 'packages/app/src/index.ts', content: "import core from '../../core/src/index'" },
  ];
  const graph = {
    files: ['packages/app/src/index.ts', 'packages/core/src/index.ts'],
    dependencies: {
      'packages/app/src/index.ts': ['packages/core/src/index.ts'],
      'packages/core/src/index.ts': [],
    },
    externalDependencies: {},
    unresolvedImports: {},
    stats: { truncated: false },
  };

  const index = buildArchitectureIndex(files, code, graph, {
    relationScannedFiles: graph.files,
    relationScanTruncated: false,
    deepReadTruncated: true,
  });

  assert.deepEqual(index.coverage.relations, {
    scanned: 2,
    total: 2,
    ratio: 1,
    truncated: false,
    missingSample: [],
  });
  assert.deepEqual(index.coverage.deepRead, {
    analyzed: 1,
    total: 2,
    ratio: 0.5,
    truncated: true,
    missingSample: ['packages/core/src/index.ts'],
  });
  assert.deepEqual(index.coverage.source, index.coverage.deepRead);
  assert.equal(index.coverage.complete, true);
  assert.equal(index.profile.relationScannedSourceFileCount, 2);
  assert.equal(index.profile.analyzedSourceFileCount, 1);
  assert.equal(index.profile.truncated, false);
  assert.equal(
    index.modules.find((module) => module.id === 'module:packages/core').stats.relationScannedSourceFileCount,
    1,
  );
});

test('does not report a complete relation map when a local import is unresolved', () => {
  const file = 'src/main.ts';
  const index = buildArchitectureIndex(
    [file],
    [{ path: file, content: "import value from './missing';" }],
    {
      files: [file],
      dependencies: { [file]: [] },
      externalDependencies: {},
      unresolvedImports: { [file]: ['./missing'] },
      stats: { truncated: false },
    },
    { relationScannedFiles: [file], relationScanTruncated: false },
  );

  assert.equal(index.coverage.relations.ratio, 1);
  assert.deepEqual(index.coverage.dependencies, {
    assigned: 0,
    resolved: 0,
    unresolved: 1,
    unresolvedImports: 1,
    unresolvedWorkspaceDependencies: 0,
    total: 1,
    ratio: 0,
  });
  assert.equal(index.coverage.complete, false);
  assert.equal(index.profile.unresolvedImportCount, 1);
});

test('bounds modules and module edges while exposing honest resource truncation', () => {
  const manifests = [
    packageFile('packages/a/package.json', { name: 'a' }),
    packageFile('packages/b/package.json', { name: 'b' }),
    packageFile('packages/c/package.json', { name: 'c' }),
  ];
  const moduleLimited = buildArchitectureIndex(
    manifests.map((file) => file.path),
    manifests,
    { files: [], dependencies: {}, externalDependencies: {}, unresolvedImports: {}, stats: {} },
    { resourceLimits: { modules: 2 } },
  );

  assert.equal(moduleLimited.modules.length, 2);
  assert.ok(moduleLimited.modules.some((module) => module.overflow));
  assert.equal(moduleLimited.diagnostics.resourceLimits.moduleLimitExceeded, true);
  assert.equal(moduleLimited.profile.resourceTruncated, true);
  assert.equal(moduleLimited.coverage.complete, false);

  const edgeLimited = buildArchitectureIndex(
    ['package.json', ...manifests.map((file) => file.path)],
    [
      packageFile('package.json', { name: 'root', dependencies: { a: '*', b: '*', c: '*' } }),
      ...manifests,
    ],
    { files: [], dependencies: {}, externalDependencies: {}, unresolvedImports: {}, stats: {} },
    { resourceLimits: { moduleEdges: 1 } },
  );

  assert.equal(edgeLimited.moduleEdges.length, 1);
  assert.equal(edgeLimited.diagnostics.resourceLimits.moduleEdgesExceeded, true);
  assert.equal(edgeLimited.coverage.complete, false);
});

test('preserves manifests first and reports an incomplete inventory when the file budget is reached', () => {
  const files = ['packages/a/package.json', 'src/main.ts', 'zz-notes/readme.md'];
  const index = buildArchitectureIndex(
    files,
    [
      packageFile('packages/a/package.json', { name: 'a' }),
      { path: 'src/main.ts', content: 'export const main = true' },
    ],
    {
      files: ['src/main.ts'],
      dependencies: { 'src/main.ts': [] },
      externalDependencies: {},
      unresolvedImports: {},
      stats: { truncated: false },
    },
    {
      relationScannedFiles: ['src/main.ts'],
      resourceLimits: { files: 2 },
    },
  );

  assert.equal(index.profile.fileCount, 3);
  assert.equal(index.profile.selectedFileCount, 2);
  assert.equal(index.profile.fileInventoryTruncated, true);
  assert.equal(index.coverage.assignments.total, 3);
  assert.equal(index.coverage.assignments.assigned, 2);
  assert.equal(index.coverage.manifests.ratio, 1);
  assert.equal(index.coverage.complete, false);
  assert.equal(index.diagnostics.resourceLimits.fileLimitExceeded, true);
  assert.equal(index.diagnostics.resourceLimits.omittedFileCount, 1);
  assert.ok(index.modules.some((module) => module.manifestPath === 'packages/a/package.json'));
});

test('bounds workspace brace expansion and marks the architecture index incomplete', () => {
  const explosivePattern = Array.from({ length: 25 }, () => '{a,b}').join('');
  const index = buildArchitectureIndex(
    ['package.json', 'packages/a/package.json'],
    [
      packageFile('package.json', { private: true, workspaces: [explosivePattern] }),
      packageFile('packages/a/package.json', { name: 'a' }),
    ],
    { files: [], dependencies: {}, externalDependencies: {}, unresolvedImports: {}, stats: {} },
  );

  assert.equal(index.profile.resourceTruncated, true);
  assert.equal(index.coverage.complete, false);
  assert.equal(index.diagnostics.resourceLimits.manifestStructureTruncatedCount, 1);
});

test('bounds workspace membership checks across the whole architecture index', () => {
  const index = buildArchitectureIndex(
    ['package.json', 'packages/a/package.json'],
    [
      packageFile('package.json', { private: true, workspaces: ['never-match', 'packages/*'] }),
      packageFile('packages/a/package.json', { name: 'a' }),
    ],
    { files: [], dependencies: {}, externalDependencies: {}, unresolvedImports: {}, stats: {} },
    { resourceLimits: { workspaceMatchChecks: 1 } },
  );

  assert.equal(index.diagnostics.resourceLimits.workspaceMatchChecks, 1);
  assert.equal(index.diagnostics.resourceLimits.workspaceMatchChecksExceeded, true);
  assert.equal(index.profile.resourceTruncated, true);
  assert.equal(index.coverage.complete, false);
});

test('bounds manifest bins and their duplicated entrypoint representation', () => {
  const index = buildArchitectureIndex(
    ['package.json'],
    [packageFile('package.json', {
      name: 'cli',
      bin: { a: './a.js', b: './b.js', c: './c.js' },
    })],
    { files: [], dependencies: {}, externalDependencies: {}, unresolvedImports: {}, stats: {} },
    { resourceLimits: { manifestBins: 1 } },
  );
  const root = index.modules.find((module) => module.id === 'module:.');

  assert.equal(root.publicApi.bins.length, 1);
  assert.equal(root.entrypoints.filter((entry) => entry.kind === 'bin').length, 1);
  assert.equal(index.diagnostics.resourceLimits.manifestBinsExceeded, true);
  assert.equal(index.diagnostics.resourceLimits.droppedManifestBins, 2);
  assert.equal(index.profile.resourceTruncated, true);
  assert.equal(index.coverage.complete, false);
});

test('bounds manifest export targets across public API and entrypoints', () => {
  const index = buildArchitectureIndex(
    ['package.json'],
    [packageFile('package.json', {
      name: 'library',
      exports: {
        '.': ['./dist/a.js', './dist/b.js'],
        './feature': './dist/feature.js',
      },
    })],
    { files: [], dependencies: {}, externalDependencies: {}, unresolvedImports: {}, stats: {} },
    { resourceLimits: { manifestExportTargets: 1 } },
  );
  const root = index.modules.find((module) => module.id === 'module:.');
  const publicTargetCount = root.publicApi.exports.reduce((sum, item) => sum + item.targets.length, 0);
  const entrypointTargetCount = root.entrypoints
    .filter((entry) => entry.kind === 'export')
    .reduce((sum, item) => sum + item.targets.length, 0);

  assert.equal(publicTargetCount, 1);
  assert.equal(entrypointTargetCount, 1);
  assert.equal(index.diagnostics.resourceLimits.manifestExportsExceeded, true);
  assert.ok(index.diagnostics.resourceLimits.droppedManifestExportTargetsLowerBound >= 1);
  assert.equal(index.profile.resourceTruncated, true);
  assert.equal(index.coverage.complete, false);
});

test('does not guess an internal edge for duplicate package names', () => {
  const files = [
    'package.json', 'src/main.ts',
    'packages/a/package.json', 'packages/a/index.ts',
    'packages/b/package.json', 'packages/b/index.ts',
  ];
  const code = [
    packageFile('package.json', { name: 'root', dependencies: { duplicate: '*' } }),
    packageFile('packages/a/package.json', { name: 'duplicate' }),
    packageFile('packages/b/package.json', { name: 'duplicate' }),
    { path: 'src/main.ts', content: "import value from 'duplicate'" },
    { path: 'packages/a/index.ts', content: '' },
    { path: 'packages/b/index.ts', content: '' },
  ];
  const index = buildArchitectureIndex(files, code, {
    files: ['packages/a/index.ts', 'packages/b/index.ts', 'src/main.ts'],
    dependencies: {},
    externalDependencies: { 'src/main.ts': ['duplicate'] },
    stats: {},
  });

  assert.equal(index.moduleEdges.length, 0);
  assert.deepEqual(index.diagnostics.duplicatePackageNames, [{
    name: 'duplicate',
    moduleIds: ['module:packages/a', 'module:packages/b'],
  }]);
  const rootExternal = index.modules.find((module) => module.id === 'module:.').externalDependencies;
  assert.deepEqual(rootExternal, [{
    name: 'duplicate',
    declaredTypes: ['runtime'],
    manifestEvidenceCount: 1,
    importEvidenceCount: 1,
    sampleFiles: ['src/main.ts'],
  }]);
  assert.equal(index.coverage.complete, false);
  assert.equal(index.profile.duplicatePackageNameCount, 1);
});

test('builds Go module boundaries and promotes cross-module imports into module edges', () => {
  const files = [
    'services/a/go.mod', 'services/a/main.go',
    'services/b/go.mod', 'services/b/pkg/value.go',
  ];
  const index = buildArchitectureIndex(
    files,
    [
      { path: 'services/a/go.mod', content: 'module example.com/a\n\nrequire example.com/b v0.0.0' },
      { path: 'services/a/main.go', content: 'package main\nimport "example.com/b/pkg"' },
      { path: 'services/b/go.mod', content: 'module example.com/b' },
      { path: 'services/b/pkg/value.go', content: 'package pkg' },
    ],
    {
      files: ['services/a/main.go', 'services/b/pkg/value.go'],
      dependencies: {},
      externalDependencies: { 'services/a/main.go': ['example.com/b/pkg'] },
      unresolvedImports: {},
      stats: { truncated: false },
    },
    { relationScannedFiles: ['services/a/main.go', 'services/b/pkg/value.go'] },
  );

  assert.equal(index.modules.find((module) => module.id === 'module:services/a').kind, 'go-module');
  assert.equal(index.modules.find((module) => module.id === 'module:services/b').packageName, 'example.com/b');
  assert.ok(index.moduleEdges.some((edge) => (
    edge.from === 'module:services/a'
      && edge.to === 'module:services/b'
      && edge.types.includes('workspace-import')
  )));
  assert.equal(index.coverage.complete, true);
});

test('maps local Go replace directives onto the replacement module', () => {
  const files = [
    'services/a/go.mod', 'services/a/main.go',
    'services/b/go.mod', 'services/b/pkg/value.go',
  ];
  const index = buildArchitectureIndex(
    files,
    [
      {
        path: 'services/a/go.mod',
        content: [
          'module example.com/a',
          'require example.com/original v0.0.0',
          'replace example.com/original => ../b',
        ].join('\n'),
      },
      { path: 'services/a/main.go', content: 'package main\nimport "example.com/original/pkg"' },
      { path: 'services/b/go.mod', content: 'module example.com/b' },
      { path: 'services/b/pkg/value.go', content: 'package pkg' },
    ],
    {
      files: ['services/a/main.go', 'services/b/pkg/value.go'],
      dependencies: {},
      externalDependencies: { 'services/a/main.go': ['example.com/original/pkg'] },
      unresolvedImports: {},
      stats: { truncated: false },
    },
    { relationScannedFiles: ['services/a/main.go', 'services/b/pkg/value.go'] },
  );

  const edge = index.moduleEdges.find((item) => (
    item.from === 'module:services/a' && item.to === 'module:services/b'
  ));
  assert.ok(edge);
  assert.ok(edge.types.includes('workspace-import'));
  assert.ok(edge.evidence.some((item) => item.replacementPath === '../b'));
  assert.equal(index.coverage.complete, true);
});

test('marks unsupported module manifests and missing workspace protocol targets incomplete', () => {
  const unsupported = buildArchitectureIndex(
    ['crates/a/Cargo.toml', 'crates/a/src/lib.rs'],
    [{ path: 'crates/a/Cargo.toml', content: '[package]\nname = "a"' }, { path: 'crates/a/src/lib.rs', content: '' }],
    { files: ['crates/a/src/lib.rs'], dependencies: {}, externalDependencies: {}, unresolvedImports: {}, stats: {} },
  );
  assert.equal(unsupported.profile.unsupportedModuleManifestCount, 1);
  assert.equal(unsupported.coverage.complete, false);

  const unsupportedCmake = buildArchitectureIndex(
    [
      'services/a/CMakeLists.txt', 'services/a/main.cpp',
      'libs/b/CMakeLists.txt', 'libs/b/value.cpp',
    ],
    [
      { path: 'services/a/CMakeLists.txt', content: 'add_subdirectory(../../libs/b)' },
      { path: 'services/a/main.cpp', content: '' },
      { path: 'libs/b/CMakeLists.txt', content: 'add_library(b value.cpp)' },
      { path: 'libs/b/value.cpp', content: '' },
    ],
    {
      files: ['services/a/main.cpp', 'libs/b/value.cpp'],
      dependencies: {},
      externalDependencies: {},
      unresolvedImports: {},
      stats: {},
    },
    { relationScannedFiles: ['services/a/main.cpp', 'libs/b/value.cpp'] },
  );
  assert.equal(unsupportedCmake.profile.unsupportedModuleManifestCount, 2);
  assert.deepEqual(
    unsupportedCmake.diagnostics.unsupportedModuleManifests,
    ['libs/b/CMakeLists.txt', 'services/a/CMakeLists.txt'],
  );
  assert.equal(unsupportedCmake.coverage.complete, false);

  const missingWorkspace = buildArchitectureIndex(
    ['package.json', 'src/main.ts'],
    [
      packageFile('package.json', { name: 'app', dependencies: { '@demo/core': 'workspace:*' } }),
      { path: 'src/main.ts', content: "import '@demo/core';" },
    ],
    {
      files: ['src/main.ts'],
      dependencies: {},
      externalDependencies: { 'src/main.ts': ['@demo/core'] },
      unresolvedImports: {},
      stats: {},
    },
  );
  assert.equal(missingWorkspace.coverage.dependencies.unresolvedWorkspaceDependencies, 1);
  assert.equal(missingWorkspace.coverage.complete, false);
});

test('recommends architecture mode at the inclusive thirty-two-module boundary', () => {
  const manifests = Array.from({ length: 32 }, (_, index) => `packages/p${index}/package.json`);
  const index = buildArchitectureIndex(
    manifests,
    manifests.map((manifestPath, index) => packageFile(manifestPath, { name: `p${index}` })),
    { files: [], dependencies: {}, stats: {} },
  );

  assert.equal(index.profile.moduleCount, 32);
  assert.equal(index.profile.recommendedMode, 'architecture');
  assert.ok(index.profile.largeProjectReasons.some((reason) => reason.code === 'module-count'));
});

test('produces byte-for-byte stable JSON for reordered inputs', () => {
  const files = ['package.json', 'packages/a/package.json', 'packages/a/index.ts', 'src/index.ts'];
  const code = [
    packageFile('package.json', { workspaces: ['packages/*'], dependencies: { '@atlas/a': 'workspace:*' } }),
    packageFile('packages/a/package.json', { name: '@atlas/a', exports: './index.ts' }),
    { path: 'packages/a/index.ts', content: 'export default 1' },
    { path: 'src/index.ts', content: "import value from '@atlas/a'" },
  ];
  const graph = {
    files: ['src/index.ts', 'packages/a/index.ts'],
    dependencies: { 'src/index.ts': ['packages/a/index.ts'], 'packages/a/index.ts': [] },
    externalDependencies: { 'src/index.ts': ['@atlas/a'] },
    unresolvedImports: {},
    stats: {},
  };
  const reversedGraph = {
    ...graph,
    files: [...graph.files].reverse(),
    dependencies: { 'packages/a/index.ts': [], 'src/index.ts': ['packages/a/index.ts'] },
  };

  const first = buildArchitectureIndex(files, code, graph);
  const second = buildArchitectureIndex([...files].reverse(), [...code].reverse(), reversedGraph);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test('classifies deterministic module positions and aggregates directional evidence', () => {
  const positions = analyzeModulePositions(
    ['module:d', 'module:c', 'module:b', 'module:a'],
    [
      {
        from: 'module:b',
        to: 'module:c',
        evidenceCount: 3,
        counts: { manifest: 1, file: 1, workspaceImport: 1 },
      },
      {
        from: 'module:a',
        to: 'module:b',
        evidenceCount: 2,
        counts: { manifest: 1, file: 1, workspaceImport: 0 },
      },
    ],
  );

  assert.deepEqual(positions['module:a'], {
    primaryRole: 'entry',
    roles: ['entry', 'leaf'],
    inDegree: 0,
    outDegree: 1,
    totalDegree: 1,
    incomingModuleIds: [],
    outgoingModuleIds: ['module:b'],
    incomingEvidenceCount: 0,
    outgoingEvidenceCount: 2,
    totalEvidenceCount: 2,
    referenceEvidenceCount: { incoming: 0, outgoing: 1, total: 1 },
    evidenceCounts: {
      incoming: { manifest: 0, file: 0, workspaceImport: 0 },
      outgoing: { manifest: 1, file: 1, workspaceImport: 0 },
      total: { manifest: 1, file: 1, workspaceImport: 0 },
    },
    cycle: { member: false, size: 0, moduleIds: [] },
  });
  assert.equal(positions['module:b'].primaryRole, 'hub');
  assert.deepEqual(positions['module:b'].roles, ['hub']);
  assert.deepEqual(positions['module:b'].evidenceCounts.total, {
    manifest: 2,
    file: 2,
    workspaceImport: 1,
  });
  assert.deepEqual(positions['module:c'].roles, ['foundation', 'leaf']);
  assert.deepEqual(positions['module:d'].roles, ['isolated']);
});

test('marks strongly connected components and self-loops as cycles', () => {
  const positions = analyzeModulePositions(
    ['module:c', 'module:b', 'module:a', 'module:self'],
    [
      { from: 'module:c', to: 'module:a', evidenceCount: 1, counts: {} },
      { from: 'module:b', to: 'module:a', evidenceCount: 1, counts: {} },
      { from: 'module:a', to: 'module:b', evidenceCount: 1, counts: {} },
      { from: 'module:self', to: 'module:self', evidenceCount: 1, counts: { file: 1 } },
    ],
  );

  assert.deepEqual(positions['module:a'].roles, ['hub', 'cycle']);
  assert.deepEqual(positions['module:a'].cycle, {
    member: true,
    size: 2,
    moduleIds: ['module:a', 'module:b'],
  });
  assert.deepEqual(positions['module:b'].cycle, positions['module:a'].cycle);
  assert.deepEqual(positions['module:c'].roles, ['entry', 'leaf']);
  assert.deepEqual(positions['module:self'].roles, ['hub', 'cycle']);
  assert.deepEqual(positions['module:self'].cycle, {
    member: true,
    size: 1,
    moduleIds: ['module:self'],
  });
});

test('bounds repeated cycle-member samples for a large strongly connected component', () => {
  const moduleIds = Array.from({ length: 40 }, (_, index) => `module:${String(index).padStart(2, '0')}`);
  const edges = moduleIds.map((from, index) => ({
    from,
    to: moduleIds[(index + 1) % moduleIds.length],
    evidenceCount: 1,
    counts: { file: 1 },
  }));
  const positions = analyzeModulePositions(moduleIds, edges);

  assert.equal(positions[moduleIds[0]].cycle.size, 40);
  assert.equal(positions[moduleIds[0]].cycle.moduleIds.length, 32);
  assert.equal(positions[moduleIds[0]].cycle.truncated, true);
});

test('module position output is stable for reordered nodes and edges and ignores unknown endpoints', () => {
  const edges = [
    { from: 'module:a', to: 'module:b', evidenceCount: 2, counts: { file: 2 } },
    { from: 'module:b', to: 'module:c', evidenceCount: 1, counts: { manifest: 1 } },
    { from: 'module:unknown', to: 'module:a', evidenceCount: 99, counts: { file: 99 } },
  ];
  const first = analyzeModulePositions(['module:a', 'module:b', 'module:c'], edges);
  const second = analyzeModulePositions(['module:c', 'module:a', 'module:b'], [...edges].reverse());

  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.deepEqual(analyzeModulePositions([], edges), {});
});
