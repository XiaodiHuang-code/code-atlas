import test from 'node:test';
import assert from 'node:assert/strict';
import { showGitHubImport, showProjectLoading } from '../../src/lib/navigationState.js';

test('local project analysis owns the loading surface instead of opening GitHub import', () => {
  const state = {
    showHomePage: false,
    selectedRepo: null,
    localImportStatus: 'loading',
    loading: true,
  };

  assert.equal(showGitHubImport(state), false);
  assert.equal(showProjectLoading(state), true);
});

test('GitHub import remains visible when no local import is active', () => {
  const state = {
    showHomePage: false,
    selectedRepo: null,
    localImportStatus: 'idle',
    loading: false,
  };

  assert.equal(showGitHubImport(state), true);
  assert.equal(showProjectLoading(state), false);
});

test('a failed local import does not redirect to GitHub import', () => {
  const state = {
    showHomePage: false,
    selectedRepo: null,
    localImportStatus: 'error',
    loading: false,
  };

  assert.equal(showGitHubImport(state), false);
  assert.equal(showProjectLoading(state), false);
});
