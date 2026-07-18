import test from 'node:test';
import assert from 'node:assert/strict';
import {
  modelEndpoint,
  normalizeCodexModels,
  normalizeRemoteModels,
  providerHeaders,
} from './modelDiscovery.js';

test('normalizes common remote model-list payload shapes without adding a fixed catalog', () => {
  assert.deepEqual(normalizeRemoteModels({ data: [{ id: 'vendor/a', owned_by: 'vendor' }, { id: 'vendor/a' }] }), [{
    id: 'vendor/a', label: 'vendor/a', description: '', ownedBy: 'vendor', created: undefined,
  }]);
  assert.deepEqual(normalizeRemoteModels({ models: ['relay/fast', { name: 'relay/deep', label: 'Deep' }] }).map((item) => item.id), ['relay/fast', 'relay/deep']);
});

test('preserves Codex account capabilities returned by app-server', () => {
  const models = normalizeCodexModels({ data: [{
    model: 'account-model',
    displayName: 'Account Model',
    isDefault: true,
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'ultra' }],
    defaultReasoningEffort: 'low',
  }] });
  assert.equal(models[0].id, 'account-model');
  assert.equal(models[0].isDefault, true);
  assert.deepEqual(models[0].supportedReasoningEfforts, ['low', 'ultra']);
});

test('builds vendor model endpoints and configurable authentication headers', () => {
  assert.equal(modelEndpoint('https://relay.example/v1/', '/models'), 'https://relay.example/v1/models');
  assert.deepEqual(providerHeaders({ apiKey: 'secret', apiKeyHeader: 'X-API-Key', apiKeyPrefix: '' }), {
    'X-API-Key': 'secret', Accept: 'application/json', 'Content-Type': 'application/json',
  });
});
