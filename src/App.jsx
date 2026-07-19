import React from 'react';
import { Star, AlertCircle, ArrowLeft, Boxes, Compass, Settings, Network, Loader2, HardDrive, FolderOpen, GitBranch, Github, ScanSearch } from 'lucide-react';
import Sidebar from './components/Sidebar';
import CodeEditor from './components/CodeEditor';
import ChatSidebar from './components/ChatSidebar';
import ReviewSidebar from './components/ReviewSidebar';
import NewReviewBatchDialog from './components/NewReviewBatchDialog';
import Tour from './components/Tour';
import ResizeHandle from './components/ResizeHandle';
import HomePage from './components/HomePage';
import LoadingScreen from './components/LoadingScreen';
import AISettingsModal from './components/AISettingsModal';
import FileOverviewGraph from './components/FileOverviewGraph';
import LocalCacheManager from './components/LocalCacheManager';
import CallTreeGraph from './components/CallTreeGraph';
import { useAppState } from './hooks/useAppState';
import { useAppActions } from './hooks/useAppActions';
import { useI18n } from './i18n';
import BrandMark from './components/BrandMark';
import LanguageSwitch from './components/LanguageSwitch';
import ThemeToggle from './components/ThemeToggle';
import GitHubImportPage from './components/GitHubImportPage';
import CodeGuide from './components/CodeGuide';
import ArchitectureOverview from './components/ArchitectureOverview';
import { appendAnalysisHistory } from './lib/analysisHistory';
import { showGitHubImport, showProjectLoading } from './lib/navigationState';
import { getProjectSummaryMetrics } from './lib/projectSummary';
import { effectiveProjectMode, projectArchitectureIndex } from './lib/architectureView';

function App() {
  const { t } = useI18n();
  const s = useAppState();
  const a = useAppActions(s);
  const projectSummary = getProjectSummaryMetrics(s);
  const architectureIndex = projectArchitectureIndex(s.repoData, s.fileOverviewData);
  const projectMode = effectiveProjectMode(architectureIndex, s.selectedRepo?.analysisPreference);
  const activeOverview = s.architectureModuleView?.data || s.fileOverviewData;
  const showAssistantSidebar = s.showChat || s.showReview;
  const batchReviewRunning = s.batchReviewProgress?.status === 'running';
  const reviewBusy = Boolean(s.reviewingFilePath || s.replyingReviewThreadId || batchReviewRunning);
  const setChatVisible = (next) => {
    const visible = typeof next === 'function' ? next(s.showChat) : next;
    s.setShowChat(visible);
    if (visible) s.setShowReview(false);
  };

  const showFullscreenPage = false;
  const runProjectAction = (event, action) => {
    event.currentTarget.blur();
    action();
  };
  return (
    <div className={`app ${s.showHomePage ? 'show-homepage' : ''}`}>

      {/* 主页 */}
      {s.showHomePage && !showFullscreenPage && (
        <HomePage
          onSearch={a.handleStartSearch}
          onImportLocal={a.handleImportLocal}
          onShowAISettings={() => s.setShowAISettings(true)}
          onShowCache={() => s.setShowCacheManager(true)}
        />
      )}

      {!s.showHomePage && !showFullscreenPage && (
        <>
          <header className="header">
            <div className="header-content">
              <button className="header-home-btn" onClick={a.handleBackToHome} disabled={s.loading} title={t('backHome')}>
                <ArrowLeft size={16} /><span>{t('backHome')}</span>
              </button>
              <div className="header-title">
                <h1 onClick={a.handleBackToHome} style={{ cursor: 'pointer' }}>
                  <span className="header-brand-mark"><BrandMark size={28} /></span> {t('appName')}
                </h1>
                <p>{t('localWorkbench')}</p>
              </div>
              <div className="header-actions">
                <LanguageSwitch compact />
                <ThemeToggle compact />
                <button className="settings-btn" onClick={() => s.setShowAISettings(true)} disabled={s.loading} title={t('modelSettings')}><Settings size={18} /></button>
                <button className="settings-btn" onClick={() => s.setShowCacheManager(true)} disabled={s.loading} title={t('localCache')}><HardDrive size={18} /></button>
              </div>
            </div>
          </header>

          {showGitHubImport(s) && <GitHubImportPage
            query={s.searchQuery} setQuery={s.setSearchQuery} loading={s.loading}
            results={s.searchResults} trending={s.trendingRepos} trendingLoading={s.trendingLoading}
            trendingMode={s.trendingMode} trendingError={s.trendingError}
            selected={s.selectedSearchRepo}
            onSearch={a.handleSearch} onLoadTrending={() => a.loadTrending(false)} onRefreshTrending={() => a.loadTrending(true)} onSelect={s.setSelectedSearchRepo}
            onCancel={() => s.setSelectedSearchRepo(null)}
            onConfirm={(repo, analysisMode) => { s.setSelectedSearchRepo(null); a.handleSelectRepo(repo, analysisMode); }}
            onImportLocal={a.handleImportLocal}
          />}
        </>
      )}

      {/* Loading */}
      {!s.showHomePage && !showFullscreenPage && showProjectLoading(s) && (
        <LoadingScreen status={s.loadingStatus} />
      )}
      {!s.showHomePage && !showFullscreenPage && s.error && (
        <div className="error-message"><p><AlertCircle size={16} /> {s.error}</p></div>
      )}

      {/* 代码区域 */}
      {!s.showHomePage && !showFullscreenPage && s.selectedRepo && s.codeFiles.length > 0 && !s.loading && (
        <section className="code-section">
          <div className="section-header">
            <h2>
              {s.selectedRepo.isLocal ? <FolderOpen size={20} /> : <Github size={20} />} {s.selectedRepo.full_name}
              {s.selectedRepo.stargazers_count && (
                <span className="repo-stars-small"><Star size={14} /> {s.selectedRepo.stargazers_count.toLocaleString()}</span>
              )}
              {s.selectedRepo.isLocal && <span className="local-badge">{t('localProject')}</span>}
              {projectMode === 'architecture' && <span className="local-badge architecture-badge">{t('architectureMode')}</span>}
            </h2>
            <div className="project-action-bar">
              <button
                className="project-action-button dependency-graph-btn"
                onClick={(event) => runProjectAction(event, () => {
                  if (projectMode === 'architecture' && architectureIndex) s.setShowArchitectureOverview(true);
                  else s.setShowDependencyGraph(true);
                })}
                disabled={!s.fileOverviewData || s.fileOverviewData.loading}
                title={t(projectMode === 'architecture' ? 'architectureMapHint' : 'dependencyGraph')}
              >
                {s.fileOverviewData?.loading ? <Loader2 size={16} className="spin" /> : projectMode === 'architecture' ? <Boxes size={16} /> : <Network size={16} />}
                {t(projectMode === 'architecture' ? 'architectureMap' : 'dependencyGraph')}
              </button>
              {projectMode === 'standard' && (
                <button
                  className="project-action-button architecture-map-btn"
                  onClick={(event) => runProjectAction(event, () => s.setShowArchitectureOverview(true))}
                  disabled={!architectureIndex || s.fileOverviewData?.loading}
                  title={t('architectureMapHint')}
                >
                  <Boxes size={16} />
                  {t('architectureMap')}
                </button>
              )}
              {projectMode !== 'architecture' && (
                <button
                  className="project-action-button project-call-graph-btn"
                  onClick={(event) => runProjectAction(event, () => {
                    s.setCallGraphScope({ type: 'project', filePath: null });
                    s.setShowCallTreeGraph(true);
                  })}
                  disabled={!s.callTreeData || s.callTreeLoading}
                  title={t('projectCallGraphHint')}
                >
                  {s.callTreeLoading ? <Loader2 size={16} className="spin" /> : <GitBranch size={16} />}
                  {t('projectCallGraph')}
                </button>
              )}
              <button className="project-action-button code-guide-btn" onClick={(event) => runProjectAction(event, () => s.setShowCodeGuide(true))} disabled={!s.fileOverviewData || s.fileOverviewData.loading}>
                <Compass size={16} /> {t('codeGuide')}
              </button>
              <button
                className="project-action-button project-review-btn"
                onClick={(event) => runProjectAction(event, a.openProjectReview)}
                disabled={!a.reviewEligibleFilePaths.length}
                title={t('reviewProjectHint')}
              >
                <ScanSearch size={16} /> {t('reviewProject')}
              </button>
              <button className="project-action-button reset-btn" onClick={(event) => runProjectAction(event, () => a.handleReset(true))}><FolderOpen size={16} />{t('chooseAgain')}</button>
            </div>
          </div>
          <p className="repo-description">{t(
            projectSummary.analyzed == null ? 'projectSummaryAnalyzing' : 'projectSummary',
            {
              source: t(projectSummary.source === 'local' ? 'localProjectSource' : 'githubProjectSource'),
              files: projectSummary.files,
              analyzed: projectSummary.analyzed,
            },
          )}</p>

          <div className={`code-layout ${showAssistantSidebar ? 'with-chat' : ''} ${s.isFullscreen ? 'fullscreen' : ''}`}>
            <Sidebar
              repoData={s.repoData} codeFiles={s.codeFiles} activeFileIndex={s.activeFileIndex}
              fileExplanations={s.fileExplanations} collapsedSections={s.collapsedSections}
              toggleSection={a.toggleSection} handleFileSwitch={s.setActiveFileIndex}
              expandedFolders={s.expandedFolders} toggleFolder={a.toggleFolder}
              handleFileClick={a.handleFileClick} sidebarRef={s.sidebarRef} width={s.sidebarWidth}
            />
            <ResizeHandle position="left" onResize={s.setSidebarWidth} minWidth={150} maxWidth={400} />

            <CodeEditor
              codeFiles={s.codeFiles} activeFileIndex={s.activeFileIndex}
              loadingFilePath={s.loadingFilePath} currentExplanation={a.currentExplanation}
              explaining={s.explaining} explainingFilePath={s.explainingFilePath} handleExplainFile={a.handleExplainFile}
              showChat={s.showChat} setShowChat={setChatVisible}
              editorRef={s.editorRef} explainBtnRef={s.explainBtnRef} chatBtnRef={s.chatBtnRef}
              isFullscreen={s.isFullscreen} setIsFullscreen={s.setIsFullscreen}
              callTreeData={s.callTreeData} callTreeLoading={s.callTreeLoading}
              onFileNavigate={a.handleFileClick}
              pendingNavigate={s.pendingNavigate}
              onPendingNavigateDone={() => s.setPendingNavigate(null)}
              onShowCallTreeGraph={() => {
                s.setCallGraphScope({ type: 'file', filePath: s.codeFiles[s.activeFileIndex]?.path || null });
                s.setShowCallTreeGraph(true);
              }}
              onAskAI={(code) => {
                const message = t('selectionAskPrompt', { code });
                setChatVisible(true);
                a.sendChat(message);
              }}
              showReview={s.showReview}
              reviewThreads={a.currentReviewThreads}
              selectedReviewThread={a.selectedReviewThread}
              reviewNavigationNonce={s.reviewNavigationNonce}
              reviewing={s.reviewingFilePath === a.currentFilePath}
              reviewBusy={reviewBusy}
              replyingReviewThreadId={s.replyingReviewThreadId}
              reviewReplyDrafts={s.reviewReplyDrafts}
              onToggleReview={() => {
                if (s.showReview && s.reviewPanelMode === 'file') a.closeReview();
                else a.openReview('file');
              }}
              onAddReviewComment={a.beginManualReviewComment}
              onReviewSelection={a.runSelectionReview}
              onSelectReviewThread={a.selectReviewThread}
              onOpenReviewThread={a.selectReviewThread}
              onReplyReviewThread={a.replyToReviewThread}
              onSetReviewReplyDraft={a.setReviewReplyDraft}
              onSetReviewVerdict={a.setReviewVerdict}
              onToggleReviewHandled={a.toggleReviewThreadHandled}
            />

            {showAssistantSidebar && <ResizeHandle position="right" onResize={s.setChatWidth} minWidth={300} maxWidth={600} />}
            <ChatSidebar
              showChat={s.showChat} setShowChat={setChatVisible}
              chatHistory={a.chatHistory} chatInput={s.chatInput}
              setChatInput={s.setChatInput} chatLoading={s.chatLoading}
              handleSendChat={a.sendChat} width={s.chatWidth}
              historiesByFile={s.chatHistories}
              currentFilePath={a.currentFilePath}
              onSelectHistory={a.handleFileClick}
            />
            {s.showReview && <button type="button" className="review-mobile-backdrop" onClick={a.closeReview} aria-label={t('closeReview')} />}
            <ReviewSidebar
              show={s.showReview}
              onClose={a.closeReview}
              width={s.chatWidth}
              filePath={a.currentFilePath}
              threads={a.currentReviewThreads}
              summary={a.currentReviewSummary}
              selectedThreadId={s.selectedReviewThreadId}
              onSelectThread={a.selectReviewThread}
              onJumpToThread={a.navigateToReviewThread}
              onReply={a.replyToReviewThread}
              onToggleHandled={a.toggleReviewThreadHandled}
              onSetVerdict={a.setReviewVerdict}
              replyDrafts={s.reviewReplyDrafts}
              setReplyDraft={a.setReviewReplyDraft}
              replying={Boolean(s.replyingReviewThreadId)}
              replyingThreadId={s.replyingReviewThreadId}
              reviewing={s.reviewingFilePath === a.currentFilePath}
              reviewBusy={reviewBusy}
              reviewDisabled={s.loadingFilePath === a.currentFilePath || /^(?:\/\/|#)\s*加载/.test(s.codeFiles[s.activeFileIndex]?.content || '')}
              onRunFileReview={a.runFileReview}
              error={s.reviewError}
              draftSelection={s.reviewDraftSelection}
              manualCommentInput={s.manualCommentInput}
              setManualCommentInput={s.setManualCommentInput}
              onSubmitManualComment={a.submitManualReviewComment}
              onCancelManualComment={a.cancelManualReviewComment}
              panelMode={s.reviewPanelMode}
              onPanelModeChange={s.setReviewPanelMode}
              sessions={s.reviewSessions}
              selectedSessionId={s.selectedReviewSessionId}
              onSelectSession={s.setSelectedReviewSessionId}
              threadsByFile={s.reviewThreadsByFile}
              batchProgress={s.batchReviewProgress}
              onNewBatch={() => s.setShowNewReviewBatch(true)}
              onCancelBatch={a.cancelReviewBatch}
              onOpenProjectFile={a.openReviewProjectFile}
              onNextOpen={a.openNextReviewThread}
              onExport={a.exportReviewSession}
            />
          </div>
        </section>
      )}

      {s.showDependencyGraph && activeOverview && (
        <FileOverviewGraph
          files={activeOverview.files || activeOverview.allPyFiles}
          coreFiles={activeOverview.coreFiles}
          dependencies={activeOverview.dependencies}
          descriptions={activeOverview.descriptions}
          analysisHistories={activeOverview.fileAnalysisHistories}
          aiDescriptionStatus={activeOverview.aiDescriptionStatus}
          aiDescriptionError={activeOverview.aiDescriptionError || s.architectureModuleView?.error}
          aiDescriptionModel={activeOverview.aiDescriptionModel}
          aiDescriptionProvider={activeOverview.aiDescriptionProvider}
          aiDescriptionGeneratedAt={activeOverview.aiDescriptionGeneratedAt}
          loading={activeOverview.loading || Boolean(s.architectureModuleLoading)}
          cycles={activeOverview.cycles}
          externalDependencies={activeOverview.externalDependencies}
          unresolvedImports={activeOverview.unresolvedImports}
          fileInfos={activeOverview.fileInfos}
          stats={activeOverview.stats}
          coverage={activeOverview.coverage}
          repoName={s.selectedRepo?.full_name || s.selectedRepo?.name || ''}
          projectKey={s.projectCacheKey}
          scopeName={s.architectureModuleView?.module?.name}
          scopeId={s.architectureModuleView?.module?.id || 'project'}
          analysisError={s.architectureModuleView?.error}
          fileContents={s.fileContents}
          codeFiles={s.codeFiles}
          onSaveFileAnalysis={a.saveFileOverviewAnalysis}
          fullscreen
          onClose={() => {
            if (s.architectureModuleView) a.closeArchitectureModuleView();
            else s.setShowDependencyGraph(false);
          }}
          onFileClick={(file) => {
            if (s.architectureModuleView) a.closeArchitectureModuleView();
            else s.setShowDependencyGraph(false);
            a.handleFileClick(file);
          }}
        />
      )}

      {s.showCallTreeGraph && s.callTreeData && (
        <CallTreeGraph
          data={s.callTreeData}
          codeFiles={s.codeFiles}
          repoName={s.selectedRepo?.full_name || s.selectedRepo?.name || ''}
          scope={s.callGraphScope}
          onLoadSource={a.loadFileSource}
          onSaveNodeAnalysis={(nodeId, record) => s.setCallTreeData((current) => ({
            ...current,
            functionAnalyses: { ...(current?.functionAnalyses || {}), [nodeId]: record.analysis },
            functionAnalysisHistories: {
              ...(current?.functionAnalysisHistories || {}),
              [nodeId]: appendAnalysisHistory(current?.functionAnalysisHistories?.[nodeId], record),
            },
          }))}
          onClose={() => s.setShowCallTreeGraph(false)}
          onFileClick={(file, target) => {
            s.setShowCallTreeGraph(false);
            a.handleFileClick(file, target);
          }}
        />
      )}

      <Tour
        showTour={s.showTour} tourStep={s.tourStep} setTourStep={s.setTourStep}
        setShowTour={s.setShowTour} tourSteps={a.tourSteps}
        spotlightStyle={s.spotlightStyle} tooltipStyle={s.tooltipStyle}
      />

      {s.showCodeGuide && s.fileOverviewData && (
        <CodeGuide
          data={s.fileOverviewData}
          repoName={s.selectedRepo?.full_name || s.repoData?.repoName || ''}
          projectKey={s.projectCacheKey}
          readme={s.repoData?.readme || ''}
          onClose={() => s.setShowCodeGuide(false)}
          onFileClick={a.handleFileClick}
        />
      )}

      {s.showArchitectureOverview && architectureIndex && (
        <ArchitectureOverview
          architectureIndex={architectureIndex}
          repoName={s.selectedRepo?.full_name || s.repoData?.repoName || ''}
          onClose={a.closeArchitectureOverview}
          onModuleOpen={a.openArchitectureModule}
          onAnalyzeModule={a.analyzeArchitectureModuleOverview}
          onAnalyzeModules={a.analyzeArchitectureModules}
          moduleAnalyses={s.architectureModuleAnalyses}
          moduleAnalysisLoading={s.architectureModuleAnalysisLoading}
          moduleAnalysisErrors={s.architectureModuleAnalysisErrors}
        />
      )}

      <AISettingsModal
        isOpen={s.showAISettings}
        onClose={() => s.setShowAISettings(false)}
      />

      <LocalCacheManager
        isOpen={s.showCacheManager}
        onClose={() => s.setShowCacheManager(false)}
        onOpenProject={a.handleOpenCachedProject}
        onDeleted={(id) => { if (id === s.projectCacheKey) s.setProjectCacheKey(null); }}
      />

      <NewReviewBatchDialog
        show={s.showNewReviewBatch}
        onClose={() => s.setShowNewReviewBatch(false)}
        coreFiles={a.reviewCoreFilePaths}
        allFiles={a.reviewEligibleFilePaths}
        onStart={a.startReviewBatch}
        busy={reviewBusy}
        maxFiles={12}
      />

    </div>
  );
}

export default App;
