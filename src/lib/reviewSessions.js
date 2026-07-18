import {
  hashFileContent,
  normalizeFilePath,
  normalizeLineRange,
  reviewFindingKey,
} from './reviewThreads.js';

export const REVIEW_SCHEMA_VERSION = 2;

const SESSION_SCOPES = new Set(['file', 'selection', 'project']);
const SESSION_STATUSES = new Set([
  'running',
  'completed',
  'partial',
  'cancelled',
  'failed',
  'interrupted',
]);
const TARGET_STATUSES = new Set([
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);
const TERMINAL_SESSION_STATUSES = new Set([
  'completed',
  'partial',
  'cancelled',
  'failed',
  'interrupted',
]);
const TERMINAL_TARGET_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);
const REVIEW_VERDICTS = new Set(['pending', 'confirmed', 'false_positive']);

function cleanText(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function preserveText(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function timestamp(value, fallback = () => new Date().toISOString()) {
  if (typeof value === 'string' && value) return value;
  if (Number.isFinite(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return fallback();
}

function optionalTimestamp(value) {
  if (value == null || value === '') return null;
  return timestamp(value, () => null);
}

function createId(prefix, entropy = '') {
  if (!entropy && typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${hashFileContent(`${prefix}|${entropy || `${Date.now()}|${Math.random()}`}`)
    .replace(/^fnv1a64:/, '')}`;
}

function normalizeSessionScope(value, fallback = 'file') {
  const scope = cleanText(value).toLowerCase();
  return SESSION_SCOPES.has(scope) ? scope : fallback;
}

function normalizeSessionStatus(value, fallback = 'running') {
  const status = cleanText(value).toLowerCase();
  return SESSION_STATUSES.has(status) ? status : fallback;
}

function normalizeTargetStatus(value, fallback = 'queued') {
  const status = cleanText(value).toLowerCase();
  return TARGET_STATUSES.has(status) ? status : fallback;
}

function normalizeVerdict(value) {
  const verdict = cleanText(value).toLowerCase().replace(/[-\s]+/g, '_');
  if (verdict === 'falsepositive') return 'false_positive';
  return REVIEW_VERDICTS.has(verdict) ? verdict : 'pending';
}

function normalizeFindingKey(thread, filePath) {
  const existing = cleanText(thread?.findingKey);
  if (existing) return existing;
  const origin = cleanText(thread?.origin ?? thread?.source).toLowerCase();
  if (origin !== 'ai' && origin !== 'assistant') return null;
  return reviewFindingKey({ ...thread, filePath: normalizeFilePath(filePath) });
}

function normalizeTarget(rawTarget, sessionId, index = 0) {
  const source = rawTarget && typeof rawTarget === 'object' ? rawTarget : {};
  const filePath = normalizeFilePath(source.filePath ?? source.path);
  if (!filePath) throw new TypeError('A review target requires a filePath');

  const scope = normalizeSessionScope(source.scope, 'file') === 'selection' ? 'selection' : 'file';
  const range = scope === 'selection'
    ? normalizeLineRange(source.startLine, source.endLine ?? source.startLine)
    : { startLine: null, endLine: null };
  const sourceHash = cleanText(source.sourceHash)
    || (typeof source.fileContent === 'string' ? hashFileContent(source.fileContent) : null);
  const targetKey = [filePath, scope, range.startLine ?? '', range.endLine ?? ''].join(':');
  const id = cleanText(source.id) || createId('review_target', `${sessionId}|${targetKey}|${index}`);
  const status = normalizeTargetStatus(source.status);
  const createdAt = timestamp(source.createdAt, () => null);
  const startedAt = optionalTimestamp(source.startedAt)
    || (status === 'running' ? createdAt : null);
  const completedAt = optionalTimestamp(source.completedAt)
    || (TERMINAL_TARGET_STATUSES.has(status) ? startedAt || createdAt : null);

  return {
    id,
    filePath,
    scope,
    startLine: range.startLine,
    endLine: range.endLine,
    selectedCode: scope === 'selection' ? preserveText(source.selectedCode) : '',
    sourceHash,
    status,
    summary: preserveText(source.summary),
    findingCount: Math.max(0, Math.trunc(Number(source.findingCount) || 0)),
    threadIds: Array.isArray(source.threadIds)
      ? [...new Set(source.threadIds.map((value) => cleanText(String(value))).filter(Boolean))]
      : [],
    resultSnapshot: source.resultSnapshot && typeof source.resultSnapshot === 'object'
      ? source.resultSnapshot
      : null,
    provider: cleanText(source.provider),
    model: cleanText(source.model),
    error: source.error == null ? null : cleanText(String(source.error)) || null,
    startedAt,
    completedAt,
  };
}

function targetIdentity(target) {
  return [target.filePath, target.scope, target.startLine ?? '', target.endLine ?? ''].join(':');
}

function targetMatches(target, reference) {
  if (typeof reference === 'string') {
    return target.id === reference || target.filePath === normalizeFilePath(reference);
  }
  if (!reference || typeof reference !== 'object') return false;
  if (reference.id && target.id === reference.id) return true;
  const filePath = normalizeFilePath(reference.filePath ?? reference.path);
  if (!filePath || target.filePath !== filePath) return false;
  if (reference.startLine == null && reference.endLine == null) return true;
  return Number(target.startLine) === Number(reference.startLine)
    && Number(target.endLine) === Number(reference.endLine ?? reference.startLine);
}

function terminalSessionStatus(targets) {
  const stats = getReviewSessionStats({ targets });
  if (stats.total > 0 && stats.completed === stats.total) return 'completed';
  if (stats.completed > 0) return 'partial';
  if (stats.interrupted > 0) return 'interrupted';
  if (stats.failed > 0) return 'failed';
  if (stats.cancelled > 0) return 'cancelled';
  return 'interrupted';
}

function mergeAuditValue(currentValue, nextValue) {
  const current = cleanText(currentValue);
  const next = cleanText(nextValue);
  if (!next) return current;
  if (!current || current === next) return next;
  return 'mixed';
}

function mapSession(sessions, sessionId, mapper) {
  if (!Array.isArray(sessions)) return [];
  const index = sessions.findIndex((session) => session?.id === sessionId);
  if (index < 0) return sessions;
  const nextSession = mapper(sessions[index]);
  if (nextSession === sessions[index]) return sessions;
  const next = [...sessions];
  next[index] = nextSession;
  return next;
}

export function createReviewSession({
  id,
  title = '',
  scope,
  language = 'zh',
  status = 'running',
  targets = [],
  createdAt,
  startedAt,
  completedAt,
  cancelRequestedAt,
  updatedAt,
  error = null,
  summary = '',
  projectRef = '',
  provider = '',
  model = '',
} = {}) {
  if (!Array.isArray(targets) || !targets.length) {
    throw new TypeError('A review session requires at least one target');
  }
  const sessionCreatedAt = timestamp(createdAt);
  const sessionId = cleanText(id) || createId('review_session');
  const normalizedTargets = [];
  const seenTargets = new Set();
  targets.forEach((target, index) => {
    const normalized = normalizeTarget(target, sessionId, index);
    const identity = targetIdentity(normalized);
    if (seenTargets.has(identity)) return;
    seenTargets.add(identity);
    normalizedTargets.push(normalized);
  });
  if (!normalizedTargets.length) throw new TypeError('A review session requires a valid target');

  const inferredScope = normalizedTargets.length > 1
    ? 'project'
    : normalizedTargets[0].scope;
  const normalizedStatus = normalizeSessionStatus(status);
  const normalizedStartedAt = optionalTimestamp(startedAt)
    || (normalizedStatus === 'running' ? sessionCreatedAt : null);
  const normalizedCompletedAt = optionalTimestamp(completedAt)
    || (TERMINAL_SESSION_STATUSES.has(normalizedStatus) ? normalizedStartedAt || sessionCreatedAt : null);

  return {
    id: sessionId,
    title: cleanText(title),
    scope: normalizeSessionScope(scope, inferredScope),
    status: normalizedStatus,
    language: language === 'en' ? 'en' : 'zh',
    projectRef: cleanText(projectRef),
    provider: cleanText(provider),
    model: cleanText(model),
    targets: normalizedTargets,
    summary: preserveText(summary),
    error: error == null ? null : cleanText(String(error)) || null,
    createdAt: sessionCreatedAt,
    startedAt: normalizedStartedAt,
    completedAt: normalizedCompletedAt,
    cancelRequestedAt: optionalTimestamp(cancelRequestedAt),
    updatedAt: timestamp(updatedAt, () => normalizedCompletedAt || normalizedStartedAt || sessionCreatedAt),
  };
}

export function addReviewSession(sessions, session) {
  const current = Array.isArray(sessions) ? sessions : [];
  const normalized = createReviewSession(session);
  if (current.some((item) => item?.id === normalized.id)) return current;
  return [...current, normalized];
}

export function updateReviewSessionTarget(sessions, sessionId, targetReference, patch = {}, metadata = {}) {
  const changedAt = timestamp(metadata.updatedAt ?? patch.updatedAt);
  return mapSession(sessions, sessionId, (session) => {
    if (TERMINAL_SESSION_STATUSES.has(session?.status)) return session;
    const targetIndex = (Array.isArray(session.targets) ? session.targets : [])
      .findIndex((target) => targetMatches(target, targetReference));
    if (targetIndex < 0) return session;
    const currentTarget = session.targets[targetIndex];
    if (TERMINAL_TARGET_STATUSES.has(currentTarget.status)) return session;

    const nextStatus = normalizeTargetStatus(patch.status, currentTarget.status);
    const nextTarget = {
      ...currentTarget,
      status: nextStatus,
      summary: patch.summary === undefined ? currentTarget.summary : preserveText(patch.summary),
      findingCount: patch.findingCount === undefined
        ? currentTarget.findingCount
        : Math.max(0, Math.trunc(Number(patch.findingCount) || 0)),
      threadIds: patch.threadIds === undefined
        ? currentTarget.threadIds
        : [...new Set((Array.isArray(patch.threadIds) ? patch.threadIds : [])
          .map((value) => cleanText(String(value))).filter(Boolean))],
      resultSnapshot: patch.resultSnapshot === undefined
        ? currentTarget.resultSnapshot
        : (patch.resultSnapshot && typeof patch.resultSnapshot === 'object' ? patch.resultSnapshot : null),
      sourceHash: currentTarget.sourceHash
        || (patch.sourceHash === undefined ? null : cleanText(patch.sourceHash) || null),
      provider: patch.provider === undefined ? currentTarget.provider : cleanText(patch.provider),
      model: patch.model === undefined ? currentTarget.model : cleanText(patch.model),
      error: patch.error === undefined
        ? currentTarget.error
        : (patch.error == null ? null : cleanText(String(patch.error)) || null),
      startedAt: optionalTimestamp(patch.startedAt)
        || currentTarget.startedAt
        || (nextStatus === 'running' || TERMINAL_TARGET_STATUSES.has(nextStatus) ? changedAt : null),
      completedAt: optionalTimestamp(patch.completedAt)
        || (TERMINAL_TARGET_STATUSES.has(nextStatus) ? changedAt : null),
    };
    const targets = [...session.targets];
    targets[targetIndex] = nextTarget;
    return {
      ...session,
      provider: mergeAuditValue(session.provider, patch.provider),
      model: mergeAuditValue(session.model, patch.model),
      targets,
      updatedAt: changedAt,
    };
  });
}

export function finalizeReviewSession(sessions, sessionId, metadata = {}) {
  const finalizedAt = timestamp(metadata.completedAt ?? metadata.updatedAt);
  return mapSession(sessions, sessionId, (session) => {
    if (TERMINAL_SESSION_STATUSES.has(session?.status)) return session;
    const targets = (Array.isArray(session.targets) ? session.targets : []).map((target) => {
      if (target.status !== 'queued' && target.status !== 'running') return target;
      return {
        ...target,
        status: 'interrupted',
        error: target.error || cleanText(metadata.incompleteReason, 'session-finalized-before-target-completion'),
        startedAt: target.startedAt || finalizedAt,
        completedAt: finalizedAt,
      };
    });
    return {
      ...session,
      targets,
      status: terminalSessionStatus(targets),
      summary: metadata.summary === undefined ? session.summary : preserveText(metadata.summary),
      error: metadata.error === undefined
        ? session.error
        : (metadata.error == null ? null : cleanText(String(metadata.error)) || null),
      completedAt: finalizedAt,
      updatedAt: finalizedAt,
    };
  });
}

export function cancelReviewSession(sessions, sessionId, metadata = {}) {
  const cancelledAt = timestamp(metadata.cancelledAt ?? metadata.updatedAt);
  return mapSession(sessions, sessionId, (session) => {
    if (TERMINAL_SESSION_STATUSES.has(session?.status)) return session;
    const reason = cleanText(metadata.reason, 'cancelled-by-user');
    const targets = (Array.isArray(session.targets) ? session.targets : []).map((target) => {
      if (TERMINAL_TARGET_STATUSES.has(target.status)) return target;
      return {
        ...target,
        status: 'cancelled',
        error: target.error || reason,
        startedAt: target.startedAt,
        completedAt: cancelledAt,
      };
    });
    return {
      ...session,
      targets,
      status: terminalSessionStatus(targets),
      error: session.error,
      cancelRequestedAt: cancelledAt,
      completedAt: cancelledAt,
      updatedAt: cancelledAt,
    };
  });
}

export function interruptRunningReviewSessions(sessions, metadata = {}) {
  const interruptedAt = timestamp(metadata.interruptedAt ?? metadata.updatedAt);
  const reason = cleanText(metadata.reason, 'interrupted-on-restore');
  let changed = false;
  const next = (Array.isArray(sessions) ? sessions : []).map((session) => {
    if (session?.status !== 'running') return session;
    changed = true;
    const targets = (Array.isArray(session.targets) ? session.targets : []).map((target) => {
      if (target.status !== 'queued' && target.status !== 'running') return target;
      return {
        ...target,
        status: 'interrupted',
        error: target.error || reason,
        startedAt: target.startedAt,
        completedAt: interruptedAt,
      };
    });
    return {
      ...session,
      targets,
      status: terminalSessionStatus(targets),
      error: session.error || reason,
      completedAt: interruptedAt,
      updatedAt: interruptedAt,
    };
  });
  return changed ? next : (Array.isArray(sessions) ? sessions : []);
}

export function getReviewSessionStats(session) {
  const targets = Array.isArray(session?.targets) ? session.targets : [];
  const stats = {
    total: targets.length,
    queued: 0,
    running: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    interrupted: 0,
    processed: 0,
    remaining: 0,
    findingCount: 0,
    progress: 0,
  };
  targets.forEach((target) => {
    const status = normalizeTargetStatus(target?.status);
    stats[status] += 1;
    stats.findingCount += Math.max(0, Math.trunc(Number(target?.findingCount) || 0));
  });
  stats.processed = stats.completed + stats.failed + stats.cancelled + stats.interrupted;
  stats.remaining = Math.max(0, stats.total - stats.processed);
  stats.progress = stats.total ? Math.round((stats.processed / stats.total) * 100) : 0;
  return stats;
}

function comparableTimestamp(value) {
  if (Number.isFinite(value)) return value;
  const parsed = Date.parse(value || '');
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Returns both the session and its latest completed target for the file. */
export function latestSessionForFile(sessions, filePath, options = {}) {
  const normalizedPath = normalizeFilePath(filePath);
  if (!normalizedPath) return null;
  const candidates = [];
  (Array.isArray(sessions) ? sessions : []).forEach((session) => {
    (Array.isArray(session?.targets) ? session.targets : []).forEach((target) => {
      if (normalizeFilePath(target?.filePath) !== normalizedPath) return;
      if (!options.includeIncomplete && target.status !== 'completed') return;
      candidates.push({ session, target });
    });
  });
  candidates.sort((left, right) => {
    const leftTime = comparableTimestamp(left.target.completedAt || left.session.completedAt || left.session.createdAt);
    const rightTime = comparableTimestamp(right.target.completedAt || right.session.completedAt || right.session.createdAt);
    return rightTime - leftTime;
  });
  return candidates[0] || null;
}

function migrateReviewThread(thread, filePath, index) {
  const source = thread && typeof thread === 'object' ? thread : {};
  const normalizedPath = normalizeFilePath(source.filePath || filePath);
  const id = cleanText(source.id)
    || createId('legacy_review', `${normalizedPath}|${index}|${source.createdAt || ''}|${source.title || ''}`);
  const reviewed = source.reviewedLocation && typeof source.reviewedLocation === 'object'
    ? source.reviewedLocation
    : source;
  const reviewedPath = normalizeFilePath(reviewed.filePath || normalizedPath);
  const reviewedRange = normalizeLineRange(reviewed.startLine, reviewed.endLine ?? reviewed.startLine);
  const verdict = normalizeVerdict(source.verdict);

  return {
    ...source,
    id,
    filePath: normalizedPath,
    sessionId: cleanText(source.sessionId) || null,
    findingKey: normalizeFindingKey(source, normalizedPath),
    lineageId: cleanText(source.lineageId) || id,
    previousThreadId: cleanText(source.previousThreadId) || null,
    verdict,
    verdictAt: verdict === 'pending' ? null : optionalTimestamp(source.verdictAt),
    handledAt: optionalTimestamp(source.handledAt),
    reviewedLocation: {
      filePath: reviewedPath,
      startLine: reviewedRange.startLine,
      endLine: reviewedRange.endLine,
      selectedCode: preserveText(reviewed.selectedCode),
      sourceHash: cleanText(reviewed.sourceHash) || null,
    },
  };
}

function migrateThreadCollection(collection) {
  if (!collection || typeof collection !== 'object' || Array.isArray(collection)) return {};
  return Object.fromEntries(Object.entries(collection).map(([filePath, threads]) => [
    normalizeFilePath(filePath),
    Array.isArray(threads)
      ? threads.map((thread, index) => migrateReviewThread(thread, filePath, index))
      : [],
  ]));
}

function migrateSessions(sessions) {
  const migrated = [];
  for (const session of Array.isArray(sessions) ? sessions : []) {
    try {
      migrated.push(createReviewSession(session));
    } catch {
      // Invalid cached sessions are ignored; legacy threads remain available.
    }
  }
  return migrated;
}

/**
 * Migrates the review fields of a project snapshot without inventing sessions
 * for V1 threads. Unrelated snapshot fields are preserved.
 */
export function migrateReviewState(snapshot, options = {}) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const sessions = interruptRunningReviewSessions(migrateSessions(source.reviewSessions), {
    interruptedAt: options.restoredAt,
    reason: options.interruptionReason,
  });
  return {
    ...source,
    reviewSchemaVersion: REVIEW_SCHEMA_VERSION,
    reviewThreadsByFile: migrateThreadCollection(source.reviewThreadsByFile),
    reviewSummariesByFile: source.reviewSummariesByFile && typeof source.reviewSummariesByFile === 'object'
      ? source.reviewSummariesByFile
      : {},
    reviewSessions: sessions,
  };
}
