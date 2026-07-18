import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BATCH_CONCURRENCY,
  MAX_BATCH_FILES,
  expandReviewBatchScope,
  runReviewBatchQueue,
  validateReviewBatchPaths,
} from '../../src/lib/reviewBatch.js';

test('review batch constants enforce the product limits', () => {
  assert.equal(MAX_BATCH_FILES, 12);
  assert.equal(BATCH_CONCURRENCY, 2);
});

test('validateReviewBatchPaths normalizes, de-duplicates, sorts, and checks eligibility', () => {
  const eligiblePaths = ['src/a.js', 'src/b.js', 'src/c.js'];
  assert.deepEqual(
    validateReviewBatchPaths(['./src/b.js', 'src\\a.js', 'src/a.js'], { eligiblePaths }),
    ['src/a.js', 'src/b.js'],
  );
  assert.throws(
    () => validateReviewBatchPaths(['src/private.js'], { eligiblePaths }),
    (error) => error.code === 'ineligible-path',
  );
  assert.throws(
    () => validateReviewBatchPaths(['../outside.js'], { eligiblePaths }),
    (error) => error.code === 'invalid-path',
  );
  assert.throws(
    () => validateReviewBatchPaths([], { eligiblePaths }),
    (error) => error.code === 'empty-selection',
  );
});

test('validateReviewBatchPaths cannot raise the twelve-file ceiling', () => {
  const paths = Array.from({ length: 13 }, (_, index) => `src/file-${index}.js`);
  assert.throws(
    () => validateReviewBatchPaths(paths, { eligiblePaths: paths, maxFiles: 99 }),
    (error) => error.code === 'too-many-files' && /12/.test(error.message),
  );
});

test('expandReviewBatchScope expands core and directory scopes only from eligible source files', () => {
  const eligiblePaths = [
    'src/core/a.js',
    'src/core/nested/b.js',
    'src/ui/view.jsx',
    'tests/a.test.js',
  ];
  assert.deepEqual(
    expandReviewBatchScope({ type: 'core' }, {
      corePaths: ['src/ui/view.jsx', 'src/core/a.js'],
      eligiblePaths,
    }),
    ['src/core/a.js', 'src/ui/view.jsx'],
  );
  assert.deepEqual(
    expandReviewBatchScope({
      type: 'custom',
      paths: ['src/ui/view.jsx'],
      directories: ['src/core/'],
    }, { eligiblePaths }),
    ['src/core/a.js', 'src/core/nested/b.js', 'src/ui/view.jsx'],
  );
  assert.throws(
    () => expandReviewBatchScope({ type: 'custom', directories: ['src/core'] }),
    (error) => error.code === 'missing-eligible-paths',
  );
});

test('runReviewBatchQueue never exceeds two workers and continues after failures', async () => {
  const items = Array.from({ length: 8 }, (_, index) => index);
  let active = 0;
  let maximumActive = 0;
  const progress = [];
  const result = await runReviewBatchQueue(items, async (item) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 4));
    active -= 1;
    if (item === 3) throw new Error('single-file failure');
    return item * 2;
  }, {
    concurrency: 2,
    onProgress: (snapshot) => progress.push(snapshot),
  });

  assert.equal(maximumActive, 2);
  assert.equal(result.status, 'partial');
  assert.equal(result.succeeded, 7);
  assert.equal(result.failed, 1);
  assert.equal(result.cancelled, 0);
  assert.equal(result.results[3].status, 'failed');
  assert.equal(result.results[7].value, 14);
  assert.equal(progress.at(-1).settled, 8);
});

test('runReviewBatchQueue cancellation stops claiming work and rejects late in-flight results', async () => {
  const controller = new AbortController();
  const started = [];
  let releaseWorkers;
  let announceStarted;
  const gate = new Promise((resolve) => { releaseWorkers = resolve; });
  const twoStarted = new Promise((resolve) => { announceStarted = resolve; });

  const pending = runReviewBatchQueue([0, 1, 2, 3, 4], async (item) => {
    started.push(item);
    if (started.length === 2) announceStarted();
    await gate;
    return item;
  }, { signal: controller.signal });

  await twoStarted;
  controller.abort('user-cancelled');
  releaseWorkers();
  const result = await pending;

  assert.deepEqual(started, [0, 1]);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.succeeded, 0);
  assert.equal(result.failed, 0);
  assert.equal(result.cancelled, 5);
  assert.ok(result.results.every((entry) => entry.status === 'cancelled'));
});

test('runReviewBatchQueue reports failed when no file succeeds', async () => {
  const result = await runReviewBatchQueue(['a', 'b'], async (item) => {
    throw new Error(`failed:${item}`);
  });

  assert.equal(result.status, 'failed');
  assert.equal(result.succeeded, 0);
  assert.equal(result.failed, 2);
});

test('runReviewBatchQueue rejects concurrency above the strict limit', async () => {
  await assert.rejects(
    runReviewBatchQueue([1], async () => 1, { concurrency: 3 }),
    /between 1 and 2/,
  );
});
