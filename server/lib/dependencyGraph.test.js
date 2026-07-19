import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDependencyGraph } from './dependencyGraph.js';
import { scanDependencyFile } from '../../shared/analysis/dependencyScanner.js';

test('does not claim complete relation coverage for recognized languages without a resolver', () => {
  const csharp = scanDependencyFile('src/App.cs', 'using Company.Core;');
  const swift = scanDependencyFile('Sources/App.swift', 'import CoreKit');
  const typescript = scanDependencyFile('src/App.ts', "import './core'");

  assert.equal(csharp.truncated, true);
  assert.equal(swift.truncated, true);
  assert.equal(typescript.truncated, undefined);
});

test('resolves JavaScript, TypeScript and alias imports', () => {
  const files = ['src/App.tsx', 'src/api.ts', 'src/lib/format.ts', 'src/styles.css'];
  const code = [
    { path: 'src/App.tsx', content: "import { api } from './api'; import { format } from '@/lib/format'; import './styles.css';" },
    { path: 'src/api.ts', content: "export const api = () => import('./lib/format')" },
    { path: 'src/lib/format.ts', content: 'export const format = String' },
    { path: 'src/styles.css', content: '' },
  ];
  const graph = buildDependencyGraph(files, code);
  assert.deepEqual(graph.dependencies['src/App.tsx'], ['src/api.ts', 'src/lib/format.ts', 'src/styles.css']);
  assert.deepEqual(graph.dependencies['src/api.ts'], ['src/lib/format.ts']);
  const apiInfo = graph.fileInfos.find((file) => file.path === 'src/api.ts');
  assert.deepEqual(apiInfo.exports, ['api']);
  assert.ok(apiInfo.mainSymbols.includes('api'));
});

test('resolves JavaScript aliases from the nearest package boundary in a monorepo', () => {
  const files = [
    'package.json',
    'src/root.ts',
    'packages/app/package.json',
    'packages/app/src/App.tsx',
    'packages/app/src/lib/format.ts',
  ];
  const code = [
    { path: 'package.json', content: '{"name":"root"}' },
    { path: 'packages/app/package.json', content: '{"name":"app"}' },
    { path: 'packages/app/src/App.tsx', content: "import '@/lib/format'; import '~/lib/format';" },
    { path: 'packages/app/src/lib/format.ts', content: 'export const format = String' },
  ];

  const graph = buildDependencyGraph(files, code);

  assert.deepEqual(graph.dependencies['packages/app/src/App.tsx'], ['packages/app/src/lib/format.ts']);
  assert.equal(graph.unresolvedImports['packages/app/src/App.tsx'], undefined);
});

test('resolves tsconfig paths aliases and keeps missing alias targets unresolved', () => {
  const files = [
    'tsconfig.json',
    'apps/web/src/main.ts',
    'packages/core/src/value.ts',
  ];
  const code = [
    {
      path: 'tsconfig.json',
      content: `{
        // JSONC is valid in tsconfig files.
        "compilerOptions": {
          "baseUrl": ".",
          "paths": { "@core/*": ["packages/core/src/*",], },
        },
      }`,
    },
    { path: 'apps/web/src/main.ts', content: "import '@core/value'; import '@core/missing';" },
    { path: 'packages/core/src/value.ts', content: 'export const value = true;' },
  ];

  const graph = buildDependencyGraph(files, code);

  assert.deepEqual(graph.dependencies['apps/web/src/main.ts'], ['packages/core/src/value.ts']);
  assert.deepEqual(graph.unresolvedImports['apps/web/src/main.ts'], ['@core/missing']);
  assert.equal(graph.externalDependencies['apps/web/src/main.ts'], undefined);
  assert.equal(graph.stats.resolverDiagnostics.typeScriptAliasCount, 1);
  assert.equal(graph.stats.truncated, false);
});

test('marks relation resolution truncated when a discovered tsconfig body is unavailable', () => {
  const graph = buildDependencyGraph(
    ['tsconfig.json', 'src/main.ts'],
    [{ path: 'src/main.ts', content: "import '@core/value';" }],
  );

  assert.equal(graph.stats.resolverDiagnostics.typeScriptConfigTruncated, true);
  assert.equal(graph.stats.truncated, true);
});

test('marks TypeScript project references incomplete until build edges are modeled', () => {
  const graph = buildDependencyGraph(
    ['tsconfig.json', 'packages/a/src/index.ts', 'packages/b/src/index.ts'],
    [
      { path: 'tsconfig.json', content: '{"references":[{"path":"./packages/a"},{"path":"./packages/b"}]}' },
      { path: 'packages/a/src/index.ts', content: '' },
      { path: 'packages/b/src/index.ts', content: '' },
    ],
  );

  assert.equal(graph.stats.truncated, true);
  assert.ok(graph.stats.resolverDiagnostics.typeScriptConfigIssues.some((item) => (
    item.reason === 'project-references-not-resolved'
  )));
});

test('chooses the most specific overlapping tsconfig paths alias', () => {
  const graph = buildDependencyGraph(
    [
      'tsconfig.json',
      'src/main.ts',
      'general/special/value.ts',
      'special/value.ts',
    ],
    [
      {
        path: 'tsconfig.json',
        content: JSON.stringify({
          compilerOptions: {
            paths: {
              '@lib/*': ['general/*'],
              '@lib/special/*': ['special/*'],
            },
          },
        }),
      },
      { path: 'src/main.ts', content: "import '@lib/special/value';" },
      { path: 'general/special/value.ts', content: '' },
      { path: 'special/value.ts', content: '' },
    ],
  );

  assert.deepEqual(graph.dependencies['src/main.ts'], ['special/value.ts']);
});

test('resolves Python relative imports and reports a cycle', () => {
  const files = ['pkg/__init__.py', 'pkg/a.py', 'pkg/b.py'];
  const code = [
    { path: 'pkg/a.py', content: 'from . import b' },
    { path: 'pkg/b.py', content: 'from .a import run' },
  ];
  const graph = buildDependencyGraph(files, code);
  assert.deepEqual(graph.dependencies['pkg/a.py'], ['pkg/b.py']);
  assert.deepEqual(graph.dependencies['pkg/b.py'], ['pkg/a.py']);
  assert.equal(graph.stats.cycleCount, 1);
  assert.deepEqual(graph.cycles[0], ['pkg/a.py', 'pkg/b.py']);
});

test('finds cycles iteratively without overflowing on a 15000-file dependency chain', () => {
  const fileCount = 15_000;
  const files = Array.from({ length: fileCount }, (_, index) => `src/f${index}.js`);
  const dependencyScans = files.map((filePath, index) => ({
    path: filePath,
    imports: index + 1 < fileCount
      ? [{ kind: 'module', specifier: `./f${index + 1}` }]
      : [],
  }));

  const graph = buildDependencyGraph(files, [], { dependencyScans });

  assert.equal(graph.stats.analyzedFileCount, fileCount);
  assert.equal(graph.stats.edgeCount, fileCount - 1);
  assert.equal(graph.stats.cycleCount, 0);
});

test('iterative cycle detection preserves strongly connected components', () => {
  const files = ['a.js', 'b.js', 'c.js', 'd.js', 'e.js'];
  const dependencyScans = [
    { path: 'a.js', imports: [{ kind: 'module', specifier: './b' }] },
    { path: 'b.js', imports: [{ kind: 'module', specifier: './c' }] },
    { path: 'c.js', imports: [{ kind: 'module', specifier: './a' }] },
    { path: 'd.js', imports: [{ kind: 'module', specifier: './e' }] },
    { path: 'e.js', imports: [{ kind: 'module', specifier: './d' }] },
  ];

  const graph = buildDependencyGraph(files, [], { dependencyScans });

  assert.deepEqual(graph.cycles, [
    ['a.js', 'b.js', 'c.js'],
    ['d.js', 'e.js'],
  ]);
});

test('keeps external packages separate from unresolved local imports', () => {
  const files = ['src/main.js'];
  const code = [{ path: 'src/main.js', content: "import React from 'react'; import missing from './missing';" }];
  const graph = buildDependencyGraph(files, code);
  assert.deepEqual(graph.externalDependencies['src/main.js'], ['react']);
  assert.deepEqual(graph.unresolvedImports['src/main.js'], ['./missing']);
});

test('resolves Go directories and Java suffix imports with indexed lookup', () => {
  const files = [
    'go.mod',
    'cmd/main.go',
    'pkg/service/z.go',
    'pkg/service/a.go',
    'pkg/service/a_test.go',
    'apps/main/src/main/java/app/Main.java',
    'a/src/main/java/com/acme/api/Client.java',
    'b/src/main/java/org/acme/api/Client.java',
  ];
  const code = [{ path: 'go.mod', content: 'module example.com/atlas\n' }];
  const dependencyScans = [
    {
      path: 'cmd/main.go',
      imports: [{ kind: 'go', specifier: 'example.com/atlas/pkg/service' }],
    },
    {
      path: 'apps/main/src/main/java/app/Main.java',
      imports: [{ kind: 'java', specifier: 'api.Client' }],
    },
  ];

  const graph = buildDependencyGraph(files, code, { dependencyScans });

  assert.deepEqual(graph.dependencies['cmd/main.go'], ['pkg/service/a.go']);
  assert.deepEqual(
    graph.dependencies['apps/main/src/main/java/app/Main.java'],
    ['a/src/main/java/com/acme/api/Client.java'],
  );
});

test('keeps unresolved imports local for Go module paths and Node imports aliases', () => {
  const files = ['go.mod', 'cmd/main.go', 'src/main.ts'];
  const code = [{ path: 'go.mod', content: 'module example.com/acme\n' }];
  const dependencyScans = [
    {
      path: 'cmd/main.go',
      imports: [
        { kind: 'go', specifier: 'example.com/acme/missing' },
        { kind: 'go', specifier: 'github.com/external/pkg' },
      ],
    },
    {
      path: 'src/main.ts',
      imports: [
        { kind: 'module', specifier: '#core/missing' },
        { kind: 'module', specifier: 'react' },
      ],
    },
  ];

  const graph = buildDependencyGraph(files, code, { dependencyScans });

  assert.deepEqual(graph.unresolvedImports['cmd/main.go'], ['example.com/acme/missing']);
  assert.deepEqual(graph.externalDependencies['cmd/main.go'], ['github.com/external/pkg']);
  assert.deepEqual(graph.unresolvedImports['src/main.ts'], ['#core/missing']);
  assert.deepEqual(graph.externalDependencies['src/main.ts'], ['react']);
});

test('resolves nested Rust crate roots and reports missing local use paths', () => {
  const files = [
    'crates/core/Cargo.toml',
    'crates/core/src/lib.rs',
    'crates/core/src/service.rs',
    'crates/core/src/api/mod.rs',
  ];
  const code = [{ path: 'crates/core/Cargo.toml', content: '[package]\nname = "core"\n' }];
  const dependencyScans = [
    {
      path: 'crates/core/src/lib.rs',
      imports: [
        { kind: 'rust-use', specifier: 'crate::service::Service' },
        { kind: 'rust-use', specifier: 'crate::missing::Thing' },
        { kind: 'rust-use', specifier: 'serde::Serialize' },
      ],
    },
    {
      path: 'crates/core/src/api/mod.rs',
      imports: [{ kind: 'rust-use', specifier: 'super::service::Service' }],
    },
  ];

  const graph = buildDependencyGraph(files, code, { dependencyScans });

  assert.deepEqual(graph.dependencies['crates/core/src/lib.rs'], ['crates/core/src/service.rs']);
  assert.deepEqual(graph.unresolvedImports['crates/core/src/lib.rs'], ['crate::missing::Thing']);
  assert.deepEqual(graph.externalDependencies['crates/core/src/lib.rs'], ['serde::Serialize']);
  assert.deepEqual(graph.dependencies['crates/core/src/api/mod.rs'], ['crates/core/src/service.rs']);
});

test('resolves Java static imports and marks package wildcards as incomplete', () => {
  const staticScan = scanDependencyFile(
    'app/src/main/java/app/Main.java',
    'import static com.acme.Util.VALUE;\nimport static com.acme.Util.*;',
  );
  const wildcardScan = scanDependencyFile(
    'app/src/main/java/app/Wildcard.java',
    'import com.acme.*;',
  );

  assert.deepEqual(staticScan.imports, [
    { kind: 'java-static', specifier: 'com.acme.Util' },
  ]);
  assert.equal(staticScan.truncated, undefined);
  assert.deepEqual(wildcardScan.imports, [
    { kind: 'java-package-wildcard', specifier: 'com.acme' },
  ]);
  assert.equal(wildcardScan.truncated, true);

  const graph = buildDependencyGraph(
    [
      'app/src/main/java/app/Main.java',
      'lib/src/main/java/com/acme/Util.java',
    ],
    [],
    { dependencyScans: [staticScan] },
  );
  assert.deepEqual(
    graph.dependencies['app/src/main/java/app/Main.java'],
    ['lib/src/main/java/com/acme/Util.java'],
  );
});

test('distinguishes quoted C includes and system includes', () => {
  const scan = scanDependencyFile(
    'src/main.cpp',
    '#include "local.h"\n#include <vector>',
  );
  assert.deepEqual(scan.imports, [
    { kind: 'include-local', specifier: 'local.h' },
    { kind: 'include-system', specifier: 'vector' },
  ]);
  assert.equal(scan.truncated, undefined);

  const graph = buildDependencyGraph(
    ['src/main.cpp', 'src/local.h'],
    [],
    { dependencyScans: [scan] },
  );
  assert.deepEqual(graph.dependencies['src/main.cpp'], ['src/local.h']);
  assert.deepEqual(graph.externalDependencies['src/main.cpp'], ['vector']);
});

test('distinguishes relative style modules from package modules', () => {
  const scan = scanDependencyFile(
    'styles/main.scss',
    '@use "./tokens";\n@use "sass:math";\n@import "tailwindcss";',
  );
  assert.deepEqual(scan.imports, [
    { kind: 'style-relative', specifier: './tokens' },
    { kind: 'style-package', specifier: 'sass:math' },
    { kind: 'style-package', specifier: 'tailwindcss' },
  ]);
  assert.equal(scan.truncated, undefined);

  const graph = buildDependencyGraph(
    ['styles/main.scss', 'styles/_tokens.scss'],
    [],
    { dependencyScans: [scan] },
  );
  assert.deepEqual(graph.dependencies['styles/main.scss'], ['styles/_tokens.scss']);
  assert.deepEqual(graph.externalDependencies['styles/main.scss'], ['sass:math', 'tailwindcss']);
});

test('marks obvious dynamic or incomplete dependency syntax as truncated', () => {
  const cases = [
    ['src/dynamic.js', 'const module = require(target);'],
    ['src/dynamic.py', 'module = importlib.import_module(name)'],
    ['src/broken.cpp', '#include HEADER_FILE'],
    ['styles/dynamic.scss', '@use $theme;'],
    ['src/wildcard.java', 'import com.acme.*;'],
    ['src/grouped.rs', 'use crate::{first::One, second::Two};'],
    ['lua/dynamic.lua', 'local module = require(module_name)'],
    ['notebooks/broken.ipynb', '{'],
  ];
  for (const [filePath, content] of cases) {
    assert.equal(scanDependencyFile(filePath, content).truncated, true, filePath);
  }
});

test('indexed Go and Java resolution stays bounded for thousands of imports', () => {
  const count = 2_500;
  const goTargets = Array.from({ length: count }, (_, index) => `pkg/p${index}/impl.go`);
  const goImporters = Array.from({ length: count }, (_, index) => `cmd/c${index}/main.go`);
  const javaTargets = Array.from(
    { length: count },
    (_, index) => `modules/m${index}/src/main/java/com/acme/m${index}/Target.java`,
  );
  const javaImporters = Array.from(
    { length: count },
    (_, index) => `apps/a${index}/src/main/java/app/a${index}/Main.java`,
  );
  const files = [...goTargets, ...goImporters, ...javaTargets, ...javaImporters, 'go.mod'];
  const dependencyScans = [
    ...goImporters.map((filePath, index) => ({
      path: filePath,
      imports: [{ kind: 'go', specifier: `example.com/atlas/pkg/p${index}` }],
    })),
    ...javaImporters.map((filePath, index) => ({
      path: filePath,
      imports: [{ kind: 'java', specifier: `m${index}.Target` }],
    })),
  ];

  const graph = buildDependencyGraph(
    files,
    [{ path: 'go.mod', content: 'module example.com/atlas\n' }],
    { dependencyScans },
  );

  assert.equal(graph.stats.edgeCount, count * 2);
  assert.deepEqual(graph.dependencies['cmd/c2499/main.go'], ['pkg/p2499/impl.go']);
  assert.deepEqual(
    graph.dependencies['apps/a2499/src/main/java/app/a2499/Main.java'],
    ['modules/m2499/src/main/java/com/acme/m2499/Target.java'],
  );
});

test('uses compact scans for edges without treating scan-only files as deeply read', () => {
  const graph = buildDependencyGraph(
    ['src/deep.ts', 'src/scanned.ts'],
    [{ path: 'src/deep.ts', content: 'export const value = 1' }],
    {
      dependencyScans: [{
        path: 'src/scanned.ts',
        imports: [{ kind: 'module', specifier: './deep' }],
      }],
    },
  );

  assert.deepEqual(graph.dependencies['src/scanned.ts'], ['src/deep.ts']);
  assert.equal(graph.stats.analyzedFileCount, 2);
  assert.deepEqual(graph.fileInfos.map((file) => file.path), ['src/deep.ts']);
});

test('resolves a named Python submodule instead of the package initializer', () => {
  const files = ['pkg/__init__.py', 'pkg/sub/__init__.py', 'pkg/sub/module.py', 'pkg/use.py'];
  const code = [
    { path: 'pkg/sub/__init__.py', content: 'from . import module' },
    { path: 'pkg/sub/module.py', content: '' },
    { path: 'pkg/use.py', content: 'from .sub import module' },
  ];
  const graph = buildDependencyGraph(files, code);
  assert.deepEqual(graph.dependencies['pkg/sub/__init__.py'], ['pkg/sub/module.py']);
  assert.deepEqual(graph.dependencies['pkg/use.py'], ['pkg/sub/module.py']);
  assert.equal(graph.stats.unresolvedCount, 0);
});

test('includes Shell, YAML and Notebook files when they reference real project files', () => {
  const notebook = JSON.stringify({
    cells: [{ cell_type: 'code', source: ['%run ../src/train.py\n', '!bash ../scripts/prepare.sh\n'] }],
  });
  const files = [
    'scripts/train.sh', 'scripts/prepare.sh', 'src/train.py',
    'configs/train.yaml', 'notebooks/experiment.ipynb',
  ];
  const code = [
    { path: 'scripts/train.sh', content: 'python src/train.py --config configs/train.yaml' },
    { path: 'scripts/prepare.sh', content: '# prepare data' },
    { path: 'src/train.py', content: 'def train():\n    pass' },
    { path: 'configs/train.yaml', content: 'entrypoint: ../scripts/train.sh' },
    { path: 'notebooks/experiment.ipynb', content: notebook },
  ];
  const graph = buildDependencyGraph(files, code);

  assert.deepEqual(graph.dependencies['scripts/train.sh'], ['configs/train.yaml', 'src/train.py']);
  assert.deepEqual(graph.dependencies['configs/train.yaml'], ['scripts/train.sh']);
  assert.deepEqual(graph.dependencies['notebooks/experiment.ipynb'], ['scripts/prepare.sh', 'src/train.py']);
  assert.equal(graph.stats.languages.Shell, 2);
  assert.equal(graph.stats.languages.YAML, 1);
  assert.equal(graph.stats.languages.Notebook, 1);
});

test('resolves Neovim-style Lua module imports under the lua directory', () => {
  const files = [
    'lua/code-atlas/init.lua',
    'lua/code-atlas/commands.lua',
    'lua/code-atlas/core/graph.lua',
    'playground/run.sh',
  ];
  const code = [
    {
      path: 'lua/code-atlas/init.lua',
      content: 'local commands = require("code-atlas.commands")\nreturn commands',
    },
    {
      path: 'lua/code-atlas/commands.lua',
      content: 'local graph = require("code-atlas.core.graph")\nreturn graph',
    },
    {
      path: 'lua/code-atlas/core/graph.lua',
      content: 'local M = {}\nfunction M.build() return {} end\nreturn M',
    },
    { path: 'playground/run.sh', content: '#!/usr/bin/env sh' },
  ];

  const graph = buildDependencyGraph(files, code);

  assert.deepEqual(graph.dependencies['lua/code-atlas/init.lua'], ['lua/code-atlas/commands.lua']);
  assert.deepEqual(graph.dependencies['lua/code-atlas/commands.lua'], ['lua/code-atlas/core/graph.lua']);
  assert.equal(graph.stats.languages.Lua, 3);
  assert.equal(graph.stats.unresolvedCount, 0);
  assert.ok(graph.fileInfos.find((file) => file.path === 'lua/code-atlas/core/graph.lua')?.functions.includes('build'));
});
