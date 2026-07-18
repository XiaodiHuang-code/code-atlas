import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDependencyGraph } from './dependencyGraph.js';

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

test('keeps external packages separate from unresolved local imports', () => {
  const files = ['src/main.js'];
  const code = [{ path: 'src/main.js', content: "import React from 'react'; import missing from './missing';" }];
  const graph = buildDependencyGraph(files, code);
  assert.deepEqual(graph.externalDependencies['src/main.js'], ['react']);
  assert.deepEqual(graph.unresolvedImports['src/main.js'], ['./missing']);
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
