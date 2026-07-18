import test from 'node:test';
import assert from 'node:assert/strict';
import { getProjectSummaryMetrics } from '../../src/lib/projectSummary.js';

test('uses dependency coverage for a local project', () => {
  assert.deepEqual(getProjectSummaryMetrics({
    selectedRepo: { isLocal: true },
    repoData: {
      allFiles: ['src/main.js', 'README.md'],
      dependencyGraph: { stats: { analyzedFileCount: 1 } },
    },
  }), { source: 'local', files: 2, analyzed: 1 });
});

test('uses the completed GitHub dependency analysis instead of its description', () => {
  assert.deepEqual(getProjectSummaryMetrics({
    selectedRepo: { isLocal: false, description: 'Repository description' },
    repoData: { allFiles: ['src/main.js', 'src/lib.js', 'logo.png'] },
    fileOverviewData: { stats: { analyzedFileCount: 2 } },
  }), { source: 'github', files: 3, analyzed: 2 });
});

test('reports pending coverage before GitHub dependency analysis finishes', () => {
  assert.deepEqual(getProjectSummaryMetrics({
    selectedRepo: { isLocal: false },
    repoData: { allFiles: ['src/main.js'] },
    fileOverviewData: { loading: true },
  }), { source: 'github', files: 1, analyzed: null });
});
