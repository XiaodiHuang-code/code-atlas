import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REVIEW_SCHEMA_VERSION,
  addReviewSession,
  cancelReviewSession,
  createReviewSession,
  finalizeReviewSession,
  getReviewSessionStats,
  interruptRunningReviewSessions,
  latestSessionForFile,
  migrateReviewState,
  updateReviewSessionTarget,
} from '../../src/lib/reviewSessions.js';
import {
  createReviewThreadsFromFindings,
  hashFileContent,
  mergeAIReviewThreads,
  reviewFindingKey,
} from '../../src/lib/reviewThreads.js';

const CREATED_AT = '2026-07-19T01:00:00.000Z';
const UPDATED_AT = '2026-07-19T01:05:00.000Z';

function sessionWithTargets(targets, overrides = {}) {
  return createReviewSession({
    id: overrides.id || 'session-1',
    scope: overrides.scope || 'project',
    language: 'en',
    targets,
    createdAt: CREATED_AT,
    ...overrides,
  });
}

test('creates a session with explicit immutable targets and removes duplicate ranges', () => {
  const session = sessionWithTargets([
    { filePath: './src/a.js', fileContent: 'const a = 1;' },
    { filePath: 'src/a.js', fileContent: 'ignored duplicate' },
    {
      filePath: 'src/a.js', scope: 'selection', startLine: 3, endLine: 5,
      selectedCode: 'selected();', fileContent: 'whole file',
    },
  ]);

  assert.equal(session.id, 'session-1');
  assert.equal(session.status, 'running');
  assert.equal(session.startedAt, CREATED_AT);
  assert.equal(session.targets.length, 2);
  assert.equal(session.targets[0].filePath, 'src/a.js');
  assert.equal(session.targets[0].sourceHash, hashFileContent('const a = 1;'));
  assert.equal(session.targets[0].fileContent, undefined);
  assert.deepEqual(
    [session.targets[1].scope, session.targets[1].startLine, session.targets[1].endLine],
    ['selection', 3, 5],
  );
});

test('adding a session is immutable and a duplicate id cannot replace history', () => {
  const first = sessionWithTargets([{ filePath: 'src/a.js' }]);
  const added = addReviewSession([], first);
  const duplicate = addReviewSession(added, {
    id: first.id,
    targets: [{ filePath: 'src/replacement.js' }],
    createdAt: UPDATED_AT,
  });

  assert.equal(added.length, 1);
  assert.equal(duplicate, added);
  assert.equal(duplicate[0].targets[0].filePath, 'src/a.js');
});

test('target updates only runtime result fields and completed targets cannot be overwritten', () => {
  const session = sessionWithTargets([{
    id: 'target-a', filePath: 'src/a.js', fileContent: 'original();',
  }]);
  const running = updateReviewSessionTarget([session], 'session-1', 'target-a', {
    status: 'running', sourceHash: 'forged', filePath: 'src/forged.js',
  }, { updatedAt: CREATED_AT });
  const completed = updateReviewSessionTarget(running, 'session-1', 'target-a', {
    status: 'completed', summary: 'One issue.', findingCount: 1,
    threadIds: ['thread-1', 'thread-1'],
    resultSnapshot: { summary: 'One issue.', findings: [{ title: 'Finding' }] },
    provider: 'codex', model: 'gpt-review',
  }, { updatedAt: UPDATED_AT });
  const attemptedOverwrite = updateReviewSessionTarget(completed, 'session-1', 'target-a', {
    status: 'failed', summary: 'Overwritten', findingCount: 99,
  }, { updatedAt: '2026-07-19T02:00:00.000Z' });

  const target = completed[0].targets[0];
  assert.equal(target.filePath, 'src/a.js');
  assert.equal(target.sourceHash, hashFileContent('original();'));
  assert.equal(target.status, 'completed');
  assert.equal(target.summary, 'One issue.');
  assert.equal(target.findingCount, 1);
  assert.deepEqual(target.threadIds, ['thread-1']);
  assert.equal(target.resultSnapshot.findings[0].title, 'Finding');
  assert.equal(completed[0].provider, 'codex');
  assert.equal(completed[0].model, 'gpt-review');
  assert.equal(attemptedOverwrite, completed);
});

test('session audit metadata reports mixed models while preserving target-level values', () => {
  const session = sessionWithTargets([
    { filePath: 'src/a.js' },
    { filePath: 'src/b.js' },
  ]);
  const first = updateReviewSessionTarget([session], 'session-1', 'src/a.js', {
    status: 'completed', provider: 'codex', model: 'gpt-a',
  }, { updatedAt: UPDATED_AT });
  const second = updateReviewSessionTarget(first, 'session-1', 'src/b.js', {
    status: 'completed', provider: 'codex', model: 'gpt-b',
  }, { updatedAt: '2026-07-19T01:06:00.000Z' });

  assert.equal(second[0].provider, 'codex');
  assert.equal(second[0].model, 'mixed');
  assert.equal(second[0].targets[0].model, 'gpt-a');
  assert.equal(second[0].targets[1].model, 'gpt-b');
});

test('finalization derives completed, partial, failed, and interrupted outcomes', () => {
  const base = sessionWithTargets([
    { id: 'a', filePath: 'src/a.js' },
    { id: 'b', filePath: 'src/b.js' },
  ]);
  const oneComplete = updateReviewSessionTarget([base], 'session-1', 'a', {
    status: 'completed', findingCount: 2,
  }, { updatedAt: CREATED_AT });
  const partial = finalizeReviewSession(oneComplete, 'session-1', { completedAt: UPDATED_AT });
  assert.equal(partial[0].status, 'partial');
  assert.equal(partial[0].targets[1].status, 'interrupted');

  const completedTargets = updateReviewSessionTarget(
    updateReviewSessionTarget([base], 'session-1', 'a', { status: 'completed' }, { updatedAt: CREATED_AT }),
    'session-1', 'b', { status: 'completed' }, { updatedAt: UPDATED_AT },
  );
  assert.equal(finalizeReviewSession(completedTargets, 'session-1', { completedAt: UPDATED_AT })[0].status, 'completed');

  const failedTarget = updateReviewSessionTarget([sessionWithTargets([
    { id: 'only', filePath: 'src/a.js' },
  ])], 'session-1', 'only', { status: 'failed' }, { updatedAt: UPDATED_AT });
  assert.equal(finalizeReviewSession(failedTarget, 'session-1', { completedAt: UPDATED_AT })[0].status, 'failed');

  const interrupted = finalizeReviewSession([sessionWithTargets([
    { id: 'only', filePath: 'src/a.js' },
  ])], 'session-1', { completedAt: UPDATED_AT });
  assert.equal(interrupted[0].status, 'interrupted');
});

test('cancellation preserves completed targets and cancels only pending work', () => {
  const base = sessionWithTargets([
    { id: 'done', filePath: 'src/a.js' },
    { id: 'queued', filePath: 'src/b.js' },
  ]);
  const oneComplete = updateReviewSessionTarget([base], 'session-1', 'done', {
    status: 'completed', summary: 'Finished', findingCount: 1,
  }, { updatedAt: CREATED_AT });
  const cancelled = cancelReviewSession(oneComplete, 'session-1', {
    cancelledAt: UPDATED_AT,
    reason: 'user-cancelled',
  });

  assert.equal(cancelled[0].status, 'partial');
  assert.equal(cancelled[0].targets[0].status, 'completed');
  assert.equal(cancelled[0].targets[0].summary, 'Finished');
  assert.equal(cancelled[0].targets[1].status, 'cancelled');
  assert.equal(cancelled[0].cancelRequestedAt, UPDATED_AT);
});

test('restoring active sessions marks queued and running work interrupted', () => {
  const running = sessionWithTargets([
    { id: 'queued', filePath: 'src/a.js' },
    { id: 'running', filePath: 'src/b.js', status: 'running', startedAt: CREATED_AT },
    { id: 'done', filePath: 'src/c.js', status: 'completed', completedAt: CREATED_AT },
  ]);
  const interrupted = interruptRunningReviewSessions([running], {
    interruptedAt: UPDATED_AT,
  });

  assert.equal(interrupted[0].status, 'partial');
  assert.deepEqual(interrupted[0].targets.map((target) => target.status), [
    'interrupted', 'interrupted', 'completed',
  ]);
  assert.equal(interrupted[0].targets[2].completedAt, CREATED_AT);
});

test('session stats report terminal progress and finding totals', () => {
  const session = sessionWithTargets([
    { filePath: 'src/a.js', status: 'completed', findingCount: 3 },
    { filePath: 'src/b.js', status: 'failed' },
    { filePath: 'src/c.js', status: 'queued' },
    { filePath: 'src/d.js', status: 'running' },
  ]);
  const stats = getReviewSessionStats(session);

  assert.deepEqual(stats, {
    total: 4,
    queued: 1,
    running: 1,
    completed: 1,
    failed: 1,
    cancelled: 0,
    interrupted: 0,
    processed: 2,
    remaining: 2,
    findingCount: 3,
    progress: 50,
  });
});

test('latest file lookup uses target completion time and ignores incomplete targets by default', () => {
  const older = sessionWithTargets([{
    id: 'older-target', filePath: 'src/a.js', status: 'completed', completedAt: CREATED_AT,
  }], { id: 'older', status: 'completed', completedAt: CREATED_AT });
  const incomplete = sessionWithTargets([{
    id: 'running-target', filePath: 'src/a.js', status: 'running', startedAt: UPDATED_AT,
  }], { id: 'running', createdAt: UPDATED_AT });
  const newer = sessionWithTargets([{
    id: 'newer-target', filePath: 'src/a.js', status: 'completed', completedAt: '2026-07-19T03:00:00.000Z',
  }], { id: 'newer', status: 'completed', createdAt: UPDATED_AT, completedAt: '2026-07-19T03:00:00.000Z' });

  assert.equal(latestSessionForFile([older, incomplete, newer], './src/a.js').session.id, 'newer');
  assert.equal(latestSessionForFile([older, incomplete], 'src/a.js').session.id, 'older');
  assert.equal(latestSessionForFile([older, incomplete], 'src/a.js', { includeIncomplete: true }).session.id, 'running');
  assert.equal(latestSessionForFile([older], 'src/missing.js'), null);
});

test('V1 migration preserves discussions and does not invent a session', () => {
  const legacy = {
    selectedRepo: { name: 'demo' },
    reviewThreadsByFile: {
      './src/a.js': [{
        id: 'legacy-thread',
        filePath: './src/a.js',
        origin: 'ai',
        category: 'correctness',
        title: 'Unchecked value',
        startLine: 4,
        endLine: 5,
        selectedCode: 'use(value);',
        sourceHash: 'fnv1a64:legacy',
        status: 'handled',
        messages: [
          { id: 'ai', role: 'assistant', content: 'Finding' },
          { id: 'user', role: 'user', content: 'Keep this discussion' },
        ],
      }],
    },
    reviewSummariesByFile: { 'src/a.js': { summary: 'Legacy summary' } },
  };
  const migrated = migrateReviewState(legacy, { restoredAt: UPDATED_AT });
  const thread = migrated.reviewThreadsByFile['src/a.js'][0];

  assert.equal(migrated.reviewSchemaVersion, REVIEW_SCHEMA_VERSION);
  assert.deepEqual(migrated.selectedRepo, legacy.selectedRepo);
  assert.deepEqual(migrated.reviewSessions, []);
  assert.equal(thread.sessionId, null);
  assert.equal(thread.verdict, 'pending');
  assert.equal(thread.lineageId, 'legacy-thread');
  assert.equal(thread.findingKey, reviewFindingKey(thread));
  assert.deepEqual(thread.messages, legacy.reviewThreadsByFile['./src/a.js'][0].messages);
  assert.deepEqual(thread.reviewedLocation, {
    filePath: 'src/a.js',
    startLine: 4,
    endLine: 5,
    selectedCode: 'use(value);',
    sourceHash: 'fnv1a64:legacy',
  });
});

test('V1 AI findings use the current identity and preserve verdict lineage on rerun', () => {
  const legacy = {
    reviewThreadsByFile: {
      'src/a.js': [{
        id: 'legacy-ai',
        filePath: 'src/a.js',
        origin: 'ai',
        reviewScope: 'file',
        category: 'correctness',
        title: 'Unchecked value',
        startLine: 2,
        endLine: 2,
        selectedCode: 'const value = read();',
        status: 'open',
        verdict: 'confirmed',
        messages: [],
      }],
    },
  };
  const migrated = migrateReviewState(legacy, { restoredAt: UPDATED_AT });
  const fileContent = ['header();', 'const value = read();'].join('\n');
  const [incoming] = createReviewThreadsFromFindings({
    filePath: 'src/a.js',
    fileContent,
    findings: [{
      startLine: 2,
      endLine: 2,
      category: 'correctness',
      title: 'Unchecked value',
      explanation: 'The read can fail.',
    }],
    reviewScope: 'file',
    sessionId: 'session-2',
    createdAt: 3,
  });
  const [merged] = mergeAIReviewThreads(migrated.reviewThreadsByFile['src/a.js'], [incoming], 'file');

  assert.equal(merged.previousThreadId, 'legacy-ai');
  assert.equal(merged.lineageId, 'legacy-ai');
  assert.equal(merged.verdict, 'confirmed');
});

test('V2 migration is idempotent and interrupts persisted active work once', () => {
  const snapshot = {
    reviewSchemaVersion: REVIEW_SCHEMA_VERSION,
    reviewThreadsByFile: {},
    reviewSummariesByFile: {},
    reviewSessions: [sessionWithTargets([
      { id: 'active-target', filePath: 'src/a.js', status: 'running' },
    ])],
  };
  const migrated = migrateReviewState(snapshot, { restoredAt: UPDATED_AT });
  const migratedAgain = migrateReviewState(migrated, { restoredAt: '2026-07-19T04:00:00.000Z' });

  assert.equal(migrated.reviewSessions[0].status, 'interrupted');
  assert.equal(migrated.reviewSessions[0].targets[0].status, 'interrupted');
  assert.deepEqual(migratedAgain, migrated);
});
