import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendAnalysisHistory,
  createAnalysisRecord,
  normalizeAnalysisHistory,
} from '../../src/lib/analysisHistory.js';

test('analysis history keeps multiple models and newest versions first', () => {
  const low = createAnalysisRecord({ summary: 'low' }, {
    id: 'low', provider: 'codex', model: 'small', createdAt: '2026-01-01T00:00:00.000Z',
  });
  const high = createAnalysisRecord({ summary: 'high' }, {
    id: 'high', provider: 'codex', model: 'large', createdAt: '2026-01-02T00:00:00.000Z',
  });
  const history = normalizeAnalysisHistory(appendAnalysisHistory([low], high));
  assert.deepEqual(history.map((record) => record.model), ['large', 'small']);
});

test('legacy single analysis remains visible as the first history entry', () => {
  const legacy = { path: 'src/main.js', summary: 'legacy result' };
  const history = normalizeAnalysisHistory([], legacy, {
    id: 'legacy-file', model: 'unknown-model', createdAt: '2025-01-01T00:00:00.000Z',
  });
  assert.equal(history.length, 1);
  assert.equal(history[0].analysis.summary, 'legacy result');
  assert.equal(history[0].legacy, true);
});

test('reanalyzing with the same model appends a version instead of replacing it', () => {
  const first = createAnalysisRecord({ summary: 'first pass' }, {
    id: 'first', provider: 'codex', model: 'large', createdAt: '2026-01-01T00:00:00.000Z',
  });
  const second = createAnalysisRecord({ summary: 'second pass' }, {
    id: 'second', provider: 'codex', model: 'large', createdAt: '2026-01-02T00:00:00.000Z',
  });
  const history = appendAnalysisHistory(appendAnalysisHistory([], first), second);
  assert.deepEqual(history.map((record) => record.analysis.summary), ['second pass', 'first pass']);
});

test('legacy analyses without a timestamp are not mislabeled as newly generated', () => {
  const [legacy] = normalizeAnalysisHistory([], { summary: 'old result' }, { id: 'old' });
  assert.equal(legacy.createdAt, '');
});

test('legacy history records receive stable ids across repeated normalization', () => {
  const history = [{ summary: 'raw legacy result' }, { analysis: { summary: 'wrapped legacy result' } }];
  const first = normalizeAnalysisHistory(history).map((record) => record.id);
  const second = normalizeAnalysisHistory(history).map((record) => record.id);
  assert.deepEqual(first, second);
});
