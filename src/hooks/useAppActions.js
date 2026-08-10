import { useEffect, useCallback, useRef, useState } from 'react';
import {
  searchGitHubProjects, getTrendingGitHubProjects, getFileContent, explainFile, chatAboutCode,
  parsePythonDependencies, getDependencyGraph, getFileOverviewDescriptions, analyzeLocalProject, analyzeLocalModule,
  explainArchitectureModule, reviewCode, replyToReview, getAIConfig,
} from '../api';
import { generateCallTree, isSymbolSource } from '../../shared/analysis/symbolGraph.js';
import { prepareLocalDirectory, prepareLocalZip } from '../lib/localProject';
import { readPreparedLocalFile, readPreparedLocalFiles } from '../lib/localProjectSourceRegistry';
import {
  architectureIndexNeedsRelationRefresh,
  effectiveProjectMode,
  projectArchitectureIndex,
  scopeDependencyGraph,
  selectModuleAnalysisPaths,
} from '../lib/architectureView';
import { AUTO_ARCHITECTURE_THRESHOLDS } from '../../shared/analysis/projectScale.js';
import {
  getProjectCache,
  isProjectSnapshotCompatible,
  localProjectCacheKey,
  PROJECT_SNAPSHOT_SCHEMA_VERSION,
  projectCacheKeyForRepo,
  saveProjectCache,
} from '../lib/projectCache';
import { createProjectLoader } from './useProjectLoader';
import { useI18n } from '../i18n';
import {
  cachedAnalysisForLanguage,
  migrateLegacyAnalysisCache,
  storeAnalysisForLanguage,
} from '../lib/fileAnalysisCache';
import { appendAnalysisHistory, createAnalysisRecord } from '../lib/analysisHistory';
import {
  appendReviewMessage,
  createManualReviewThread,
  createReviewThreadsFromFindings,
  getReviewThreadLineage,
  getReviewThreadsForFile,
  hashFileContent,
  markReviewMessageFailed,
  mergeAIReviewThreads,
  reconcileReviewThreadsForFile,
  setReviewThreadStatus,
  setReviewThreadVerdict,
  supersedeMissingAIReviewThreads,
  upsertReviewThreads,
} from '../lib/reviewThreads';
import {
  REVIEW_SCHEMA_VERSION,
  addReviewSession,
  cancelReviewSession,
  createReviewSession,
  finalizeReviewSession,
  migrateReviewState,
  updateReviewSessionTarget,
} from '../lib/reviewSessions';
import {
  MAX_BATCH_FILES,
  expandReviewBatchScope,
  runReviewBatchQueue,
} from '../lib/reviewBatch';
import {
  buildReviewReport,
  serializeReviewReportJSON,
  serializeReviewReportMarkdown,
} from '../lib/reviewReport';

/**
 * App 组件的所有 actions / effects / handlers
 */
export function useAppActions(s) {
  const { language, t } = useI18n();
  const [autoFileOverview, setAutoFileOverview] = useState(null);
  const reviewRequestSequenceRef = useRef(0);
  const replyRequestSequenceRef = useRef(0);
  const architectureModuleRequestSequenceRef = useRef(0);
  const dependencyRequestSequenceRef = useRef(0);
  const callTreeRequestSequenceRef = useRef(0);
  const projectLoadRequestSequenceRef = useRef(0);
  const architectureAnalysisEpochRef = useRef(0);
  const architectureAnalysisSequenceRef = useRef(new Map());
  const architectureAnalysisAbortRef = useRef(new Map());
  const architectureAnalysisBatchRef = useRef(null);
  const reviewOperationRef = useRef(null);
  const batchAbortRef = useRef(null);
  const projectKeyRef = useRef(s.projectCacheKey);
  const codeFilesRef = useRef(s.codeFiles);
  const fileContentsRef = useRef(s.fileContents);
  const reviewThreadsRef = useRef(s.reviewThreadsByFile);
  const reviewSessionsRef = useRef(s.reviewSessions);
  projectKeyRef.current = s.projectCacheKey;
  codeFilesRef.current = s.codeFiles;
  fileContentsRef.current = s.fileContents;
  reviewThreadsRef.current = s.reviewThreadsByFile;
  reviewSessionsRef.current = s.reviewSessions;

  useEffect(() => {
    let active = true;
    const applyConfig = (config) => {
      if (active) setAutoFileOverview(config?.autoFileOverview !== false);
    };
    getAIConfig().then(applyConfig).catch(() => applyConfig({ autoFileOverview: true }));
    const handleConfigChange = (event) => applyConfig(event.detail || {});
    window.addEventListener('code-atlas-ai-config', handleConfigChange);
    return () => {
      active = false;
      window.removeEventListener('code-atlas-ai-config', handleConfigChange);
    };
  }, []);

  const cancelArchitectureAnalysis = useCallback(() => {
    architectureAnalysisEpochRef.current += 1;
    if (architectureAnalysisBatchRef.current) architectureAnalysisBatchRef.current.cancelled = true;
    architectureAnalysisBatchRef.current = null;
    architectureAnalysisAbortRef.current.forEach((controller) => controller.abort('architecture-closed'));
    architectureAnalysisAbortRef.current.clear();
    architectureAnalysisSequenceRef.current.clear();
    s.setArchitectureModuleAnalysisLoading({});
  }, []);

  // ---- 引导步骤定义 ----
  const tourSteps = [
    { ref: s.sidebarRef, title: t('tourFilesTitle'), desc: t('tourFilesDesc'), position: 'right' },
    { ref: s.editorRef, title: t('tourEditorTitle'), desc: t('tourEditorDesc'), position: 'left' },
    { ref: s.explainBtnRef, title: t('tourExplainTitle'), desc: t('tourExplainDesc'), position: 'bottom' },
    { ref: s.chatBtnRef, title: t('tourChatTitle'), desc: t('tourChatDesc'), position: 'bottom' },
  ];

  // ---- 重置项目状态 ----
  const resetProjectState = useCallback(() => {
    batchAbortRef.current?.abort('project-changed');
    batchAbortRef.current = null;
    reviewRequestSequenceRef.current += 1;
    replyRequestSequenceRef.current += 1;
    architectureModuleRequestSequenceRef.current += 1;
    dependencyRequestSequenceRef.current += 1;
    callTreeRequestSequenceRef.current += 1;
    projectLoadRequestSequenceRef.current += 1;
    cancelArchitectureAnalysis();
    reviewOperationRef.current = null;
    s.setProjectCacheKey(null);
    s.setCodeFiles([]);
    s.setRepoData(null);
    s.setFileContents({});
    s.setChatHistories({});
    s.setFileExplanations({});
    s.setActiveFileIndex(0);
    s.setExpandedFolders({});
    s.setShowChat(false);
    s.setChatInput('');
    s.setShowReview(false);
    s.setReviewPanelMode('file');
    s.setReviewThreadsByFile({});
    s.setReviewSummariesByFile({});
    s.setReviewSessions([]);
    s.setSelectedReviewSessionId(null);
    s.setShowNewReviewBatch(false);
    s.setBatchReviewProgress(null);
    s.setSelectedReviewThreadId(null);
    s.setReviewNavigationNonce(0);
    s.setReviewDraftSelection(null);
    s.setManualCommentInput('');
    s.setReviewReplyDrafts({});
    s.setReviewingFilePath(null);
    s.setReplyingReviewThreadId(null);
    s.setReviewError('');
    s.setCallTreeData(null);
    s.setCallTreeLoading(false);
    s.setShowCallTreeGraph(false);
    s.setCallGraphScope({ type: 'project', filePath: null });
    s.setSelectedSearchRepo(null);
    s.setShowCodeGuide(false);
    s.setShowArchitectureOverview(false);
    s.setArchitectureModuleView(null);
    s.setArchitectureModuleLoading(null);
    s.setArchitectureModuleAnalyses({});
    s.setArchitectureModuleAnalysisLoading({});
    s.setArchitectureModuleAnalysisErrors({});
    s.architectureAutoOpenedRef.current = false;
    s.setFileOverviewData(null);
    s.setShowDependencyGraph(false);
    s.setLocalImportStatus('idle');
  }, [cancelArchitectureAnalysis]);

  const loadTrending = useCallback(async (randomize = false) => {
    if (s.trendingLoading || (!randomize && s.trendingMode === 'weekly' && s.trendingRepos.length)) return;
    s.setTrendingLoading(true);
    s.setTrendingError('');
    try {
      const result = await getTrendingGitHubProjects({
        refresh: randomize,
        excludeIds: randomize ? s.trendingRepos.map((repo) => repo.id).filter(Boolean) : [],
      });
      if (!result.items.length) throw new Error(t('trendingEmpty'));
      s.setTrendingRepos(result.items);
      s.setTrendingMode(result.mode);
    } catch (error) {
      console.warn('获取本周热门项目失败:', error.message);
      s.setTrendingError(error.message || t('trendingLoadFailed'));
    } finally {
      s.setTrendingLoading(false);
    }
  }, [s.trendingRepos, s.trendingLoading, s.trendingMode, t]);

  const handleStartSearch = useCallback(() => {
    // Reset workspace state before opening GitHub search.
    s.setSelectedRepo(null);
    resetProjectState();
    s.setShowHomePage(false);
    s.setSearchQuery('');
    s.setSearchResults([]);
    s.setError('');
    s.setLocalImportStatus('idle');
  }, [resetProjectState]);

  const handleBackToHome = useCallback(() => {
    s.setLocalImportStatus('idle');
    s.setShowHomePage(true);
  }, []);

  // ---- 引导位置计算 ----
  useEffect(() => {
    if (!s.showTour) return;
    document.body.style.overflow = 'hidden';
    const step = tourSteps[s.tourStep];
    const el = step?.ref?.current;
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => {
      const rect = el.getBoundingClientRect();
      const pad = 8;
      s.setSpotlightStyle({ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 });
      const tw = 320, th = 180;
      let tp = {};
      if (step.position === 'right') tp = { top: rect.top, left: rect.right + 20 };
      else if (step.position === 'left') tp = { top: rect.top, left: rect.left - tw - 20 };
      else if (step.position === 'bottom') tp = { top: rect.bottom + 15, left: rect.left + rect.width / 2 - tw / 2 };
      else tp = { top: rect.top - th - 15, left: rect.left + rect.width / 2 - tw / 2 };
      tp.left = Math.max(20, Math.min(tp.left, window.innerWidth - tw - 20));
      tp.top = Math.max(20, Math.min(tp.top, window.innerHeight - th - 20));
      s.setTooltipStyle(tp);
    }, 300);
    return () => { document.body.style.overflow = ''; };
  }, [s.showTour, s.tourStep]);

  // ---- 对话历史 ----
  const currentFilePath = s.codeFiles[s.activeFileIndex]?.path;
  const currentFilePathRef = useRef(currentFilePath);
  currentFilePathRef.current = currentFilePath;
  const chatHistory = s.chatHistories[currentFilePath] || [];
  const setChatHistory = (updater) => {
    s.setChatHistories(prev => ({
      ...prev,
      [currentFilePath]: typeof updater === 'function' ? updater(prev[currentFilePath] || []) : updater
    }));
  };
  const currentReviewThreads = getReviewThreadsForFile(
    s.reviewThreadsByFile,
    currentFilePath,
    { status: 'all', includeStale: true },
  );
  const selectedReviewThread = currentReviewThreads.find(
    (thread) => thread.id === s.selectedReviewThreadId,
  ) || null;
  const currentReviewSummaryRecord = s.reviewSummariesByFile[currentFilePath];
  const currentReviewSummary = currentReviewSummaryRecord?.summary
    ? `${t(currentReviewSummaryRecord.scope === 'selection' ? 'reviewLatestSelectionSummary' : 'reviewLatestFileSummary')}: ${currentReviewSummaryRecord.summary}`
    : '';

  const allReviewThreads = Object.values(s.reviewThreadsByFile || {}).flatMap((threads) => (
    Array.isArray(threads) ? threads : []
  ));

  const openReview = (mode = 'file') => {
    s.setShowReview(true);
    s.setShowChat(false);
    s.setReviewPanelMode(mode === 'project' ? 'project' : 'file');
    s.setReviewError('');
  };

  const openProjectReview = () => openReview('project');

  const closeReview = () => {
    s.setShowReview(false);
    s.setReviewDraftSelection(null);
    s.setManualCommentInput('');
  };

  const selectReviewThread = (threadOrId) => {
    const id = typeof threadOrId === 'string' ? threadOrId : threadOrId?.id;
    if (!id) return;
    openReview('file');
    s.setSelectedReviewThreadId(id);
  };

  const navigateToReviewThread = async (threadOrId) => {
    const thread = typeof threadOrId === 'string'
      ? allReviewThreads.find((item) => item?.id === threadOrId)
      : threadOrId;
    if (!thread?.id || !thread.filePath) return;
    if (thread.filePath !== currentFilePath) await handleFileClick(thread.filePath);
    requestAnimationFrame(() => {
      openReview('file');
      s.setSelectedReviewThreadId(thread.id);
      s.setReviewNavigationNonce((value) => value + 1);
    });
  };

  const setReviewReplyDraft = (threadId, value) => {
    if (!threadId) return;
    s.setReviewReplyDrafts((current) => ({ ...current, [threadId]: value }));
  };

  const selectedReviewReplyDraft = selectedReviewThread
    ? (s.reviewReplyDrafts[selectedReviewThread.id] || '')
    : '';

  const navigateSelectedReviewThread = () => {
    if (!selectedReviewThread) return;
    s.setReviewNavigationNonce((value) => value + 1);
  };

  const beginManualReviewComment = (selection) => {
    const file = s.codeFiles[s.activeFileIndex];
    if (!currentFilePath || !file || !selection) return;
    const startLine = Math.max(1, Number(selection.startLine) || 1);
    const endLine = Math.max(startLine, Number(selection.endLine) || startLine);
    const selectedCode = selection.selectedCode || file.content.split('\n').slice(startLine - 1, endLine).join('\n');
    if (!selectedCode.trim()) return;
    openReview('file');
    s.setSelectedReviewThreadId(null);
    s.setManualCommentInput('');
    s.setReviewDraftSelection({ ...selection, startLine, endLine, selectedCode, filePath: currentFilePath });
  };

  const cancelManualReviewComment = () => {
    s.setReviewDraftSelection(null);
    s.setManualCommentInput('');
  };

  const submitManualReviewComment = (content) => {
    const draft = s.reviewDraftSelection;
    const file = s.codeFiles.find((item) => item.path === draft?.filePath);
    if (!draft || !file || !content?.trim()) return;
    try {
      const selectedSession = s.reviewSessions.find((session) => session.id === s.selectedReviewSessionId);
      const belongsToSelectedSession = selectedSession?.targets?.some((target) => target.filePath === file.path);
      const thread = createManualReviewThread({
        filePath: file.path,
        fileContent: file.content,
        startLine: draft.startLine,
        endLine: draft.endLine,
        selectedCode: draft.selectedCode,
        content,
        sessionId: belongsToSelectedSession ? selectedSession.id : null,
      });
      s.setReviewThreadsByFile((current) => upsertReviewThreads(current, thread));
      s.setSelectedReviewThreadId(thread.id);
      s.setReviewNavigationNonce((value) => value + 1);
      cancelManualReviewComment();
    } catch (error) {
      s.setReviewError(error.message || t('reviewAddFailed'));
    }
  };

  const reviewContextForFile = (filePath) => {
    const overview = s.fileOverviewData || {};
    const dependencies = overview.dependencies?.[filePath] || [];
    const importedBy = Object.entries(overview.dependencies || {})
      .filter(([, targets]) => Array.isArray(targets) && targets.includes(filePath))
      .map(([path]) => path);
    const info = (overview.fileInfos || []).find((item) => item.path === filePath) || {};
    return {
      staticAnalysisOnly: true,
      imports: info.imports || [],
      functions: info.functions || [],
      classes: info.classes || [],
      downstreamFiles: dependencies,
      upstreamFiles: importedBy,
    };
  };

  const runReview = async (scope = null) => {
    const file = s.codeFiles[s.activeFileIndex];
    if (!file || reviewOperationRef.current || s.reviewingFilePath || s.replyingReviewThreadId) return;
    const requestedPath = file.path;
    if (s.loadingFilePath === requestedPath || /^(?:\/\/|#)\s*加载/.test(file.content || '')) {
      openReview();
      s.setReviewError(t('reviewSourceLoading'));
      return;
    }
    const requestId = ++reviewRequestSequenceRef.current;
    const requestedProjectKey = s.projectCacheKey;
    const requestedSourceContent = file.content;
    const requestIsCurrent = () => {
      if (reviewRequestSequenceRef.current !== requestId || projectKeyRef.current !== requestedProjectKey) return false;
      const latestFile = codeFilesRef.current.find((item) => item.path === requestedPath);
      return Boolean(latestFile) && latestFile.content === requestedSourceContent;
    };
    const reviewScope = scope ? 'selection' : 'file';
    const sourceHash = hashFileContent(file.content);
    const session = createReviewSession({
      title: language === 'en'
        ? `${scope ? 'Selection' : 'File'} review · ${requestedPath.split('/').pop()}`
        : `${scope ? '选区' : '文件'}审查 · ${requestedPath.split('/').pop()}`,
      scope: reviewScope,
      language,
      projectRef: requestedProjectKey,
      targets: [{
        filePath: requestedPath,
        scope: reviewScope,
        startLine: scope?.startLine,
        endLine: scope?.endLine,
        selectedCode: scope?.selectedCode,
        sourceHash,
        status: 'running',
      }],
    });
    reviewOperationRef.current = { type: 'review', id: requestId, sessionId: session.id };
    s.setReviewSessions((current) => addReviewSession(current, session));
    s.setSelectedReviewSessionId(session.id);
    openReview('file');
    s.setReviewDraftSelection(null);
    s.setManualCommentInput('');
    s.setReviewError('');
    s.setReviewingFilePath(requestedPath);
    try {
      const result = await reviewCode({
        filePath: requestedPath,
        fileContent: file.content,
        repoName: s.selectedRepo?.full_name || s.selectedRepo?.name || s.repoData?.repoName || 'current project',
        language,
        scope,
        context: reviewContextForFile(requestedPath),
      });
      const createdThreads = createReviewThreadsFromFindings({
        filePath: requestedPath,
        fileContent: file.content,
        findings: result.findings,
        reviewScope,
        reviewTarget: scope,
        sessionId: session.id,
        provider: result.provider,
        model: result.model,
      });
      if (!requestIsCurrent()) {
        if (reviewRequestSequenceRef.current === requestId && projectKeyRef.current === requestedProjectKey) {
          s.setReviewError(t('reviewSourceChangedDuringRun'));
          s.setReviewSessions((current) => finalizeReviewSession(updateReviewSessionTarget(
            current,
            session.id,
            requestedPath,
            { status: 'failed', error: t('reviewSourceChangedDuringRun') },
          ), session.id, { error: t('reviewSourceChangedDuringRun') }));
        }
        return;
      }
      const existingAtCommit = Array.isArray(reviewThreadsRef.current?.[requestedPath])
        ? reviewThreadsRef.current[requestedPath]
        : currentReviewThreads;
      const identifiedThreads = mergeAIReviewThreads(existingAtCommit, createdThreads, reviewScope);
      s.setReviewThreadsByFile((current) => {
        if (!requestIsCurrent()) return current;
        const existing = Array.isArray(current?.[requestedPath]) ? current[requestedPath] : [];
        const historicalThreads = supersedeMissingAIReviewThreads(existing, identifiedThreads, {
          reviewScope,
          reviewTarget: scope,
        });
        return upsertReviewThreads({ ...current, [requestedPath]: historicalThreads }, identifiedThreads);
      });
      s.setReviewSummariesByFile((current) => requestIsCurrent() ? ({
        ...current,
        [requestedPath]: {
          summary: result.summary,
          scope: reviewScope,
          findingCount: createdThreads.length,
          reviewedAt: new Date().toISOString(),
          sessionId: session.id,
          provider: result.provider,
          model: result.model,
        },
      }) : current);
      s.setReviewSessions((current) => finalizeReviewSession(updateReviewSessionTarget(
        current,
        session.id,
        requestedPath,
        {
          status: 'completed',
          summary: result.summary,
          findingCount: identifiedThreads.length,
          threadIds: identifiedThreads.map((thread) => thread.id),
          resultSnapshot: { summary: result.summary, findings: result.findings },
          provider: result.provider,
          model: result.model,
          sourceHash,
        },
      ), session.id));
      if (requestIsCurrent() && currentFilePathRef.current === requestedPath) {
        s.setSelectedReviewThreadId(identifiedThreads[0]?.id || null);
        if (identifiedThreads[0]) s.setReviewNavigationNonce((value) => value + 1);
      }
    } catch (error) {
      if (reviewRequestSequenceRef.current === requestId && projectKeyRef.current === requestedProjectKey) {
        s.setReviewError(error.message || t('reviewFailed'));
      }
      s.setReviewSessions((current) => finalizeReviewSession(updateReviewSessionTarget(
        current,
        session.id,
        requestedPath,
        { status: 'failed', error: error.message || t('reviewFailed') },
      ), session.id, { error: error.message || t('reviewFailed') }));
    } finally {
      if (reviewRequestSequenceRef.current === requestId) {
        s.setReviewingFilePath((current) => current === requestedPath ? null : current);
      }
      if (reviewOperationRef.current?.type === 'review' && reviewOperationRef.current.id === requestId) {
        reviewOperationRef.current = null;
      }
    }
  };

  const runFileReview = () => runReview(null);
  const runSelectionReview = (selection) => {
    if (!selection?.selectedCode?.trim()) return;
    return runReview({
      startLine: selection.startLine,
      endLine: selection.endLine,
      selectedCode: selection.selectedCode,
    });
  };

  const updateStreamingReviewReply = (collection, filePath, threadId, messageId, content) => {
    const threads = Array.isArray(collection?.[filePath]) ? collection[filePath] : [];
    return {
      ...collection,
      [filePath]: threads.map((thread) => {
        if (thread.id !== threadId) return thread;
        const messages = Array.isArray(thread.messages) ? thread.messages : [];
        const index = messages.findIndex((message) => message.id === messageId);
        const reply = { id: messageId, role: 'assistant', content, createdAt: new Date().toISOString() };
        return {
          ...thread,
          messages: index >= 0
            ? messages.map((message, messageIndex) => messageIndex === index ? reply : message)
            : [...messages, reply],
          updatedAt: reply.createdAt,
        };
      }),
    };
  };

  const replyToReviewThread = async (threadId, directMessage) => {
    const message = directMessage?.trim() || (s.reviewReplyDrafts[threadId] || '').trim();
    const thread = allReviewThreads.find((item) => item.id === threadId);
    const file = s.codeFiles.find((item) => item.path === thread?.filePath);
    if (!thread || !file || !message || reviewOperationRef.current || s.replyingReviewThreadId || s.reviewingFilePath) return;
    if (thread.stale) {
      s.setReviewError(t('reviewStaleHint'));
      return;
    }
    if (thread.superseded) {
      s.setReviewError(t('reviewSupersededHint'));
      return;
    }
    const requestId = ++replyRequestSequenceRef.current;
    reviewOperationRef.current = { type: 'reply', id: requestId };
    const requestedProjectKey = s.projectCacheKey;
    const requestedSourceContent = file.content;
    const latestThread = () => (reviewThreadsRef.current?.[file.path] || [])
      .find((item) => item?.id === threadId);
    const requestIsCurrent = () => {
      if (replyRequestSequenceRef.current !== requestId || projectKeyRef.current !== requestedProjectKey) return false;
      const latestFile = codeFilesRef.current.find((item) => item.path === file.path);
      const currentThread = latestThread();
      return Boolean(latestFile)
        && latestFile.content === requestedSourceContent
        && Boolean(currentThread)
        && !currentThread.stale
        && !currentThread.superseded;
    };
    const replyId = `review-reply-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let userMessageCommitted = false;
    const commitUserMessage = () => {
      if (userMessageCommitted || !requestIsCurrent()) return;
      userMessageCommitted = true;
      s.setReviewThreadsByFile((current) => appendReviewMessage(current, threadId, {
        role: 'user', content: message,
      }, { reopen: true }));
    };
    setReviewReplyDraft(threadId, '');
    s.setReviewError('');
    s.setReplyingReviewThreadId(threadId);
    try {
      const lineage = getReviewThreadLineage(reviewThreadsRef.current, threadId);
      const threadWithLineageContext = lineage.length ? {
        ...thread,
        messages: [...lineage.flatMap((item) => item.messages || []), ...(thread.messages || [])],
      } : thread;
      const response = await replyToReview({
        filePath: file.path,
        fileContent: file.content,
        repoName: s.selectedRepo?.full_name || s.selectedRepo?.name || s.repoData?.repoName || 'current project',
        thread: threadWithLineageContext,
        message,
        language,
      }, (partialContent) => {
        if (!requestIsCurrent()) return;
        commitUserMessage();
        s.setReviewThreadsByFile((current) => updateStreamingReviewReply(
          current, file.path, threadId, replyId, partialContent,
        ));
      });
      if (!requestIsCurrent()) {
        if (replyRequestSequenceRef.current === requestId && projectKeyRef.current === requestedProjectKey) {
          const currentThread = latestThread();
          s.setReviewError(t(currentThread?.superseded
            ? 'reviewSupersededHint'
            : currentThread?.stale ? 'reviewStaleHint' : 'reviewSourceChangedDuringRun'));
        }
        return;
      }
      commitUserMessage();
      if (response) {
        s.setReviewThreadsByFile((current) => updateStreamingReviewReply(
          current, file.path, threadId, replyId, response,
        ));
      }
    } catch (error) {
      if (replyRequestSequenceRef.current === requestId && projectKeyRef.current === requestedProjectKey) {
        if (!userMessageCommitted) setReviewReplyDraft(threadId, message);
        else s.setReviewThreadsByFile((current) => markReviewMessageFailed(current, threadId, replyId));
        s.setReviewError(error.message || t('reviewReplyFailed'));
      }
      return false;
    } finally {
      if (replyRequestSequenceRef.current === requestId) {
        s.setReplyingReviewThreadId((current) => current === threadId ? null : current);
      }
      if (reviewOperationRef.current?.type === 'reply' && reviewOperationRef.current.id === requestId) {
        reviewOperationRef.current = null;
      }
    }
    return true;
  };

  const toggleReviewThreadHandled = (threadId) => {
    const thread = allReviewThreads.find((item) => item.id === threadId);
    if (!thread) return;
    s.setReviewThreadsByFile((current) => setReviewThreadStatus(
      current,
      threadId,
      thread.status === 'handled' ? 'open' : 'handled',
    ));
  };

  const setReviewVerdict = (threadId, verdict) => {
    const thread = allReviewThreads.find((item) => item.id === threadId);
    if (!thread || thread.origin !== 'ai' || thread.stale || thread.superseded) return;
    s.setReviewThreadsByFile((current) => setReviewThreadVerdict(current, threadId, verdict));
  };

  useEffect(() => {
    s.setSelectedReviewThreadId(null);
    s.setReviewDraftSelection(null);
    s.setManualCommentInput('');
    s.setReviewError('');
  }, [currentFilePath]);

  const currentReviewFileContent = s.codeFiles[s.activeFileIndex]?.content || '';
  const currentReviewThreadCount = Array.isArray(s.reviewThreadsByFile[currentFilePath])
    ? s.reviewThreadsByFile[currentFilePath].length
    : 0;
  useEffect(() => {
    if (!currentFilePath || !currentReviewThreadCount) return;
    if (/^(?:\/\/|#)\s*加载/.test(currentReviewFileContent)) return;
    s.setReviewThreadsByFile((current) => reconcileReviewThreadsForFile(
      current,
      currentFilePath,
      currentReviewFileContent,
    ));
  }, [currentFilePath, currentReviewFileContent, currentReviewThreadCount]);

  const toggleSection = (section) => s.setCollapsedSections(prev => ({ ...prev, [section]: !prev[section] }));
  const toggleFolder = (folderPath) => s.setExpandedFolders(prev => ({ ...prev, [folderPath]: !prev[folderPath] }));

  // ---- 搜索 ----
  const handleSearch = async () => {
    if (!s.searchQuery.trim()) return;
    s.setLoading(true);
    s.setError('');
    s.setSearchResults([]);
    s.setSelectedSearchRepo(null);
    s.setCodeFiles([]);
    s.setSelectedRepo(null);
    try {
      s.setLoadingStatus('正在搜索 GitHub 项目...');
      const repos = await searchGitHubProjects(s.searchQuery);
      if (repos.length === 0) throw new Error('未找到相关项目，请尝试其他关键词');
      s.setSearchResults(repos);
    } catch (err) {
      s.setError(err.message || '搜索失败，请重试');
    } finally {
      s.setLoading(false);
      s.setLoadingStatus('');
    }
  };

  // ---- 项目加载 ----
  const projectLoader = createProjectLoader({
    setSelectedRepo: s.setSelectedRepo, setLoading: s.setLoading, setError: s.setError,
    setLoadingStatus: s.setLoadingStatus, setRepoData: s.setRepoData, setCodeFiles: s.setCodeFiles,
    setFileContents: s.setFileContents,
    setShowTour: s.setShowTour, setTourStep: s.setTourStep, resetProjectState,
  });

  const restoreCachedProject = (cached, fallbackRepo, analysisPreference, options = {}) => {
    const snapshot = cached?.snapshot;
    if (!snapshot) return false;
    const restoredRepo = snapshot.selectedRepo || fallbackRepo;
    const requestedPreference = analysisPreference || restoredRepo?.analysisPreference || 'auto';
    const expectedAnalysisMode = options.expectedAnalysisMode
      || (requestedPreference === 'architecture' || requestedPreference === 'standard' ? requestedPreference : null);
    if (!options.allowLegacySnapshot
      && !isProjectSnapshotCompatible(snapshot, { analysisMode: expectedAnalysisMode })) return false;
    const cachedArchitectureIndex = projectArchitectureIndex(snapshot.repoData, snapshot.fileOverviewData);
    if (requestedPreference === 'architecture' && !cachedArchitectureIndex) return false;
    if (options.requireCurrentRelationScan
      && architectureIndexNeedsRelationRefresh(cachedArchitectureIndex)) return false;
    const migratedReview = migrateReviewState(snapshot, { restoredAt: new Date().toISOString() });
    resetProjectState();
    s.setLoading(false);
    s.setLoadingStatus('');
    s.setError('');
    s.setSelectedRepo(restoredRepo ? {
      ...restoredRepo,
      analysisPreference: requestedPreference,
    } : restoredRepo);
    s.setRepoData(snapshot.repoData);
    s.setCodeFiles(snapshot.codeFiles || []);
    s.setFileContents(snapshot.fileContents || {});
    const cachedOverview = migrateLegacyAnalysisCache(snapshot.fileOverviewData);
    s.setFileOverviewData(cachedOverview ? {
      ...cachedOverview,
      aiDescriptionStatus: cachedOverview.aiDescriptionStatus === 'loading' ? 'pending' : cachedOverview.aiDescriptionStatus,
    } : null);
    s.setChatHistories(snapshot.chatHistories || {});
    s.setReviewThreadsByFile(migratedReview.reviewThreadsByFile);
    s.setReviewSummariesByFile(migratedReview.reviewSummariesByFile);
    s.setReviewSessions(migratedReview.reviewSessions);
    s.setSelectedReviewSessionId(
      [...migratedReview.reviewSessions]
        .sort((left, right) => Date.parse(right.createdAt || 0) - Date.parse(left.createdAt || 0))[0]?.id || null,
    );
    s.setFileExplanations(snapshot.fileExplanations || {});
    s.setArchitectureModuleAnalyses(snapshot.architectureModuleAnalyses || {});
    const restoredMode = effectiveProjectMode(cachedArchitectureIndex, requestedPreference);
    const cachedCallTree = snapshot.callTreeData?.scope?.type === 'module' ? null : snapshot.callTreeData;
    s.setCallTreeData(restoredMode === 'architecture' ? null : (cachedCallTree || null));
    s.setActiveFileIndex(Math.min(snapshot.activeFileIndex || 0, Math.max(0, (snapshot.codeFiles?.length || 1) - 1)));
    s.setProjectCacheKey(cached.id);
    if (cachedArchitectureIndex && restoredMode === 'architecture') {
      s.architectureAutoOpenedRef.current = true;
      s.setShowArchitectureOverview(true);
    }
    return true;
  };

  const handleSelectRepo = async (repo, analysisPreference = 'auto') => {
    const selected = { ...repo, analysisPreference };
    const cacheKey = projectCacheKeyForRepo(selected, analysisPreference);
    const cacheRequestId = ++projectLoadRequestSequenceRef.current;
    try {
      const cached = await getProjectCache(cacheKey);
      if (projectLoadRequestSequenceRef.current !== cacheRequestId) return;
      if (restoreCachedProject(cached, selected, analysisPreference, { requireCurrentRelationScan: true })) return;
    } catch (error) {
      if (projectLoadRequestSequenceRef.current !== cacheRequestId) return;
      console.warn('读取 GitHub 项目本地缓存失败，将重新获取:', error.message);
    }
    if (projectLoadRequestSequenceRef.current !== cacheRequestId) return;
    resetProjectState();
    const loadRequestId = ++projectLoadRequestSequenceRef.current;
    const loaded = await projectLoader.handleSelectRepo(selected, {
      isCurrentRequest: () => projectLoadRequestSequenceRef.current === loadRequestId,
    });
    if (!loaded || projectLoadRequestSequenceRef.current !== loadRequestId) return;
    s.setProjectCacheKey(cacheKey);
  };

  const handleOpenCachedProject = async (record) => {
    const cached = await getProjectCache(record?.id);
    // Explicitly opening a saved project is the only path where a legacy snapshot
    // may have no original local File handles left to rescan. Keep it viewable;
    // its legacy coverage adapter still marks the architecture graph as partial.
    if (!restoreCachedProject(cached, null, null, { allowLegacySnapshot: true })) {
      throw new Error(t('cacheOpenFailed'));
    }
    s.setShowHomePage(false);
    s.setSelectedSearchRepo(null);
    s.setError('');
    s.setLoading(false);
    s.setLoadingStatus('');
  };
  const handleImportLocal = async ({ kind, files, analysisMode = 'auto' }) => {
    s.setShowHomePage(false);
    s.setSelectedRepo(null);
    s.setSearchResults([]);
    resetProjectState();
    s.setLocalImportStatus('loading');
    s.setLoading(true);
    s.setError('');
    try {
      s.setLoadingStatus(kind === 'zip' ? '正在安全解压本地 ZIP...' : '正在读取本地项目文件夹...');
      const prepared = kind === 'zip'
        ? await prepareLocalZip(files?.[0], { analysisMode })
        : await prepareLocalDirectory(files, { analysisMode });
      const cacheKey = localProjectCacheKey(prepared.fingerprint);
      try {
        const cached = await getProjectCache(cacheKey);
        if (restoreCachedProject(cached, null, analysisMode, {
          requireCurrentRelationScan: true,
          expectedAnalysisMode: prepared.analysisMode,
        })) return;
      } catch (error) {
        console.warn('读取本地项目缓存失败，将重新分析:', error.message);
      }
      s.setLoadingStatus(`正在分析 ${prepared.allFiles.length} 个文件及其依赖关系...`);
      const data = await analyzeLocalProject(prepared);
      const localRepo = {
        id: cacheKey,
        name: data.repoName,
        full_name: data.repoName,
        owner: { login: 'local' },
        description: `本地项目 · ${data.allFiles.length} 个文件 · ${data.dependencyGraph.stats.analyzedFileCount} 个源文件已分析`,
        isLocal: true,
        analysisPreference: analysisMode,
      };
      const contents = Object.fromEntries(prepared.textFiles.map((file) => [file.path, file.content]));
      s.setSelectedRepo(localRepo);
      s.setRepoData({
        ...data,
        isLocal: true,
        localFingerprint: prepared.fingerprint,
        analysisPreference: analysisMode,
        importSummary: prepared.importSummary,
      });
      s.setCodeFiles(data.coreContents);
      s.setFileContents(contents);
      s.setFileOverviewData({
        ...data.dependencyGraph,
        architectureIndex: data.architectureIndex,
        allPyFiles: data.dependencyGraph.files,
        coreFiles: data.coreFiles,
        descriptions: null,
        aiDescriptionStatus: 'pending',
        loading: false,
      });
      s.setCallTreeData(data.analysisMode === 'architecture' ? null : (data.callTreeData || generateCallTree(
        Object.entries(contents).map(([path, content]) => ({ path, content })).filter((file) => isSymbolSource(file.path))
      )));
      s.setActiveFileIndex(0);
      s.setProjectCacheKey(cacheKey);
      s.setLocalImportStatus('idle');
      const architectureIndex = data.architectureIndex || data.dependencyGraph?.architectureIndex;
      if (effectiveProjectMode(architectureIndex, analysisMode) === 'architecture') {
        s.architectureAutoOpenedRef.current = true;
        s.setShowArchitectureOverview(true);
      }
    } catch (error) {
      s.setSelectedRepo(null);
      s.setLocalImportStatus('error');
      s.setError(error.message || '本地项目导入失败');
    } finally {
      s.setLoading(false);
      s.setLoadingStatus('');
    }
  };

  // 项目级持久化：结构分析、已打开文件、AI 解读与逐文件对话一起保存。
  useEffect(() => {
    if (!s.projectCacheKey || !s.selectedRepo || s.loading || !s.repoData) return;
    const timer = setTimeout(() => {
      const cachedArchitectureIndex = projectArchitectureIndex(s.repoData, s.fileOverviewData);
      const explicitAnalysisMode = s.repoData?.analysisMode || s.fileOverviewData?.analysisMode;
      const analysisMode = explicitAnalysisMode === 'architecture' || explicitAnalysisMode === 'standard'
        ? explicitAnalysisMode
        : (cachedArchitectureIndex
          ? effectiveProjectMode(cachedArchitectureIndex, s.selectedRepo.analysisPreference)
          : (s.selectedRepo.analysisPreference === 'architecture' || s.selectedRepo.analysisPreference === 'standard'
            ? s.selectedRepo.analysisPreference
            : null));
      saveProjectCache({
        id: s.projectCacheKey,
        name: s.selectedRepo.full_name || s.selectedRepo.name || '未命名项目',
        source: s.selectedRepo.isLocal ? 'local' : 'github',
        fileCount: s.repoData.allFiles?.length || 0,
        ...(analysisMode ? { analysisMode } : {}),
        analysisPreference: s.selectedRepo.analysisPreference || 'auto',
        snapshot: {
          snapshotSchemaVersion: PROJECT_SNAPSHOT_SCHEMA_VERSION,
          selectedRepo: s.selectedRepo,
          repoData: s.repoData,
          codeFiles: s.codeFiles,
          fileContents: s.fileContents,
          fileOverviewData: s.fileOverviewData,
          chatHistories: s.chatHistories,
          reviewSchemaVersion: REVIEW_SCHEMA_VERSION,
          reviewThreadsByFile: s.reviewThreadsByFile,
          reviewSummariesByFile: s.reviewSummariesByFile,
          reviewSessions: s.reviewSessions,
          fileExplanations: s.fileExplanations,
          architectureModuleAnalyses: s.architectureModuleAnalyses,
          callTreeData: s.architectureModuleView || s.callTreeData?.scope?.type === 'module'
            ? null
            : s.callTreeData,
          activeFileIndex: s.activeFileIndex,
        },
      }).catch((error) => console.warn('项目本地缓存写入失败:', error.message));
    }, 500);
    return () => clearTimeout(timer);
  }, [
    s.projectCacheKey, s.selectedRepo, s.loading, s.repoData, s.codeFiles, s.fileContents,
    s.fileOverviewData, s.chatHistories, s.reviewThreadsByFile, s.reviewSummariesByFile, s.reviewSessions,
    s.fileExplanations, s.architectureModuleAnalyses,
    s.callTreeData, s.architectureModuleView, s.activeFileIndex,
  ]);

  const handleReset = (keepSearchResults = false) => {
    if (!keepSearchResults) s.setSearchResults([]);
    s.setSelectedRepo(null);
    resetProjectState();
    s.setError('');
  };

  // ---- URL 恢复 ----
  useEffect(() => {
    if (s.urlRestoredRef.current) return;
    s.urlRestoredRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const repoParam = params.get('repo');
    if (repoParam) {
      const [owner, name] = repoParam.split('/');
      if (owner && name) {
        s.setShowHomePage(false);
        const repo = { name, full_name: repoParam, owner: { login: owner } };
        // 统一走缓存优先的入口，刷新带 repo 参数的页面也不会重新建立项目索引。
        handleSelectRepo(repo);
      }
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- URL 同步 ----
  useEffect(() => {
    const params = new URLSearchParams();
    if (s.selectedRepo && !s.selectedRepo.isLocal && !s.showHomePage) params.set('repo', s.selectedRepo.full_name);
    const queryStr = params.toString();
    const newSearch = queryStr ? '?' + queryStr : '';
    if (newSearch !== window.location.search) window.history.replaceState(null, '', window.location.pathname + newSearch);
  }, [s.selectedRepo, s.showHomePage]);

  // ---- 文件点击 ----
  const loadFileSource = async (filePath, signal) => {
    if (Object.prototype.hasOwnProperty.call(fileContentsRef.current, filePath)) return fileContentsRef.current[filePath];
    const opened = codeFilesRef.current.find((file) => file.path === filePath && !/^(?:\/\/|#)\s*加载/.test(file.content || ''));
    if (opened?.content) return opened.content;
    if (s.selectedRepo?.isLocal) {
      const content = await readPreparedLocalFile(s.repoData?.localFingerprint, filePath);
      if (content == null) throw new Error(`“${filePath}”未保存在当前会话中，请重新连接原本地项目`);
      fileContentsRef.current = { ...fileContentsRef.current, [filePath]: content };
      s.setFileContents((current) => ({ ...current, [filePath]: content }));
      return content;
    }
    const content = await getFileContent(
      s.selectedRepo.owner.login,
      s.selectedRepo.name,
      filePath,
      s.repoData.defaultBranch,
      signal,
    );
    fileContentsRef.current = { ...fileContentsRef.current, [filePath]: content };
    s.setFileContents((current) => ({ ...current, [filePath]: content }));
    return content;
  };

  const handleFileClick = async (filePath, targetFunc) => {
    s.setLoadingFilePath(filePath);
    if (s.editorRef.current) {
      const rect = s.editorRef.current.getBoundingClientRect();
      const offset = window.scrollY + rect.top - 80;
      window.scrollTo({ top: Math.max(0, offset), behavior: 'smooth' });
    }
    if (Object.prototype.hasOwnProperty.call(s.fileContents, filePath)) {
      const existingIndex = s.codeFiles.findIndex(f => f.path === filePath);
      if (existingIndex >= 0) {
        s.setActiveFileIndex(existingIndex);
        if (targetFunc) s.setPendingNavigate(targetFunc);
      } else {
        const newFiles = [...s.codeFiles, { path: filePath, content: s.fileContents[filePath] }];
        s.setCodeFiles(newFiles);
        s.setActiveFileIndex(newFiles.length - 1);
        if (targetFunc) s.setPendingNavigate(targetFunc);
      }
      s.setLoadingFilePath(null);
      return;
    }
    if (s.selectedRepo?.isLocal) {
      const tempIndex = s.codeFiles.length;
      s.setCodeFiles([...s.codeFiles, { path: filePath, content: '// 加载中...' }]);
      s.setActiveFileIndex(tempIndex);
      try {
        const content = await readPreparedLocalFile(s.repoData?.localFingerprint, filePath);
        if (content == null) throw new Error('文件未保存在当前会话中，或属于敏感/二进制/超大文件');
        fileContentsRef.current = { ...fileContentsRef.current, [filePath]: content };
        s.setFileContents((current) => ({ ...current, [filePath]: content }));
        s.setCodeFiles((current) => current.map((file, index) => index === tempIndex ? { path: filePath, content } : file));
        if (targetFunc) s.setPendingNavigate(targetFunc);
      } catch (error) {
        s.setCodeFiles((current) => current.filter((_, index) => index !== tempIndex));
        s.setActiveFileIndex(Math.max(0, tempIndex - 1));
        s.setError(`无法打开“${filePath}”：${error.message}`);
      } finally {
        s.setLoadingFilePath(null);
      }
      return;
    }
    const tempIndex = s.codeFiles.length;
    s.setCodeFiles([...s.codeFiles, { path: filePath, content: '// 加载中...' }]);
    s.setActiveFileIndex(tempIndex);
    try {
      const content = await getFileContent(s.selectedRepo.owner.login, s.selectedRepo.name, filePath, s.repoData.defaultBranch);
      s.setFileContents(prev => ({ ...prev, [filePath]: content }));
      s.setCodeFiles(prev => prev.map((f, i) => i === tempIndex ? { path: filePath, content } : f));
      if (targetFunc) s.setPendingNavigate(targetFunc);
    } catch (err) {
      s.setCodeFiles(prev => prev.map((f, i) => i === tempIndex ? { path: filePath, content: `// 加载失败: ${err.message}` } : f));
    } finally {
      s.setLoadingFilePath(null);
    }
  };

  const openArchitectureModule = async (filePathsOrModule, maybeModule) => {
    const module = maybeModule || filePathsOrModule;
    if (!module?.id || !s.fileOverviewData) return;
    const requestId = ++architectureModuleRequestSequenceRef.current;
    const isCurrentRequest = () => architectureModuleRequestSequenceRef.current === requestId;
    const initial = scopeDependencyGraph(s.fileOverviewData, module);
    s.setArchitectureModuleView({ module, data: initial, error: '' });
    s.setArchitectureModuleLoading(module.id);
    s.setCallTreeData(null);
    cancelArchitectureAnalysis();
    s.setShowArchitectureOverview(false);
    s.setShowDependencyGraph(true);

    try {
      let graph;
      if (s.selectedRepo?.isLocal) {
        const sourcePaths = initial?.files || [];
        const maxModuleFiles = 1500;
        const maxModuleBytes = 12 * 1024 * 1024;
        const cachedTextFiles = [];
        const cachedPaths = new Set();
        let cachedBytes = 0;
        for (const path of sourcePaths) {
          const content = fileContentsRef.current[path];
          if (typeof content !== 'string' || /^(?:\/\/|#)\s*加载/.test(content)) continue;
          const byteLength = new TextEncoder().encode(content).byteLength;
          if (cachedTextFiles.length >= maxModuleFiles || cachedBytes + byteLength > maxModuleBytes) break;
          cachedTextFiles.push({ path, content });
          cachedPaths.add(path);
          cachedBytes += byteLength;
        }
        const remainingFileBudget = Math.max(0, maxModuleFiles - cachedTextFiles.length);
        const remainingByteBudget = Math.max(0, maxModuleBytes - cachedBytes);
        const remainingPaths = sourcePaths.filter((path) => !cachedPaths.has(path));
        const loaded = remainingFileBudget > 0 && remainingByteBudget > 0
          ? await readPreparedLocalFiles(
            s.repoData?.localFingerprint,
            remainingPaths,
            {
              maxFiles: remainingFileBudget,
              maxTotalBytes: remainingByteBudget,
            },
          )
          : {
            textFiles: [],
            truncated: remainingPaths.length > 0,
          };
        const textFilesByPath = new Map(
          [...cachedTextFiles, ...loaded.textFiles].map((file) => [file.path, file]),
        );
        const textFiles = sourcePaths.map((path) => textFilesByPath.get(path)).filter(Boolean);
        const truncated = loaded.truncated || textFiles.length < sourcePaths.length;
        if (!isCurrentRequest()) return;
        if (!textFiles.length) throw new Error('当前会话没有这个模块的可读源码，请重新连接原本地项目');
        graph = await analyzeLocalModule({
          projectName: s.repoData?.repoName || s.selectedRepo?.name || '本地项目',
          allFiles: s.repoData?.allFiles || module.files,
          textFiles,
          scopeFiles: sourcePaths,
          moduleId: module.id,
          truncated,
        });
        if (!isCurrentRequest()) return;
        const nextContents = Object.fromEntries(textFiles.map((file) => [file.path, file.content]));
        fileContentsRef.current = { ...fileContentsRef.current, ...nextContents };
        s.setFileContents((current) => ({ ...current, ...nextContents }));
      } else {
        const owner = s.selectedRepo?.owner?.login || s.selectedRepo?.full_name?.split('/')[0];
        const repository = s.selectedRepo?.name || s.selectedRepo?.full_name?.split('/')[1];
        graph = await getDependencyGraph(owner, repository, s.repoData?.defaultBranch, { moduleRoot: module.root });
        if (!isCurrentRequest()) return;
      }
      const scoped = scopeDependencyGraph(graph, module);
      s.setArchitectureModuleView({ module, data: scoped || initial, error: '' });
      s.setCallTreeData(graph.callTreeData ? {
        ...graph.callTreeData,
        scope: { type: 'module', moduleId: module.id, root: module.root },
      } : null);
    } catch (error) {
      if (!isCurrentRequest()) return;
      console.warn('模块按需分析失败，保留已有模块索引:', error.message);
      const message = error.message || '模块分析失败';
      s.setArchitectureModuleView({
        module,
        data: initial,
        error: message,
      });
    } finally {
      if (isCurrentRequest()) s.setArchitectureModuleLoading(null);
    }
  };

  const closeArchitectureModuleView = () => {
    architectureModuleRequestSequenceRef.current += 1;
    s.setArchitectureModuleLoading(null);
    s.setArchitectureModuleView(null);
    s.setCallTreeData(null);
    s.setShowDependencyGraph(false);
  };

  const closeArchitectureOverview = () => {
    cancelArchitectureAnalysis();
    s.setShowArchitectureOverview(false);
  };

  const readArchitectureAnalysisSources = async (index, module, signal) => {
    const paths = selectModuleAnalysisPaths(index, module, { maxFiles: 14 });
    const owner = s.selectedRepo?.owner?.login || s.selectedRepo?.full_name?.split('/')[0];
    const repository = s.selectedRepo?.name || s.selectedRepo?.full_name?.split('/')[1];
    let loaded;
    if (s.selectedRepo?.isLocal) {
      if (signal.aborted) return { sourceFiles: [] };
      const cachedByPath = new Map();
      const missingPaths = [];
      for (const path of paths) {
        const cached = fileContentsRef.current[path];
        if (typeof cached === 'string' && !/^(?:\/\/|#)\s*加载/.test(cached)) {
          cachedByPath.set(path, cached);
        } else {
          missingPaths.push(path);
        }
      }
      const batch = missingPaths.length
        ? await readPreparedLocalFiles(s.repoData?.localFingerprint, missingPaths, {
          maxFiles: missingPaths.length,
          maxFileBytes: 320 * 1024,
          maxTotalBytes: Math.max(1, missingPaths.length) * 320 * 1024,
          cache: false,
        })
        : { textFiles: [], failedFiles: [], truncated: false };
      if (signal.aborted) return { sourceFiles: [] };
      const batchByPath = new Map(batch.textFiles.map((file) => [file.path, file.content]));
      const batchFailures = new Set(batch.failedFiles || []);
      loaded = paths.map((path) => {
        if (cachedByPath.has(path)) return { path, content: cachedByPath.get(path), cached: true };
        if (batchByPath.has(path)) return { path, content: batchByPath.get(path), cached: false };
        return {
          path,
          error: batchFailures.has(path)
            ? '文件未保存在当前会话中，或属于敏感/二进制/超大文件'
            : batch.truncated ? '模块分析读取预算不足' : '服务未返回文本内容',
        };
      });
    } else {
      loaded = await Promise.all(paths.map(async (path) => {
        if (signal.aborted) return null;
        const cached = fileContentsRef.current[path];
        if (typeof cached === 'string' && !/^(?:\/\/|#)\s*加载/.test(cached)) {
          return { path, content: cached, cached: true };
        }
        try {
          const content = await getFileContent(owner, repository, path, s.repoData?.defaultBranch, signal);
          return typeof content === 'string'
            ? { path, content, cached: false }
            : { path, error: '服务未返回文本内容' };
        } catch (error) {
          if (error?.name === 'AbortError') throw error;
          return { path, error: error?.message || '读取失败' };
        }
      }));
    }

    const failures = loaded.filter((file) => file?.error);
    if (failures.length) {
      const examples = failures.slice(0, 3).map((file) => `${file.path}: ${file.error}`).join('；');
      throw new Error(`无法读取 ${failures.length} 个模块分析文件${examples ? `（${examples}）` : ''}`);
    }

    const maxFileCharacters = 6_000;
    const maxTotalCharacters = 60_000;
    let totalCharacters = 0;
    const sourceFiles = [];
    for (const file of loaded.filter((item) => item && !item.error)) {
      const remaining = maxTotalCharacters - totalCharacters;
      if (remaining <= 0) break;
      const content = file.content.slice(0, Math.min(maxFileCharacters, remaining));
      if (!content && file.content) continue;
      sourceFiles.push({ path: file.path, content });
      totalCharacters += content.length;
    }
    return {
      sourceFiles,
    };
  };

  const analyzeArchitectureModuleOverview = async (module, options = {}) => {
    const epoch = options.requestEpoch ?? architectureAnalysisEpochRef.current;
    const projectKey = options.requestProjectKey ?? projectKeyRef.current;
    if (architectureAnalysisEpochRef.current !== epoch || projectKeyRef.current !== projectKey || !projectKey) return null;
    const index = projectArchitectureIndex(s.repoData, s.fileOverviewData);
    const canonicalModule = index?.modules?.find((item) => item.id === module?.id);
    if (!canonicalModule) return null;
    const moduleId = canonicalModule.id;
    const sequence = (architectureAnalysisSequenceRef.current.get(moduleId) || 0) + 1;
    architectureAnalysisSequenceRef.current.set(moduleId, sequence);
    architectureAnalysisAbortRef.current.get(moduleId)?.abort('superseded');
    const controller = new AbortController();
    architectureAnalysisAbortRef.current.set(moduleId, controller);
    const isCurrentRequest = () => (
      architectureAnalysisEpochRef.current === epoch
      && architectureAnalysisSequenceRef.current.get(moduleId) === sequence
      && projectKeyRef.current === projectKey
      && !controller.signal.aborted
    );

    s.setArchitectureModuleAnalysisLoading((current) => ({ ...current, [moduleId]: true }));
    s.setArchitectureModuleAnalysisErrors((current) => ({ ...current, [moduleId]: '' }));
    try {
      const { sourceFiles } = await readArchitectureAnalysisSources(
        index,
        canonicalModule,
        controller.signal,
      );
      if (!isCurrentRequest()) return null;
      const analysis = await explainArchitectureModule({
        repoName: s.selectedRepo?.full_name || s.repoData?.repoName || s.selectedRepo?.name || '',
        projectKey,
        language,
        module: canonicalModule,
        modules: index.modules || [],
        moduleEdges: index.moduleEdges || index.edges || [],
        architectureCoverage: index.coverage || {},
        architectureProfile: index.profile || {},
        sourceFiles,
        modelOverride: options.modelOverride || undefined,
        force: options.force !== false,
      }, { signal: controller.signal });
      if (!isCurrentRequest()) return null;
      const record = createAnalysisRecord(analysis, {
        provider: analysis.analysisProvider || options.provider || 'unknown',
        model: analysis.analysisModel || options.modelOverride || options.defaultModel || 'default',
        createdAt: analysis.generatedAt,
        cached: analysis.cached,
      });
      s.setArchitectureModuleAnalyses((current) => ({
        ...current,
        [moduleId]: appendAnalysisHistory(current[moduleId], record),
      }));
      return record;
    } catch (error) {
      if (!isCurrentRequest() || error?.name === 'AbortError') return null;
      s.setArchitectureModuleAnalysisErrors((current) => ({
        ...current,
        [moduleId]: error.message || 'AI 模块架构解读失败',
      }));
      return null;
    } finally {
      if (isCurrentRequest()) {
        s.setArchitectureModuleAnalysisLoading((current) => ({ ...current, [moduleId]: false }));
        architectureAnalysisAbortRef.current.delete(moduleId);
      }
    }
  };

  const analyzeArchitectureModules = async (modules, options = {}) => {
    if (architectureAnalysisBatchRef.current) return [];
    const batch = {
      cancelled: false,
      epoch: architectureAnalysisEpochRef.current,
      projectKey: projectKeyRef.current,
    };
    if (!batch.projectKey) return [];
    architectureAnalysisBatchRef.current = batch;
    const queue = [...new Map((modules || []).filter((module) => module?.id).map((module) => [module.id, module])).values()];
    let cursor = 0;
    let completed = 0;
    const results = [];
    const isCurrentBatch = () => (
      architectureAnalysisBatchRef.current === batch
      && !batch.cancelled
      && architectureAnalysisEpochRef.current === batch.epoch
      && projectKeyRef.current === batch.projectKey
    );
    const worker = async () => {
      while (cursor < queue.length && isCurrentBatch()) {
        const module = queue[cursor];
        cursor += 1;
        const record = await analyzeArchitectureModuleOverview(module, {
          ...options,
          requestEpoch: batch.epoch,
          requestProjectKey: batch.projectKey,
        });
        if (!isCurrentBatch()) break;
        results.push({ moduleId: module.id, record });
        completed += 1;
        options.onProgress?.({ completed, total: queue.length, moduleId: module.id, success: Boolean(record) });
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(2, queue.length) }, () => worker()));
      return results;
    } finally {
      if (architectureAnalysisBatchRef.current === batch) architectureAnalysisBatchRef.current = null;
    }
  };

  const saveFileOverviewAnalysis = (filePath, record, context = {}) => {
    if (!context.projectKey || context.projectKey !== projectKeyRef.current) return;
    const appendRecord = (overview) => overview ? {
      ...overview,
      fileAnalysisHistories: {
        ...(overview.fileAnalysisHistories || {}),
        [filePath]: appendAnalysisHistory(overview.fileAnalysisHistories?.[filePath], record),
      },
    } : overview;
    s.setFileOverviewData((current) => appendRecord(current));
    s.setArchitectureModuleView((current) => current?.data
      && current.module?.id === context.scopeId
      ? { ...current, data: appendRecord(current.data) }
      : current);
  };

  const normalizeReviewPath = (item) => typeof item === 'string' ? item : item?.path;
  const reviewSourcePattern = /\.(?:pyi?|[cm]?[jt]sx?|vue|svelte|go|rs|java|kts?|c|cc|cpp|cxx|h|hh|hpp|css|scss|sass|less|ya?ml|sh|bash|zsh|fish|lua|rb|php|swift|cs|fsx?|dart|scala|exs?|hs|clj|cljs|r|sql|proto|sol)$/i;
  const reviewEligibleFilePaths = [...new Set((
    s.fileOverviewData?.files
    || s.fileOverviewData?.allPyFiles
    || s.repoData?.allFiles
    || s.codeFiles
  ).map(normalizeReviewPath).filter((path) => path && reviewSourcePattern.test(path)))];
  const reviewCoreFilePaths = [...new Set((
    s.fileOverviewData?.coreFiles
    || s.repoData?.coreFiles
    || s.codeFiles.map((file) => file.path)
  ).map(normalizeReviewPath).filter((path) => path && reviewEligibleFilePaths.includes(path)))];

  const updateBatchProgressFile = (sessionId, filePath, patch = {}) => {
    s.setBatchReviewProgress((current) => {
      if (!current || current.sessionId !== sessionId) return current;
      const files = {
        ...(current.files || {}),
        [filePath]: { ...(current.files?.[filePath] || {}), ...patch },
      };
      const terminal = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
      const completed = Object.values(files).filter((file) => terminal.has(file.status)).length;
      return { ...current, files, completed, settled: completed, currentFile: filePath };
    });
  };

  const startReviewBatch = async (selection) => {
    if (reviewOperationRef.current || s.reviewingFilePath || s.replyingReviewThreadId) return false;
    let filePaths;
    try {
      filePaths = expandReviewBatchScope({
        type: selection?.scope === 'core' ? 'core' : 'custom',
        paths: selection?.filePaths,
      }, {
        eligiblePaths: reviewEligibleFilePaths,
        corePaths: reviewCoreFilePaths,
        maxFiles: MAX_BATCH_FILES,
      });
    } catch (error) {
      s.setReviewError(error.message || (language === 'en' ? 'Invalid review scope' : '审查范围无效'));
      return false;
    }

    const requestId = ++reviewRequestSequenceRef.current;
    const requestedProjectKey = s.projectCacheKey;
    const session = createReviewSession({
      title: language === 'en'
        ? `Project review · ${filePaths.length} files`
        : `项目审查 · ${filePaths.length} 个文件`,
      scope: 'project',
      language,
      projectRef: requestedProjectKey,
      targets: filePaths.map((filePath) => ({ filePath, scope: 'file', status: 'queued' })),
    });
    const controller = new AbortController();
    batchAbortRef.current = controller;
    reviewOperationRef.current = { type: 'batch', id: requestId, sessionId: session.id };
    s.setReviewSessions((current) => addReviewSession(current, session));
    s.setSelectedReviewSessionId(session.id);
    s.setBatchReviewProgress({
      sessionId: session.id,
      status: 'running',
      total: filePaths.length,
      completed: 0,
      settled: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      currentFile: '',
      files: Object.fromEntries(filePaths.map((filePath) => [filePath, { status: 'queued' }])),
    });
    s.setShowNewReviewBatch(false);
    s.setReviewError('');
    openReview('project');

    const projectIsCurrent = () => (
      projectKeyRef.current === requestedProjectKey
      && reviewRequestSequenceRef.current === requestId
      && !controller.signal.aborted
    );

    try {
      const result = await runReviewBatchQueue(filePaths, async (filePath, { signal }) => {
        if (!projectIsCurrent()) throw signal.reason || new DOMException('Review cancelled', 'AbortError');
        s.setReviewSessions((current) => updateReviewSessionTarget(
          current,
          session.id,
          filePath,
          { status: 'running' },
        ));
        updateBatchProgressFile(session.id, filePath, { status: 'running', startedAt: new Date().toISOString() });

        try {
          const fileContent = await loadFileSource(filePath, signal);
          const lineCount = fileContent.split(/\r?\n/).length;
          if (fileContent.length > 80_000 || lineCount > 4_000) {
            throw new Error(language === 'en'
              ? 'File exceeds the per-file review limit (80,000 characters / 4,000 lines)'
              : '文件超过单文件审查上限（80,000 字符 / 4,000 行）');
          }
          const sourceHash = hashFileContent(fileContent);
          const reviewResult = await reviewCode({
            filePath,
            fileContent,
            repoName: s.selectedRepo?.full_name || s.selectedRepo?.name || s.repoData?.repoName || 'current project',
            language,
            context: reviewContextForFile(filePath),
            signal,
          });
          if (!projectIsCurrent()) throw signal.reason || new DOMException('Review cancelled', 'AbortError');
          const latestKnownContent = fileContentsRef.current[filePath]
            ?? codeFilesRef.current.find((file) => file.path === filePath)?.content;
          if (typeof latestKnownContent === 'string' && hashFileContent(latestKnownContent) !== sourceHash) {
            throw new Error(language === 'en'
              ? 'Source changed while this file was being reviewed'
              : '审查期间源码发生变化，结果未写入');
          }

          const incomingThreads = createReviewThreadsFromFindings({
            filePath,
            fileContent,
            findings: reviewResult.findings,
            reviewScope: 'file',
            sessionId: session.id,
            provider: reviewResult.provider,
            model: reviewResult.model,
          });
          const existing = Array.isArray(reviewThreadsRef.current?.[filePath])
            ? reviewThreadsRef.current[filePath]
            : [];
          const identifiedThreads = mergeAIReviewThreads(existing, incomingThreads, 'file');
          s.setReviewThreadsByFile((current) => {
            if (!projectIsCurrent()) return current;
            const currentFileThreads = Array.isArray(current?.[filePath]) ? current[filePath] : [];
            const historical = supersedeMissingAIReviewThreads(currentFileThreads, identifiedThreads, {
              reviewScope: 'file',
            });
            const next = upsertReviewThreads({ ...current, [filePath]: historical }, identifiedThreads);
            reviewThreadsRef.current = next;
            return next;
          });
          s.setReviewSummariesByFile((current) => ({
            ...current,
            [filePath]: {
              summary: reviewResult.summary,
              scope: 'file',
              findingCount: identifiedThreads.length,
              reviewedAt: new Date().toISOString(),
              sessionId: session.id,
              provider: reviewResult.provider,
              model: reviewResult.model,
            },
          }));
          s.setReviewSessions((current) => updateReviewSessionTarget(
            current,
            session.id,
            filePath,
            {
              status: 'completed',
              summary: reviewResult.summary,
              findingCount: identifiedThreads.length,
              threadIds: identifiedThreads.map((thread) => thread.id),
              resultSnapshot: { summary: reviewResult.summary, findings: reviewResult.findings },
              provider: reviewResult.provider,
              model: reviewResult.model,
              sourceHash,
            },
          ));
          updateBatchProgressFile(session.id, filePath, {
            status: 'completed',
            completedAt: new Date().toISOString(),
            findingCount: identifiedThreads.length,
          });
          return { filePath, findingCount: identifiedThreads.length };
        } catch (error) {
          if (!signal.aborted && projectKeyRef.current === requestedProjectKey) {
            s.setReviewSessions((current) => updateReviewSessionTarget(
              current,
              session.id,
              filePath,
              { status: 'failed', error: error.message || String(error) },
            ));
            updateBatchProgressFile(session.id, filePath, {
              status: 'failed',
              error: error.message || String(error),
              completedAt: new Date().toISOString(),
            });
          }
          throw error;
        }
      }, {
        signal: controller.signal,
        onItemStart: ({ item }) => updateBatchProgressFile(session.id, item, { status: 'running' }),
        onProgress: (progress) => {
          s.setBatchReviewProgress((current) => current?.sessionId === session.id ? {
            ...current,
            settled: progress.settled,
            completed: progress.settled,
            succeeded: progress.succeeded,
            failed: progress.failed,
            cancelled: progress.cancelled,
          } : current);
        },
      });

      if (controller.signal.aborted) {
        s.setReviewSessions((current) => cancelReviewSession(current, session.id, {
          reason: 'cancelled-by-user',
        }));
      } else {
        s.setReviewSessions((current) => finalizeReviewSession(current, session.id));
      }
      s.setBatchReviewProgress((current) => current?.sessionId === session.id ? {
        ...current,
        status: result.status,
        settled: result.settled,
        completed: result.settled,
        succeeded: result.succeeded,
        failed: result.failed,
        cancelled: result.cancelled,
        currentFile: '',
      } : current);
      if (result.failed > 0) {
        s.setReviewError(language === 'en'
          ? `${result.failed} file(s) could not be reviewed; completed files were kept.`
          : `${result.failed} 个文件审查失败，已完成文件的结果已保留。`);
      }
      return result;
    } catch (error) {
      if (!controller.signal.aborted && projectKeyRef.current === requestedProjectKey) {
        s.setReviewSessions((current) => finalizeReviewSession(current, session.id, {
          error: error.message || String(error),
        }));
        s.setReviewError(error.message || (language === 'en' ? 'Project review failed' : '项目审查失败'));
      }
      return false;
    } finally {
      if (batchAbortRef.current === controller) batchAbortRef.current = null;
      if (reviewOperationRef.current?.type === 'batch' && reviewOperationRef.current.id === requestId) {
        reviewOperationRef.current = null;
      }
    }
  };

  const cancelReviewBatch = (sessionId = s.selectedReviewSessionId) => {
    const operation = reviewOperationRef.current;
    if (operation?.type !== 'batch' || (sessionId && operation.sessionId !== sessionId)) return;
    batchAbortRef.current?.abort('cancelled-by-user');
    s.setReviewSessions((current) => cancelReviewSession(current, operation.sessionId, {
      reason: 'cancelled-by-user',
    }));
    s.setBatchReviewProgress((current) => current?.sessionId === operation.sessionId
      ? { ...current, status: 'cancelled', currentFile: '' }
      : current);
  };

  const openReviewProjectFile = async (filePath, threadId = null) => {
    await handleFileClick(filePath);
    requestAnimationFrame(() => {
      openReview('file');
      s.setSelectedReviewThreadId(threadId);
      if (threadId) s.setReviewNavigationNonce((value) => value + 1);
    });
  };

  const openNextReviewThread = () => {
    const severityOrder = { error: 0, warning: 1, suggestion: 2, note: 3 };
    const nextThread = allReviewThreads
      .filter((thread) => !s.selectedReviewSessionId || thread.sessionId === s.selectedReviewSessionId)
      .filter((thread) => thread.status !== 'handled' && !thread.stale && !thread.superseded)
      .sort((left, right) => (
        (severityOrder[left.severity] ?? 3) - (severityOrder[right.severity] ?? 3)
        || left.filePath.localeCompare(right.filePath)
        || left.startLine - right.startLine
      ))[0];
    if (nextThread) navigateToReviewThread(nextThread);
  };

  const exportReviewSession = (format, sessionId = s.selectedReviewSessionId) => {
    const session = s.reviewSessions.find((item) => item.id === sessionId);
    if (!session) return;
    const report = buildReviewReport({
      project: {
        id: s.projectCacheKey,
        name: s.selectedRepo?.full_name || s.selectedRepo?.name || s.repoData?.repoName,
        source: s.selectedRepo?.isLocal ? 'local' : 'github',
        revision: s.repoData?.defaultBranch,
      },
      session,
      reviewThreadsByFile: s.reviewThreadsByFile,
      reviewSummariesByFile: s.reviewSummariesByFile,
      language,
    });
    const json = format === 'json';
    const content = json
      ? serializeReviewReportJSON(report)
      : serializeReviewReportMarkdown(report, { language });
    const blob = new Blob([content], { type: json ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const projectName = (s.selectedRepo?.name || s.repoData?.repoName || 'project').replace(/[^a-zA-Z0-9._-]+/g, '-');
    link.href = url;
    link.download = `${projectName}-review-${session.id.slice(-8)}.${json ? 'json' : 'md'}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  // ---- AI 解读 ----
  const handleExplainFile = async () => {
    const file = s.codeFiles[s.activeFileIndex];
    if (!file) return;
    if (s.fileExplanations[file.path]) return;
    s.setExplaining(true);
    s.setExplainingFilePath(file.path);
    try {
      const explanation = await explainFile(file.path, file.content, null, s.selectedRepo?.full_name);
      s.setFileExplanations(prev => ({ ...prev, [file.path]: explanation }));
    } catch (err) {
      s.setError('AI 解读失败: ' + err.message);
    } finally {
      s.setExplaining(false);
      s.setExplainingFilePath(null);
    }
  };

  // ---- 聊天 ----
  const sendChat = async (directMessage) => {
    const message = directMessage || s.chatInput.trim();
    if (!message || s.chatLoading) return;
    const file = s.codeFiles[s.activeFileIndex];
    if (!file) return;
    if (!directMessage) s.setChatInput('');
    const isFirstMessage = chatHistory.length === 0;
    if (isFirstMessage) {
      setChatHistory([
        { role: 'user', content: `我正在学习这个文件的代码，请帮我理解：\n\n` + '```python\n' + file.content + '\n```' },
        { role: 'assistant', content: '好的，我已经看到这个文件的完整代码了。有什么想了解的？可以问我任何关于这段代码的问题。' },
        { role: 'user', content: message }, { role: 'assistant', content: '' }
      ]);
    } else {
      setChatHistory(prev => [...prev, { role: 'user', content: message }]);
      setChatHistory(prev => [...prev, { role: 'assistant', content: '' }]);
    }
    s.setChatLoading(true);
    const historyToSend = isFirstMessage ? [] : chatHistory;
    try {
      await chatAboutCode(file.path, file.content, historyToSend, message, (partialContent) => {
        setChatHistory(prev => { const h = [...prev]; h[h.length - 1] = { role: 'assistant', content: partialContent }; return h; });
      }, s.selectedRepo?.full_name, s.codeFiles.map(f => f.path));
    } catch (err) {
      setChatHistory(prev => { const h = [...prev]; h[h.length - 1] = { role: 'assistant', content: '抱歉，出错了：' + err.message }; return h; });
    } finally { s.setChatLoading(false); }
  };

  const currentExplanation = s.codeFiles[s.activeFileIndex] ? s.fileExplanations[s.codeFiles[s.activeFileIndex].path] : null;

  // ---- 项目符号调用图 ----
  // 优先读取带数据流的 v3 符号图；旧缓存缺少变量流向，需要重新构建。
  useEffect(() => {
    if (s.loading) return;
    const architectureIndex = projectArchitectureIndex(s.repoData, s.fileOverviewData);
    if (effectiveProjectMode(architectureIndex, s.selectedRepo?.analysisPreference) === 'architecture') {
      if (!s.architectureModuleView && s.callTreeData) s.setCallTreeData(null);
      if (s.callTreeLoading) s.setCallTreeLoading(false);
      return;
    }
    if (s.callTreeData?.version === 3) return;
    const embedded = s.repoData?.callTreeData
      || s.fileOverviewData?.callTreeData
      || s.repoData?.dependencyGraph?.callTreeData;
    if (embedded?.version === 3) {
      s.setCallTreeData(embedded);
      s.setCallTreeLoading(false);
      return;
    }
    if (!s.selectedRepo?.isLocal && s.fileOverviewData && !s.fileOverviewData.loading && !s.callTreeLoading) {
      const owner = s.selectedRepo.owner?.login || s.selectedRepo.full_name?.split('/')[0];
      const repository = s.selectedRepo.name || s.selectedRepo.full_name?.split('/')[1];
      if (owner && repository) {
        const requestId = ++callTreeRequestSequenceRef.current;
        s.setCallTreeLoading(true);
        getDependencyGraph(owner, repository, s.repoData?.defaultBranch, {
          analysisMode: s.selectedRepo?.analysisPreference,
        })
          .then((graph) => {
            if (callTreeRequestSequenceRef.current !== requestId) return;
            if (graph.callTreeData) {
              s.setCallTreeData(graph.callTreeData);
              s.setFileOverviewData((current) => current ? { ...current, callTreeData: graph.callTreeData, coverage: graph.coverage || current.coverage } : current);
            }
          })
          .catch((error) => {
            if (callTreeRequestSequenceRef.current !== requestId) return;
            console.warn('项目调用图重建失败，将使用已读取源码:', error.message);
            const knownFiles = Object.entries(s.fileContents || {}).map(([path, content]) => ({ path, content })).filter((file) => isSymbolSource(file.path));
            if (knownFiles.length) s.setCallTreeData(generateCallTree(knownFiles));
          })
          .finally(() => {
            if (callTreeRequestSequenceRef.current === requestId) s.setCallTreeLoading(false);
          });
        return;
      }
    }
    if (!s.selectedRepo || (!s.selectedRepo.isLocal && (!s.fileOverviewData || s.fileOverviewData.loading))) return;
    const knownFiles = Object.entries(s.fileContents || {})
      .map(([path, content]) => ({ path, content }))
      .filter((file) => isSymbolSource(file.path));
    if (!knownFiles.length) return;
    try { s.setCallTreeData(generateCallTree(knownFiles)); }
    catch (error) { console.error('符号调用图生成失败:', error.message); }
    finally { s.setCallTreeLoading(false); }
  }, [
    s.loading, s.callTreeData, s.callTreeLoading, s.repoData, s.fileOverviewData,
    s.fileContents, s.selectedRepo, s.architectureModuleView,
  ]);

  // ---- 文件全景图 ----
  useEffect(() => {
    if (!s.repoData?.allFiles || !s.codeFiles.length || s.loading || s.fileOverviewData || !s.selectedRepo) return;
    const sourceFiles = s.repoData.allFiles.filter((file) => /\.(?:pyi?|[cm]?[jt]sx?|vue|svelte|go|rs|java|kts?|c|cc|cpp|cxx|h|hh|hpp|css|scss|sass|less|ya?ml|sh|bash|zsh|fish|lua|rb|php|swift|cs|fsx?|dart|scala|exs?|hs|clj|cljs|r|sql|proto|sol|ipynb)$/i.test(file));
    if (sourceFiles.length === 0) return;
    if (!s.callTreeData) s.setCallTreeLoading(true);
    s.setFileOverviewData({ files: sourceFiles, allPyFiles: sourceFiles, coreFiles: s.repoData.coreFiles || [], dependencies: {}, descriptions: null, aiDescriptionStatus: 'pending', loading: true });
    const repoName = s.selectedRepo?.full_name || s.selectedRepo?.name || s.repoData?.repoName || 'unknown';
    if (s.repoData.isLocal && s.repoData.dependencyGraph) {
      const graph = s.repoData.dependencyGraph;
      s.setFileOverviewData({ ...graph, allPyFiles: graph.files, coreFiles: s.repoData.coreFiles || [], descriptions: null, aiDescriptionStatus: 'pending', loading: false });
      if (s.repoData.callTreeData) s.setCallTreeData(s.repoData.callTreeData);
      s.setCallTreeLoading(false);
      return;
    }
    const owner = s.selectedRepo.owner?.login || repoName.split('/')[0];
    const repository = s.selectedRepo.name || repoName.split('/')[1];
    const requestId = ++dependencyRequestSequenceRef.current;
    getDependencyGraph(owner, repository, s.repoData.defaultBranch, {
      analysisMode: s.selectedRepo?.analysisPreference,
    })
      .then((graph) => {
        if (dependencyRequestSequenceRef.current !== requestId) return;
        s.setFileOverviewData({ ...graph, allPyFiles: graph.files, coreFiles: s.repoData.coreFiles || [], descriptions: null, aiDescriptionStatus: 'pending', loading: false });
        const architectureIndex = projectArchitectureIndex(s.repoData, graph);
        const mode = effectiveProjectMode(architectureIndex, s.selectedRepo?.analysisPreference);
        s.setCallTreeData(mode === 'architecture' ? null : (graph.callTreeData || null));
        if (!s.architectureAutoOpenedRef.current && mode === 'architecture') {
          s.architectureAutoOpenedRef.current = true;
          s.setShowArchitectureOverview(true);
        }
        s.setCallTreeLoading(false);
      })
      .catch((error) => {
        if (dependencyRequestSequenceRef.current !== requestId) return;
        console.error('完整依赖图分析失败，回退到已加载 Python 文件:', error);
        const pythonFiles = sourceFiles.filter((file) => file.endsWith('.py'));
        const dependencies = parsePythonDependencies(pythonFiles, s.codeFiles);
        s.setFileOverviewData({
          files: pythonFiles,
          allPyFiles: pythonFiles,
          coreFiles: s.repoData.coreFiles || [],
          dependencies,
          descriptions: null,
          aiDescriptionStatus: 'pending',
          loading: false,
          error: error.message,
          stats: { fileCount: pythonFiles.length, analyzedFileCount: s.codeFiles.filter((file) => file.path.endsWith('.py')).length, edgeCount: Object.values(dependencies).flat().length, cycleCount: 0, languages: { Python: pythonFiles.length }, truncated: true },
        });
        const knownFiles = Object.entries(s.fileContents || {}).map(([path, content]) => ({ path, content })).filter((file) => isSymbolSource(file.path));
        const requestedArchitecture = s.selectedRepo?.analysisPreference === 'architecture'
          || (s.selectedRepo?.analysisPreference !== 'standard'
            && sourceFiles.length >= AUTO_ARCHITECTURE_THRESHOLDS.sourceFiles);
        s.setCallTreeData(!requestedArchitecture && knownFiles.length ? generateCallTree(knownFiles) : null);
        s.setCallTreeLoading(false);
      });
  }, [s.repoData, s.codeFiles, s.loading, s.fileOverviewData, s.selectedRepo]);

  // 依赖图完成后，让当前选中的 AI 对所有文件统一生成职责说明。
  // 结果会进入 fileOverviewData，并随项目快照永久保存在 IndexedDB 中。
  useEffect(() => {
    const overview = s.fileOverviewData;
    const files = overview?.files || overview?.allPyFiles || [];
    if (!overview || overview.loading || !files.length || !s.selectedRepo || !s.projectCacheKey) return;
    const architectureIndex = projectArchitectureIndex(s.repoData, overview);
    if (effectiveProjectMode(architectureIndex, s.selectedRepo.analysisPreference) === 'architecture') return;
    const descriptionVersion = 'v3:' + language;
    const analysisProjectKey = s.projectCacheKey + ':' + language;
    const locallyCached = cachedAnalysisForLanguage(overview, language, files);
    if (locallyCached) {
      if (overview.aiDescriptionVersion !== descriptionVersion
        || overview.aiDescriptionStatus !== 'ready'
        || overview.descriptions?.length !== files.length) {
        s.setFileOverviewData((prev) => prev ? {
          ...prev,
          descriptions: locallyCached,
          aiDescriptionStatus: 'ready',
          aiDescriptionVersion: descriptionVersion,
          aiDescriptionProjectKey: analysisProjectKey,
          aiDescriptionCached: true,
        } : prev);
      }
      return;
    }
    if (overview.aiDescriptionVersion === descriptionVersion && overview.descriptions?.length === files.length) {
      s.setFileOverviewData((prev) => prev
        ? storeAnalysisForLanguage(prev, language, prev.descriptions || [])
        : prev);
      return;
    }
    if ((overview.aiDescriptionStatus === 'loading' && overview.aiDescriptionProjectKey === analysisProjectKey)
      || (overview.aiDescriptionStatus === 'error' && overview.aiDescriptionVersion === descriptionVersion)) return;
    if (autoFileOverview !== true) return;

    s.setFileOverviewData((prev) => prev ? {
      ...prev,
      aiDescriptionStatus: 'loading',
      aiDescriptionError: '',
      aiDescriptionProjectKey: analysisProjectKey,
    } : prev);
    const repoName = s.selectedRepo.full_name || s.selectedRepo.name || s.repoData?.repoName || '本地项目';
    getFileOverviewDescriptions({
      files,
      fileInfos: overview.fileInfos || [],
      dependencies: overview.dependencies || {},
      fileContents: s.fileContents,
      codeFiles: s.codeFiles,
      repoName,
      projectKey: s.projectCacheKey,
      language,
    }).then((result) => {
      s.setFileOverviewData((prev) => prev?.aiDescriptionProjectKey === analysisProjectKey ? {
        ...storeAnalysisForLanguage(prev, language, result.descriptions || []),
        aiDescriptionStatus: 'ready',
        aiDescriptionVersion: descriptionVersion,
        aiDescriptionGeneratedAt: result.generatedAt,
        aiDescriptionModel: result.analysisModel || prev.aiDescriptionModel || '',
        aiDescriptionProvider: result.analysisProvider || prev.aiDescriptionProvider || '',
        aiDescriptionCached: Boolean(result.cached),
      } : prev);
    }).catch((error) => {
      console.warn('AI 文件职责分析失败，保留静态依赖结构:', error.message);
      s.setFileOverviewData((prev) => prev?.aiDescriptionProjectKey === analysisProjectKey ? { ...prev, aiDescriptionStatus: 'error', aiDescriptionError: error.message, aiDescriptionVersion: descriptionVersion } : prev);
    });
  }, [
    s.fileOverviewData, s.selectedRepo, s.projectCacheKey, s.repoData,
    s.fileContents, s.codeFiles, language, autoFileOverview,
  ]);

  return {
    tourSteps,
    // 导航
    handleStartSearch, handleBackToHome, loadTrending,
    // 对话
    currentFilePath, chatHistory, setChatHistory, toggleSection, toggleFolder,
    // 搜索 & 项目
    handleSearch, handleSelectRepo, handleOpenCachedProject, handleImportLocal, handleReset,
    // 文件
    handleFileClick, loadFileSource, openArchitectureModule, closeArchitectureModuleView, closeArchitectureOverview,
    analyzeArchitectureModuleOverview, analyzeArchitectureModules,
    saveFileOverviewAnalysis, handleExplainFile, currentExplanation,
    // 聊天
    sendChat,
    // 只读审查与行内评论
    currentReviewThreads, currentReviewSummary, selectedReviewThread,
    selectedReviewReplyDraft,
    reviewEligibleFilePaths, reviewCoreFilePaths,
    openReview, openProjectReview, closeReview, selectReviewThread, navigateToReviewThread,
    navigateSelectedReviewThread, setReviewReplyDraft,
    beginManualReviewComment, cancelManualReviewComment, submitManualReviewComment,
    runFileReview, runSelectionReview, replyToReviewThread,
    toggleReviewThreadHandled, setReviewVerdict,
    startReviewBatch, cancelReviewBatch, openReviewProjectFile, openNextReviewThread,
    exportReviewSession,
  };
}
