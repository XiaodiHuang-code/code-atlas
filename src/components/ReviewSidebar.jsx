import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleDot,
  Code2,
  CornerDownRight,
  FileCode2,
  History,
  LoaderCircle,
  MessageSquare,
  MessagesSquare,
  RotateCcw,
  ScanSearch,
  Send,
  Sparkles,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../i18n';
import ReviewProjectOverview from './ReviewProjectOverview';

const FILTERS = ['open', 'handled', 'all'];

function translated(t, key, fallback, params) {
  const value = t(key, params);
  return !value || value === key ? fallback : value;
}

function isHandled(thread) {
  return thread?.status === 'handled' || thread?.status === 'resolved';
}

function isAIThread(thread) {
  return thread?.origin === 'ai' || thread?.source === 'ai' || thread?.source === 'assistant';
}

function normalizeVerdict(thread) {
  const value = String(thread?.verdict || thread?.decision || 'pending').toLowerCase().replaceAll('-', '_');
  if (value === 'confirmed') return 'confirmed';
  if (value === 'false_positive') return 'false_positive';
  return 'pending';
}

function severityKind(severity) {
  if (severity === 'critical' || severity === 'error') return 'error';
  if (severity === 'warning' || severity === 'warn') return 'warning';
  if (severity === 'suggestion' || severity === 'info') return 'suggestion';
  return 'note';
}

function severityIcon(kind, size = 14) {
  if (kind === 'error') return <AlertCircle size={size} />;
  if (kind === 'warning') return <AlertTriangle size={size} />;
  if (kind === 'suggestion') return <Sparkles size={size} />;
  return <CircleDot size={size} />;
}

function lineLabel(t, thread) {
  const start = Number(thread?.startLine) || 1;
  const end = Math.max(start, Number(thread?.endLine) || start);
  return start === end
    ? t('reviewLine', { line: start })
    : t('reviewLineRange', { start, end });
}

function displayPath(filePath = '') {
  const parts = filePath.split('/').filter(Boolean);
  return {
    name: parts.pop() || filePath,
    directory: parts.join('/'),
  };
}

function Message({ message, t }) {
  const isAssistant = message?.role === 'assistant' || message?.role === 'ai';
  return (
    <div className={`review-message ${isAssistant ? 'assistant' : 'user'}`}>
      <div className="review-message-avatar" aria-hidden="true">
        {isAssistant ? <Bot size={13} /> : <User size={13} />}
      </div>
      <div className="review-message-body">
        <span className="review-message-author">
          {isAssistant ? t('reviewAIReviewer') : t('reviewYou')}
        </span>
        <div className="review-message-content">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>
            {message?.content || ''}
          </ReactMarkdown>
        </div>
        {message?.failed && (
          <span className="review-message-status failed">{t('reviewReplyIncomplete')}</span>
        )}
      </div>
    </div>
  );
}

export default function ReviewSidebar({
  show,
  onClose,
  width = 380,
  filePath = '',
  threads = [],
  selectedThreadId,
  onSelectThread,
  onJumpToThread,
  onReply,
  onToggleHandled,
  onSetVerdict,
  draftSelection,
  manualCommentInput = '',
  setManualCommentInput,
  onSubmitManualComment,
  onCancelManualComment,
  replyDrafts = {},
  setReplyDraft,
  replying = false,
  replyingThreadId = null,
  reviewing = false,
  reviewBusy = false,
  reviewDisabled = false,
  onRunFileReview,
  summary = '',
  error = '',
  panelMode = 'file',
  onPanelModeChange,
  sessions = [],
  selectedSessionId = '',
  onSelectSession,
  threadsByFile = {},
  batchProgress = {},
  onNewBatch,
  onCancelBatch,
  onOpenProjectFile,
  onNextOpen,
  onExport,
}) {
  const { language, t } = useI18n();
  const [filter, setFilter] = useState('open');
  const listRef = useRef(null);
  const threadRefs = useRef(new Map());
  const safeThreads = Array.isArray(threads) ? threads : [];
  const path = displayPath(filePath);

  const counts = useMemo(() => {
    const currentThreads = safeThreads.filter((thread) => !thread.stale && !thread.superseded);
    const openThreads = currentThreads.filter((thread) => !isHandled(thread));
    const handledThreads = currentThreads.filter(isHandled);
    return {
      open: openThreads.length,
      handled: handledThreads.length,
      all: safeThreads.length,
      stale: safeThreads.filter((thread) => thread.stale).length,
      superseded: safeThreads.filter((thread) => thread.superseded && !thread.stale).length,
      error: openThreads.filter((thread) => severityKind(thread.severity) === 'error').length,
      warning: openThreads.filter((thread) => severityKind(thread.severity) === 'warning').length,
      suggestion: openThreads.filter((thread) => severityKind(thread.severity) === 'suggestion').length,
      note: openThreads.filter((thread) => severityKind(thread.severity) === 'note').length,
    };
  }, [safeThreads]);

  const visibleThreads = useMemo(() => safeThreads.filter((thread) => {
    if (filter === 'all') return true;
    if (thread.stale || thread.superseded) return false;
    return filter === 'handled' ? isHandled(thread) : !isHandled(thread);
  }), [filter, safeThreads]);

  useEffect(() => {
    setFilter('open');
  }, [filePath]);

  useEffect(() => {
    if (!selectedThreadId) return;
    const selected = safeThreads.find((thread) => thread.id === selectedThreadId);
    if ((selected?.stale || selected?.superseded) && filter !== 'all') setFilter('all');
    else if (selected && isHandled(selected) && filter === 'open') setFilter('handled');
    else if (selected && !isHandled(selected) && filter === 'handled') setFilter('open');
  }, [filter, safeThreads, selectedThreadId]);

  useEffect(() => {
    if (!show || !selectedThreadId) return;
    const frame = requestAnimationFrame(() => {
      threadRefs.current.get(selectedThreadId)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedThreadId, show]);

  if (!show) return null;

  const submitManualComment = () => {
    const content = manualCommentInput.trim();
    if (!content) return;
    onSubmitManualComment?.(content);
  };

  const submitReply = (threadId) => {
    const content = typeof replyDrafts?.[threadId] === 'string'
      ? replyDrafts[threadId].trim()
      : '';
    if (!content || replying || reviewBusy) return;
    onReply?.(threadId, content);
  };

  const localLabel = (key, chinese, english, params) => translated(
    t,
    key,
    language === 'zh' ? chinese : english,
    params,
  );

  const draftStart = Number(draftSelection?.startLine) || 1;
  const draftEnd = Math.max(draftStart, Number(draftSelection?.endLine) || draftStart);
  const draftLabel = draftStart === draftEnd
    ? t('reviewLine', { line: draftStart })
    : t('reviewLineRange', { start: draftStart, end: draftEnd });

  return (
    <aside className="review-sidebar review-v2-surface" style={{ width: `${width}px` }} aria-label={t('reviewTitle')}>
      <header className="review-header">
        <div className="review-header-title">
          <span className="review-header-icon"><MessagesSquare size={15} /></span>
          <div>
            <strong>{t('reviewTitle')}</strong>
            <small>{t('reviewReadOnly')}</small>
          </div>
        </div>
        <button type="button" className="review-icon-button" onClick={onClose} title={t('closeReview')} aria-label={t('closeReview')}>
          <X size={16} />
        </button>
      </header>

      <nav
        className="review-overview"
        style={{ padding: '7px 10px' }}
        aria-label={localLabel('reviewPanelMode', '审查视图', 'Review view')}
      >
        <div className="review-filter-tabs" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
          <button
            type="button"
            className={panelMode === 'project' ? 'active' : ''}
            aria-current={panelMode === 'project' ? 'page' : undefined}
            onClick={() => onPanelModeChange?.('project')}
          >
            <ScanSearch size={12} />
            {localLabel('reviewProject', '项目', 'Project')}
          </button>
          <button
            type="button"
            className={panelMode !== 'project' ? 'active' : ''}
            aria-current={panelMode !== 'project' ? 'page' : undefined}
            onClick={() => onPanelModeChange?.('file')}
          >
            <FileCode2 size={12} />
            {localLabel('reviewCurrentFileMode', '当前文件', 'Current file')}
          </button>
        </div>
      </nav>

      {panelMode === 'project' ? (
        <ReviewProjectOverview
          sessions={sessions}
          selectedSessionId={selectedSessionId}
          onSelectSession={onSelectSession}
          threadsByFile={threadsByFile}
          batchProgress={batchProgress}
          onNewBatch={onNewBatch}
          onCancelBatch={onCancelBatch}
          onOpenFile={onOpenProjectFile}
          onNextOpen={onNextOpen}
          onExport={onExport}
          busy={reviewBusy}
        />
      ) : (
        <>

      <section className="review-file-context">
        <div className="review-file-row">
          <span className="review-file-icon"><FileCode2 size={15} /></span>
          <div className="review-file-copy" title={filePath || t('reviewNoFile')}>
            <strong>{path.name || t('reviewNoFile')}</strong>
            {path.directory && <small>{path.directory}</small>}
          </div>
        </div>
        <button
          type="button"
          className="review-run-button"
          onClick={onRunFileReview}
          disabled={!filePath || reviewBusy || reviewDisabled}
        >
          {reviewBusy ? <LoaderCircle className="review-spin" size={14} /> : <Sparkles size={14} />}
          <span>{reviewing ? t('reviewingFile') : reviewBusy ? t('reviewBusyElsewhere') : t('reviewCurrentFile')}</span>
        </button>
        <p className="review-scope-note">{t(reviewDisabled ? 'reviewSourceLoading' : 'reviewScopeNote')}</p>
      </section>

      {draftSelection && (
        <section className="review-draft" aria-label={t('reviewAddComment')}>
          <div className="review-section-heading">
            <div>
              <span className="review-eyebrow">{t('reviewNewComment')}</span>
              <strong>{draftLabel}</strong>
            </div>
            <button type="button" className="review-icon-button" onClick={onCancelManualComment} title={t('cancel')} aria-label={t('cancel')}>
              <X size={14} />
            </button>
          </div>
          {draftSelection.selectedCode && (
            <pre className="review-code-quote"><code>{draftSelection.selectedCode}</code></pre>
          )}
          <textarea
            className="review-textarea"
            value={manualCommentInput}
            onChange={(event) => setManualCommentInput?.(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') submitManualComment();
            }}
            placeholder={t('reviewCommentPlaceholder')}
            rows={3}
            autoFocus
          />
          <div className="review-compose-footer">
            <span>{t('reviewSubmitShortcut')}</span>
            <div>
              <button type="button" className="review-quiet-button" onClick={onCancelManualComment}>{t('cancel')}</button>
              <button
                type="button"
                className="review-primary-button"
                onClick={submitManualComment}
                disabled={!manualCommentInput.trim()}
              >
                <MessageSquare size={13} /> {t('reviewAddComment')}
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="review-overview">
        <div className="review-filter-tabs" role="tablist" aria-label={t('reviewFilter')}>
          {FILTERS.map((item) => (
            <button
              type="button"
              role="tab"
              aria-selected={filter === item}
              className={filter === item ? 'active' : ''}
              key={item}
              onClick={() => setFilter(item)}
            >
              {t(`reviewFilter${item[0].toUpperCase()}${item.slice(1)}`)}
              <span>{counts[item]}</span>
            </button>
          ))}
        </div>
        {(counts.open > 0 || counts.stale > 0 || counts.superseded > 0) && (
          <div className="review-severity-summary" aria-label={t('reviewSeverityOverview')}>
            {['error', 'warning', 'suggestion', 'note'].map((kind) => counts[kind] > 0 && (
              <span key={kind} className={`severity-${kind}`} title={t(`reviewSeverity${kind[0].toUpperCase()}${kind.slice(1)}`)}>
                {severityIcon(kind, 12)} {counts[kind]}
              </span>
            ))}
            {counts.stale > 0 && (
              <span className="severity-stale" title={t('reviewStale')}>
                <AlertTriangle size={12} /> {counts.stale}
              </span>
            )}
            {counts.superseded > 0 && (
              <span className="severity-superseded" title={t('reviewSuperseded')}>
                <History size={12} /> {counts.superseded}
              </span>
            )}
          </div>
        )}
        {summary && <p className="review-summary"><Sparkles size={12} /> <span>{summary}</span></p>}
        {error && <p className="review-error" role="alert"><AlertCircle size={13} /> <span>{error}</span></p>}
      </section>

      <div className="review-thread-list" ref={listRef}>
        {!filePath ? (
          <div className="review-empty-state">
            <span><FileCode2 size={22} /></span>
            <strong>{t('reviewSelectFileTitle')}</strong>
            <p>{t('reviewSelectFileHint')}</p>
          </div>
        ) : visibleThreads.length === 0 ? (
          <div className="review-empty-state">
            <span>{filter === 'handled' ? <CheckCircle2 size={22} /> : <MessagesSquare size={22} />}</span>
            <strong>{filter === 'handled' ? t('reviewNoHandledTitle') : filter === 'all' ? t('reviewNoThreadsTitle') : t('reviewNoOpenTitle')}</strong>
            <p>{filter === 'handled' ? t('reviewNoHandledHint') : t('reviewNoOpenHint')}</p>
            {filter === 'open' && !reviewBusy && !reviewDisabled && (
              <button type="button" className="review-empty-action" onClick={onRunFileReview}>
                <Sparkles size={13} /> {t('reviewCurrentFile')}
              </button>
            )}
          </div>
        ) : visibleThreads.map((thread) => {
          const selected = thread.id === selectedThreadId;
          const handled = isHandled(thread);
          const historical = Boolean(thread.stale || thread.superseded);
          const showVerdict = isAIThread(thread) && !historical;
          const verdict = normalizeVerdict(thread);
          const verdictLabels = {
            pending: localLabel('reviewVerdictPending', '待确认', 'Pending'),
            confirmed: localLabel('reviewVerdictConfirmed', '确认问题', 'Confirmed'),
            false_positive: localLabel('reviewVerdictFalsePositive', '误报', 'False positive'),
          };
          const kind = severityKind(thread.severity);
          const messages = Array.isArray(thread.messages) ? thread.messages : [];
          const replyDraft = typeof replyDrafts?.[thread.id] === 'string' ? replyDrafts[thread.id] : '';
          const isReplying = replying === thread.id
            || (replying === true && (!replyingThreadId || replyingThreadId === thread.id));
          return (
            <article
              className={`review-thread severity-${kind}${selected ? ' selected' : ''}${handled ? ' handled' : ''}${thread.stale ? ' stale' : ''}${thread.superseded ? ' superseded' : ''}`}
              key={thread.id}
              ref={(node) => {
                if (node) threadRefs.current.set(thread.id, node);
                else threadRefs.current.delete(thread.id);
              }}
            >
              <button
                type="button"
                className="review-thread-summary"
                onClick={() => onSelectThread?.(thread.id)}
                aria-expanded={selected}
              >
                <span className="review-severity-icon">{severityIcon(kind)}</span>
                <span className="review-thread-heading">
                  <span className="review-thread-meta">
                    {t(`reviewSeverity${kind[0].toUpperCase()}${kind.slice(1)}`)}
                    {thread.category && <i>{t(`reviewCategory${thread.category[0].toUpperCase()}${thread.category.slice(1)}`)}</i>}
                    {thread.stale && <i className="stale-label">{t('reviewStale')}</i>}
                    {thread.superseded && !thread.stale && <i className="superseded-label">{t('reviewSuperseded')}</i>}
                    {showVerdict && <i>{verdictLabels[verdict]}</i>}
                  </span>
                  <strong>{thread.title || t('reviewUntitledComment')}</strong>
                  {!selected && messages[0]?.content && <small>{messages[0].content}</small>}
                </span>
                <ChevronDown size={14} className="review-thread-chevron" />
              </button>

              <div className="review-thread-location">
                <button
                  type="button"
                  onClick={() => onJumpToThread?.(thread)}
                  title={thread.stale ? t('reviewStale') : t('reviewJumpToCode')}
                  disabled={thread.stale}
                >
                  <Code2 size={12} /> {lineLabel(t, thread)} <CornerDownRight size={11} />
                </button>
                {handled && <span><Check size={11} /> {t('reviewHandled')}</span>}
              </div>

              {selected && (
                <div className="review-thread-detail">
                  {thread.selectedCode && (
                    <pre className="review-code-quote"><code>{thread.selectedCode}</code></pre>
                  )}
                  {(thread.scenario || thread.suggestion) && (
                    <div className="review-finding-context">
                      {thread.scenario && (
                        <div>
                          <span><AlertTriangle size={11} /> {t('reviewTriggerScenario')}</span>
                          <p>{thread.scenario}</p>
                        </div>
                      )}
                      {thread.suggestion && (
                        <div>
                          <span><Sparkles size={11} /> {t('reviewSuggestedDirection')}</span>
                          <p>{thread.suggestion}</p>
                        </div>
                      )}
                    </div>
                  )}
                  {showVerdict && (
                    <div style={{ margin: '0 0 10px' }}>
                      <span className="review-eyebrow">
                        {localLabel('reviewVerdict', '审查结论', 'Finding verdict')}
                      </span>
                      <div
                        className="review-filter-tabs"
                        style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', marginTop: '5px' }}
                        role="group"
                        aria-label={localLabel('reviewVerdict', '审查结论', 'Finding verdict')}
                      >
                        <button
                          type="button"
                          className={verdict === 'pending' ? 'active' : ''}
                          aria-pressed={verdict === 'pending'}
                          onClick={() => onSetVerdict?.(thread.id, 'pending')}
                        >
                          <CircleDot size={11} /> {verdictLabels.pending}
                        </button>
                        <button
                          type="button"
                          className={verdict === 'confirmed' ? 'active' : ''}
                          aria-pressed={verdict === 'confirmed'}
                          onClick={() => onSetVerdict?.(thread.id, 'confirmed')}
                        >
                          <CheckCircle2 size={11} /> {verdictLabels.confirmed}
                        </button>
                        <button
                          type="button"
                          className={verdict === 'false_positive' ? 'active' : ''}
                          aria-pressed={verdict === 'false_positive'}
                          onClick={() => onSetVerdict?.(thread.id, 'false_positive')}
                        >
                          <XCircle size={11} /> {verdictLabels.false_positive}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="review-conversation">
                    {messages.length > 0
                      ? messages.map((message, index) => <Message key={message.id || index} message={message} t={t} />)
                      : <p className="review-message-empty">{t('reviewNoMessages')}</p>}
                    {isReplying && (
                      <div className="review-replying"><LoaderCircle className="review-spin" size={13} /> {t('reviewReplying')}</div>
                    )}
                  </div>
                  {(thread.stale || thread.superseded) ? (
                    <div className={`review-thread-notice${thread.superseded && !thread.stale ? ' superseded' : ''}`}>
                      {thread.stale ? <AlertTriangle size={13} /> : <History size={13} />}
                      <span>{t(thread.stale ? 'reviewStaleHint' : 'reviewSupersededHint')}</span>
                    </div>
                  ) : (
                    <div className="review-reply-box">
                      <textarea
                        value={replyDraft}
                        onChange={(event) => setReplyDraft?.(thread.id, event.target.value)}
                        onKeyDown={(event) => {
                          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') submitReply(thread.id);
                        }}
                        placeholder={t('reviewReplyPlaceholder')}
                        rows={2}
                        disabled={Boolean(replying || reviewBusy)}
                      />
                      <button
                        type="button"
                        onClick={() => submitReply(thread.id)}
                        disabled={Boolean(replying || reviewBusy) || !replyDraft.trim()}
                        title={t('send')}
                        aria-label={t('send')}
                      >
                        {isReplying ? <LoaderCircle className="review-spin" size={14} /> : <Send size={14} />}
                      </button>
                    </div>
                  )}
                  {!thread.stale && !thread.superseded && (
                    <div className="review-thread-actions">
                      <span>{t('reviewThreadReadOnly')}</span>
                      <button type="button" onClick={() => onToggleHandled?.(thread.id)}>
                        {handled ? <RotateCcw size={13} /> : <CheckCircle2 size={13} />}
                        {handled ? t('reviewReopen') : t('reviewMarkHandled')}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
        </>
      )}
    </aside>
  );
}
