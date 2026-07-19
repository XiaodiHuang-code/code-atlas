import { useId } from 'react';
import { History, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { useI18n } from '../i18n';

function versionLabel(record, language, fallback) {
  if (!record) return fallback;
  const model = record.legacy && record.model === 'default' ? fallback : (record.model || fallback);
  const provider = record.provider && record.provider !== 'unknown' ? record.provider : '';
  const date = record.createdAt && !Number.isNaN(Date.parse(record.createdAt))
    ? new Date(record.createdAt).toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
    : '';
  return [[provider, model].filter(Boolean).join(' / '), date].filter(Boolean).join(' · ');
}

export default function AIAnalysisControls({
  catalog,
  model,
  onModelChange,
  history = [],
  selectedHistoryId,
  onHistoryChange,
  onAnalyze,
  analyzing = false,
  disabled = false,
  error = '',
}) {
  const { t, language } = useI18n();
  const modelListId = useId();
  const modelOptions = catalog?.modelOptions || [];
  const canAnalyze = !analyzing && !disabled && Boolean(model || catalog?.provider === 'codex');

  return <div className="ai-analysis-version-controls">
    <div className="ai-analysis-version-row">
      <label>
        <span>{t('analysisModel')}</span>
        <input
          type="text"
          list={modelListId}
          value={model}
          onChange={(event) => onModelChange(event.target.value)}
          placeholder={catalog?.loading
            ? t('loadingModels')
            : catalog?.provider === 'codex' ? t('providerDefaultModel') : t('modelPlaceholder')}
          autoComplete="off"
        />
        <datalist id={modelListId}>
          {modelOptions.map((item) => <option key={item.id} value={item.id}>{item.label || item.id}</option>)}
        </datalist>
      </label>
      <button type="button" className="ai-analysis-rerun" onClick={onAnalyze} disabled={!canAnalyze}>
        {analyzing ? <Loader2 size={14} className="fog-spin" /> : history.length ? <RefreshCw size={14} /> : <Sparkles size={14} />}
        {analyzing ? t('generating') : history.length ? t('reanalyzeWithModel') : t('analyzeWithModel')}
      </button>
    </div>

    {history.length > 0 && <label className="ai-analysis-history-select">
      <span><History size={13} />{t('analysisHistory')}</span>
      <select value={selectedHistoryId || history[0].id} onChange={(event) => onHistoryChange(event.target.value)}>
        {history.map((record) => <option key={record.id} value={record.id}>{versionLabel(record, language, t('legacyAnalysis'))}</option>)}
      </select>
    </label>}

    {catalog?.error && <small className="ai-analysis-control-error" role="alert">{catalog.error}</small>}
    {error && <small className="ai-analysis-control-error" role="alert">{error}</small>}
  </div>;
}
