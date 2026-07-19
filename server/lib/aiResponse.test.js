import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAICallOptions } from './aiResponse.js';

test('passes an explicit per-analysis model through the shared AI adapter', () => {
  assert.deepEqual(buildAICallOptions({
    model: 'feature-default',
    modelOverride: 'analysis-model',
    temperature: 0.2,
    maxTokens: 500,
  }), {
    model: 'feature-default',
    modelOverride: 'analysis-model',
    temperature: 0.2,
    maxTokens: 500,
    signal: undefined,
    dataOnly: false,
    codexWorkingDirectory: undefined,
  });
});
