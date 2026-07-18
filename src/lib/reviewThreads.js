const REVIEW_SEVERITIES = new Set(['error', 'warning', 'suggestion', 'note']);
const REVIEW_CATEGORIES = new Set([
  'correctness',
  'security',
  'performance',
  'maintainability',
  'testing',
  'design',
  'documentation',
  'style',
  'discussion',
  'other',
]);
const REVIEW_VERDICTS = new Set(['pending', 'confirmed', 'false_positive']);

const STATUS_ORDER = { open: 0, handled: 1, superseded: 2, stale: 3 };
const SEVERITY_ORDER = { error: 0, warning: 1, suggestion: 2, note: 3 };

function cleanText(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function preserveText(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function normalizeTimestamp(value, fallback = () => new Date().toISOString()) {
  if (typeof value === 'string' && value) return value;
  if (Number.isFinite(value)) return value;
  return fallback();
}

function createId(prefix = 'review') {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  const entropy = `${Date.now()}|${Math.random()}|${prefix}`;
  return `${prefix}_${hashFileContent(entropy).slice(-16)}`;
}

function normalizeNewlines(value) {
  return preserveText(value).replace(/\r\n?/g, '\n');
}

function lineCount(content) {
  return normalizeNewlines(content).split('\n').length;
}

function extractLines(content, startLine, endLine) {
  return normalizeNewlines(content)
    .split('\n')
    .slice(startLine - 1, endLine)
    .join('\n');
}

function shorten(value, maxLength = 72) {
  const compact = cleanText(value).replace(/\s+/g, ' ');
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function normalizeStatus(value, fallback = 'open') {
  const status = cleanText(value).toLowerCase();
  if (status === 'handled' || status === 'resolved' || status === 'closed') return 'handled';
  if (status === 'open' || status === 'unresolved') return 'open';
  return fallback === 'handled' ? 'handled' : 'open';
}

function normalizeVerdict(value, fallback = 'pending') {
  const verdict = cleanText(value).toLowerCase().replace(/[\s-]+/g, '_');
  if (REVIEW_VERDICTS.has(verdict)) return verdict;
  return REVIEW_VERDICTS.has(fallback) ? fallback : 'pending';
}

function normalizeOrigin(value, fallback = 'user') {
  const origin = cleanText(value).toLowerCase();
  if (origin === 'ai' || origin === 'assistant') return 'ai';
  return fallback === 'ai' ? 'ai' : 'user';
}

function normalizeRole(value, fallback = 'user') {
  const role = cleanText(value).toLowerCase();
  if (role === 'assistant' || role === 'ai') return 'assistant';
  if (role === 'system') return 'system';
  return fallback === 'assistant' ? 'assistant' : 'user';
}

function normalizeReviewScope(value, fallback = 'file') {
  const scope = (typeof value === 'string' ? value : value?.type)?.toLowerCase();
  return scope === 'selection' ? 'selection' : (fallback === 'selection' ? 'selection' : 'file');
}

function createReviewMessage(message, defaults = {}) {
  const source = typeof message === 'string' ? { content: message } : (message || {});
  const content = cleanText(source.content);
  if (!content) return null;
  const createdAt = normalizeTimestamp(source.createdAt ?? defaults.createdAt);
  return {
    ...source,
    id: cleanText(source.id) || cleanText(defaults.id) || createId('message'),
    role: normalizeRole(source.role, defaults.role),
    content,
    createdAt,
  };
}

function findThread(collection, threadId) {
  if (Array.isArray(collection)) return collection.find((thread) => thread?.id === threadId) || null;
  if (!collection || typeof collection !== 'object') return null;
  for (const threads of Object.values(collection)) {
    if (!Array.isArray(threads)) continue;
    const match = threads.find((thread) => thread?.id === threadId);
    if (match) return match;
  }
  return null;
}

function mapThreadCollection(collection, mapper) {
  if (Array.isArray(collection)) {
    const next = collection.map(mapper);
    return next.some((thread, index) => thread !== collection[index]) ? next : collection;
  }
  if (!collection || typeof collection !== 'object') return collection;
  let changed = false;
  const result = {};
  for (const [filePath, threads] of Object.entries(collection)) {
    if (!Array.isArray(threads)) {
      result[filePath] = threads;
      continue;
    }
    const next = threads.map(mapper);
    const fileChanged = next.some((thread, index) => thread !== threads[index]);
    changed ||= fileChanged;
    result[filePath] = fileChanged ? next : threads;
  }
  return changed ? result : collection;
}

function compareTimestampsNewestFirst(a, b) {
  const left = typeof a === 'number' ? a : Date.parse(a || '') || 0;
  const right = typeof b === 'number' ? b : Date.parse(b || '') || 0;
  return right - left;
}

function effectiveStatus(thread) {
  if (thread?.stale) return 'stale';
  if (thread?.superseded) return 'superseded';
  return normalizeStatus(thread?.status);
}

function uniqueAnchorLine(content, selectedCode) {
  const haystack = normalizeNewlines(content);
  const needle = normalizeNewlines(selectedCode);
  if (!needle.trim()) return { kind: 'missing' };

  const firstIndex = haystack.indexOf(needle);
  if (firstIndex < 0) return { kind: 'missing' };
  if (haystack.indexOf(needle, firstIndex + 1) >= 0) return { kind: 'ambiguous' };
  const startLine = haystack.slice(0, firstIndex).split('\n').length;
  return { kind: 'unique', startLine };
}

/**
 * A synchronous, deterministic UTF-8 FNV-1a hash that works in both browsers
 * and Node without importing a platform-specific crypto module.
 */
export function hashFileContent(content) {
  const bytes = new TextEncoder().encode(preserveText(content));
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * prime);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

export function normalizeFilePath(value) {
  return cleanText(value).replace(/\\/g, '/').replace(/^\.\//, '');
}

export function normalizeLineRange(startLine, endLine = startLine, maximumLine) {
  const toLine = (value, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(1, Math.trunc(number)) : fallback;
  };
  let start = toLine(startLine, 1);
  let end = toLine(endLine, start);
  if (end < start) [start, end] = [end, start];

  const maximum = Number(maximumLine);
  if (Number.isFinite(maximum) && maximum > 0) {
    start = Math.min(start, Math.trunc(maximum));
    end = Math.min(Math.max(start, end), Math.trunc(maximum));
  }
  return { startLine: start, endLine: end };
}

export function normalizeReviewSeverity(value, fallback = 'suggestion') {
  const severity = cleanText(value).toLowerCase();
  if (REVIEW_SEVERITIES.has(severity)) return severity;
  if (['critical', 'high', 'blocker', 'bug', 'fatal'].includes(severity)) return 'error';
  if (['medium', 'warn', 'moderate'].includes(severity)) return 'warning';
  if (['low', 'info', 'information', 'nit', 'recommendation'].includes(severity)) return 'suggestion';
  if (['comment', 'question', 'discussion'].includes(severity)) return 'note';
  return REVIEW_SEVERITIES.has(fallback) ? fallback : 'suggestion';
}

export function normalizeReviewCategory(value, fallback = 'other') {
  const category = cleanText(value).toLowerCase().replace(/[\s_-]+/g, '');
  const aliases = {
    correctness: 'correctness', bug: 'correctness', reliability: 'correctness', errorhandling: 'correctness',
    security: 'security', vulnerability: 'security', privacy: 'security',
    performance: 'performance', perf: 'performance', resourceusage: 'performance',
    maintainability: 'maintainability', readability: 'maintainability', complexity: 'maintainability', quality: 'maintainability',
    testing: 'testing', test: 'testing', tests: 'testing',
    design: 'design', architecture: 'design',
    documentation: 'documentation', docs: 'documentation', doc: 'documentation',
    style: 'style', formatting: 'style', format: 'style',
    discussion: 'discussion', general: 'discussion', note: 'discussion', question: 'discussion',
    other: 'other',
  };
  if (aliases[category]) return aliases[category];
  return REVIEW_CATEGORIES.has(fallback) ? fallback : 'other';
}

export function reviewFindingKey(thread) {
  const source = thread || {};
  return [
    normalizeFilePath(source.filePath),
    Number(source.startLine) || 1,
    Number(source.endLine) || Number(source.startLine) || 1,
    normalizeReviewCategory(source.category),
    cleanText(source.title).toLowerCase(),
  ].join(':');
}

export function normalizeReviewThread(thread, defaults = {}) {
  const source = thread || {};
  const filePath = normalizeFilePath(source.filePath ?? defaults.filePath);
  const maximumLine = Number.isFinite(defaults.maximumLine) ? defaults.maximumLine : undefined;
  const range = normalizeLineRange(
    source.startLine ?? source.lineStart ?? source.line ?? defaults.startLine,
    source.endLine ?? source.lineEnd ?? source.startLine ?? source.line ?? defaults.endLine,
    maximumLine,
  );
  const createdAt = normalizeTimestamp(source.createdAt ?? defaults.createdAt);
  const origin = normalizeOrigin(source.origin ?? source.source, defaults.origin);
  const messages = (Array.isArray(source.messages) ? source.messages : [])
    .map((message) => createReviewMessage(message, { role: origin === 'ai' ? 'assistant' : 'user', createdAt }))
    .filter(Boolean);

  const id = cleanText(source.id) || cleanText(defaults.id) || createId('thread');
  const sourceHash = cleanText(source.sourceHash, cleanText(defaults.sourceHash));
  const selectedCode = preserveText(source.selectedCode, preserveText(defaults.selectedCode));
  const reviewedSource = source.reviewedLocation && typeof source.reviewedLocation === 'object'
    ? source.reviewedLocation
    : null;
  const reviewedRange = normalizeLineRange(
    reviewedSource?.startLine ?? range.startLine,
    reviewedSource?.endLine ?? range.endLine,
  );
  const reviewedLocation = {
    filePath: normalizeFilePath(reviewedSource?.filePath ?? filePath),
    ...reviewedRange,
    selectedCode: preserveText(reviewedSource?.selectedCode, selectedCode),
    sourceHash: cleanText(reviewedSource?.sourceHash, sourceHash),
  };
  const status = normalizeStatus(source.status, normalizeStatus(defaults.status));
  const verdict = normalizeVerdict(source.verdict, defaults.verdict);

  return {
    ...source,
    id,
    filePath,
    startLine: range.startLine,
    endLine: range.endLine,
    selectedCode,
    sourceHash,
    origin,
    reviewScope: normalizeReviewScope(source.reviewScope, defaults.reviewScope || (origin === 'user' ? 'selection' : 'file')),
    severity: normalizeReviewSeverity(source.severity, defaults.severity || (origin === 'ai' ? 'suggestion' : 'note')),
    category: normalizeReviewCategory(source.category, defaults.category || (origin === 'ai' ? 'other' : 'discussion')),
    title: cleanText(source.title, cleanText(defaults.title)),
    status,
    verdict,
    verdictAt: verdict !== 'pending' && source.verdictAt ? normalizeTimestamp(source.verdictAt) : null,
    handledAt: status === 'handled' && source.handledAt ? normalizeTimestamp(source.handledAt) : null,
    sessionId: cleanText(source.sessionId, cleanText(defaults.sessionId)) || null,
    findingKey: cleanText(source.findingKey) || reviewFindingKey({ ...source, filePath, ...range }),
    lineageId: cleanText(source.lineageId) || id,
    previousThreadId: cleanText(source.previousThreadId) || null,
    reviewedLocation,
    stale: Boolean(source.stale),
    staleReason: source.stale ? cleanText(source.staleReason, 'source-changed') : null,
    superseded: Boolean(source.superseded),
    supersededAt: source.superseded ? normalizeTimestamp(source.supersededAt ?? source.updatedAt ?? createdAt, () => createdAt) : null,
    messages,
    createdAt,
    updatedAt: normalizeTimestamp(source.updatedAt ?? defaults.updatedAt ?? createdAt, () => createdAt),
  };
}

export function createManualReviewThread({
  filePath,
  fileContent = '',
  startLine,
  endLine,
  selectedCode,
  content,
  title,
  id,
  messageId,
  sessionId,
  createdAt,
} = {}) {
  const normalizedPath = normalizeFilePath(filePath);
  if (!normalizedPath) throw new TypeError('A filePath is required to create a review thread');
  const comment = cleanText(content);
  if (!comment) throw new TypeError('A non-empty comment is required to create a review thread');

  const range = normalizeLineRange(startLine, endLine, lineCount(fileContent));
  const anchor = typeof selectedCode === 'string'
    ? selectedCode
    : extractLines(fileContent, range.startLine, range.endLine);
  if (!anchor.trim()) throw new TypeError('A non-empty code selection is required to create a review thread');
  const timestamp = normalizeTimestamp(createdAt);

  return normalizeReviewThread({
    id,
    filePath: normalizedPath,
    ...range,
    selectedCode: anchor,
    sourceHash: hashFileContent(fileContent),
    origin: 'user',
    reviewScope: 'selection',
    severity: 'note',
    category: 'discussion',
    title: cleanText(title, shorten(comment)),
    status: 'open',
    verdict: 'pending',
    sessionId,
    stale: false,
    messages: [{ id: messageId, role: 'user', content: comment, createdAt: timestamp }],
    createdAt: timestamp,
    updatedAt: timestamp,
  }, { maximumLine: lineCount(fileContent) });
}

export function createReviewThreadsFromFindings({
  filePath,
  fileContent = '',
  findings = [],
  reviewScope = 'file',
  reviewTarget,
  sessionId,
  provider,
  model,
  createdAt,
} = {}) {
  const normalizedPath = normalizeFilePath(filePath);
  if (!normalizedPath || !Array.isArray(findings)) return [];
  const maximumLine = lineCount(fileContent);
  const timestamp = normalizeTimestamp(createdAt);
  const sourceHash = hashFileContent(fileContent);

  return findings.flatMap((finding) => {
    if (!finding || typeof finding !== 'object') return [];
    const explanation = cleanText(finding.explanation ?? finding.description ?? finding.message);
    const title = cleanText(finding.title, shorten(explanation));
    if (!title && !explanation) return [];
    const range = normalizeLineRange(
      finding.startLine ?? finding.lineStart ?? finding.line,
      finding.endLine ?? finding.lineEnd ?? finding.startLine ?? finding.line,
      maximumLine,
    );
    const selectedCode = typeof finding.selectedCode === 'string' && finding.selectedCode.trim()
      ? finding.selectedCode
      : extractLines(fileContent, range.startLine, range.endLine);
    const initialMessage = explanation || title;

    return [normalizeReviewThread({
      filePath: normalizedPath,
      ...range,
      selectedCode,
      sourceHash,
      origin: 'ai',
      reviewScope: normalizeReviewScope(reviewScope),
      reviewTargetStartLine: Number.isInteger(reviewTarget?.startLine) ? reviewTarget.startLine : null,
      reviewTargetEndLine: Number.isInteger(reviewTarget?.endLine) ? reviewTarget.endLine : null,
      severity: finding.severity,
      category: finding.category,
      title,
      explanation,
      scenario: cleanText(finding.scenario ?? finding.trigger),
      suggestion: cleanText(finding.suggestion ?? finding.recommendation),
      status: 'open',
      verdict: 'pending',
      sessionId,
      reviewProvider: cleanText(provider),
      reviewModel: cleanText(model),
      stale: false,
      superseded: false,
      messages: [{
        id: finding.messageId,
        role: 'assistant',
        content: initialMessage,
        createdAt: timestamp,
      }],
      createdAt: timestamp,
      updatedAt: timestamp,
    }, { maximumLine, origin: 'ai', reviewScope: normalizeReviewScope(reviewScope) })];
  });
}

/** Creates a new auditable occurrence while carrying forward only human judgment. */
export function mergeAIReviewThreads(existingThreads, incomingThreads, reviewScope = 'file') {
  const scope = normalizeReviewScope(reviewScope);
  const previousByIdentity = new Map();
  for (const thread of sortReviewThreads((Array.isArray(existingThreads) ? existingThreads : [])
    .filter((thread) => thread?.origin === 'ai' && normalizeReviewScope(thread.reviewScope) === scope)
    .filter((thread) => !thread.stale))) {
    const key = cleanText(thread.findingKey) || reviewFindingKey(thread);
    if (!previousByIdentity.has(key)) previousByIdentity.set(key, thread);
  }

  return (Array.isArray(incomingThreads) ? incomingThreads : []).map((thread) => {
    const findingKey = cleanText(thread.findingKey) || reviewFindingKey(thread);
    const previous = previousByIdentity.get(findingKey);
    if (!previous) return thread;
    return {
      ...thread,
      id: thread.id === previous.id ? createId('thread') : thread.id,
      findingKey,
      previousThreadId: previous.id,
      lineageId: previous.lineageId || previous.id,
      verdict: normalizeVerdict(previous.verdict),
      verdictAt: previous.verdictAt || null,
      status: 'open',
      handledAt: null,
    };
  });
}

/** Marks findings missing from the latest run as historical without deleting their discussion. */
export function supersedeMissingAIReviewThreads(existingThreads, incomingThreads, {
  reviewScope = 'file',
  reviewTarget,
  supersededAt = new Date().toISOString(),
} = {}) {
  const scope = normalizeReviewScope(reviewScope);
  const incomingIds = new Set((Array.isArray(incomingThreads) ? incomingThreads : []).map((thread) => thread?.id));
  const isSameSession = (thread) => {
    if (thread?.origin !== 'ai' || normalizeReviewScope(thread.reviewScope) !== scope) return false;
    if (scope !== 'selection') return true;
    return Number(thread.reviewTargetStartLine) === Number(reviewTarget?.startLine)
      && Number(thread.reviewTargetEndLine) === Number(reviewTarget?.endLine);
  };

  return (Array.isArray(existingThreads) ? existingThreads : []).map((thread) => {
    if (!isSameSession(thread) || incomingIds.has(thread.id) || thread.superseded) return thread;
    return { ...thread, superseded: true, supersededAt, updatedAt: supersededAt };
  });
}

export function sortReviewThreads(threads) {
  return [...(Array.isArray(threads) ? threads : [])].sort((a, b) => {
    const statusDifference = STATUS_ORDER[effectiveStatus(a)] - STATUS_ORDER[effectiveStatus(b)];
    if (statusDifference) return statusDifference;
    const lineDifference = (Number(a?.startLine) || 1) - (Number(b?.startLine) || 1);
    if (lineDifference) return lineDifference;
    const severityDifference = SEVERITY_ORDER[normalizeReviewSeverity(a?.severity)]
      - SEVERITY_ORDER[normalizeReviewSeverity(b?.severity)];
    if (severityDifference) return severityDifference;
    return compareTimestampsNewestFirst(a?.updatedAt, b?.updatedAt);
  });
}

export function groupReviewThreadsByStartLine(threads, { sessionId } = {}) {
  const groups = new Map();
  for (const thread of sortReviewThreads(threads)) {
    if (!thread || thread.stale || thread.superseded) continue;
    if (sessionId && thread.sessionId !== sessionId) continue;
    const line = Math.max(1, Number(thread.startLine) || 1);
    if (!groups.has(line)) groups.set(line, []);
    groups.get(line).push(thread);
  }
  return [...groups.entries()].map(([line, groupedThreads]) => ({
    line,
    threads: groupedThreads,
    count: groupedThreads.length,
    severity: groupedThreads.reduce((best, thread) => (
      SEVERITY_ORDER[normalizeReviewSeverity(thread.severity)] < SEVERITY_ORDER[best]
        ? normalizeReviewSeverity(thread.severity)
        : best
    ), 'note'),
  }));
}

export function getReviewThreadLineage(collection, threadId) {
  const current = findThread(collection, threadId);
  if (!current) return [];
  const lineage = [];
  const seen = new Set([current.id]);
  let previousId = current.previousThreadId;
  while (previousId && !seen.has(previousId)) {
    const previous = findThread(collection, previousId);
    if (!previous) break;
    lineage.unshift(previous);
    seen.add(previous.id);
    previousId = previous.previousThreadId;
  }
  return lineage;
}

export function getReviewThreadsForFile(collection, filePath, options = {}) {
  const normalizedPath = normalizeFilePath(filePath);
  const candidates = Array.isArray(collection)
    ? collection
    : (Array.isArray(collection?.[normalizedPath]) ? collection[normalizedPath] : []);
  const requestedStatus = cleanText(options.status, 'all').toLowerCase();

  const filtered = candidates.filter((thread) => {
    if (normalizeFilePath(thread?.filePath) !== normalizedPath) return false;
    const status = effectiveStatus(thread);
    if (options.includeStale === false && status === 'stale') return false;
    if (requestedStatus === 'all') return true;
    if (requestedStatus === 'resolved') return status === 'handled';
    return status === requestedStatus;
  });
  return sortReviewThreads(filtered);
}

/** Upserts one or more threads and preserves the input collection shape. */
export function upsertReviewThreads(collection, incomingThreads) {
  const incoming = (Array.isArray(incomingThreads) ? incomingThreads : [incomingThreads])
    .filter((thread) => thread && normalizeFilePath(thread.filePath));
  if (!incoming.length) return collection;

  if (Array.isArray(collection)) {
    const next = [...collection];
    for (const rawThread of incoming) {
      const index = next.findIndex((thread) => thread?.id && thread.id === rawThread.id);
      const thread = normalizeReviewThread(index >= 0 ? { ...next[index], ...rawThread } : rawThread);
      if (index >= 0) next[index] = thread;
      else next.push(thread);
    }
    return next;
  }

  const next = { ...(collection && typeof collection === 'object' ? collection : {}) };
  for (const rawThread of incoming) {
    const filePath = normalizeFilePath(rawThread.filePath);
    const current = Array.isArray(next[filePath]) ? next[filePath] : [];
    const index = current.findIndex((thread) => thread?.id && thread.id === rawThread.id);
    const thread = normalizeReviewThread(index >= 0 ? { ...current[index], ...rawThread, filePath } : { ...rawThread, filePath });
    const fileThreads = [...current];
    if (index >= 0) fileThreads[index] = thread;
    else fileThreads.push(thread);
    next[filePath] = fileThreads;
  }
  return next;
}

/** Appends a message to a thread and preserves the input collection shape. */
export function appendReviewMessage(collection, threadId, message, metadata = {}) {
  const current = findThread(collection, threadId);
  if (!current) return collection;
  const createdAt = normalizeTimestamp(
    (typeof message === 'object' && message?.createdAt) ?? metadata.createdAt,
  );
  const nextMessage = createReviewMessage(message, {
    ...metadata,
    createdAt,
    role: metadata.role || 'user',
  });
  if (!nextMessage) return collection;

  return mapThreadCollection(collection, (thread) => {
    if (thread?.id !== threadId) return thread;
    return {
      ...thread,
      messages: [...(Array.isArray(thread.messages) ? thread.messages : []), nextMessage],
      status: metadata.reopen ? 'open' : normalizeStatus(thread.status),
      updatedAt: createdAt,
    };
  });
}

export function markReviewMessageFailed(collection, threadId, messageId, metadata = {}) {
  const updatedAt = normalizeTimestamp(metadata.updatedAt);
  return mapThreadCollection(collection, (thread) => {
    if (thread?.id !== threadId) return thread;
    const messages = (Array.isArray(thread.messages) ? thread.messages : []).map((message) => (
      message?.id === messageId ? { ...message, failed: true } : message
    ));
    return { ...thread, messages, updatedAt };
  });
}

export function setReviewThreadStatus(collection, threadId, status, metadata = {}) {
  const current = findThread(collection, threadId);
  if (!current) return collection;
  const normalizedStatus = normalizeStatus(status, normalizeStatus(current.status));
  const updatedAt = normalizeTimestamp(metadata.updatedAt);
  return mapThreadCollection(collection, (thread) => thread?.id === threadId ? {
    ...thread,
    status: normalizedStatus,
    handledAt: normalizedStatus === 'handled' ? updatedAt : null,
    updatedAt,
  } : thread);
}

export function setReviewThreadVerdict(collection, threadId, verdict, metadata = {}) {
  const current = findThread(collection, threadId);
  if (!current || current.origin !== 'ai') return collection;
  const normalizedVerdict = normalizeVerdict(verdict);
  const updatedAt = normalizeTimestamp(metadata.updatedAt);
  return mapThreadCollection(collection, (thread) => thread?.id === threadId ? {
    ...thread,
    verdict: normalizedVerdict,
    verdictAt: normalizedVerdict === 'pending' ? null : updatedAt,
    updatedAt,
  } : thread);
}

/**
 * Reconciles a file's anchors after its source changes. Exact, unique matches
 * move with the code; missing or duplicate matches become stale.
 */
export function reconcileReviewThreadsForFile(collection, filePath, fileContent = '') {
  const normalizedPath = normalizeFilePath(filePath);
  const currentHash = hashFileContent(fileContent);
  const maximumLine = lineCount(fileContent);

  return mapThreadCollection(collection, (thread) => {
    if (normalizeFilePath(thread?.filePath) !== normalizedPath) return thread;
    if (thread.sourceHash === currentHash) {
      if (!thread.stale && !thread.staleReason) return thread;
      return { ...thread, stale: false, staleReason: null };
    }

    const match = uniqueAnchorLine(fileContent, thread.selectedCode);
    if (match.kind !== 'unique') {
      const reason = match.kind === 'ambiguous' ? 'ambiguous-match' : 'code-not-found';
      if (thread.stale && thread.staleReason === reason) return thread;
      return { ...thread, stale: true, staleReason: reason };
    }

    const originalRange = normalizeLineRange(thread.startLine, thread.endLine);
    const span = originalRange.endLine - originalRange.startLine;
    const relocatedRange = normalizeLineRange(match.startLine, match.startLine + span, maximumLine);
    const derivedFindingKey = reviewFindingKey(thread);
    const findingKey = !cleanText(thread.findingKey) || thread.findingKey === derivedFindingKey
      ? reviewFindingKey({ ...thread, ...relocatedRange, filePath: normalizedPath })
      : thread.findingKey;
    return {
      ...thread,
      ...relocatedRange,
      findingKey,
      sourceHash: currentHash,
      stale: false,
      staleReason: null,
    };
  });
}
