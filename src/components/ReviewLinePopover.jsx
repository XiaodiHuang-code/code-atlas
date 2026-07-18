import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  ExternalLink,
  History,
  LoaderCircle,
  MessageSquarePlus,
  RotateCcw,
  Send,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../i18n';

const SEVERITY_ORDER = { error: 0, warning: 1, suggestion: 2, note: 3 };

function translated(t, key, fallback, params) {
  const value = t(key, params);
  return !value || value === key ? fallback : value;
}

function isHandled(thread) {
  return thread?.status === 'handled' || thread?.status === 'resolved';
}

function isAIThread(thread) {
  return thread?.origin === 'ai'
    || thread?.source === 'ai'
    || thread?.source === 'assistant';
}

function severityKind(value) {
  if (value === 'critical' || value === 'error') return 'error';
  if (value === 'warning' || value === 'warn') return 'warning';
  if (value === 'suggestion' || value === 'info') return 'suggestion';
  return 'note';
}

function severityIcon(kind, size = 13) {
  if (kind === 'error') return <AlertCircle size={size} />;
  if (kind === 'warning') return <AlertTriangle size={size} />;
  if (kind === 'suggestion') return <Sparkles size={size} />;
  return <CircleDot size={size} />;
}

function normalizeVerdict(thread) {
  const value = thread?.verdict || thread?.decision || 'pending';
  if (value === 'confirmed') return 'confirmed';
  if (value === 'false-positive' || value === 'false_positive') return 'false_positive';
  return 'pending';
}

function threadPreview(thread) {
  if (thread?.explanation) return thread.explanation;
  const messages = Array.isArray(thread?.messages) ? thread.messages : [];
  return messages[0]?.content || thread?.content || '';
}

export default function ReviewLinePopover({
  threads = [],
  line = 1,
  top = 48,
  bottom = null,
  availableHeight = null,
  onClose,
  onOpenThread,
  onAddComment,
  onReply,
  onSetVerdict,
  onToggleHandled,
  busy = false,
  replyingThreadId = null,
  replyDrafts: controlledReplyDrafts = null,
  setReplyDraft,
}) {
  const { t } = useI18n();
  const safeThreads = useMemo(() => (Array.isArray(threads) ? [...threads] : []).sort((left, right) => {
    const handledDifference = Number(isHandled(left)) - Number(isHandled(right));
    const severityDifference = SEVERITY_ORDER[severityKind(left?.severity)] - SEVERITY_ORDER[severityKind(right?.severity)];
    return handledDifference || severityDifference || String(left?.createdAt || '').localeCompare(String(right?.createdAt || ''));
  }), [threads]);
  const [activeThreadId, setActiveThreadId] = useState(() => safeThreads[0]?.id || null);
  const [localReplyDrafts, setLocalReplyDrafts] = useState({});
  const replyDrafts = controlledReplyDrafts && typeof controlledReplyDrafts === 'object'
    ? controlledReplyDrafts
    : localReplyDrafts;
  const updateReplyDraft = (threadId, value) => {
    if (setReplyDraft) setReplyDraft(threadId, value);
    else setLocalReplyDrafts((current) => ({ ...current, [threadId]: value }));
  };

  useEffect(() => {
    if (!safeThreads.length) {
      onClose?.();
      return;
    }
    if (!safeThreads.some((thread) => thread.id === activeThreadId)) setActiveThreadId(safeThreads[0].id);
  }, [activeThreadId, onClose, safeThreads]);

  useEffect(() => {
    const handleEscape = (event) => {
      if (event.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [onClose]);

  if (!safeThreads.length) return null;

  const activeIndex = Math.max(0, safeThreads.findIndex((thread) => thread.id === activeThreadId));
  const thread = safeThreads[activeIndex] || safeThreads[0];
  const kind = severityKind(thread?.severity);
  const handled = isHandled(thread);
  const verdict = normalizeVerdict(thread);
  const historical = Boolean(thread?.stale || thread?.superseded);
  const showVerdict = isAIThread(thread) && !historical;
  const messages = Array.isArray(thread?.messages) ? thread.messages : [];
  const latestMessage = messages[messages.length - 1];
  const draft = replyDrafts[thread.id] || '';
  const replying = replyingThreadId === thread.id;
  const replyBlocked = Boolean(busy || replying);
  const numericBottom = Number(bottom);
  const placedAbove = bottom != null && Number.isFinite(numericBottom);
  const safeTop = Math.max(8, Number(top) || 48);
  const safeBottom = Math.max(8, numericBottom || 8);
  const safeAvailableHeight = Number.isFinite(Number(availableHeight))
    ? Math.max(64, Number(availableHeight))
    : null;
  const placementStyle = {
    ...(placedAbove ? { top: 'auto', bottom: `${safeBottom}px` } : { top: `${safeTop}px` }),
    ...(safeAvailableHeight ? { '--review-line-available-height': `${safeAvailableHeight}px` } : {}),
  };

  const move = (direction) => {
    const nextIndex = (activeIndex + direction + safeThreads.length) % safeThreads.length;
    setActiveThreadId(safeThreads[nextIndex].id);
  };

  const submitReply = async (event) => {
    event.preventDefault();
    const content = draft.trim();
    if (!content || replyBlocked || historical) return;
    try {
      const result = onReply?.(thread.id, content);
      const resolved = result && typeof result.then === 'function' ? await result : result;
      if (resolved !== false) {
        updateReplyDraft(thread.id, '');
      }
    } catch {
      // The parent owns error presentation; retaining the draft makes retry safe.
    }
  };

  const setVerdict = (nextVerdict) => {
    if (!showVerdict) return;
    onSetVerdict?.(thread.id, verdict === nextVerdict ? 'pending' : nextVerdict);
  };

  return (
    <aside
      className={`review-line-popover review-v2-surface severity-${kind}`}
      style={placementStyle}
      role="dialog"
      aria-modal="false"
      aria-label={translated(t, 'reviewLineComments', `Review comments on line ${line}`, { line })}
    >
      <header className="review-line-popover-header">
        <div>
          <strong>{t('reviewLine', { line })}</strong>
          <span>{translated(t, 'reviewCommentCount', `${safeThreads.length} comments`, { count: safeThreads.length })}</span>
        </div>
        <div className="review-line-popover-nav">
          {safeThreads.length > 1 && (
            <>
              <button type="button" onClick={() => move(-1)} aria-label={translated(t, 'reviewPreviousComment', 'Previous comment')} title={translated(t, 'reviewPreviousComment', 'Previous comment')}>
                <ChevronLeft size={14} />
              </button>
              <span>{activeIndex + 1}/{safeThreads.length}</span>
              <button type="button" onClick={() => move(1)} aria-label={translated(t, 'reviewNextComment', 'Next comment')} title={translated(t, 'reviewNextComment', 'Next comment')}>
                <ChevronRight size={14} />
              </button>
            </>
          )}
          <button type="button" onClick={onClose} aria-label={t('close')} title={t('close')}><X size={15} /></button>
        </div>
      </header>

      <div className="review-line-popover-body">
        <div className="review-line-thread-meta">
          <span className={`severity-${kind}`}>{severityIcon(kind)} {t(`reviewSeverity${kind[0].toUpperCase()}${kind.slice(1)}`)}</span>
          {thread?.category && <span>{t(`reviewCategory${thread.category[0].toUpperCase()}${thread.category.slice(1)}`)}</span>}
          {handled && <span className="handled"><Check size={11} /> {t('reviewHandled')}</span>}
          {thread?.superseded && <span><History size={11} /> {t('reviewSuperseded')}</span>}
          {thread?.stale && <span><AlertTriangle size={11} /> {t('reviewStale')}</span>}
        </div>

        <h3>{thread?.title || t('reviewUntitledComment')}</h3>
        {threadPreview(thread) && <p className="review-line-thread-preview">{threadPreview(thread)}</p>}

        {latestMessage && latestMessage.content !== threadPreview(thread) && (
          <div className={`review-line-latest-message ${latestMessage.role === 'assistant' || latestMessage.role === 'ai' ? 'assistant' : 'user'}`}>
            <span>{latestMessage.role === 'assistant' || latestMessage.role === 'ai' ? t('reviewAIReviewer') : t('reviewYou')}</span>
            <p>{latestMessage.content}</p>
          </div>
        )}

        {historical ? (
          <div className="review-line-history-notice">
            {thread.stale ? <AlertTriangle size={13} /> : <History size={13} />}
            <span>{t(thread.stale ? 'reviewStaleHint' : 'reviewSupersededHint')}</span>
          </div>
        ) : (
          <>
            {showVerdict && (
              <div className="review-line-verdicts" aria-label={translated(t, 'reviewVerdict', 'Finding verdict')}>
                <button type="button" className={verdict === 'confirmed' ? 'active confirmed' : ''} onClick={() => setVerdict('confirmed')} aria-pressed={verdict === 'confirmed'}>
                  <CheckCircle2 size={13} /> {translated(t, 'reviewVerdictConfirmed', 'Confirmed')}
                </button>
                <button type="button" className={verdict === 'false_positive' ? 'active false-positive' : ''} onClick={() => setVerdict('false_positive')} aria-pressed={verdict === 'false_positive'}>
                  <XCircle size={13} /> {translated(t, 'reviewVerdictFalsePositive', 'False positive')}
                </button>
              </div>
            )}

            <form className="review-line-reply" onSubmit={submitReply}>
              <textarea
                value={draft}
                onChange={(event) => updateReplyDraft(thread.id, event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') submitReply(event);
                }}
                placeholder={t('reviewReplyPlaceholder')}
                aria-label={t('reviewReplyPlaceholder')}
                rows={2}
                disabled={replyBlocked}
              />
              <button type="submit" disabled={replyBlocked || !draft.trim()} aria-label={t('send')} title={t('send')}>
                {replying ? <LoaderCircle size={14} className="review-spin" /> : <Send size={14} />}
              </button>
            </form>
            <span className="review-line-live-status" aria-live="polite">
              {replying ? t('reviewReplying') : ''}
            </span>
          </>
        )}
      </div>

      <footer className="review-line-popover-footer">
        <button type="button" onClick={() => onAddComment?.({ startLine: Number(line) || 1, endLine: Number(line) || 1 })}>
          <MessageSquarePlus size={13} /> {translated(t, 'reviewAddCommentHere', 'Add comment')}
        </button>
        {!historical && (
          <button type="button" onClick={() => onToggleHandled?.(thread.id)}>
            {handled ? <RotateCcw size={13} /> : <CheckCircle2 size={13} />}
            {handled ? t('reviewReopen') : t('reviewMarkHandled')}
          </button>
        )}
        <button type="button" className="primary" onClick={() => onOpenThread?.(thread)}>
          {translated(t, 'reviewOpenFullThread', 'Full discussion')} <ExternalLink size={12} />
        </button>
      </footer>
    </aside>
  );
}
