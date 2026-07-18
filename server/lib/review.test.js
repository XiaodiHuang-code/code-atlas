import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ReviewInputError,
  buildReviewMessages,
  buildReviewReplyMessages,
  normalizeReviewFileInput,
  normalizeReviewReplyInput,
  normalizeReviewResult,
  reviewFile,
} from './review.js';

function finding(overrides = {}) {
  return {
    startLine: 2,
    endLine: 2,
    severity: 'warning',
    category: 'correctness',
    title: 'Unchecked value',
    explanation: 'The return value is used without a guard.',
    scenario: 'A missing record causes an exception.',
    suggestion: 'Handle the missing case before access.',
    ...overrides,
  };
}

test('normalizes review findings, removes invalid locations, deduplicates, and caps output', () => {
  const rawFindings = [
    finding({ severity: 'HIGH' }),
    finding({ severity: 'HIGH' }),
    finding({ startLine: 0, endLine: 1, title: 'Outside file' }),
    finding({ startLine: 3, endLine: 3, title: '', explanation: 'Missing title' }),
    ...Array.from({ length: 15 }, (_, index) => finding({
      startLine: 3 + index,
      endLine: 3 + index,
      title: `Issue ${index}`,
    })),
  ];

  const result = normalizeReviewResult(
    { summary: 'Found concrete issues.', findings: rawFindings },
    { lineCount: 30 },
  );

  assert.equal(result.findings.length, 10);
  assert.equal(result.findings[0].severity, 'error');
  assert.equal(result.findings.some((item) => item.startLine === 0), false);
  assert.equal(new Set(result.findings.map((item) => `${item.startLine}:${item.title}`)).size, 10);
});

test('allows zero findings and drops findings outside a selected scope', () => {
  assert.deepEqual(normalizeReviewResult(
    { summary: 'No concrete issues found.', findings: [] },
    { lineCount: 5, language: 'en' },
  ), { summary: 'No concrete issues found.', findings: [] });

  const scoped = normalizeReviewResult({
    summary: 'Two candidates.',
    findings: [finding({ startLine: 2, endLine: 2 }), finding({ startLine: 4, endLine: 4, title: 'Outside scope' })],
  }, { lineCount: 5, scope: { startLine: 2, endLine: 3 }, language: 'en' });
  assert.deepEqual(scoped.findings.map((item) => item.startLine), [2]);
  assert.equal(scoped.summary, '1 concrete finding remained after validation against the current source.');
});

test('rejects oversized review targets while allowing a bounded selection from a large file', () => {
  const fileContent = Array.from({ length: 4_200 }, (_, index) => `line${index + 1}();`).join('\n');
  assert.throws(() => normalizeReviewFileInput({
    repoName: 'demo', filePath: 'src/large.js', fileContent,
  }), (error) => error instanceof ReviewInputError && error.statusCode === 413);

  const selected = normalizeReviewFileInput({
    repoName: 'demo',
    filePath: 'src/large.js',
    fileContent,
    scope: { startLine: 100, endLine: 120 },
  });
  assert.deepEqual([selected.scope.startLine, selected.scope.endLine], [100, 120]);
});

test('validates an exact selection while preserving absolute file line numbers in the prompt', () => {
  const input = normalizeReviewFileInput({
    repoName: 'demo',
    filePath: 'src/demo.js',
    fileContent: 'const first = 1;\nconst user = findUser();\nreturn user.id;\nconsole.log(first);',
    language: 'en',
    scope: { startLine: 2, endLine: 3, selectedCode: 'user = findUser();\nreturn user.id' },
  });
  const messages = buildReviewMessages(input);
  assert.equal(input.scope.startLine, 2);
  assert.match(messages[1].content, /Only review lines 2-3/);
  assert.match(messages[1].content, /absolute file line numbers/);
  assert.throws(() => normalizeReviewFileInput({
    repoName: 'demo',
    filePath: 'src/demo.js',
    fileContent: 'one\ntwo',
    scope: { startLine: 1, endLine: 1, selectedCode: 'different code' },
  }), ReviewInputError);
});

test('retries malformed AI JSON and returns only validated findings', async () => {
  let calls = 0;
  const result = await reviewFile({
    repoName: 'demo',
    filePath: 'src/demo.js',
    fileContent: 'const user = findUser();\nreturn user.id;',
  }, {
    requestAI: async () => {
      calls += 1;
      if (calls === 1) return { choices: [{ message: { content: 'not json' } }] };
      return {
        choices: [{
          message: {
            content: JSON.stringify({
              summary: 'Checked current source.',
              findings: [finding({ startLine: 2, endLine: 2 }), finding({ startLine: 99, endLine: 99 })],
            }),
          },
        }],
      };
    },
  });
  assert.equal(calls, 2);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].startLine, 2);
});

test('review replies use the exact current source and reject stale anchors', () => {
  const base = {
    filePath: 'src/demo.js',
    fileContent: 'const first = 1;\nconst user = findUser();\nreturn user.id;',
    repoName: 'demo',
    language: 'en',
    message: 'When does this fail?',
    thread: {
      filePath: 'src/demo.js',
      startLine: 2,
      endLine: 3,
      selectedCode: 'user = findUser();\nreturn user.id',
      title: 'Unchecked value',
      explanation: 'The result may be absent.',
      messages: [
        { role: 'assistant', content: 'This reply was interrupted.', failed: true },
        { role: 'user', content: 'Is this certain?' },
      ],
    },
  };
  const input = normalizeReviewReplyInput(base);
  assert.equal(input.codeSnippet, 'const user = findUser();\nreturn user.id;');
  const messages = buildReviewReplyMessages(input);
  assert.match(messages[1].content, /const user = findUser/);
  assert.equal(messages.at(-1).content, 'When does this fail?');
  assert.equal(messages.filter((item) => item.role === 'assistant').length, 0);
  assert.equal(input.history.some((item) => item.content.includes('interrupted')), false);

  assert.throws(() => normalizeReviewReplyInput({
    ...base,
    fileContent: 'const first = 1;\nconst account = findAccount();\nreturn account.id;',
  }), (error) => error instanceof ReviewInputError && error.statusCode === 409);

  const largeContent = Array.from({ length: 4_100 }, (_, index) => `line${index}();`).join('\n');
  assert.throws(() => normalizeReviewReplyInput({
    filePath: 'src/large.js',
    fileContent: largeContent,
    message: 'Review this range.',
    thread: {
      filePath: 'src/large.js',
      startLine: 1,
      endLine: 4_100,
      selectedCode: 'line0();',
    },
  }), (error) => error instanceof ReviewInputError && error.statusCode === 413);
});
