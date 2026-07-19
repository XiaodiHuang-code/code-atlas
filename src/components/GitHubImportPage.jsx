import { ArrowRight, Github, Loader2, RefreshCw, Search, Star, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import AnalysisModeSelector from './AnalysisModeSelector';
import LocalProjectPicker from './LocalProjectPicker';

function RepoCard({ repo, onSelect, language }) {
  const { t } = useI18n();
  return (
    <button type="button" className="github-repo-card" onClick={() => onSelect(repo)}>
      <span className="github-repo-card-top"><Github size={17} /><strong>{repo.full_name}</strong><em><Star size={12} />{Number(repo.stargazers_count || 0).toLocaleString()}</em></span>
      <p>{repo.description || t('noDescription')}</p>
      <span className="github-repo-card-meta"><small>{repo.language || t('unknown')}</small><small>{t('updatedAt')} {new Date(repo.updated_at).toLocaleDateString(language === 'en' ? 'en-US' : 'zh-CN')}</small></span>
    </button>
  );
}

export default function GitHubImportPage({
  query, setQuery, loading, results, trending, trendingLoading, selected,
  trendingMode, trendingError,
  onSearch, onLoadTrending, onRefreshTrending, onSelect, onConfirm, onCancel, onImportLocal,
}) {
  const { language, t } = useI18n();
  const requestedInitialTrending = useRef(false);
  const [analysisMode, setAnalysisMode] = useState('auto');
  useEffect(() => {
    if (requestedInitialTrending.current) return;
    requestedInitialTrending.current = true;
    onLoadTrending?.();
  }, [onLoadTrending]);
  useEffect(() => setAnalysisMode('auto'), [selected?.id, selected?.full_name]);

  const list = results.length ? results : trending;
  const title = results.length
    ? t('searchMatches')
    : t(trendingMode === 'discovery' ? 'goodOpenSourceProjects' : 'weeklyTrending');
  return (
    <section className="github-import-page">
      <div className="github-import-hero">
        <span><Github size={18} /> GitHub</span>
        <h2>{t('githubImportTitle')}</h2>
        <p>{t('githubImportDesc')}</p>
        <div className="github-search-large">
          <Search size={19} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && onSearch()} placeholder={t('githubPlaceholder')} autoFocus />
          <button type="button" onClick={onSearch} disabled={loading || !query.trim()}>{loading ? <Loader2 size={16} className="spin" /> : <Github size={16} />}{t('searchProjects')}</button>
        </div>
        <div className="github-local-row"><span>{t('orLocalImport')}</span><LocalProjectPicker compact onImport={onImportLocal} disabled={loading} /></div>
      </div>

      <div className="github-discovery">
        <div className="github-discovery-heading">
          <h3>{title}</h3><span>{results.length || trending.length}</span>
          {!results.length && <button type="button" className="github-trending-refresh" onClick={onRefreshTrending} disabled={trendingLoading || loading} title={t('refreshTrending')}>
            {trendingLoading ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
            {t('refreshTrending')}
          </button>}
        </div>
        {trendingError && !results.length && <div className="github-trending-error">{trendingError}</div>}
        {trendingLoading && !list.length ? <div className="github-trending-loading"><Loader2 size={18} className="spin" />{t('loadingTrending')}</div> : (
          <div className="github-repo-grid">{list.map((repo) => <RepoCard key={repo.id} repo={repo} onSelect={onSelect} language={language} />)}</div>
        )}
      </div>

      {selected && (
        <div className="github-confirm-overlay" onClick={onCancel}>
          <div className="github-confirm-card" onClick={(event) => event.stopPropagation()}>
            <button className="github-confirm-close" type="button" onClick={onCancel} title={t('close')}><X size={17} /></button>
            <Github size={26} />
            <h3>{selected.full_name}</h3>
            <p>{selected.description || t('noDescription')}</p>
            <div><span>{selected.language || t('unknown')}</span><span><Star size={13} />{Number(selected.stargazers_count || 0).toLocaleString()}</span></div>
            <AnalysisModeSelector value={analysisMode} onChange={setAnalysisMode} />
            <button className="github-confirm-action" type="button" onClick={() => onConfirm(selected, analysisMode)}><Github size={17} />{t('confirmImport')}<ArrowRight size={15} /></button>
          </div>
        </div>
      )}
    </section>
  );
}
