import test from 'node:test';
import assert from 'node:assert/strict';
import { selectCoreFiles, validateCoreFiles } from './coreFiles.js';

test('heuristic core selection favors entry and architecture files over examples', () => {
  const files = [
    'examples/demo.py',
    'tests/test_model.py',
    'starVLA/training/train_starvla.py',
    'starVLA/model/framework/base_framework.py',
    'starVLA/model/modules/vlm/QWen3.py',
    'deployment/model_server/server_policy.py',
    'starVLA/model/tools.py',
  ];
  const selected = selectCoreFiles(files, 4);
  assert.equal(selected.length, 4);
  assert.ok(selected.includes('starVLA/training/train_starvla.py'));
  assert.ok(selected.includes('starVLA/model/framework/base_framework.py'));
  assert.ok(selected.includes('deployment/model_server/server_policy.py'));
  assert.ok(!selected.includes('examples/demo.py'));
});

test('AI-selected core files are deduplicated and restricted to repository source files', () => {
  const available = ['src/main.ts', 'src/service.ts'];
  assert.deepEqual(
    validateCoreFiles(['src/main.ts', '../secret', 'src/main.ts', 'README.md'], available),
    ['src/main.ts'],
  );
});
