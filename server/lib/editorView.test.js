import test from 'node:test';
import assert from 'node:assert/strict';
import { viewAfterPrerequisites } from '../../src/lib/editorView.js';

test('returns to code when prerequisites were opened from code even if a notebook exists', () => {
  assert.equal(viewAfterPrerequisites('code', true), 'code');
});

test('returns to notebook only when prerequisites were opened from notebook', () => {
  assert.equal(viewAfterPrerequisites('notebook', true), 'notebook');
  assert.equal(viewAfterPrerequisites('notebook', false), 'code');
});
