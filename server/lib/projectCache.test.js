import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getProjectCacheAnalysisMetadata,
  isProjectSnapshotCompatible,
  PROJECT_SNAPSHOT_SCHEMA_VERSION,
  projectCacheKeyForRepo,
} from '../../src/lib/projectCache.js';

test('project snapshots reject stale schemas and analysis-mode mismatches', () => {
  const architecture = {
    snapshotSchemaVersion: PROJECT_SNAPSHOT_SCHEMA_VERSION,
    repoData: { analysisMode: 'architecture' },
  };
  assert.equal(isProjectSnapshotCompatible(architecture, { analysisMode: 'architecture' }), true);
  assert.equal(isProjectSnapshotCompatible(architecture, { analysisMode: 'standard' }), false);
  assert.equal(isProjectSnapshotCompatible({ ...architecture, snapshotSchemaVersion: 3 }), false);
});

test('project snapshot mode can come from the dependency overview', () => {
  const snapshot = {
    snapshotSchemaVersion: PROJECT_SNAPSHOT_SCHEMA_VERSION,
    repoData: {},
    fileOverviewData: { analysisMode: 'standard' },
  };
  assert.equal(isProjectSnapshotCompatible(snapshot, { analysisMode: 'standard' }), true);
  assert.equal(isProjectSnapshotCompatible(snapshot), true);
});

test('GitHub project cache keys keep requested analysis modes separate', () => {
  const repo = { full_name: 'Owner/Project' };
  assert.equal(projectCacheKeyForRepo(repo, 'standard'), 'github:owner/project:standard');
  assert.equal(projectCacheKeyForRepo(repo, 'architecture'), 'github:owner/project:architecture');
  assert.equal(projectCacheKeyForRepo(repo, 'auto'), 'github:owner/project:auto');
  assert.equal(projectCacheKeyForRepo(repo), 'github:owner/project:auto');
});

test('project cache metadata exposes actual mode and requested preference for legacy records', () => {
  const explicit = getProjectCacheAnalysisMetadata({
    analysisMode: 'architecture',
    analysisPreference: 'auto',
    snapshot: {},
  });
  assert.deepEqual(explicit, { mode: 'architecture', preference: 'auto' });

  const legacyStandard = getProjectCacheAnalysisMetadata({
    snapshot: {
      selectedRepo: { analysisPreference: 'standard' },
      repoData: {},
      fileOverviewData: {},
    },
  });
  assert.deepEqual(legacyStandard, { mode: 'standard', preference: 'standard' });

  const legacyAuto = getProjectCacheAnalysisMetadata({
    snapshot: {
      selectedRepo: { analysisPreference: 'auto' },
      repoData: {
        architectureIndex: { profile: { recommendedMode: 'architecture' } },
      },
    },
  });
  assert.deepEqual(legacyAuto, { mode: 'architecture', preference: 'auto' });
});
