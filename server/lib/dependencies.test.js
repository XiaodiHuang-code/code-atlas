import test from 'node:test';
import assert from 'node:assert/strict';
import { filterModuleSymbolFiles, parseModuleScope } from './dependencies.js';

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
