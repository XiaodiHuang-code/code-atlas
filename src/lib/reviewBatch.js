export const MAX_BATCH_FILES = 12;
export const BATCH_CONCURRENCY = 2;

export class ReviewBatchInputError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReviewBatchInputError';
    this.code = code;
  }
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function normalizePath(value, { directory = false } = {}) {
  if (typeof value !== 'string') {
    throw new ReviewBatchInputError('invalid-path', 'Review batch paths must be strings');
  }
  let path = value.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (directory) path = path.replace(/\/+$/, '');
  if (!path || path.length > 1_000 || path.includes('\0')
    || path.startsWith('/') || /^[A-Za-z]:\//.test(path)) {
    throw new ReviewBatchInputError('invalid-path', `Unsafe review batch path: ${value || '(empty)'}`);
  }
  const parts = path.split('/').filter((part) => part && part !== '.');
  if (!parts.length || parts.some((part) => part === '..')) {
    throw new ReviewBatchInputError('invalid-path', `Unsafe review batch path: ${value}`);
  }
  return parts.join('/');
}

function selectionOptions(options) {
  if (Array.isArray(options) || options instanceof Set) return { eligiblePaths: options };
  return options && typeof options === 'object' ? options : {};
}

function normalizedEligiblePaths(values) {
  if (values == null) return null;
  const list = values instanceof Set ? [...values] : values;
  if (!Array.isArray(list)) {
    throw new ReviewBatchInputError('invalid-eligible-paths', 'eligiblePaths must be an array or Set');
  }
  return new Set(list.map((path) => normalizePath(path)));
}

/**
 * Validates an explicit batch selection against the project's eligible source
 * paths. The result is de-duplicated and sorted, and the global twelve-file
 * ceiling cannot be raised through options.
 */
export function validateReviewBatchPaths(paths, rawOptions = {}) {
  const options = selectionOptions(rawOptions);
  if (!Array.isArray(paths)) {
    throw new ReviewBatchInputError('invalid-paths', 'Review batch paths must be an array');
  }
  const requestedLimit = Number.isInteger(options.maxFiles) && options.maxFiles > 0
    ? options.maxFiles
    : MAX_BATCH_FILES;
  const limit = Math.min(requestedLimit, MAX_BATCH_FILES);
  const eligible = normalizedEligiblePaths(options.eligiblePaths);
  const result = [...new Set(paths.map((path) => normalizePath(path)))].sort(compareText);

  if (!result.length) {
    throw new ReviewBatchInputError('empty-selection', 'Select at least one source file to review');
  }
  if (result.length > limit) {
    throw new ReviewBatchInputError(
      'too-many-files',
      `A review batch may contain at most ${limit} files`,
    );
  }
  if (eligible) {
    const invalid = result.filter((path) => !eligible.has(path));
    if (invalid.length) {
      throw new ReviewBatchInputError(
        'ineligible-path',
        `Review batch contains ineligible source paths: ${invalid.join(', ')}`,
      );
    }
  }
  return result;
}

/**
 * Expands either the preselected core-file scope or an explicit file/directory
 * scope. Directories are expanded only against eligiblePaths, so arbitrary
 * paths can never be introduced by the caller.
 */
export function expandReviewBatchScope(rawScope, rawOptions = {}) {
  const options = selectionOptions(rawOptions);
  const scope = typeof rawScope === 'string' ? { type: rawScope } : (rawScope || {});
  const type = String(scope.type || 'custom').trim().toLowerCase();
  const eligible = normalizedEligiblePaths(options.eligiblePaths);
  const eligibleList = eligible ? [...eligible].sort(compareText) : [];

  if (type === 'core') {
    const corePaths = scope.paths ?? options.corePaths;
    return validateReviewBatchPaths(Array.isArray(corePaths) ? corePaths : [], {
      eligiblePaths: eligible,
      maxFiles: options.maxFiles,
    });
  }
  if (!['custom', 'selected', 'files', 'directory'].includes(type)) {
    throw new ReviewBatchInputError('invalid-scope', `Unsupported review batch scope: ${type}`);
  }

  const selected = Array.isArray(scope.paths) ? [...scope.paths] : [];
  const rawDirectories = scope.directories ?? scope.directoryPaths
    ?? (scope.directory ? [scope.directory] : []);
  if (rawDirectories != null && !Array.isArray(rawDirectories)) {
    throw new ReviewBatchInputError('invalid-directories', 'Review batch directories must be an array');
  }
  const directories = [...new Set((rawDirectories || []).map((path) => normalizePath(path, { directory: true })))];
  if (directories.length && !eligible) {
    throw new ReviewBatchInputError(
      'missing-eligible-paths',
      'Directory scopes require an eligible source-file list',
    );
  }
  for (const directory of directories) {
    const prefix = `${directory}/`;
    for (const path of eligibleList) if (path.startsWith(prefix)) selected.push(path);
  }

  return validateReviewBatchPaths(selected, {
    eligiblePaths: eligible,
    maxFiles: options.maxFiles,
  });
}

function cancellationError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error(typeof signal?.reason === 'string' && signal.reason
    ? signal.reason
    : 'Review batch cancelled');
  error.name = 'AbortError';
  return error;
}

function countResults(results) {
  const counts = { succeeded: 0, failed: 0, cancelled: 0 };
  for (const result of results) {
    if (result?.status === 'succeeded') counts.succeeded += 1;
    else if (result?.status === 'failed') counts.failed += 1;
    else if (result?.status === 'cancelled') counts.cancelled += 1;
  }
  return counts;
}

function notifyProgress(callback, items, results, lastResult = null) {
  if (typeof callback !== 'function') return;
  const counts = countResults(results);
  try {
    callback({
      total: items.length,
      settled: counts.succeeded + counts.failed + counts.cancelled,
      ...counts,
      lastResult,
    });
  } catch {
    // Progress observers must never corrupt queue execution.
  }
}

/**
 * Runs an independent per-file worker with a strict maximum concurrency of two.
 * Worker failures are captured and do not stop other files. Aborting stops new
 * work from being claimed and classifies in-flight late results as cancelled.
 */
export async function runReviewBatchQueue(items, worker, options = {}) {
  if (!Array.isArray(items)) throw new TypeError('Review batch queue items must be an array');
  if (typeof worker !== 'function') throw new TypeError('Review batch queue worker must be a function');
  const concurrency = options.concurrency ?? BATCH_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > BATCH_CONCURRENCY) {
    throw new RangeError(`Review batch concurrency must be between 1 and ${BATCH_CONCURRENCY}`);
  }

  const { signal, onProgress, onItemStart } = options;
  const results = Array(items.length).fill(null);
  let nextIndex = 0;

  const claimIndex = () => {
    if (signal?.aborted || nextIndex >= items.length) return -1;
    const index = nextIndex;
    nextIndex += 1;
    return index;
  };

  const runWorker = async () => {
    while (!signal?.aborted) {
      const index = claimIndex();
      if (index < 0) return;
      const item = items[index];
      if (typeof onItemStart === 'function') {
        try { onItemStart({ item, index, signal }); } catch { /* observer only */ }
      }
      let outcome;
      try {
        const value = await worker(item, { index, signal });
        outcome = signal?.aborted
          ? { status: 'cancelled', item, index, reason: cancellationError(signal) }
          : { status: 'succeeded', item, index, value };
      } catch (reason) {
        outcome = signal?.aborted
          ? { status: 'cancelled', item, index, reason: cancellationError(signal) }
          : { status: 'failed', item, index, reason };
      }
      results[index] = outcome;
      notifyProgress(onProgress, items, results, outcome);
    }
  };

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  if (signal?.aborted) {
    for (let index = 0; index < results.length; index += 1) {
      if (results[index]) continue;
      results[index] = {
        status: 'cancelled',
        item: items[index],
        index,
        reason: cancellationError(signal),
      };
      notifyProgress(onProgress, items, results, results[index]);
    }
  }

  // No entries should remain pending after a non-aborted run, but classifying
  // them as failures makes the contract total if a future worker exits early.
  for (let index = 0; index < results.length; index += 1) {
    if (results[index]) continue;
    results[index] = {
      status: 'failed',
      item: items[index],
      index,
      reason: new Error('Review batch item was not processed'),
    };
  }

  const counts = countResults(results);
  const status = signal?.aborted
    ? 'cancelled'
    : counts.failed > 0 ? (counts.succeeded > 0 ? 'partial' : 'failed') : 'completed';
  return {
    status,
    total: items.length,
    settled: results.length,
    ...counts,
    results,
  };
}
