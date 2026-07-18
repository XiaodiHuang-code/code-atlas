import test from 'node:test';
import assert from 'node:assert/strict';
import { filterModelCatalog } from '../../src/lib/modelCatalog.js';

test('an empty model query keeps the complete provider catalog', () => {
  const models = Array.from({ length: 8 }, (_, index) => ({
    id: `account-model-${index + 1}`,
    label: `Account Model ${index + 1}`,
    hidden: index === 7,
  }));

  assert.equal(filterModelCatalog(models, '').length, 8);
  assert.equal(filterModelCatalog(models, '   ').length, 8);
});

test('model catalog search matches both ids and display labels', () => {
  const models = [
    { id: 'gpt-fast', label: 'Fast Model' },
    { id: 'vendor/deep', label: 'Reasoning Model' },
  ];

  assert.deepEqual(filterModelCatalog(models, 'vendor').map((model) => model.id), ['vendor/deep']);
  assert.deepEqual(filterModelCatalog(models, 'fast model').map((model) => model.id), ['gpt-fast']);
});
