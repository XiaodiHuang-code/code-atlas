import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isProjectSnapshotCompatible,
  PROJECT_SNAPSHOT_SCHEMA_VERSION,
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
