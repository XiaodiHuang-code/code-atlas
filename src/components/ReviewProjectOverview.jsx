import React, { useMemo } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Download,
  FileCode2,
  FileJson,
  FileText,
  LoaderCircle,
  MessageSquareText,
  Plus,
  SkipForward,
  Sparkles,
  Square,
} from 'lucide-react';
import { useI18n } from '../i18n';

const SEVERITY_ORDER = { error: 0, warning: 1, suggestion: 2, note: 3 };

function translated(t, key, fallback, params) {
  const value = t(key, params);
  return !value || value === key ? fallback : value;
}

function sessionId(session) {
  return String(session?.id || session?.sessionId || session?.batchId || '');
}

function threadSessionId(thread) {
  return String(thread?.sessionId || thread?.reviewSessionId || thread?.batchId || thread?.reviewBatchId || '');
}

function isHandled(thread) {
  return thread?.status === 'handled' || thread?.status === 'resolved';
}

function severityKind(value) {
  if (value === 'critical' || value === 'error') return 'error';
  if (value === 'warning' || value === 'warn') return 'warning';
  if (value === 'suggestion' || value === 'info') return 'suggestion';
  return 'note';
}

function severityIcon(kind, size = 12) {
  if (kind === 'error') return <AlertCircle size={size} />;
  if (kind === 'warning') return <AlertTriangle size={size} />;
  if (kind === 'suggestion') return <Sparkles size={size} />;
  return <CircleDot size={size} />;
}

function sessionLabel(session, t) {
  const createdAt = session?.createdAt || session?.startedAt || session?.reviewedAt;
  const parsedDate = createdAt ? new Date(createdAt) : null;
  const date = parsedDate && !Number.isNaN(parsedDate.getTime())
    ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(parsedDate)
    : translated(t, 'reviewBatchUnknownTime', 'Unknown time');
  const scope = session?.label || session?.name || session?.title;
  return scope ? `${scope} · ${date}` : translated(t, 'reviewBatchOption', `Review · ${date}`, { date });
}

function statusLabel(status, t) {
  const normalized = String(status || 'completed').toLowerCase();
  const labels = {
    draft: ['reviewBatchStatusDraft', 'Draft'],
    pending: ['reviewBatchStatusPending', 'Pending'],
    running: ['reviewBatchStatusRunning', 'Running'],
    completed: ['reviewBatchStatusCompleted', 'Completed'],
    partial: ['reviewBatchStatusPartial', 'Partially completed'],
    failed: ['reviewBatchStatusFailed', 'Failed'],
    cancelled: ['reviewBatchStatusCancelled', 'Cancelled'],
    canceled: ['reviewBatchStatusCancelled', 'Cancelled'],
    interrupted: ['reviewBatchStatusInterrupted', 'Interrupted'],
  };
  const [key, fallback] = labels[normalized] || ['reviewBatchStatusCompleted', 'Completed'];
  return translated(t, key, fallback);
}

function normalizeProgress(batchProgress, selectedSession, selectedSessionId, fallbackTotal) {
  const selectedProgress = selectedSessionId && batchProgress?.[selectedSessionId]
    ? batchProgress[selectedSessionId]
    : batchProgress?.sessionId === selectedSessionId ? batchProgress : {};
  const total = Math.max(0, Number(
    selectedProgress.totalFiles
    ?? selectedProgress.total
    ?? selectedSession?.totalFiles
    ?? selectedSession?.fileCount
    ?? selectedSession?.targets?.length
    ?? fallbackTotal,
  ) || 0);
  const settledTargets = (Array.isArray(selectedSession?.targets) ? selectedSession.targets : [])
    .filter((target) => ['completed', 'failed', 'cancelled', 'interrupted'].includes(target?.status)).length;
  const completed = Math.min(total || Number.MAX_SAFE_INTEGER, Math.max(0, Number(
    selectedProgress.completedFiles
    ?? selectedProgress.completed
    ?? selectedProgress.settled
    ?? selectedSession?.completedFiles
    ?? settledTargets
    ?? (selectedSession?.status === 'completed' ? total : 0),
  ) || 0));
  return {
    ...selectedProgress,
    total,
    completed,
    status: selectedProgress.status || selectedSession?.status || 'completed',
  };
}

function pathsFromSession(session) {
  const paths = session?.targets || session?.filePaths || session?.paths || session?.scope?.paths || session?.scope?.filePaths || [];
  return Array.isArray(paths) ? paths.map((item) => typeof item === 'string' ? item : item?.filePath || item?.path).filter(Boolean) : [];
}

export default function ReviewProjectOverview({
  sessions = [],
  selectedSessionId = '',
  onSelectSession,
  threadsByFile = {},
  batchProgress = {},
  onNewBatch,
  onCancelBatch,
  onOpenFile,
  onNextOpen,
  onExport,
  busy = false,
}) {
  const { t } = useI18n();
  const safeSessions = Array.isArray(sessions) ? sessions : [];
  const effectiveSessionId = String(selectedSessionId || sessionId(safeSessions[0]));
  const selectedSession = safeSessions.find((session) => sessionId(session) === effectiveSessionId) || safeSessions[0] || null;

  const fileRows = useMemo(() => {
    const sessionPaths = pathsFromSession(selectedSession);
    const targetByPath = new Map((Array.isArray(selectedSession?.targets) ? selectedSession.targets : [])
      .map((target) => [target?.filePath || target?.path, target]).filter(([path]) => path));
    const selectedProgress = batchProgress?.[effectiveSessionId]
      || (batchProgress?.sessionId === effectiveSessionId ? batchProgress : {});
    const progressFiles = selectedProgress?.files || {};
    const progressPaths = Array.isArray(progressFiles)
      ? progressFiles.map((item) => item?.path).filter(Boolean)
      : Object.keys(progressFiles || {});
    const threadPaths = Object.entries(threadsByFile || {})
      .filter(([, fileThreads]) => (Array.isArray(fileThreads) ? fileThreads : []).some((thread) => {
        const owner = threadSessionId(thread);
        return !effectiveSessionId || owner === effectiveSessionId;
      }))
      .map(([filePath]) => filePath);
    const paths = [...new Set([...sessionPaths, ...threadPaths, ...progressPaths])];

    return paths.map((filePath) => {
      const allThreads = Array.isArray(threadsByFile?.[filePath]) ? threadsByFile[filePath] : [];
      const threads = allThreads.filter((thread) => {
        const owner = threadSessionId(thread);
        return !effectiveSessionId || owner === effectiveSessionId;
      });
      const openThreads = threads.filter((thread) => !isHandled(thread) && !thread?.stale && !thread?.superseded);
      const severities = { error: 0, warning: 0, suggestion: 0, note: 0 };
      openThreads.forEach((thread) => { severities[severityKind(thread?.severity)] += 1; });
      const fileProgress = Array.isArray(progressFiles)
        ? progressFiles.find((item) => item?.path === filePath) || {}
        : progressFiles?.[filePath] || {};
      const target = targetByPath.get(filePath) || {};
      const confirmed = threads.filter((thread) => thread?.verdict === 'confirmed' || thread?.decision === 'confirmed').length;
      const falsePositive = threads.filter((thread) => ['false_positive', 'false-positive'].includes(thread?.verdict || thread?.decision)).length;
      const firstOpen = [...openThreads].sort((left, right) => (
        SEVERITY_ORDER[severityKind(left?.severity)] - SEVERITY_ORDER[severityKind(right?.severity)]
      ))[0];
      return {
        filePath,
        threads,
        openThreads,
        severities,
        confirmed,
        falsePositive,
        firstOpen,
        status: fileProgress.status || target.status || (threads.length ? 'completed' : 'pending'),
      };
    }).sort((left, right) => {
      const leftSeverity = left.firstOpen ? SEVERITY_ORDER[severityKind(left.firstOpen.severity)] : 9;
      const rightSeverity = right.firstOpen ? SEVERITY_ORDER[severityKind(right.firstOpen.severity)] : 9;
      return leftSeverity - rightSeverity || right.openThreads.length - left.openThreads.length || left.filePath.localeCompare(right.filePath);
    });
  }, [batchProgress, effectiveSessionId, selectedSession, threadsByFile]);

  const progress = normalizeProgress(batchProgress, selectedSession, effectiveSessionId, fileRows.length);
  const currentThreads = fileRows.flatMap((file) => file.threads);
  const openCount = fileRows.reduce((sum, file) => sum + file.openThreads.length, 0);
  const handledCount = currentThreads.filter(isHandled).length;
  const confirmedCount = currentThreads.filter((thread) => thread?.verdict === 'confirmed' || thread?.decision === 'confirmed').length;
  const falsePositiveCount = currentThreads.filter((thread) => ['false_positive', 'false-positive'].includes(thread?.verdict || thread?.decision)).length;
  const status = String(progress.status || 'completed').toLowerCase();
  const running = status === 'running' || status === 'pending';
  const cancellable = running && selectedSession?.scope === 'project';
  const percent = progress.total ? Math.round((progress.completed / progress.total) * 100) : 0;

  return (
    <section className="review-project-overview review-v2-surface" aria-label={translated(t, 'reviewProjectOverview', 'Project review overview')}>
      <div className="review-batch-bar">
        <label className="review-batch-select">
          <span>{translated(t, 'reviewBatch', 'Review batch')}</span>
          <select
            value={effectiveSessionId}
            onChange={(event) => onSelectSession?.(event.target.value)}
            disabled={safeSessions.length === 0}
            aria-label={translated(t, 'reviewSelectBatch', 'Select review batch')}
          >
            {safeSessions.length === 0 && <option value="">{translated(t, 'reviewNoBatches', 'No review batches')}</option>}
            {safeSessions.map((session) => (
              <option key={sessionId(session)} value={sessionId(session)}>
                {sessionLabel(session, t)} · {statusLabel(session?.status, t)}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="review-v2-icon-button" onClick={onNewBatch} disabled={busy} aria-label={translated(t, 'reviewNewBatch', 'New review batch')} title={translated(t, 'reviewNewBatch', 'New review batch')}>
          <Plus size={15} />
        </button>
      </div>

      {selectedSession ? (
        <>
          <div className="review-project-progress" aria-live="polite">
            <div className="review-project-progress-heading">
              <div>
                <span className={`review-batch-status status-${status}`}>
                  {running && <LoaderCircle size={12} className="review-spin" />}
                  {statusLabel(status, t)}
                </span>
                <strong>{translated(t, 'reviewBatchFileProgress', `${progress.completed}/${progress.total} files reviewed`, { completed: progress.completed, total: progress.total })}</strong>
              </div>
              <span>{percent}%</span>
            </div>
            <progress value={progress.completed} max={Math.max(1, progress.total)} aria-label={translated(t, 'reviewBatchProgress', 'Review progress')} />
            {progress.currentFile && (
              <p title={progress.currentFile}>{translated(t, 'reviewBatchReviewingFile', `Reviewing ${progress.currentFile}`, { file: progress.currentFile })}</p>
            )}
          </div>

          <div className="review-project-metrics">
            <span><MessageSquareText size={13} /> <strong>{openCount}</strong> {t('reviewFilterOpen')}</span>
            <span><CheckCircle2 size={13} /> <strong>{handledCount}</strong> {t('reviewFilterHandled')}</span>
            <span><Check size={13} /> <strong>{confirmedCount}</strong> {translated(t, 'reviewVerdictConfirmed', 'Confirmed')}</span>
            <span><CircleDot size={13} /> <strong>{falsePositiveCount}</strong> {translated(t, 'reviewVerdictFalsePositive', 'False positive')}</span>
          </div>

          <div className="review-project-actions">
            <button type="button" className="review-v2-primary-button" onClick={onNextOpen} disabled={!openCount}>
              <SkipForward size={14} /> {translated(t, 'reviewNextOpen', 'Next open item')}
            </button>
            {cancellable && (
              <button type="button" className="review-v2-danger-button" onClick={() => onCancelBatch?.(effectiveSessionId)}>
                <Square size={12} /> {translated(t, 'reviewCancelBatch', 'Stop review')}
              </button>
            )}
          </div>

          <div className="review-export-row" aria-label={translated(t, 'reviewExport', 'Export review')}>
            <span><Download size={12} /> {translated(t, 'reviewExport', 'Export')}</span>
            <button type="button" onClick={() => onExport?.('markdown', effectiveSessionId)}><FileText size={12} /> Markdown</button>
            <button type="button" onClick={() => onExport?.('json', effectiveSessionId)}><FileJson size={12} /> JSON</button>
          </div>

          <div className="review-project-file-list" aria-label={translated(t, 'reviewBatchFiles', 'Files in this review batch')}>
            {fileRows.length ? fileRows.map((file) => {
              const parts = file.filePath.split('/');
              const name = parts.pop();
              const directory = parts.join('/');
              const fileStatus = String(file.status || 'pending').toLowerCase();
              return (
                <button
                  type="button"
                  className="review-project-file"
                  key={file.filePath}
                  onClick={() => onOpenFile?.(file.filePath, file.firstOpen?.id || null)}
                  aria-label={translated(t, 'reviewOpenBatchFile', `Open ${file.filePath}`, { file: file.filePath })}
                >
                  <span className="review-project-file-icon"><FileCode2 size={14} /></span>
                  <span className="review-project-file-copy">
                    <strong>{name}</strong>
                    {directory && <small>{directory}</small>}
                  </span>
                  <span className="review-project-file-counts" aria-label={translated(t, 'reviewFileFindingCounts', `${file.openThreads.length} open findings`, { count: file.openThreads.length })}>
                    {Object.entries(file.severities).map(([kind, count]) => count > 0 && (
                      <i className={`severity-${kind}`} key={kind}>{severityIcon(kind)} {count}</i>
                    ))}
                    {!file.openThreads.length && fileStatus === 'completed' && <i className="status-completed"><Check size={12} /> {translated(t, 'reviewFileComplete', 'Done')}</i>}
                    {!file.openThreads.length && fileStatus !== 'completed' && <i className={`status-${fileStatus}`}>{statusLabel(fileStatus, t)}</i>}
                  </span>
                  <ChevronRight size={14} className="review-project-file-chevron" aria-hidden="true" />
                </button>
              );
            }) : (
              <div className="review-v2-empty">
                <FileCode2 size={22} />
                <strong>{translated(t, 'reviewBatchNoFiles', 'No files in this batch')}</strong>
                <p>{translated(t, 'reviewBatchNoFilesHint', 'Create a review batch and select the files that should be checked.')}</p>
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="review-v2-empty">
          <Sparkles size={22} />
          <strong>{translated(t, 'reviewNoBatches', 'No review batches')}</strong>
          <p>{translated(t, 'reviewNoBatchesHint', 'Start with core files or choose a limited set of files and folders.')}</p>
          <button type="button" className="review-v2-primary-button" onClick={onNewBatch} disabled={busy}><Plus size={14} /> {translated(t, 'reviewNewBatch', 'New review batch')}</button>
        </div>
      )}
    </section>
  );
}
