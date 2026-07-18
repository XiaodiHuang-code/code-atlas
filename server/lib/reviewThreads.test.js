import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendReviewMessage,
  createManualReviewThread,
  createReviewThreadsFromFindings,
  getReviewThreadsForFile,
  hashFileContent,
  markReviewMessageFailed,
  mergeAIReviewThreads,
  normalizeLineRange,
  normalizeReviewCategory,
  normalizeReviewSeverity,
  reconcileReviewThreadsForFile,
  setReviewThreadStatus,
  supersedeMissingAIReviewThreads,
  upsertReviewThreads,
} from '../../src/lib/reviewThreads.js';

test('file content hashing is synchronous, stable, and UTF-8 aware', () => {
  const first = hashFileContent('const 你好 = "world";\n');
  assert.equal(first, hashFileContent('const 你好 = "world";\n'));
  assert.notEqual(first, hashFileContent('const 你好 = "world";'));
  assert.match(first, /^fnv1a64:[0-9a-f]{16}$/);
});

test('line ranges, severities, and categories normalize provider variants', () => {
  assert.deepEqual(normalizeLineRange(9, 3, 6), { startLine: 3, endLine: 6 });
  assert.deepEqual(normalizeLineRange('invalid', undefined, 8), { startLine: 1, endLine: 1 });
  assert.equal(normalizeReviewSeverity('critical'), 'error');
  assert.equal(normalizeReviewSeverity('MEDIUM'), 'warning');
  assert.equal(normalizeReviewSeverity('nit'), 'suggestion');
  assert.equal(normalizeReviewCategory('error-handling'), 'correctness');
  assert.equal(normalizeReviewCategory('Architecture'), 'design');
  assert.equal(normalizeReviewCategory('made-up'), 'other');
});

test('manual comments become anchored user review threads', () => {
  const fileContent = ['first();', 'const value = read();', 'consume(value);'].join('\n');
  const thread = createManualReviewThread({
    id: 'manual-1',
    messageId: 'message-1',
    filePath: './src/example.js',
    fileContent,
    startLine: 2,
    endLine: 3,
    content: '这里需要解释 value 的来源。',
    createdAt: '2026-07-19T00:00:00.000Z',
  });

  assert.equal(thread.filePath, 'src/example.js');
  assert.equal(thread.selectedCode, 'const value = read();\nconsume(value);');
  assert.equal(thread.sourceHash, hashFileContent(fileContent));
  assert.equal(thread.origin, 'user');
  assert.equal(thread.reviewScope, 'selection');
  assert.equal(thread.severity, 'note');
  assert.equal(thread.category, 'discussion');
  assert.equal(thread.status, 'open');
  assert.equal(thread.stale, false);
  assert.deepEqual(thread.messages.map(({ id, role, content }) => ({ id, role, content })), [{
    id: 'message-1', role: 'user', content: '这里需要解释 value 的来源。',
  }]);
});

test('AI findings become bounded, normalized assistant threads', () => {
  const fileContent = ['const user = findUser();', 'return user.id;', 'done();'].join('\n');
  const threads = createReviewThreadsFromFindings({
    filePath: 'src/user.js',
    fileContent,
    reviewScope: 'selection',
    createdAt: '2026-07-19T01:00:00.000Z',
    findings: [
      {
        id: 'finding-1',
        startLine: 1,
        endLine: 99,
        severity: 'high',
        category: 'reliability',
        title: '潜在空值访问',
        explanation: 'findUser() 可能返回 undefined。',
        scenario: '用户不存在时',
        suggestion: '访问前先判断。',
      },
      null,
      {},
    ],
  });

  assert.equal(threads.length, 1);
  assert.equal(threads[0].id, 'finding-1');
  assert.deepEqual([threads[0].startLine, threads[0].endLine], [1, 3]);
  assert.equal(threads[0].selectedCode, fileContent);
  assert.equal(threads[0].severity, 'error');
  assert.equal(threads[0].category, 'correctness');
  assert.equal(threads[0].origin, 'ai');
  assert.equal(threads[0].reviewScope, 'selection');
  assert.equal(threads[0].messages[0].role, 'assistant');
  assert.equal(threads[0].scenario, '用户不存在时');
});

test('rerunning AI review reuses matching threads without losing discussion state', () => {
  const previous = {
    id: 'existing', filePath: 'src/a.js', startLine: 2, endLine: 2,
    origin: 'ai', reviewScope: 'file', category: 'correctness', title: 'Unchecked value',
    status: 'handled', createdAt: 1,
    messages: [
      { id: 'finding', role: 'assistant', content: 'Initial finding.' },
      { id: 'follow-up', role: 'user', content: 'Keep this discussion.' },
    ],
  };
  const incoming = {
    ...previous,
    id: 'new-id',
    status: 'open',
    createdAt: 2,
    updatedAt: 2,
    explanation: 'Updated evidence.',
    messages: [{ id: 'replacement', role: 'assistant', content: 'Replacement.' }],
  };

  const [merged] = mergeAIReviewThreads([previous], [incoming], 'file');
  assert.equal(merged.id, 'existing');
  assert.equal(merged.status, 'handled');
  assert.equal(merged.createdAt, 1);
  assert.equal(merged.explanation, 'Updated evidence.');
  assert.equal(merged.messages[0].id, 'finding');
  assert.equal(merged.messages[0].content, 'Replacement.');
  assert.deepEqual(merged.messages[1], previous.messages[1]);
});

test('missing findings become historical only within the rerun review session', () => {
  const fileFinding = {
    id: 'file-old', origin: 'ai', reviewScope: 'file', status: 'open',
  };
  const sameSelection = {
    id: 'selection-old', origin: 'ai', reviewScope: 'selection', status: 'open',
    reviewTargetStartLine: 10, reviewTargetEndLine: 20,
  };
  const otherSelection = {
    id: 'selection-other', origin: 'ai', reviewScope: 'selection', status: 'open',
    reviewTargetStartLine: 30, reviewTargetEndLine: 40,
  };
  const manual = { id: 'manual', origin: 'user', reviewScope: 'selection', status: 'open' };

  const fileResult = supersedeMissingAIReviewThreads(
    [fileFinding, sameSelection, manual], [],
    { reviewScope: 'file', supersededAt: 5 },
  );
  assert.equal(fileResult[0].superseded, true);
  assert.equal(fileResult[1].superseded, undefined);
  assert.equal(fileResult[2].superseded, undefined);

  const selectionResult = supersedeMissingAIReviewThreads(
    [sameSelection, otherSelection], [],
    { reviewScope: 'selection', reviewTarget: { startLine: 10, endLine: 20 }, supersededAt: 6 },
  );
  assert.equal(selectionResult[0].superseded, true);
  assert.equal(selectionResult[1].superseded, undefined);
});

test('file listing works for maps and arrays and orders open, handled, then stale', () => {
  const threads = [
    { id: 'handled', filePath: 'src/a.js', startLine: 1, status: 'handled', severity: 'error' },
    { id: 'other', filePath: 'src/b.js', startLine: 1, status: 'open', severity: 'error' },
    { id: 'stale', filePath: 'src/a.js', startLine: 2, status: 'open', stale: true, severity: 'warning' },
    { id: 'open-late', filePath: 'src/a.js', startLine: 8, status: 'open', severity: 'error' },
    { id: 'open-early', filePath: 'src/a.js', startLine: 3, status: 'open', severity: 'note' },
  ];
  const map = { 'src/a.js': threads.filter((thread) => thread.filePath === 'src/a.js') };

  assert.deepEqual(
    getReviewThreadsForFile(threads, 'src/a.js').map((thread) => thread.id),
    ['open-early', 'open-late', 'handled', 'stale'],
  );
  assert.deepEqual(
    getReviewThreadsForFile(map, './src/a.js', { status: 'stale' }).map((thread) => thread.id),
    ['stale'],
  );
  assert.deepEqual(
    getReviewThreadsForFile(map, 'src/a.js', { includeStale: false }).map((thread) => thread.id),
    ['open-early', 'open-late', 'handled'],
  );
});

test('collection updates are immutable and preserve array or by-file shapes', () => {
  const initialThread = {
    id: 'thread-1', filePath: 'src/a.js', startLine: 2, endLine: 2,
    status: 'open', messages: [], createdAt: 1, updatedAt: 1,
  };
  const byFile = { 'src/a.js': [initialThread], 'src/b.js': [] };
  const withMessage = appendReviewMessage(byFile, 'thread-1', {
    id: 'reply-1', role: 'assistant', content: '原因如下。', createdAt: 2,
  });
  const handled = setReviewThreadStatus(withMessage, 'thread-1', 'resolved', { updatedAt: 3 });
  const failed = markReviewMessageFailed(withMessage, 'thread-1', 'reply-1', { updatedAt: 4 });

  assert.notEqual(withMessage, byFile);
  assert.equal(byFile['src/a.js'][0].messages.length, 0);
  assert.equal(withMessage['src/a.js'][0].messages[0].content, '原因如下。');
  assert.equal(handled['src/a.js'][0].status, 'handled');
  assert.equal(handled['src/a.js'][0].updatedAt, 3);
  assert.equal(failed['src/a.js'][0].messages[0].failed, true);
  assert.equal(failed['src/a.js'][0].updatedAt, 4);
  assert.equal(handled['src/b.js'], byFile['src/b.js']);

  const upserted = upsertReviewThreads([initialThread], {
    ...initialThread, title: 'updated', messages: [{ id: 'kept', role: 'user', content: 'x', createdAt: 1 }],
  });
  assert.ok(Array.isArray(upserted));
  assert.equal(upserted.length, 1);
  assert.equal(upserted[0].title, 'updated');
  assert.equal(upserted[0].messages[0].id, 'kept');
});

test('source changes relocate only a unique selected-code match', () => {
  const original = ['header();', 'const target = compute();', 'consume(target);'].join('\n');
  const thread = createManualReviewThread({
    id: 'anchor',
    filePath: 'src/a.js',
    fileContent: original,
    startLine: 2,
    endLine: 3,
    content: 'check this',
    createdAt: 1,
  });
  const collection = { 'src/a.js': [thread] };
  const movedContent = ['intro();', 'header();', 'const target = compute();', 'consume(target);'].join('\n');
  const moved = reconcileReviewThreadsForFile(collection, 'src/a.js', movedContent);

  assert.deepEqual([moved['src/a.js'][0].startLine, moved['src/a.js'][0].endLine], [3, 4]);
  assert.equal(moved['src/a.js'][0].sourceHash, hashFileContent(movedContent));
  assert.equal(moved['src/a.js'][0].stale, false);

  const ambiguousContent = [thread.selectedCode, thread.selectedCode].join('\n');
  const ambiguous = reconcileReviewThreadsForFile(collection, 'src/a.js', ambiguousContent);
  assert.equal(ambiguous['src/a.js'][0].stale, true);
  assert.equal(ambiguous['src/a.js'][0].staleReason, 'ambiguous-match');

  const missing = reconcileReviewThreadsForFile(collection, 'src/a.js', 'unrelated();');
  assert.equal(missing['src/a.js'][0].stale, true);
  assert.equal(missing['src/a.js'][0].staleReason, 'code-not-found');
});

test('restoring the exact source hash clears a stale marker', () => {
  const content = 'target();';
  const thread = {
    id: 'stale', filePath: 'src/a.js', startLine: 1, endLine: 1,
    selectedCode: content, sourceHash: hashFileContent(content), stale: true,
    staleReason: 'code-not-found', status: 'open',
  };
  const [restored] = reconcileReviewThreadsForFile([thread], 'src/a.js', content);
  assert.equal(restored.stale, false);
  assert.equal(restored.staleReason, null);
});
