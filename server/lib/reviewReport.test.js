import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REVIEW_REPORT_SCHEMA_VERSION,
  buildReviewReport,
  serializeReviewReportJSON,
  serializeReviewReportMarkdown,
} from '../../src/lib/reviewReport.js';

const EXPORTED_AT = '2026-07-19T08:00:00.000Z';
const SOURCE_SECRET = 'COMPLETE_SOURCE_MUST_NOT_BE_EXPORTED';
const API_SECRET = 'sk-report-test-secret';

function reportInput() {
  return {
    exportedAt: EXPORTED_AT,
    language: 'zh',
    projectKey: 'local:demo',
    project: {
      name: 'demo-project',
      source: 'local',
      revision: 'main',
      apiKey: API_SECRET,
      fileContent: SOURCE_SECRET,
    },
    batch: {
      id: 'batch-2',
      status: 'partial',
      provider: 'codex',
      model: 'default',
      apiKey: API_SECRET,
      scope: { type: 'custom', paths: ['src/z.js', 'src/a.js'] },
      files: {
        'src/z.js': {
          status: 'failed',
          errorCode: 'provider-error',
          errorMessage: 'Provider unavailable',
          fileContent: SOURCE_SECRET,
        },
        'src/a.js': {
          status: 'succeeded',
          sourceHash: 'fnv1a64:1234',
          summary: 'Two findings',
          resultSnapshot: {
            fileContent: SOURCE_SECRET,
            findings: [
              {
                id: 'later-line',
                startLine: 9,
                endLine: 10,
                severity: 'warning',
                category: 'correctness',
                title: 'Later finding',
                explanation: 'A later issue.',
                scenario: 'When input is empty.',
                suggestion: 'Guard the input.',
                selectedCode: SOURCE_SECRET,
              },
              {
                id: 'same-line-note',
                startLine: 2,
                endLine: 2,
                severity: 'note',
                category: 'maintainability',
                title: 'Second on line',
                explanation: 'Less severe finding.',
              },
              {
                id: 'first-line-error',
                startLine: 2,
                endLine: 2,
                severity: 'error',
                category: 'security',
                title: 'Pipe | and <tag>',
                explanation: 'Evidence <must> be escaped.',
                status: 'handled',
                decision: 'confirmed',
                messages: [
                  { id: 'm2', role: 'assistant', content: 'Partial reply', failed: true, createdAt: '2026-07-19T07:02:00.000Z' },
                  { id: 'm1', role: 'user', content: 'Why?', createdAt: '2026-07-19T07:01:00.000Z' },
                ],
              },
            ],
          },
        },
      },
    },
  };
}

test('buildReviewReport creates a stable schema-v2, source-free report', () => {
  const first = buildReviewReport(reportInput());
  const second = buildReviewReport(reportInput());

  assert.equal(first.schemaVersion, REVIEW_REPORT_SCHEMA_VERSION);
  assert.deepEqual(first, second);
  assert.deepEqual(first.files.map((file) => file.path), ['src/a.js', 'src/z.js']);
  assert.deepEqual(
    first.files[0].findings.map((finding) => finding.id),
    ['first-line-error', 'same-line-note', 'later-line'],
  );
  assert.deepEqual(
    first.files[0].findings[0].messages.map((message) => message.id),
    ['m1', 'm2'],
  );
  assert.equal(first.totals.files, 2);
  assert.equal(first.totals.findings, 3);
  assert.equal(first.totals.failedFiles, 1);
  assert.equal(first.totals.severities.error, 1);
  assert.equal(first.files[0].findings[0].verdict, 'confirmed');
  assert.equal(first.totals.verdicts.confirmed, 1);

  const serialized = JSON.stringify(first);
  assert.doesNotMatch(serialized, /fileContent|selectedCode|apiKey|githubToken/);
  assert.doesNotMatch(serialized, new RegExp(SOURCE_SECRET));
  assert.doesNotMatch(serialized, new RegExp(API_SECRET));
});

test('buildReviewReport accepts review session targets and thread verdicts', () => {
  const report = buildReviewReport({
    exportedAt: EXPORTED_AT,
    project: { name: 'session-project', source: 'github' },
    session: {
      id: 'session-2',
      scope: 'project',
      status: 'partial',
      language: 'en',
      targets: [
        {
          id: 'target-a',
          filePath: 'src/a.js',
          status: 'completed',
          summary: 'One issue',
          findingCount: 1,
          threadIds: ['thread-a'],
          sourceHash: 'fnv1a64:a',
          provider: 'codex',
          model: 'gpt-review',
        },
        {
          id: 'target-b',
          filePath: 'src/b.js',
          status: 'failed',
          summary: '',
          findingCount: 0,
          error: 'AI unavailable',
        },
      ],
    },
    reviewThreadsByFile: {
      'src/a.js': [
        {
          id: 'thread-a',
          sessionId: 'session-2',
          filePath: 'src/a.js',
          startLine: 4,
          endLine: 4,
          severity: 'warning',
          category: 'correctness',
          title: 'Session finding',
          explanation: 'The target can fail.',
          verdict: 'false_positive',
        },
        {
          id: 'unrelated',
          sessionId: 'older-session',
          startLine: 1,
          title: 'Must not leak into this session',
          explanation: 'Historical finding.',
        },
      ],
    },
  });

  assert.equal(report.batch.id, 'session-2');
  assert.equal(report.batch.scope.type, 'project');
  assert.deepEqual(report.files.map((file) => file.path), ['src/a.js', 'src/b.js']);
  assert.equal(report.files[0].status, 'succeeded');
  assert.equal(report.files[0].summary, 'One issue');
  assert.equal(report.files[0].findingCount, 1);
  assert.equal(report.files[0].provider, 'codex');
  assert.equal(report.files[0].model, 'gpt-review');
  assert.deepEqual(report.files[0].threadIds, ['thread-a']);
  assert.equal(report.files[0].findings.length, 1);
  assert.equal(report.files[0].findings[0].verdict, 'false_positive');
  assert.equal(report.files[1].error.message, 'AI unavailable');
  assert.equal(report.totals.verdicts.false_positive, 1);
});

test('a relocated live thread replaces its immutable result snapshot in exports', () => {
  const report = buildReviewReport({
    exportedAt: EXPORTED_AT,
    project: { name: 'relocated-project', source: 'local' },
    session: {
      id: 'session-relocated',
      scope: 'file',
      status: 'completed',
      targets: [{
        filePath: 'src/a.js',
        status: 'completed',
        findingCount: 1,
        threadIds: ['thread-relocated'],
        resultSnapshot: {
          findings: [{
            startLine: 2,
            endLine: 2,
            severity: 'warning',
            category: 'correctness',
            title: 'Unchecked value',
            explanation: 'The read can fail.',
          }],
        },
      }],
    },
    reviewThreadsByFile: {
      'src/a.js': [{
        id: 'thread-relocated',
        sessionId: 'session-relocated',
        filePath: 'src/a.js',
        startLine: 3,
        endLine: 3,
        reviewedLocation: { filePath: 'src/a.js', startLine: 2, endLine: 2 },
        severity: 'warning',
        category: 'correctness',
        title: 'Unchecked value',
        explanation: 'The read can fail.',
        verdict: 'confirmed',
      }],
    },
  });

  assert.equal(report.files[0].findings.length, 1);
  assert.equal(report.files[0].findings[0].startLine, 3);
  assert.equal(report.files[0].findings[0].verdict, 'confirmed');
  assert.equal(report.totals.findings, 1);
});

test('report totals and Markdown expose interrupted files', () => {
  const report = buildReviewReport({
    exportedAt: EXPORTED_AT,
    project: { name: 'interrupted-project', source: 'local' },
    session: {
      id: 'session-interrupted',
      scope: 'project',
      status: 'interrupted',
      targets: [{ filePath: 'src/a.js', status: 'interrupted', error: 'App closed' }],
    },
  });

  assert.equal(report.totals.interruptedFiles, 1);
  assert.match(serializeReviewReportMarkdown(report, 'zh'), /中断文件 \| 1/);
  assert.match(serializeReviewReportMarkdown(report, 'en'), /Interrupted files \| 1/);
});

test('serializeReviewReportJSON is deterministic and ends with a newline', () => {
  const report = buildReviewReport(reportInput());
  const first = serializeReviewReportJSON(report);
  const second = serializeReviewReportJSON(report);
  assert.equal(first, second);
  assert.ok(first.endsWith('\n'));
  const parsed = JSON.parse(first);
  assert.equal(parsed.schemaVersion, 2);
  assert.equal(parsed.files[0].path, 'src/a.js');
  assert.doesNotMatch(first, new RegExp(SOURCE_SECRET));
  assert.doesNotMatch(first, new RegExp(API_SECRET));

  const taintedSchemaReport = {
    ...report,
    apiKey: API_SECRET,
    files: report.files.map((file) => ({ ...file, fileContent: SOURCE_SECRET })),
  };
  const sanitizedAgain = serializeReviewReportJSON(taintedSchemaReport);
  assert.doesNotMatch(sanitizedAgain, /fileContent|apiKey/);
  assert.doesNotMatch(sanitizedAgain, new RegExp(SOURCE_SECRET));
  assert.doesNotMatch(sanitizedAgain, new RegExp(API_SECRET));
});

test('serializeReviewReportMarkdown emits stable localized reports and safe ordering', () => {
  const report = buildReviewReport(reportInput());
  const chinese = serializeReviewReportMarkdown(report, { language: 'zh' });
  const english = serializeReviewReportMarkdown(report, 'en');

  assert.match(chinese, /^# 代码审查报告/m);
  assert.match(chinese, /回复未完整返回/);
  assert.match(chinese, /Provider unavailable/);
  assert.match(english, /^# Code Review Report/m);
  assert.match(english, /Reply ended before completion/);
  assert.ok(english.indexOf('`src/a.js`') < english.indexOf('`src/z.js`'));
  assert.ok(english.indexOf('first-line-error') === -1, 'internal finding ids stay out of Markdown');
  assert.ok(english.indexOf('Pipe \\| and &lt;tag&gt;') < english.indexOf('Second on line'));
  assert.ok(english.indexOf('Second on line') < english.indexOf('Later finding'));
  assert.doesNotMatch(english, new RegExp(SOURCE_SECRET));
  assert.doesNotMatch(english, new RegExp(API_SECRET));
});
