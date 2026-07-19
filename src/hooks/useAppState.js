import { useRef, useState } from 'react';

/**
 * Application state for the Code Atlas workspace.
 *
 * Product state lives here; transient state that belongs to a single component
 * stays inside that component.
 */
export function useAppState() {
  const [showHomePage, setShowHomePage] = useState(() => {
    try {
      return !new URLSearchParams(window.location.search).get('repo');
    } catch {
      return true;
    }
  });
  const [showAISettings, setShowAISettings] = useState(false);
  const [showCacheManager, setShowCacheManager] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState('');
  const [localImportStatus, setLocalImportStatus] = useState('idle');
  const [error, setError] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [selectedSearchRepo, setSelectedSearchRepo] = useState(null);
  const [trendingRepos, setTrendingRepos] = useState([]);
  const [trendingLoading, setTrendingLoading] = useState(false);
  const [trendingMode, setTrendingMode] = useState('weekly');
  const [trendingError, setTrendingError] = useState('');
  const [selectedRepo, setSelectedRepo] = useState(null);
  const [projectCacheKey, setProjectCacheKey] = useState(null);

  const [codeFiles, setCodeFiles] = useState([]);
  const [activeFileIndex, setActiveFileIndex] = useState(0);
  const [repoData, setRepoData] = useState(null);
  const [fileContents, setFileContents] = useState({});
  const [expandedFolders, setExpandedFolders] = useState({});
  const [collapsedSections, setCollapsedSections] = useState({});
  const [loadingFilePath, setLoadingFilePath] = useState(null);
  const [fileExplanations, setFileExplanations] = useState({});
  const [explaining, setExplaining] = useState(false);
  const [explainingFilePath, setExplainingFilePath] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [callTreeData, setCallTreeData] = useState(null);
  const [callTreeLoading, setCallTreeLoading] = useState(false);
  const [pendingNavigate, setPendingNavigate] = useState(null);
  const [showCallTreeGraph, setShowCallTreeGraph] = useState(false);
  const [callGraphScope, setCallGraphScope] = useState({ type: 'project', filePath: null });
  const [showCodeGuide, setShowCodeGuide] = useState(false);
  const [showArchitectureOverview, setShowArchitectureOverview] = useState(false);
  const [architectureModuleView, setArchitectureModuleView] = useState(null);
  const [architectureModuleLoading, setArchitectureModuleLoading] = useState(null);
  const [architectureModuleAnalyses, setArchitectureModuleAnalyses] = useState({});
  const [architectureModuleAnalysisLoading, setArchitectureModuleAnalysisLoading] = useState({});
  const [architectureModuleAnalysisErrors, setArchitectureModuleAnalysisErrors] = useState({});

  const [fileOverviewData, setFileOverviewData] = useState(null);
  const [showDependencyGraph, setShowDependencyGraph] = useState(false);

  const [sidebarWidth, setSidebarWidth] = useState(200);
  const [chatWidth, setChatWidth] = useState(350);

  const [showChat, setShowChat] = useState(false);
  const [chatHistories, setChatHistories] = useState({});
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);

  const [showReview, setShowReview] = useState(false);
  const [reviewPanelMode, setReviewPanelMode] = useState('file');
  const [reviewThreadsByFile, setReviewThreadsByFile] = useState({});
  const [reviewSummariesByFile, setReviewSummariesByFile] = useState({});
  const [reviewSessions, setReviewSessions] = useState([]);
  const [selectedReviewSessionId, setSelectedReviewSessionId] = useState(null);
  const [showNewReviewBatch, setShowNewReviewBatch] = useState(false);
  const [batchReviewProgress, setBatchReviewProgress] = useState(null);
  const [selectedReviewThreadId, setSelectedReviewThreadId] = useState(null);
  const [reviewNavigationNonce, setReviewNavigationNonce] = useState(0);
  const [reviewDraftSelection, setReviewDraftSelection] = useState(null);
  const [manualCommentInput, setManualCommentInput] = useState('');
  const [reviewReplyDrafts, setReviewReplyDrafts] = useState({});
  const [reviewingFilePath, setReviewingFilePath] = useState(null);
  const [replyingReviewThreadId, setReplyingReviewThreadId] = useState(null);
  const [reviewError, setReviewError] = useState('');

  const [showTour, setShowTour] = useState(false);
  const [tourStep, setTourStep] = useState(0);
  const [spotlightStyle, setSpotlightStyle] = useState({});
  const [tooltipStyle, setTooltipStyle] = useState({});

  const sidebarRef = useRef(null);
  const editorRef = useRef(null);
  const explainBtnRef = useRef(null);
  const chatBtnRef = useRef(null);
  const urlRestoredRef = useRef(false);
  const architectureAutoOpenedRef = useRef(false);

  return {
    showHomePage, setShowHomePage,
    showAISettings, setShowAISettings, showCacheManager, setShowCacheManager,
    searchQuery, setSearchQuery, loading, setLoading,
    loadingStatus, setLoadingStatus, localImportStatus, setLocalImportStatus,
    error, setError,
    searchResults, setSearchResults, selectedSearchRepo, setSelectedSearchRepo,
    trendingRepos, setTrendingRepos, trendingLoading, setTrendingLoading,
    trendingMode, setTrendingMode, trendingError, setTrendingError,
    selectedRepo, setSelectedRepo, projectCacheKey, setProjectCacheKey,
    codeFiles, setCodeFiles, activeFileIndex, setActiveFileIndex,
    repoData, setRepoData, fileContents, setFileContents,
    expandedFolders, setExpandedFolders, collapsedSections, setCollapsedSections,
    loadingFilePath, setLoadingFilePath, fileExplanations, setFileExplanations,
    explaining, setExplaining, explainingFilePath, setExplainingFilePath,
    isFullscreen, setIsFullscreen,
    callTreeData, setCallTreeData, callTreeLoading, setCallTreeLoading,
    pendingNavigate, setPendingNavigate, showCallTreeGraph, setShowCallTreeGraph,
    callGraphScope, setCallGraphScope, showCodeGuide, setShowCodeGuide,
    showArchitectureOverview, setShowArchitectureOverview,
    architectureModuleView, setArchitectureModuleView,
    architectureModuleLoading, setArchitectureModuleLoading,
    architectureModuleAnalyses, setArchitectureModuleAnalyses,
    architectureModuleAnalysisLoading, setArchitectureModuleAnalysisLoading,
    architectureModuleAnalysisErrors, setArchitectureModuleAnalysisErrors,
    fileOverviewData, setFileOverviewData, showDependencyGraph, setShowDependencyGraph,
    sidebarWidth, setSidebarWidth, chatWidth, setChatWidth,
    showChat, setShowChat, chatHistories, setChatHistories,
    chatInput, setChatInput, chatLoading, setChatLoading,
    showReview, setShowReview, reviewPanelMode, setReviewPanelMode,
    reviewThreadsByFile, setReviewThreadsByFile,
    reviewSummariesByFile, setReviewSummariesByFile,
    reviewSessions, setReviewSessions,
    selectedReviewSessionId, setSelectedReviewSessionId,
    showNewReviewBatch, setShowNewReviewBatch,
    batchReviewProgress, setBatchReviewProgress,
    selectedReviewThreadId, setSelectedReviewThreadId,
    reviewNavigationNonce, setReviewNavigationNonce,
    reviewDraftSelection, setReviewDraftSelection,
    manualCommentInput, setManualCommentInput,
    reviewReplyDrafts, setReviewReplyDrafts,
    reviewingFilePath, setReviewingFilePath,
    replyingReviewThreadId, setReplyingReviewThreadId,
    reviewError, setReviewError,
    showTour, setShowTour, tourStep, setTourStep,
    spotlightStyle, setSpotlightStyle, tooltipStyle, setTooltipStyle,
    sidebarRef, editorRef, explainBtnRef, chatBtnRef, urlRestoredRef, architectureAutoOpenedRef,
  };
}
