import { useEffect, useCallback } from 'react';
import {
  searchGitHubProjects, getTrendingGitHubProjects, getFileContent, explainFile, chatAboutCode,
  parsePythonDependencies, getDependencyGraph, getFileOverviewDescriptions, analyzeLocalProject,
} from '../api';
import { generateCallTree, isSymbolSource } from '../../shared/analysis/symbolGraph.js';
import { prepareLocalDirectory, prepareLocalZip } from '../lib/localProject';
import { getProjectCache, localProjectCacheKey, projectCacheKeyForRepo, saveProjectCache } from '../lib/projectCache';
import { createProjectLoader } from './useProjectLoader';
import { useI18n } from '../i18n';
import {
  cachedAnalysisForLanguage,
  migrateLegacyAnalysisCache,
  storeAnalysisForLanguage,
} from '../lib/fileAnalysisCache';

/**
 * App 组件的所有 actions / effects / handlers
 */
export function useAppActions(s) {
  const { language, t } = useI18n();
  // ---- 引导步骤定义 ----
  const tourSteps = [
    { ref: s.sidebarRef, title: t('tourFilesTitle'), desc: t('tourFilesDesc'), position: 'right' },
    { ref: s.editorRef, title: t('tourEditorTitle'), desc: t('tourEditorDesc'), position: 'left' },
    { ref: s.explainBtnRef, title: t('tourExplainTitle'), desc: t('tourExplainDesc'), position: 'bottom' },
    { ref: s.chatBtnRef, title: t('tourChatTitle'), desc: t('tourChatDesc'), position: 'bottom' },
  ];

  // ---- 重置项目状态 ----
  const resetProjectState = useCallback(() => {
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
    s.setCallTreeData(null);
    s.setCallTreeLoading(false);
    s.setShowCallTreeGraph(false);
    s.setCallGraphScope({ type: 'project', filePath: null });
    s.setSelectedSearchRepo(null);
    s.setShowCodeGuide(false);
    s.setFileOverviewData(null);
    s.setShowDependencyGraph(false);
    s.setLocalImportStatus('idle');
  }, []);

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
  const chatHistory = s.chatHistories[currentFilePath] || [];
  const setChatHistory = (updater) => {
    s.setChatHistories(prev => ({
      ...prev,
      [currentFilePath]: typeof updater === 'function' ? updater(prev[currentFilePath] || []) : updater
    }));
  };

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

  const restoreCachedProject = (cached, fallbackRepo) => {
    const snapshot = cached?.snapshot;
    if (!snapshot) return false;
    resetProjectState();
    s.setSelectedRepo(snapshot.selectedRepo || fallbackRepo);
    s.setRepoData(snapshot.repoData);
    s.setCodeFiles(snapshot.codeFiles || []);
    s.setFileContents(snapshot.fileContents || {});
    const cachedOverview = migrateLegacyAnalysisCache(snapshot.fileOverviewData);
    s.setFileOverviewData(cachedOverview ? {
      ...cachedOverview,
      aiDescriptionStatus: cachedOverview.aiDescriptionStatus === 'loading' ? 'pending' : cachedOverview.aiDescriptionStatus,
    } : null);
    s.setChatHistories(snapshot.chatHistories || {});
    s.setFileExplanations(snapshot.fileExplanations || {});
    s.setCallTreeData(snapshot.callTreeData || null);
    s.setActiveFileIndex(Math.min(snapshot.activeFileIndex || 0, Math.max(0, (snapshot.codeFiles?.length || 1) - 1)));
    s.setProjectCacheKey(cached.id);
    return true;
  };

  const handleSelectRepo = async (repo) => {
    const cacheKey = projectCacheKeyForRepo(repo);
    try {
      const cached = await getProjectCache(cacheKey);
      if (restoreCachedProject(cached, repo)) return;
    } catch (error) {
      console.warn('读取 GitHub 项目本地缓存失败，将重新获取:', error.message);
    }
    const loaded = await projectLoader.handleSelectRepo(repo);
    if (!loaded) return;
    s.setProjectCacheKey(cacheKey);
  };

  const handleOpenCachedProject = async (record) => {
    const cached = await getProjectCache(record?.id);
    if (!restoreCachedProject(cached, null)) throw new Error(t('cacheOpenFailed'));
    s.setShowHomePage(false);
    s.setSelectedSearchRepo(null);
    s.setError('');
    s.setLoading(false);
    s.setLoadingStatus('');
  };
  const handleImportLocal = async ({ kind, files }) => {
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
        ? await prepareLocalZip(files?.[0])
        : await prepareLocalDirectory(files);
      const cacheKey = localProjectCacheKey(prepared.fingerprint);
      try {
        const cached = await getProjectCache(cacheKey);
        if (restoreCachedProject(cached, null)) return;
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
      };
      const contents = Object.fromEntries(prepared.textFiles.map((file) => [file.path, file.content]));
      s.setSelectedRepo(localRepo);
      s.setRepoData({ ...data, isLocal: true, importSummary: prepared.importSummary });
      s.setCodeFiles(data.coreContents);
      s.setFileContents(contents);
      s.setFileOverviewData({
        ...data.dependencyGraph,
        allPyFiles: data.dependencyGraph.files,
        coreFiles: data.coreFiles,
        descriptions: null,
        aiDescriptionStatus: 'pending',
        loading: false,
      });
      s.setCallTreeData(data.callTreeData || generateCallTree(
        Object.entries(contents).map(([path, content]) => ({ path, content })).filter((file) => isSymbolSource(file.path))
      ));
      s.setActiveFileIndex(0);
      s.setProjectCacheKey(cacheKey);
      s.setLocalImportStatus('idle');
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
      saveProjectCache({
        id: s.projectCacheKey,
        name: s.selectedRepo.full_name || s.selectedRepo.name || '未命名项目',
        source: s.selectedRepo.isLocal ? 'local' : 'github',
        fileCount: s.repoData.allFiles?.length || 0,
        snapshot: {
          selectedRepo: s.selectedRepo,
          repoData: s.repoData,
          codeFiles: s.codeFiles,
          fileContents: s.fileContents,
          fileOverviewData: s.fileOverviewData,
          chatHistories: s.chatHistories,
          fileExplanations: s.fileExplanations,
          callTreeData: s.callTreeData,
          activeFileIndex: s.activeFileIndex,
        },
      }).catch((error) => console.warn('项目本地缓存写入失败:', error.message));
    }, 500);
    return () => clearTimeout(timer);
  }, [
    s.projectCacheKey, s.selectedRepo, s.loading, s.repoData, s.codeFiles, s.fileContents,
    s.fileOverviewData, s.chatHistories, s.fileExplanations, s.callTreeData, s.activeFileIndex,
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
  const loadFileSource = async (filePath) => {
    if (Object.prototype.hasOwnProperty.call(s.fileContents, filePath)) return s.fileContents[filePath];
    const opened = s.codeFiles.find((file) => file.path === filePath && !/^(?:\/\/|#)\s*加载/.test(file.content || ''));
    if (opened?.content) return opened.content;
    if (s.selectedRepo?.isLocal) throw new Error(`“${filePath}”没有可读取的源码内容`);
    const content = await getFileContent(s.selectedRepo.owner.login, s.selectedRepo.name, filePath, s.repoData.defaultBranch);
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
      s.setLoadingFilePath(null);
      s.setError(`“${filePath}”是二进制文件、敏感配置或超过本地读取限制，无法在编辑器中打开`);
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
  // 优先读取快照中的 v2 调用图；缺少时根据已加载源码构建。
  useEffect(() => {
    if (s.loading || s.callTreeData?.version === 2) return;
    const embedded = s.repoData?.callTreeData
      || s.fileOverviewData?.callTreeData
      || s.repoData?.dependencyGraph?.callTreeData;
    if (embedded?.version === 2 || embedded?.symbols) {
      s.setCallTreeData(embedded);
      s.setCallTreeLoading(false);
      return;
    }
    if (!s.selectedRepo?.isLocal && s.fileOverviewData && !s.fileOverviewData.loading && !s.callTreeLoading) {
      const owner = s.selectedRepo.owner?.login || s.selectedRepo.full_name?.split('/')[0];
      const repository = s.selectedRepo.name || s.selectedRepo.full_name?.split('/')[1];
      if (owner && repository) {
        s.setCallTreeLoading(true);
        getDependencyGraph(owner, repository, s.repoData?.defaultBranch)
          .then((graph) => {
            if (graph.callTreeData) {
              s.setCallTreeData(graph.callTreeData);
              s.setFileOverviewData((current) => current ? { ...current, callTreeData: graph.callTreeData, coverage: graph.coverage || current.coverage } : current);
            }
          })
          .catch((error) => {
            console.warn('项目调用图重建失败，将使用已读取源码:', error.message);
            const knownFiles = Object.entries(s.fileContents || {}).map(([path, content]) => ({ path, content })).filter((file) => isSymbolSource(file.path));
            if (knownFiles.length) s.setCallTreeData(generateCallTree(knownFiles));
          })
          .finally(() => s.setCallTreeLoading(false));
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
  }, [s.loading, s.callTreeData, s.callTreeLoading, s.repoData, s.fileOverviewData, s.fileContents, s.selectedRepo]);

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
    getDependencyGraph(owner, repository, s.repoData.defaultBranch)
      .then((graph) => {
        s.setFileOverviewData({ ...graph, allPyFiles: graph.files, coreFiles: s.repoData.coreFiles || [], descriptions: null, aiDescriptionStatus: 'pending', loading: false });
        if (graph.callTreeData) s.setCallTreeData(graph.callTreeData);
        s.setCallTreeLoading(false);
      })
      .catch((error) => {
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
        if (knownFiles.length) s.setCallTreeData(generateCallTree(knownFiles));
        s.setCallTreeLoading(false);
      });
  }, [s.repoData, s.codeFiles, s.loading, s.fileOverviewData, s.selectedRepo]);

  // 依赖图完成后，让当前选中的 AI 对所有文件统一生成职责说明。
  // 结果会进入 fileOverviewData，并随项目快照永久保存在 IndexedDB 中。
  useEffect(() => {
    const overview = s.fileOverviewData;
    const files = overview?.files || overview?.allPyFiles || [];
    if (!overview || overview.loading || !files.length || !s.selectedRepo || !s.projectCacheKey) return;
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
    s.fileContents, s.codeFiles, language,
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
    handleFileClick, loadFileSource, handleExplainFile, currentExplanation,
    // 聊天
    sendChat,
  };
}
